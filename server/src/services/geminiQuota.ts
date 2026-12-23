import { env } from '../config/env.ts';

export type GeminiFeature = 'commentary' | 'ask' | 'moderation';

export type GeminiQuotaBlockReason =
  | 'cooldown_quota_exhausted'
  | 'cooldown_rate_limited'
  | 'daily_budget_exhausted'
  | 'ask_reserved_for_moderation'
  | 'commentary_daily_limit'
  | 'commentary_reserved_headroom'
  | 'commentary_per_match_limit'
  | 'commentary_min_interval';

export interface GeminiQuotaCheckResult {
  allowed: boolean;
  reason?: GeminiQuotaBlockReason;
  retryAfterMs?: number;
}

export interface GeminiQuotaSnapshot {
  dayKey: string;
  dailyBudget: number;
  totalUsed: number;
  remainingTotal: number;
  reservedForAsk: number;
  reservedForModeration: number;
  askReserveRemaining: number;
  moderationReserveRemaining: number;
  commentaryEffectiveDailyLimit: number;
  byFeature: Record<GeminiFeature, number>;
  cooldownActive: boolean;
  cooldownCategory?: 'quota_exhausted' | 'rate_limited';
  cooldownRemainingMs?: number;
  cooldownSource?: GeminiFeature;
}

interface SharedCooldownState {
  untilMs: number;
  category: 'quota_exhausted' | 'rate_limited';
  reason: string;
  sourceFeature: GeminiFeature;
}

const MIN_RATE_LIMIT_COOLDOWN_MS = 10_000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 60_000;
const MIN_QUOTA_COOLDOWN_MS = 60_000;
const MAX_QUOTA_COOLDOWN_MS = 60 * 60_000;

function getUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function isDailyQuotaExhaustedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status =
    'status' in err && typeof err.status === 'number'
      ? err.status
      : 'statusCode' in err && typeof err.statusCode === 'number'
      ? err.statusCode
      : undefined;
  const rawMessage =
    'message' in err && typeof err.message === 'string' ? err.message : '';
  const lower = rawMessage.toLowerCase();
  const is429 =
    status === 429 ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted');
  if (!is429) return false;

  const retryMs = parseGeminiRetryAfterMs(rawMessage);
  const longRetry = retryMs !== undefined && retryMs >= 10 * 60_000;
  return (
    longRetry ||
    lower.includes('per day') ||
    lower.includes('requests per day') ||
    lower.includes('daily limit') ||
    lower.includes('free tier') ||
    lower.includes('quota exceeded')
  );
}

export function parseGeminiRetryAfterMs(message: string): number | undefined {
  const match = message.match(
    /retry\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i
  );
  if (!match) return undefined;
  const hours = match[1] ? Number(match[1]) : 0;
  const mins = match[2] ? Number(match[2]) : 0;
  const secs = match[3] ? Number(match[3]) : 0;
  const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
  return totalMs > 0 ? totalMs : undefined;
}

class GeminiQuotaCoordinator {
  private dayKey = getUtcDayKey(Date.now());
  private counts: Record<GeminiFeature, number> = {
    commentary: 0,
    ask: 0,
    moderation: 0,
  };
  private matchCommentaryCounts = new Map<string, number>();
  private lastCommentaryCallMs: number | null = null;
  private cooldown: SharedCooldownState | null = null;

  private syncDay(nowMs: number): void {
    const key = getUtcDayKey(nowMs);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.counts = { commentary: 0, ask: 0, moderation: 0 };
      this.matchCommentaryCounts.clear();
      this.lastCommentaryCallMs = null;
    }
    if (this.cooldown && this.cooldown.untilMs <= nowMs) {
      this.cooldown = null;
    }
  }

  private getEffectiveCommentaryDailyLimit(): number {
    const headroom = Math.max(
      0,
      env.geminiDailyBudget - env.geminiReservedForAsk - env.geminiReservedForModeration
    );
    return Math.min(env.geminiCommentaryDailyLimit, headroom);
  }

  private getTotalUsed(): number {
    return this.counts.commentary + this.counts.ask + this.counts.moderation;
  }

  /**
   * Resets a match's per-match commentary budget when a match restarts or rolls over.
   */
  resetMatchCommentaryBudget(matchId: string): void {
    this.matchCommentaryCounts.delete(matchId);
  }

  /**
   * Checks whether a feature may issue a Gemini request right now without
   * starving higher-priority Ask the Match or Chat Moderation traffic.
   */
  canCall(
    feature: GeminiFeature,
    context: { matchId?: string; nowMs?: number } = {}
  ): GeminiQuotaCheckResult {
    const nowMs = context.nowMs ?? Date.now();
    this.syncDay(nowMs);

    if (this.cooldown) {
      return {
        allowed: false,
        reason:
          this.cooldown.category === 'quota_exhausted'
            ? 'cooldown_quota_exhausted'
            : 'cooldown_rate_limited',
        retryAfterMs: Math.max(0, this.cooldown.untilMs - nowMs),
      };
    }

    const totalUsed = this.getTotalUsed();
    if (totalUsed >= env.geminiDailyBudget) {
      return { allowed: false, reason: 'daily_budget_exhausted' };
    }

    if (feature === 'ask') {
      // Protect unused moderation reserve so Ask traffic cannot starve chat moderation
      const modRemainingReserve = Math.max(
        0,
        env.geminiReservedForModeration - this.counts.moderation
      );
      const availableToAsk = env.geminiDailyBudget - totalUsed - modRemainingReserve;
      if (availableToAsk <= 0) {
        return { allowed: false, reason: 'ask_reserved_for_moderation' };
      }
    }

    if (feature === 'commentary') {
      const effectiveCommentaryCap = this.getEffectiveCommentaryDailyLimit();
      if (this.counts.commentary >= effectiveCommentaryCap) {
        return {
          allowed: false,
          reason:
            effectiveCommentaryCap < env.geminiCommentaryDailyLimit
              ? 'commentary_reserved_headroom'
              : 'commentary_daily_limit',
        };
      }

      // Reserve unused quota for Ask + Moderation even if they haven't spent it yet today
      const askRemainingReserve = Math.max(0, env.geminiReservedForAsk - this.counts.ask);
      const modRemainingReserve = Math.max(
        0,
        env.geminiReservedForModeration - this.counts.moderation
      );
      const availableToCommentary =
        env.geminiDailyBudget - totalUsed - askRemainingReserve - modRemainingReserve;
      if (availableToCommentary <= 0) {
        return { allowed: false, reason: 'commentary_reserved_headroom' };
      }

      if (context.matchId) {
        const usedForMatch = this.matchCommentaryCounts.get(context.matchId) ?? 0;
        if (usedForMatch >= env.geminiCommentaryPerMatchLimit) {
          return { allowed: false, reason: 'commentary_per_match_limit' };
        }
      }

      if (
        this.lastCommentaryCallMs !== null &&
        env.geminiCommentaryMinIntervalMs > 0
      ) {
        const elapsed = nowMs - this.lastCommentaryCallMs;
        if (elapsed < env.geminiCommentaryMinIntervalMs) {
          return {
            allowed: false,
            reason: 'commentary_min_interval',
            retryAfterMs: env.geminiCommentaryMinIntervalMs - elapsed,
          };
        }
      }
    }

    return { allowed: true };
  }

  /**
   * Records a real outbound Gemini API attempt for shared budget accounting.
   */
  recordAttempt(
    feature: GeminiFeature,
    context: { matchId?: string; nowMs?: number } = {}
  ): void {
    const nowMs = context.nowMs ?? Date.now();
    this.syncDay(nowMs);
    this.counts[feature] += 1;
    if (feature === 'commentary') {
      this.lastCommentaryCallMs = nowMs;
      if (context.matchId) {
        const prev = this.matchCommentaryCounts.get(context.matchId) ?? 0;
        this.matchCommentaryCounts.set(context.matchId, prev + 1);
      }
    }
  }

  recordSuccess(nowMs = Date.now()): void {
    this.syncDay(nowMs);
    this.cooldown = null;
  }

  recordQuotaError(
    sourceFeature: GeminiFeature,
    category: 'quota_exhausted' | 'rate_limited',
    reason: string,
    retryAfterMs?: number,
    nowMs = Date.now()
  ): void {
    this.syncDay(nowMs);
    const duration =
      category === 'quota_exhausted'
        ? Math.min(
            MAX_QUOTA_COOLDOWN_MS,
            Math.max(MIN_QUOTA_COOLDOWN_MS, retryAfterMs ?? 15 * 60_000)
          )
        : Math.min(
            MAX_RATE_LIMIT_COOLDOWN_MS,
            Math.max(MIN_RATE_LIMIT_COOLDOWN_MS, retryAfterMs ?? 15_000)
          );

    // Never downgrade an active longer quota_exhausted cooldown to a short rate_limited cooldown
    if (
      this.cooldown &&
      this.cooldown.untilMs > nowMs + duration
    ) {
      return;
    }

    this.cooldown = {
      untilMs: nowMs + duration,
      category,
      reason: reason.slice(0, 220),
      sourceFeature,
    };
  }

  getSnapshot(nowMs = Date.now()): GeminiQuotaSnapshot {
    this.syncDay(nowMs);
    const totalUsed = this.getTotalUsed();
    return {
      dayKey: this.dayKey,
      dailyBudget: env.geminiDailyBudget,
      totalUsed,
      remainingTotal: Math.max(0, env.geminiDailyBudget - totalUsed),
      reservedForAsk: env.geminiReservedForAsk,
      reservedForModeration: env.geminiReservedForModeration,
      askReserveRemaining: Math.max(0, env.geminiReservedForAsk - this.counts.ask),
      moderationReserveRemaining: Math.max(
        0,
        env.geminiReservedForModeration - this.counts.moderation
      ),
      commentaryEffectiveDailyLimit: this.getEffectiveCommentaryDailyLimit(),
      byFeature: { ...this.counts },
      cooldownActive: Boolean(this.cooldown),
      ...(this.cooldown
        ? {
            cooldownCategory: this.cooldown.category,
            cooldownRemainingMs: Math.max(0, this.cooldown.untilMs - nowMs),
            cooldownSource: this.cooldown.sourceFeature,
          }
        : {}),
    };
  }

  getMatchCommentaryCount(matchId: string, nowMs = Date.now()): number {
    this.syncDay(nowMs);
    return this.matchCommentaryCounts.get(matchId) ?? 0;
  }

  getCooldownReason(): string | null {
    this.syncDay(Date.now());
    return this.cooldown ? this.cooldown.reason : null;
  }

  resetForTest(): void {
    this.dayKey = getUtcDayKey(Date.now());
    this.counts = { commentary: 0, ask: 0, moderation: 0 };
    this.matchCommentaryCounts.clear();
    this.lastCommentaryCallMs = null;
    this.cooldown = null;
  }
}

export const geminiQuota = new GeminiQuotaCoordinator();

export function resetGeminiQuotaForTest(): void {
  geminiQuota.resetForTest();
}
