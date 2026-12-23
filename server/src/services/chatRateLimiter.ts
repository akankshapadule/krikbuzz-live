import type { PoolClient } from 'pg';
import { withTransaction } from '../config/database.ts';
import { isPgUndefinedTable } from '../utils/errors.ts';

export const CHAT_RATE_LIMIT_MAX = 5;
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;
const FALLBACK_PRUNE_INTERVAL_MS = 30_000;
const FALLBACK_MAX_TRACKED_USERS = 10_000;
const DB_PRUNE_RETENTION_SECONDS = 60;

export interface ChatRateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  windowSeconds: number;
  retryAfterMs: number;
}

export interface ChatRateLimitStore {
  consume(userId: string, nowMs?: number): Promise<ChatRateLimitResult>;
}

/**
 * Memory-bounded rolling-window store used ONLY when:
 * - PostgreSQL table `chat_rate_limits` has not been migrated yet (42P01), or
 * - Inside isolated unit tests without a live database.
 */
export class InMemoryRollingWindowStore implements ChatRateLimitStore {
  private readonly hits = new Map<string, number[]>();
  private lastPrunedAt = 0;

  private prune(nowMs: number): void {
    if (nowMs - this.lastPrunedAt < FALLBACK_PRUNE_INTERVAL_MS && this.hits.size < FALLBACK_MAX_TRACKED_USERS) {
      return;
    }
    this.lastPrunedAt = nowMs;
    const cutoff = nowMs - CHAT_RATE_LIMIT_WINDOW_MS;
    for (const [key, timestamps] of this.hits.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, fresh);
      }
    }
    // Hard cap to prevent unbounded memory growth under pathological unique user IDs
    while (this.hits.size > FALLBACK_MAX_TRACKED_USERS) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey === undefined) break;
      this.hits.delete(oldestKey);
    }
  }

  async consume(userId: string, nowMs = Date.now()): Promise<ChatRateLimitResult> {
    this.prune(nowMs);
    const cutoff = nowMs - CHAT_RATE_LIMIT_WINDOW_MS;
    const existing = (this.hits.get(userId) ?? []).filter((ts) => ts > cutoff);

    if (existing.length >= CHAT_RATE_LIMIT_MAX) {
      const oldestInWindow = existing[0];
      const retryAfterMs = Math.max(100, oldestInWindow + CHAT_RATE_LIMIT_WINDOW_MS - nowMs);
      this.hits.set(userId, existing);
      return {
        allowed: false,
        limit: CHAT_RATE_LIMIT_MAX,
        remaining: 0,
        windowSeconds: CHAT_RATE_LIMIT_WINDOW_MS / 1000,
        retryAfterMs,
      };
    }

    existing.push(nowMs);
    this.hits.set(userId, existing);
    return {
      allowed: true,
      limit: CHAT_RATE_LIMIT_MAX,
      remaining: Math.max(0, CHAT_RATE_LIMIT_MAX - existing.length),
      windowSeconds: CHAT_RATE_LIMIT_WINDOW_MS / 1000,
      retryAfterMs: 0,
    };
  }

  clear(): void {
    this.hits.clear();
  }
}

const fallbackStore = new InMemoryRollingWindowStore();
let missingTableWarned = false;

/**
 * Performs an atomic per-user rolling-window check in PostgreSQL using a transaction-scoped
 * advisory lock so concurrent requests across tabs and backend instances cannot bypass the limit.
 */
export async function consumeChatRateLimitWithClient(
  client: PoolClient,
  userId: string
): Promise<ChatRateLimitResult> {
  // Serialize concurrent requests for the same verified userId across all Node instances
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `chat_rl:${userId}`,
  ]);

  // Prune expired entries opportunistically so the table stays tiny without a cron job
  await client.query(
    `DELETE FROM chat_rate_limits WHERE created_at < NOW() - ($1::int * INTERVAL '1 second')`,
    [DB_PRUNE_RETENTION_SECONDS]
  );

  const countRes = await client.query<{ cnt: string; oldest_ms: string | null }>(
    `SELECT
       COUNT(*)::text AS cnt,
       (EXTRACT(EPOCH FROM MIN(created_at)) * 1000)::text AS oldest_ms
     FROM chat_rate_limits
     WHERE user_id = $1
       AND created_at > NOW() - ($2::int * INTERVAL '1 millisecond')`,
    [userId, CHAT_RATE_LIMIT_WINDOW_MS]
  );

  const currentCount = Number(countRes.rows[0]?.cnt ?? 0);
  if (currentCount >= CHAT_RATE_LIMIT_MAX) {
    const oldestMs = countRes.rows[0]?.oldest_ms ? Number(countRes.rows[0].oldest_ms) : Date.now();
    const retryAfterMs = Math.max(100, oldestMs + CHAT_RATE_LIMIT_WINDOW_MS - Date.now());
    return {
      allowed: false,
      limit: CHAT_RATE_LIMIT_MAX,
      remaining: 0,
      windowSeconds: CHAT_RATE_LIMIT_WINDOW_MS / 1000,
      retryAfterMs,
    };
  }

  await client.query(`INSERT INTO chat_rate_limits (user_id) VALUES ($1)`, [userId]);

  return {
    allowed: true,
    limit: CHAT_RATE_LIMIT_MAX,
    remaining: Math.max(0, CHAT_RATE_LIMIT_MAX - (currentCount + 1)),
    windowSeconds: CHAT_RATE_LIMIT_WINDOW_MS / 1000,
    retryAfterMs: 0,
  };
}

let customStoreOverride: ChatRateLimitStore | null = null;

export function setChatRateLimitStoreOverride(store: ChatRateLimitStore | null): void {
  customStoreOverride = store;
}

export async function consumeChatRateLimit(userId: string): Promise<ChatRateLimitResult> {
  if (customStoreOverride) {
    return customStoreOverride.consume(userId);
  }

  try {
    return await withTransaction((client) => consumeChatRateLimitWithClient(client, userId));
  } catch (err) {
    if (isPgUndefinedTable(err)) {
      if (!missingTableWarned) {
        missingTableWarned = true;
        console.warn(
          '[chat-rate-limit] Table chat_rate_limits not found (apply migration 002_chat_phase9.sql for cross-instance PostgreSQL rate limiting). Falling back to bounded in-memory rolling window.'
        );
      }
      return fallbackStore.consume(userId);
    }
    throw err;
  }
}

export const chatRateLimiter = {
  consume: consumeChatRateLimit,
};
