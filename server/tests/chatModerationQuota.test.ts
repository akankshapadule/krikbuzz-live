import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MatchSummary } from '../../src/types/contract.ts';
import { createApp } from '../src/app.ts';
import { env, loadConfig } from '../src/config/env.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { chatRepository } from '../src/repositories/chatRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import {
  InMemoryRollingWindowStore,
  setChatRateLimitStoreOverride,
} from '../src/services/chatRateLimiter.ts';
import { clearChatServiceCachesForTest } from '../src/services/chatService.ts';
import { geminiQuota, resetGeminiQuotaForTest } from '../src/services/geminiQuota.ts';
import {
  getModerationInfo,
  moderateChatMessage,
  setModerationClientOverride,
  type ModerationClientLike,
} from '../src/services/moderationService.ts';

function makeMatch(id = 'demo'): MatchSummary {
  return {
    id,
    title: 'India vs Australia',
    series: '2nd T20I',
    format: 'T20I',
    venue: 'Wankhede',
    status: 'live',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'India won toss',
    startTime: '19:00 IST',
    teams: [
      { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
      { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
    ],
    lastSeq: 0,
    currentInnings: 1,
    battingTeamCode: 'IND',
    bowlingTeamCode: 'AUS',
  };
}

function makeToken(userId = 'fan-quota-1'): string {
  return jwt.sign(
    { sub: userId, email: `${userId}@example.com`, name: 'Priya', role: 'fan' },
    env.jwtSecret,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

function makeChatMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    matchId: 'demo',
    userId: 'fan-quota-1',
    userName: 'Priya',
    userRole: 'fan',
    text: 'What a shot!',
    moderationStatus: 'approved',
    createdAt: '2026-06-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('Chat Moderation Quota, Reservation, Cooldown & Safe Fallback', () => {
  const app = createApp();
  let publishedChats: ChatMessage[];
  let prevBudget: number;
  let prevReservedAsk: number;
  let prevReservedMod: number;
  let prevFallbackQuota: boolean;
  let prevFallbackError: boolean;
  let prevApiKey: string;

  beforeEach(() => {
    vi.restoreAllMocks();
    clearChatServiceCachesForTest();
    resetGeminiQuotaForTest();
    setChatRateLimitStoreOverride(new InMemoryRollingWindowStore());
    publishedChats = [];
    setDeliveryPublisher({
      publishBall: () => undefined,
      publishChatMessage: (msg) => publishedChats.push(msg),
    });

    prevBudget = env.geminiDailyBudget;
    prevReservedAsk = env.geminiReservedForAsk;
    prevReservedMod = env.geminiReservedForModeration;
    prevFallbackQuota = env.geminiModerationFallbackOnQuota;
    prevFallbackError = env.geminiModerationFallbackOnError;
    prevApiKey = env.geminiApiKey;
  });

  afterEach(() => {
    env.geminiDailyBudget = prevBudget;
    env.geminiReservedForAsk = prevReservedAsk;
    env.geminiReservedForModeration = prevReservedMod;
    env.geminiModerationFallbackOnQuota = prevFallbackQuota;
    env.geminiModerationFallbackOnError = prevFallbackError;
    env.geminiApiKey = prevApiKey;
    setChatRateLimitStoreOverride(null);
    setModerationClientOverride(null);
    setDeliveryPublisher({ publishBall: () => undefined });
    resetGeminiQuotaForTest();
  });

  it('defaults GEMINI_MODERATION_FALLBACK_ON_QUOTA=true and GEMINI_MODERATION_FALLBACK_ON_ERROR=false', () => {
    const defaults = loadConfig({
      GEMINI_MODERATION_FALLBACK_ON_QUOTA: '',
      GEMINI_MODERATION_FALLBACK_ON_ERROR: '',
    });
    expect(defaults.geminiModerationFallbackOnQuota).toBe(true);
    expect(defaults.geminiModerationFallbackOnError).toBe(false);

    const strict = loadConfig({
      GEMINI_MODERATION_FALLBACK_ON_QUOTA: 'false',
      GEMINI_MODERATION_FALLBACK_ON_ERROR: 'true',
    });
    expect(strict.geminiModerationFallbackOnQuota).toBe(false);
    expect(strict.geminiModerationFallbackOnError).toBe(true);
  });

  it('protects GEMINI_RESERVED_FOR_MODERATION from both commentary and Ask traffic', () => {
    env.geminiDailyBudget = 10;
    env.geminiReservedForAsk = 2;
    env.geminiReservedForModeration = 4;

    // Commentary can only spend 4 (10 - 2 - 4)
    const baseNow = Date.now();
    for (let i = 0; i < 4; i += 1) {
      const t = baseNow + i * 60_000;
      expect(geminiQuota.canCall('commentary', { nowMs: t }).allowed).toBe(true);
      geminiQuota.recordAttempt('commentary', { nowMs: t });
    }
    expect(geminiQuota.canCall('commentary', { nowMs: baseNow + 5 * 60_000 })).toEqual({
      allowed: false,
      reason: 'commentary_reserved_headroom',
    });

    // Ask can only spend 2 (leaving 4 strictly reserved for moderation)
    for (let i = 0; i < 2; i += 1) {
      expect(geminiQuota.canCall('ask').allowed).toBe(true);
      geminiQuota.recordAttempt('ask');
    }
    expect(geminiQuota.canCall('ask')).toEqual({
      allowed: false,
      reason: 'ask_reserved_for_moderation',
    });

    // Moderation STILL has all 4 reserved calls available
    const snapshot = geminiQuota.getSnapshot();
    expect(snapshot.moderationReserveRemaining).toBe(4);
    expect(geminiQuota.canCall('moderation').allowed).toBe(true);
  });

  it('falls back safely to rule-based filter during commentary 429 cooldown: allows cricket talk, blocks abuse (422), persists & broadcasts', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const createSpy = vi
      .spyOn(chatRepository, 'create')
      .mockImplementation(async (input) => makeChatMsg({ userId: input.userId, text: input.text }));
    const geminiCreate = vi.fn(async () => ({
      output_text: JSON.stringify({ allowed: true, category: 'safe' }),
    }));
    setModerationClientOverride({ interactions: { create: geminiCreate } });
    env.geminiApiKey = 'test-fake-key-for-unit-test';

    // Simulate commentary triggering a shared daily quota cooldown
    geminiQuota.recordQuotaError(
      'commentary',
      'quota_exhausted',
      '429 Requests per day limit reached. Retry in 20m.'
    );

    expect(getModerationInfo()).toEqual({ mode: 'fallback_rules', aiEnabled: false });

    const token = makeToken('cooldown-fan');

    // Normal cricket message succeeds via deterministic fallback, persisted & broadcast
    const safeRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Come on India! What a killer yorker!' });
    expect(safeRes.status).toBe(201);
    expect(safeRes.body.moderation).toEqual({ mode: 'fallback_rules', aiEnabled: false });
    expect(geminiCreate).not.toHaveBeenCalled();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);

    // Abusive message is STILL rejected with 422 and never persisted or broadcast
    const abuseRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'I will kill you' });
    expect(abuseRes.status).toBe(422);
    expect(abuseRes.body.code).toBe('CONTENT_MODERATION_REJECTED');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);

    // Spam link is STILL rejected with 422
    const spamRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Free crypto tips at bit.ly/scam' });
    expect(spamRes.status).toBe(422);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('returns clear error categories (MODERATION_QUOTA_EXHAUSTED / MODERATION_COOLDOWN) when fallbackOnQuota is false', async () => {
    const client: ModerationClientLike = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({ allowed: true, category: 'safe' }),
        })),
      },
    };

    geminiQuota.recordQuotaError('commentary', 'quota_exhausted', '429 daily limit');
    await expect(
      moderateChatMessage('Great bowling!', { client, fallbackOnQuota: false })
    ).rejects.toMatchObject({ statusCode: 503, code: 'MODERATION_QUOTA_EXHAUSTED' });

    resetGeminiQuotaForTest();
    geminiQuota.recordQuotaError('commentary', 'rate_limited', '429 rate limit');
    await expect(
      moderateChatMessage('Great bowling!', { client, fallbackOnQuota: false })
    ).rejects.toMatchObject({ statusCode: 503, code: 'MODERATION_COOLDOWN' });
  });

  it('handles direct Gemini 429 daily quota and 429 rate limit without retrying secondary model, recording cooldown and logging safely', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const seenModels: string[] = [];
    const quota429Client: ModerationClientLike = {
      interactions: {
        create: vi.fn(async (params) => {
          seenModels.push(String(params.model));
          throw Object.assign(new Error('429 Free tier limit exceeded per day. Retry in 30m.'), {
            status: 429,
          });
        }),
      },
    };

    const secretChat = 'PRIVATE_CHAT_CONTENT_DO_NOT_LOG_123';
    const fb = await moderateChatMessage(secretChat, {
      client: quota429Client,
      apiKey: 'SECRET_API_KEY_DO_NOT_LOG_456',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-helium',
      fallbackOnQuota: true,
    });

    // Must not retry daily quota error on secondary model
    expect(seenModels).toEqual(['gemini-3.5-flash-lite']);
    expect(fb.allowed).toBe(true);
    expect(fb.provider).toBe('fallback_rules');
    expect(fb.fallbackUsed).toBe(true);
    expect(fb.fallbackReason).toBe('quota_exhausted');
    expect(geminiQuota.getSnapshot().cooldownActive).toBe(true);
    expect(geminiQuota.getSnapshot().cooldownCategory).toBe('quota_exhausted');

    // Verify safe diagnostic logs contain required operational fields and NEVER secrets/chat text
    const modLogs = JSON.stringify(
      warnSpy.mock.calls.filter((c) => typeof c[0] === 'string' && c[0].startsWith('[moderation]'))
    );
    expect(modLogs).toContain('errorCategory');
    expect(modLogs).toContain('quota_exhausted');
    expect(modLogs).toContain('httpStatus');
    expect(modLogs).toContain('429');
    expect(modLogs).toContain('quotaRemaining');
    expect(modLogs).toContain('moderationReserveRemaining');
    expect(modLogs).toContain('cooldownActive');
    expect(modLogs).toContain('fallbackConsidered');
    expect(modLogs).toContain('fallbackUsed');
    expect(modLogs).not.toContain(secretChat);
    expect(modLogs).not.toContain('SECRET_API_KEY_DO_NOT_LOG_456');

    // Now test non-daily 429 rate limit
    resetGeminiQuotaForTest();
    seenModels.length = 0;
    const rate429Client: ModerationClientLike = {
      interactions: {
        create: vi.fn(async (params) => {
          seenModels.push(String(params.model));
          throw Object.assign(new Error('429 Too many requests'), { status: 429 });
        }),
      },
    };
    const rateFb = await moderateChatMessage('You are an idiot', {
      client: rate429Client,
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-helium',
      fallbackOnQuota: true,
    });
    expect(seenModels).toEqual(['gemini-3.5-flash-lite']);
    expect(rateFb.allowed).toBe(false);
    expect(rateFb.category).toBe('harassment');
    expect(rateFb.provider).toBe('fallback_rules');
    expect(rateFb.fallbackReason).toBe('rate_limited');
    expect(geminiQuota.getSnapshot().cooldownCategory).toBe('rate_limited');
  });

  it('keeps non-quota 503 outages fail-closed by default and supports opt-in safe rule fallback', async () => {
    const fail503Client: ModerationClientLike = {
      interactions: {
        create: vi.fn(async () => {
          throw Object.assign(new Error('503 Service unavailable'), { status: 503 });
        }),
      },
    };

    // Default (fallbackOnError: false) fails closed
    await expect(
      moderateChatMessage('Great shot!', {
        client: fail503Client,
        fallbackOnError: false,
      })
    ).rejects.toMatchObject({ statusCode: 503, code: 'MODERATION_UNAVAILABLE' });

    // Opt-in fallbackOnError: true degrades safely while still blocking abuse
    const safeOk = await moderateChatMessage('Great shot!', {
      client: fail503Client,
      fallbackOnError: true,
    });
    expect(safeOk.allowed).toBe(true);
    expect(safeOk.provider).toBe('fallback_rules');
    expect(safeOk.fallbackUsed).toBe(true);
    expect(safeOk.fallbackReason).toBe('provider_unavailable');

    const abuseBlocked = await moderateChatMessage('kill yourself', {
      client: fail503Client,
      fallbackOnError: true,
    });
    expect(abuseBlocked.allowed).toBe(false);
    expect(abuseBlocked.provider).toBe('fallback_rules');
  });
});
