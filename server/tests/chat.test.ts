import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type {
  ChatMessage,
  MatchSummary,
  WebSocketInboundMessage,
} from '../../src/types/contract.ts';
import { MatchStreamClient } from '../../src/services/matchSocket.ts';
import { createApp } from '../src/app.ts';
import * as dbModule from '../src/config/database.ts';
import { env, loadConfig } from '../src/config/env.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { attachMatchWebSocketHub, type MatchWsHub } from '../src/realtime/wsHub.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { chatRepository } from '../src/repositories/chatRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import {
  consumeChatRateLimitWithClient,
  InMemoryRollingWindowStore,
  setChatRateLimitStoreOverride,
} from '../src/services/chatRateLimiter.ts';
import { clearChatServiceCachesForTest } from '../src/services/chatService.ts';
import { resetGeminiQuotaForTest } from '../src/services/geminiQuota.ts';
import {
  getModerationInfo,
  getSafeModerationConfigInfo,
  moderateChatMessage,
  moderateWithFallbackRules,
  setModerationClientOverride,
  type ModerationClientLike,
} from '../src/services/moderationService.ts';

function makeMatch(id = 'demo'): MatchSummary {
  return {
    id,
    title: 'India vs Australia',
    series: '2nd T20I',
    format: 'T20I',
    venue: 'Wankhede Stadium, Mumbai',
    status: 'live',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'India won the toss',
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

function makeToken(userId = 'fan-1', role: 'fan' | 'admin' = 'fan', name = 'Aarav'): string {
  return jwt.sign({ sub: userId, email: `${userId}@example.com`, name, role }, env.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
}

function makeChatMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    matchId: 'demo',
    userId: 'fan-1',
    userName: 'Aarav',
    userRole: 'fan',
    text: 'What a shot!',
    moderationStatus: 'approved',
    createdAt: '2026-06-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 9 Real-Time Fan Chat, Rate Limiting & AI Moderation', () => {
  const app = createApp();
  let rateLimitStore: InMemoryRollingWindowStore;
  let publishedChats: ChatMessage[];

  beforeEach(() => {
    vi.restoreAllMocks();
    clearChatServiceCachesForTest();
    resetGeminiQuotaForTest();
    rateLimitStore = new InMemoryRollingWindowStore();
    setChatRateLimitStoreOverride(rateLimitStore);
    setModerationClientOverride({
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({ allowed: true, category: 'safe' }),
        })),
      },
    });
    publishedChats = [];
    setDeliveryPublisher({
      publishBall: () => undefined,
      publishChatMessage: (msg) => {
        publishedChats.push(msg);
      },
    });
    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) =>
      fn({} as unknown as PoolClient)
    );
  });

  afterEach(() => {
    setChatRateLimitStoreOverride(null);
    setModerationClientOverride(null);
    setDeliveryPublisher({ publishBall: () => undefined });
  });

  it('validates message structure (empty, whitespace, >500 chars), exact 500 chars, auth, and invalid match', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const token = makeToken('fan-1');

    // Unauthenticated
    const unauth = await request(app).post('/api/matches/demo/chat').send({ text: 'Hello' });
    expect(unauth.status).toBe(401);

    // Empty / whitespace
    const empty = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: '' });
    expect(empty.status).toBe(400);

    const wsOnly = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: '   \n\t  ' });
    expect(wsOnly.status).toBe(400);

    // Over 500 chars
    const tooLong = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'a'.repeat(501) });
    expect(tooLong.status).toBe(400);

    // Invalid match ID format
    const badId = await request(app)
      .post('/api/matches/bad$match!/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Hi' });
    expect(badId.status).toBe(400);

    // Unknown match
    vi.spyOn(matchRepository, 'findById').mockResolvedValueOnce(null);
    const missing = await request(app)
      .post('/api/matches/missing-match/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Hi' });
    expect(missing.status).toBe(404);
    expect(publishedChats).toHaveLength(0);

    // Exact 500 chars succeeds
    const exact500 = 'x'.repeat(500);
    const createSpy = vi
      .spyOn(chatRepository, 'create')
      .mockResolvedValueOnce(makeChatMsg({ text: exact500 }));
    const ok500 = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: exact500 });
    expect(ok500.status).toBe(201);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(ok500.body.message.text).toHaveLength(500);
  });

  it('derives userId strictly from verified JWT, ignores spoofed body userId, and broadcasts only after atomic DB insert', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const events: string[] = [];

    const createSpy = vi.spyOn(chatRepository, 'create').mockImplementationOnce(async (input) => {
      events.push('db_insert');
      return makeChatMsg({ userId: input.userId, text: input.text });
    });
    setDeliveryPublisher({
      publishBall: () => undefined,
      publishChatMessage: (msg) => {
        events.push('ws_broadcast');
        publishedChats.push(msg);
      },
    });

    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${makeToken('real-fan-uuid', 'fan', 'Meera')}`)
      .send({ text: 'Great batting!', userId: 'spoofed-admin-uuid' });

    expect(res.status).toBe(201);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'real-fan-uuid', matchId: 'demo', text: 'Great batting!' })
    );
    expect(events).toEqual(['db_insert', 'ws_broadcast']);
    expect(publishedChats).toHaveLength(1);
    expect(res.body.rateLimit.remaining).toBe(4);
  });

  it('does NOT broadcast when database commit fails', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    vi.spyOn(chatRepository, 'create').mockRejectedValueOnce(new Error('DB write failed'));

    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${makeToken('fan-db-fail')}`)
      .send({ text: 'Hello everyone!' });

    expect(res.status).toBe(500);
    expect(publishedChats).toHaveLength(0);
  });

  it('returns paginated chronological chat history without exposing emails, passwords, or tokens', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const m1 = makeChatMsg({
      id: '11111111-1111-4111-8111-111111111101',
      text: 'First!',
      createdAt: '2026-06-01T12:00:01.000Z',
    });
    const m2 = makeChatMsg({
      id: '11111111-1111-4111-8111-111111111102',
      text: 'Second!',
      createdAt: '2026-06-01T12:00:02.000Z',
    });
    const listSpy = vi.spyOn(chatRepository, 'listHistory').mockResolvedValueOnce({
      messages: [m1, m2],
      pagination: {
        limit: 2,
        hasMore: true,
        nextBefore: m1.createdAt,
        nextBeforeId: m1.id,
      },
    });

    const res = await request(app).get(
      '/api/matches/demo/chat?limit=2&before=2026-06-01T12:00:10.000Z&beforeId=11111111-1111-4111-8111-111111111199'
    );

    expect(res.status).toBe(200);
    expect(listSpy).toHaveBeenCalledWith('demo', {
      limit: 2,
      before: '2026-06-01T12:00:10.000Z',
      beforeId: '11111111-1111-4111-8111-111111111199',
    });
    expect(res.body.messages.map((m: ChatMessage) => m.text)).toEqual(['First!', 'Second!']);
    expect(res.body.pagination.hasMore).toBe(true);
    expect(res.body.moderation.mode).toBe(env.geminiApiKey ? 'gemini' : 'fallback_rules');
    expect(res.body.moderation.aiEnabled).toBe(Boolean(env.geminiApiKey));
    expect(getModerationInfo('')).toEqual({ mode: 'fallback_rules', aiEnabled: false });
    expect(getModerationInfo('test-key')).toEqual({ mode: 'gemini', aiEnabled: true });

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('email');
    expect(serialized).not.toContain('password');
    expect(serialized).not.toContain('token');

    // Invalid pagination query rejected cleanly
    const badLimit = await request(app).get('/api/matches/demo/chat?limit=999');
    expect(badLimit.status).toBe(400);
    const badCursor = await request(app).get('/api/matches/demo/chat?before=not-a-date');
    expect(badCursor.status).toBe(400);
  });

  it('enforces rolling 5 messages per 10 seconds limit (HTTP 429), blocks multi-tab bursts, and resets after window', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    let seq = 0;
    vi.spyOn(chatRepository, 'create').mockImplementation(async (input) => {
      seq += 1;
      return makeChatMsg({ id: `msg-${seq}`, text: input.text, userId: input.userId });
    });

    const token = makeToken('burst-fan');

    // Simulate 6 concurrent requests from multiple browser tabs for the same userId
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${token}`)
          .send({ text: `Cheer ${i + 1}` })
      )
    );

    const okCount = responses.filter((r) => r.status === 201).length;
    const limited = responses.filter((r) => r.status === 429);
    expect(okCount).toBe(5);
    expect(limited).toHaveLength(1);
    expect(limited[0].body.code).toBe('RATE_LIMITED');
    expect(limited[0].headers['retry-after']).toBeDefined();
    expect(publishedChats).toHaveLength(5);

    // Another user is unaffected
    const otherRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${makeToken('other-fan')}`)
      .send({ text: 'Great match!' });
    expect(otherRes.status).toBe(201);

    // Verify rolling window reset with deterministic timestamps
    const clockStore = new InMemoryRollingWindowStore();
    for (let i = 0; i < 5; i += 1) {
      expect((await clockStore.consume('u-clock', 1000 + i * 100)).allowed).toBe(true);
    }
    expect((await clockStore.consume('u-clock', 5000)).allowed).toBe(false);
    // 10.001s after the first hit, one slot opens up
    expect((await clockStore.consume('u-clock', 11001)).allowed).toBe(true);
  });

  it('uses PostgreSQL advisory lock and rolling-window query in consumeChatRateLimitWithClient', async () => {
    const queries: string[] = [];
    const mockClient = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('COUNT(*)')) {
          return { rows: [{ cnt: '2', oldest_ms: String(Date.now() - 2000) }] };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const res = await consumeChatRateLimitWithClient(mockClient, 'user-pg-1');
    expect(res.allowed).toBe(true);
    expect(res.remaining).toBe(2);
    expect(queries.some((q) => q.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(queries.some((q) => q.includes('DELETE FROM chat_rate_limits'))).toBe(true);
    expect(queries.some((q) => q.includes('INSERT INTO chat_rate_limits'))).toBe(true);
  });

  it('runs Gemini AI moderation when configured: allows cricket talk, blocks abuse (422), and fails closed (503) on outage', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const createSpy = vi
      .spyOn(chatRepository, 'create')
      .mockImplementation(async (input) => makeChatMsg({ text: input.text }));

    const mockAi: ModerationClientLike = {
      interactions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          const input = String(params.input ?? '');
          if (input.includes('you are awful trash')) {
            return {
              output_text: JSON.stringify({
                allowed: false,
                category: 'harassment',
                reason: 'Direct personal attack',
              }),
            };
          }
          if (input.includes('TRIGGER_OUTAGE')) {
            throw new Error('Upstream 503');
          }
          return { output_text: JSON.stringify({ allowed: true, category: 'safe' }) };
        }),
      },
    };
    setModerationClientOverride(mockAi);
    const token = makeToken('mod-fan');

    // Normal cricket criticism & cheering allowed
    const cricketRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Terrible bowling that over, Kohli smashed that killer yorker!' });
    expect(cricketRes.status).toBe(201);
    expect(cricketRes.body.moderation).toEqual({ mode: 'gemini', aiEnabled: true });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);

    // Abusive message rejected with 422, NOT persisted, NOT broadcast
    const abuseRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Shut up you are awful trash' });
    expect(abuseRes.status).toBe(422);
    expect(abuseRes.body).toEqual({
      error: 'Message rejected by moderation',
      code: 'CONTENT_MODERATION_REJECTED',
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);

    // Upstream provider failure fails closed with 503, NOT persisted, NOT broadcast
    const outageRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'TRIGGER_OUTAGE message' });
    expect(outageRes.status).toBe(503);
    expect(outageRes.body.code).toBe('MODERATION_UNAVAILABLE');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);
  });

  it('fallback rule filter blocks abuse/threats/spam while allowing normal cricket discussion', async () => {
    expect(moderateWithFallbackRules('What a six! IND on fire!').allowed).toBe(true);
    expect(moderateWithFallbackRules('Terrible drop, absolute killer yorker!').allowed).toBe(true);
    expect(moderateWithFallbackRules('We destroyed the stumps in the 18th over').allowed).toBe(true);

    expect(moderateWithFallbackRules('I will kill you').allowed).toBe(false);
    expect(moderateWithFallbackRules('You are an idiot').allowed).toBe(false);
    expect(moderateWithFallbackRules('Free crypto tips at bit.ly/scam').allowed).toBe(false);
    expect(moderateWithFallbackRules('a'.repeat(30)).allowed).toBe(false);

    // Explicitly verify moderateChatMessage uses fallback_rules when apiKey is empty and no client override is active
    setModerationClientOverride(null);
    const fb = await moderateChatMessage('Great cover drive!', { apiKey: '' });
    expect(fb.allowed).toBe(true);
    expect(fb.provider).toBe('fallback_rules');
  });

  it('broadcasts chat messages strictly to the matching WebSocket room and validates payloads on the client', async () => {
    const server = http.createServer();
    const wsHub: MatchWsHub = attachMatchWebSocketHub(server, ['http://localhost:3000']);

    vi.spyOn(matchRepository, 'findById').mockImplementation(async (id) => makeMatch(id));
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(0);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([]);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const demoReceived: WebSocketInboundMessage[] = [];
    const otherReceived: WebSocketInboundMessage[] = [];

    const connectClient = (matchId: string, bucket: WebSocketInboundMessage[]) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${matchId}&since=0`);
        ws.on('error', reject);
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString()) as WebSocketInboundMessage;
          bucket.push(msg);
          if (msg.type === 'match_state') resolve(ws);
        });
      });

    const demoClient = await connectClient('demo', demoReceived);
    const otherClient = await connectClient('match-2', otherReceived);

    const chatMsg = makeChatMsg({ id: 'chat-ws-1', matchId: 'demo', text: 'BOOM! Six!' });
    const gotChat = new Promise<void>((resolve) => {
      demoClient.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as WebSocketInboundMessage;
        if (msg.type === 'chat' && msg.message.id === 'chat-ws-1') resolve();
      });
    });

    wsHub.publishChatMessage?.(chatMsg);
    await gotChat;
    await new Promise((r) => setTimeout(r, 30));

    expect(demoReceived.some((m) => m.type === 'chat' && m.message.id === 'chat-ws-1')).toBe(true);
    expect(otherReceived.some((m) => m.type === 'chat')).toBe(false);

    // MatchStreamClient accepts valid matching chat message and rejects wrong-room or malformed messages
    const seen: string[] = [];
    const stream = new MatchStreamClient({
      matchId: 'demo',
      getLastSeq: () => 0,
      onBalls: () => undefined,
      onChat: (m) => seen.push(m.text),
      onStatusChange: () => undefined,
    });
    stream.handleMessage({ type: 'chat', matchId: 'demo', message: chatMsg });
    stream.handleMessage({
      type: 'chat',
      matchId: 'other',
      message: makeChatMsg({ id: 'wrong-room', matchId: 'other', text: 'Should ignore' }),
    });
    stream.handleMessage({
      type: 'chat',
      matchId: 'demo',
      message: { id: 'broken' } as unknown as ChatMessage,
    });
    expect(seen).toEqual(['BOOM! Six!']);

    demoClient.close();
    otherClient.close();
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('provides an additive, non-destructive 002_chat_phase9.sql migration', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'server/src/database/migrations/002_chat_phase9.sql'
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS chat_rate_limits');
    expect(sql).toContain('idx_chat_messages_match_approved_created_id');
    expect(sql.toUpperCase()).not.toMatch(/\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/);
  });

  it('uses thinking_level minimal and per-request timeout/no-retry options for Gemini moderation, and fails closed on timeout', async () => {
    let capturedParams: Record<string, unknown> | undefined;
    let capturedOptions: Record<string, unknown> | undefined;
    const fastClient: ModerationClientLike = {
      interactions: {
        create: vi.fn(async (params, options) => {
          capturedParams = params;
          capturedOptions = options;
          return { output_text: JSON.stringify({ allowed: true, category: 'safe' }) };
        }),
      },
    };

    const ok = await moderateChatMessage('What a cover drive!', {
      client: fastClient,
      timeoutMs: 1200,
    });
    expect(ok.allowed).toBe(true);
    expect(ok.provider).toBe('gemini');
    expect(typeof ok.durationMs).toBe('number');
    expect(capturedParams?.generation_config).toEqual({ thinking_level: 'minimal' });
    expect(capturedOptions).toEqual({ timeout_ms: 1200, retries: { strategy: 'none' } });

    const slowClient: ModerationClientLike = {
      interactions: {
        create: vi.fn(
          () =>
            new Promise<{ output_text?: string }>((resolve) => {
              setTimeout(
                () => resolve({ output_text: JSON.stringify({ allowed: true, category: 'safe' }) }),
                250
              );
            })
        ),
      },
    };

    await expect(
      moderateChatMessage('Delayed message', { client: slowClient, timeoutMs: 30 })
    ).rejects.toMatchObject({ statusCode: 503, code: 'MODERATION_UNAVAILABLE' });
  });

  it('deduplicates retried and concurrent in-flight chat sends with clientMessageId / Idempotency-Key without double insert, broadcast, moderation, or rate-limit burn', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const modCreate = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return { output_text: JSON.stringify({ allowed: true, category: 'safe' }) };
    });
    setModerationClientOverride({ interactions: { create: modCreate } });

    const createSpy = vi
      .spyOn(chatRepository, 'create')
      .mockImplementation(async (input) => makeChatMsg({ id: 'idem-msg-1', text: input.text }));

    const token = makeToken('idem-fan');
    const clientMessageId = 'idem-key-12345678';

    // Concurrent in-flight requests coalesce into one execution
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'Boom! Huge six!', clientMessageId }),
      request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', clientMessageId)
        .send({ text: 'Boom! Huge six!' }),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(modCreate).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);
    expect(r1.body.message.id).toBe('idem-msg-1');
    expect(r2.body.message.id).toBe('idem-msg-1');

    // Subsequent retry after commit returns cached result immediately
    const r3 = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Boom! Huge six!', clientMessageId });
    expect(r3.status).toBe(200);
    expect(r3.body.deduplicated).toBe(true);
    expect(r3.headers['x-idempotent-replay']).toBe('true');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(modCreate).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);
  });

  it('emits safe structured [chat:timing] logs without leaking message content, email, password, JWT, or API key', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    vi.spyOn(chatRepository, 'create').mockResolvedValueOnce(
      makeChatMsg({ text: 'SUPER_SECRET_CHAT_TEXT_987' })
    );
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const token = makeToken('timing-fan');
    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'SUPER_SECRET_CHAT_TEXT_987' });

    expect(res.status).toBe(201);
    const timingCalls = infoSpy.mock.calls.filter((c) => c[0] === '[chat:timing]');
    expect(timingCalls.length).toBeGreaterThanOrEqual(2);

    const combined = JSON.stringify(timingCalls);
    expect(combined).toContain('request_received');
    expect(combined).toContain('complete');
    expect(combined).toContain('authMs');
    expect(combined).toContain('validateMatchMs');
    expect(combined).toContain('rateLimitMs');
    expect(combined).toContain('moderationMs');
    expect(combined).toContain('dbInsertMs');
    expect(combined).toContain('wsBroadcastMs');
    expect(combined).toContain('totalMs');
    expect(combined).not.toContain('SUPER_SECRET_CHAT_TEXT_987');
    expect(combined).not.toContain('timing-fan@example.com');
    expect(combined).not.toContain(token);
  });

  it('parses GEMINI_MODERATION_MODEL and GEMINI_MODERATION_TIMEOUT_MS safely including blank strings', () => {
    const defaulted = loadConfig({
      GEMINI_MODERATION_MODEL: '',
      GEMINI_MODERATION_TIMEOUT_MS: '',
    });
    expect(defaulted.geminiModerationModel).toBe('gemini-3.5-flash-lite');
    expect(defaulted.geminiModerationTimeoutMs).toBe(15000);

    const custom = loadConfig({
      GEMINI_MODERATION_MODEL: 'gemini-helium',
      GEMINI_MODERATION_TIMEOUT_MS: '18000',
    });
    expect(custom.geminiModerationModel).toBe('gemini-helium');
    expect(custom.geminiModerationTimeoutMs).toBe(18000);

    const safeInfo = getSafeModerationConfigInfo();
    expect(safeInfo.model).toBe(env.geminiModerationModel);
    expect(safeInfo.timeoutMs).toBe(env.geminiModerationTimeoutMs);
    expect(JSON.stringify(safeInfo)).not.toContain('apiKey');
  });

  it('retries with secondary Gemini AI model on transient 503/slow response (never rule-based fallback), and fails closed if both fail', async () => {
    const seenModels: string[] = [];
    const fallbackClient: ModerationClientLike = {
      interactions: {
        create: vi.fn(async (params) => {
          const model = String(params.model);
          seenModels.push(model);
          if (model === 'gemini-3.5-flash-lite') {
            throw new Error('503 gemini-3.5-flash-lite is currently experiencing high demand');
          }
          return { output_text: JSON.stringify({ allowed: true, category: 'safe' }) };
        }),
      },
    };

    const recovered = await moderateChatMessage('What a yorker!', {
      client: fallbackClient,
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-helium',
      timeoutMs: 5000,
    });
    expect(recovered.allowed).toBe(true);
    expect(recovered.provider).toBe('gemini');
    expect(recovered.model).toBe('gemini-helium');
    expect(recovered.attempts).toBe(2);
    expect(recovered.fallbackUsed).toBe(true);
    expect(seenModels).toEqual(['gemini-3.5-flash-lite', 'gemini-helium']);

    // Slow primary exceeding its attempt slice falls back to secondary AI model within total budget
    const slowPrimaryModels: string[] = [];
    const slowPrimaryClient: ModerationClientLike = {
      interactions: {
        create: vi.fn(async (params) => {
          const model = String(params.model);
          slowPrimaryModels.push(model);
          if (model === 'gemini-3.5-flash-lite') {
            return new Promise<{ output_text?: string }>((resolve) =>
              setTimeout(
                () => resolve({ output_text: JSON.stringify({ allowed: true, category: 'safe' }) }),
                2500
              )
            );
          }
          return { output_text: JSON.stringify({ allowed: false, category: 'harassment' }) };
        }),
      },
    };

    const slowRecovered = await moderateChatMessage('You are an idiot', {
      client: slowPrimaryClient,
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-helium',
      timeoutMs: 3600,
    });
    expect(slowRecovered.allowed).toBe(false);
    expect(slowRecovered.provider).toBe('gemini');
    expect(slowRecovered.model).toBe('gemini-helium');
    expect(slowRecovered.fallbackUsed).toBe(true);
    expect(slowPrimaryModels).toEqual(['gemini-3.5-flash-lite', 'gemini-helium']);

    // Both Gemini models failing fails closed with 503 (never returns fallback_rules)
    const bothFailClient: ModerationClientLike = {
      interactions: {
        create: vi.fn(async () => {
          throw new Error('503 service overloaded');
        }),
      },
    };
    await expect(
      moderateChatMessage('Normal cricket cheer!', {
        client: bothFailClient,
        model: 'gemini-3.5-flash-lite',
        fallbackModel: 'gemini-helium',
        timeoutMs: 5000,
      })
    ).rejects.toMatchObject({ statusCode: 503, code: 'MODERATION_UNAVAILABLE' });
  });

  it('never persists, broadcasts, or duplicates a message when moderation times out and the user retries', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    const createSpy = vi
      .spyOn(chatRepository, 'create')
      .mockImplementation(async (input) => makeChatMsg({ id: 'retry-after-timeout-1', text: input.text }));

    let callCount = 0;
    setModerationClientOverride({
      interactions: {
        create: vi.fn(async () => {
          callCount += 1;
          if (callCount <= 2) {
            throw new Error('Request timed out');
          }
          return { output_text: JSON.stringify({ allowed: true, category: 'safe' }) };
        }),
      },
    });

    const token = makeToken('timeout-retry-fan');
    const clientMessageId = 'timeout-retry-key-99';

    // First send fails closed when moderation times out -> NOT persisted, NOT broadcast
    const first = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Come on India!', clientMessageId });
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('MODERATION_UNAVAILABLE');
    expect(createSpy).toHaveBeenCalledTimes(0);
    expect(publishedChats).toHaveLength(0);

    // Retry with same clientMessageId succeeds once moderation recovers -> exactly 1 DB insert & 1 WS broadcast
    const second = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Come on India!', clientMessageId });
    expect(second.status).toBe(201);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);

    // Replaying same clientMessageId again does NOT duplicate
    const third = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Come on India!', clientMessageId });
    expect(third.status).toBe(200);
    expect(third.body.deduplicated).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(publishedChats).toHaveLength(1);
  });
});
