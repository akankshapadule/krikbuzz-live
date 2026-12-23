import { publishCommittedChatMessage } from '../realtime/broadcaster.ts';
import { chatRepository, type ChatHistoryQuery } from '../repositories/chatRepository.ts';
import type {
  ChatHistoryResponse,
  SendChatResponse,
} from '../../../src/types/contract.ts';
import {
  BadRequestError,
  ContentModerationError,
  TooManyRequestsError,
} from '../utils/errors.ts';
import { chatRateLimiter } from './chatRateLimiter.ts';
import { matchService } from './matchService.ts';
import { getModerationInfo, moderateChatMessage } from './moderationService.ts';

export const MAX_CHAT_MESSAGE_LENGTH = 500;
const IDEMPOTENCY_TTL_MS = 5 * 60_000;
const IDEMPOTENCY_MAX_ENTRIES = 5_000;
const MATCH_CACHE_TTL_MS = 60_000;
const MATCH_CACHE_MAX_ENTRIES = 500;

export interface ChatTimingData {
  validateMatchMs?: number;
  rateLimitMs?: number;
  moderationMs?: number;
  moderationMode?: 'gemini' | 'fallback_rules';
  moderationModel?: string;
  moderationAttempts?: number;
  moderationFallbackUsed?: boolean;
  moderationFallbackReason?: string;
  moderationErrorCategory?: string;
  moderationAllowed?: boolean;
  dbInsertMs?: number;
  wsBroadcastMs?: number;
  deduplicated: boolean;
}

interface CachedIdempotencyEntry {
  response: SendChatResponse;
  expiresAt: number;
}

const idempotencyCommitted = new Map<string, CachedIdempotencyEntry>();
const idempotencyInFlight = new Map<string, Promise<SendChatResponse>>();
const matchExistsCache = new Map<string, number>();

function pruneIdempotencyCache(now = Date.now()): void {
  for (const [key, entry] of idempotencyCommitted.entries()) {
    if (entry.expiresAt <= now) {
      idempotencyCommitted.delete(key);
    }
  }
  while (idempotencyCommitted.size > IDEMPOTENCY_MAX_ENTRIES) {
    const oldestKey = idempotencyCommitted.keys().next().value;
    if (oldestKey === undefined) break;
    idempotencyCommitted.delete(oldestKey);
  }
}

function storeIdempotencyResult(key: string, response: SendChatResponse): void {
  const now = Date.now();
  if (idempotencyCommitted.size >= IDEMPOTENCY_MAX_ENTRIES) {
    pruneIdempotencyCache(now);
  }
  idempotencyCommitted.set(key, {
    response,
    expiresAt: now + IDEMPOTENCY_TTL_MS,
  });
}

function getIdempotencyResult(key: string): SendChatResponse | null {
  const entry = idempotencyCommitted.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    idempotencyCommitted.delete(key);
    return null;
  }
  return entry.response;
}

async function ensureMatchExistsCached(matchId: string): Promise<void> {
  const now = Date.now();
  const expiresAt = matchExistsCache.get(matchId);
  if (expiresAt && expiresAt > now) {
    return;
  }
  if (expiresAt) {
    matchExistsCache.delete(matchId);
  }

  await matchService.requireMatch(matchId);

  if (matchExistsCache.size >= MATCH_CACHE_MAX_ENTRIES) {
    const oldestKey = matchExistsCache.keys().next().value;
    if (oldestKey !== undefined) {
      matchExistsCache.delete(oldestKey);
    }
  }
  matchExistsCache.set(matchId, now + MATCH_CACHE_TTL_MS);
}

/**
 * Clears in-memory idempotency and match-existence TTL caches (used in isolated tests).
 */
export function clearChatServiceCachesForTest(): void {
  idempotencyCommitted.clear();
  idempotencyInFlight.clear();
  matchExistsCache.clear();
}

export const chatService = {
  /**
   * Required Phase 9 request ordering:
   * 1. Request authenticated (middleware)
   * 2. Match existence & message structure validated (positive match TTL cache avoids repeat query)
   * 3. Server-side idempotency coalescing/deduplication for retried clientMessageId
   * 4. Server-side rolling 10s rate limit enforced (max 5 per verified userId) -> 429
   * 5. AI / fallback moderation executed strictly BEFORE persistence -> 422 (or 503 fail-closed)
   * 6. Approved message persisted atomically via single CTE INSERT ... RETURNING ... JOIN users
   * 7. Accepted message broadcast strictly post-commit over WebSocket
   * 8. Persisted message returned to caller
   */
  async postMessage(input: {
    userId: string;
    matchId: string;
    text: string;
    clientMessageId?: string;
    timings?: ChatTimingData;
  }): Promise<SendChatResponse> {
    const timings = input.timings;
    if (timings) {
      timings.deduplicated = false;
    }

    const sanitizedText = input.text.trim();
    if (!sanitizedText) {
      throw new BadRequestError('Message cannot be empty.');
    }
    if (sanitizedText.length > MAX_CHAT_MESSAGE_LENGTH) {
      throw new BadRequestError(`Keep messages under ${MAX_CHAT_MESSAGE_LENGTH} characters.`);
    }

    const idempotencyKey = input.clientMessageId
      ? `${input.userId}:${input.matchId}:${input.clientMessageId}`
      : null;

    if (idempotencyKey) {
      const cached = getIdempotencyResult(idempotencyKey);
      if (cached) {
        if (timings) timings.deduplicated = true;
        return { ...cached, deduplicated: true };
      }

      const inFlight = idempotencyInFlight.get(idempotencyKey);
      if (inFlight) {
        const result = await inFlight;
        if (timings) timings.deduplicated = true;
        return { ...result, deduplicated: true };
      }
    }

    const execute = async (): Promise<SendChatResponse> => {
      const matchStart = performance.now();
      await ensureMatchExistsCached(input.matchId);
      if (timings) timings.validateMatchMs = Math.round(performance.now() - matchStart);

      const rlStart = performance.now();
      const rateLimit = await chatRateLimiter.consume(input.userId);
      if (timings) timings.rateLimitMs = Math.round(performance.now() - rlStart);
      if (!rateLimit.allowed) {
        throw new TooManyRequestsError(
          `You are sending messages too quickly. Please wait ${Math.max(
            1,
            Math.ceil(rateLimit.retryAfterMs / 1000)
          )}s before sending again.`,
          rateLimit.retryAfterMs / 1000
        );
      }

      const modStart = performance.now();
      const moderation = await moderateChatMessage(sanitizedText);
      if (timings) {
        timings.moderationMs = moderation.durationMs ?? Math.round(performance.now() - modStart);
        timings.moderationMode = moderation.provider;
        if (moderation.model) timings.moderationModel = moderation.model;
        if (moderation.attempts !== undefined) timings.moderationAttempts = moderation.attempts;
        if (moderation.fallbackUsed !== undefined) {
          timings.moderationFallbackUsed = moderation.fallbackUsed;
        }
        if (moderation.fallbackReason) {
          timings.moderationFallbackReason = moderation.fallbackReason;
        }
        if (moderation.errorCategory) {
          timings.moderationErrorCategory = moderation.errorCategory;
        }
        timings.moderationAllowed = moderation.allowed;
      }
      if (!moderation.allowed) {
        throw new ContentModerationError('Message rejected by moderation');
      }

      // Single atomic PostgreSQL statement (WITH inserted AS (INSERT ... RETURNING ...) SELECT ... JOIN users).
      // Saves 2 extra network round-trips (BEGIN + COMMIT) while remaining fully atomic.
      const dbStart = performance.now();
      const message = await chatRepository.create({
        userId: input.userId,
        matchId: input.matchId,
        text: sanitizedText,
        moderationStatus: 'approved',
      });
      if (timings) timings.dbInsertMs = Math.round(performance.now() - dbStart);

      // Broadcast strictly AFTER PostgreSQL statement commits
      const wsStart = performance.now();
      publishCommittedChatMessage(message);
      if (timings) timings.wsBroadcastMs = Math.round(performance.now() - wsStart);

      const response: SendChatResponse = {
        message,
        rateLimit: {
          limit: rateLimit.limit,
          remaining: rateLimit.remaining,
          windowSeconds: rateLimit.windowSeconds,
        },
        moderation: {
          mode: moderation.provider,
          aiEnabled: moderation.provider === 'gemini',
        },
      };

      if (idempotencyKey) {
        storeIdempotencyResult(idempotencyKey, response);
      }

      return response;
    };

    if (!idempotencyKey) {
      return execute();
    }

    const promise = execute();
    idempotencyInFlight.set(idempotencyKey, promise);
    try {
      return await promise;
    } finally {
      idempotencyInFlight.delete(idempotencyKey);
    }
  },

  async listMessages(
    matchId: string,
    options: ChatHistoryQuery = {}
  ): Promise<ChatHistoryResponse> {
    await ensureMatchExistsCached(matchId);
    const { messages, pagination } = await chatRepository.listHistory(matchId, options);
    return {
      messages,
      pagination,
      moderation: getModerationInfo(),
    };
  },
};
