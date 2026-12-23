import type {
  BallEvent,
  CommentaryHistoryResponse,
  LiveCommentaryRecord,
  LiveCommentarySource,
  MatchSummary,
  ScoreboardSnapshot,
} from '../../../src/types/contract.ts';
import { env } from '../config/env.ts';
import { publishCommentary } from '../realtime/broadcaster.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import { commentaryRepository } from '../repositories/commentaryRepository.ts';
import { getGeminiClient, isGeminiConfigured } from './geminiClient.ts';
import {
  geminiQuota,
  isDailyQuotaExhaustedError,
  parseGeminiRetryAfterMs,
  resetGeminiQuotaForTest,
} from './geminiQuota.ts';

export interface CommentaryClientLike {
  interactions: {
    create(
      params: Record<string, unknown>,
      options?: Record<string, unknown>
    ): Promise<{ output_text?: string }>;
  };
}

export interface CommentaryGenerationContext {
  matchId: string;
  matchTitle: string;
  format: MatchSummary['format'];
  innings: 1 | 2;
  overBall: string;
  seq: number;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsOffBat: number;
  extraRuns: number;
  totalRuns: number;
  extraType: BallEvent['extraType'];
  isLegal: boolean;
  isBoundaryFour: boolean;
  isBoundarySix: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  fielder: string | null;
  scoreAfter: string;
  oversAfter: string;
  runRate: number;
  targetScore: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  resultText: string | null;
}

export interface GenerateCommentaryResult {
  record: LiveCommentaryRecord | null;
  inserted: boolean;
  skippedDuplicate: boolean;
  skippedStale?: boolean;
  source?: LiveCommentarySource;
}

const COMMENTARY_SYSTEM_INSTRUCTION = `You are a concise, lively live cricket broadcast commentator for Krikbuzz Live.
Write ONE short broadcast commentary line (1 to 2 sentences, max 220 characters) describing the single persisted cricket delivery given in VERIFIED_BALL_JSON.

STRICT GROUNDING RULES:
1. Base your line EXCLUSIVELY on the fields inside VERIFIED_BALL_JSON.
2. Do NOT invent player names, shot names that contradict the event, wagon-wheel angles not given, crowd quotes, pitch conditions, milestones, partnerships, historical records, or statistics.
3. Match the exact outcome:
   - If isWicket is true, clearly describe the wicket using the provided bowler, dismissedBatter/striker, wicketType, and fielder (if provided).
   - If isBoundarySix is true, celebrate the six.
   - If isBoundaryFour is true, describe the four/boundary.
   - If extraType is "wide", "noball", "bye", or "legbye", clearly mention that extra type and runs.
   - If totalRuns is 0 and not a wicket, describe it as a dot ball.
   - Otherwise describe the exact runs scored (1, 2, 3, etc.).
4. Only mention numbers that appear in VERIFIED_BALL_JSON. Do not mention "ball seq" or internal IDs.
5. Return ONLY valid JSON matching the schema: {"commentary": "..."}.`;

const COMMENTARY_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    commentary: { type: 'string' },
  },
  required: ['commentary'],
};

const MIN_COMMENTARY_LENGTH = 10;
const MAX_COMMENTARY_LENGTH = 300;
const GEMINI_COMMENTARY_MAX_ATTEMPTS = 2;
const TRANSIENT_RETRY_DELAY_MS = 250;

export type CommentaryFailureCategory =
  | 'not_configured'
  | 'cooldown_active'
  | 'budget_exhausted'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'auth_error'
  | 'model_not_found'
  | 'invalid_request'
  | 'timeout'
  | 'provider_unavailable'
  | 'network_error'
  | 'empty_output'
  | 'invalid_json'
  | 'invalid_schema'
  | 'grounding_rejected'
  | 'unknown_error';

export type CommentarySelectionReason =
  | 'mode_all'
  | 'mode_off'
  | 'wicket'
  | 'boundary_six'
  | 'boundary_four'
  | 'end_of_over'
  | 'milestone_team_50'
  | 'milestone_innings_break'
  | 'milestone_match_result'
  | 'milestone_first_ball'
  | 'milestone_death_chase'
  | 'routine_delivery'
  | 'sample_skipped';

let customClientForTest: CommentaryClientLike | null = null;
const inFlightKeys = new Set<string>();

export function setCommentaryClientOverride(client: CommentaryClientLike | null): void {
  customClientForTest = client;
}

export function clearCommentaryInFlightForTest(): void {
  inFlightKeys.clear();
  resetGeminiQuotaForTest();
}

export function shouldGenerateCommentaryForMatch(matchId: string): boolean {
  const configured = env.geminiCommentaryMatchId.trim();
  return Boolean(matchId && configured && matchId === configured);
}

/**
 * Deterministic selection function deciding whether a delivery warrants a Gemini API call
 * or should immediately use grounded deterministic commentary (source: "fallback").
 */
export function selectCommentaryStrategy(
  ball: BallEvent,
  match: MatchSummary,
  scoreboard: ScoreboardSnapshot,
  options: {
    mode?: 'highlights' | 'all' | 'off';
    includeBoundaries?: boolean;
    sampleRate?: number;
    sampleValue?: number;
  } = {}
): { useAi: boolean; reason: CommentarySelectionReason } {
  const mode = options.mode ?? env.geminiCommentaryMode;
  if (mode === 'off') {
    return { useAi: false, reason: 'mode_off' };
  }

  const sampleRate = Math.min(1, Math.max(0, options.sampleRate ?? env.geminiCommentarySampleRate));
  const passesSample = (): boolean => {
    if (sampleRate >= 1) return true;
    if (sampleRate <= 0) return false;
    // Deterministic hash on matchId + seq so retries/replays make identical sampling decisions
    const roll =
      options.sampleValue ??
      (((Math.abs(ball.seq * 2654435761) >>> 0) % 10000) / 10000);
    return roll < sampleRate;
  };

  if (mode === 'all') {
    return passesSample()
      ? { useAi: true, reason: 'mode_all' }
      : { useAi: false, reason: 'sample_skipped' };
  }

  const includeBoundaries =
    options.includeBoundaries ?? env.geminiCommentaryIncludeBoundaries;
  const isSix = ball.isBoundarySix || ball.runsOffBat === 6;
  const isFour = ball.isBoundaryFour || ball.runsOffBat === 4;

  let trigger: CommentarySelectionReason | null = null;

  if (scoreboard.status === 'completed' || Boolean(scoreboard.resultText)) {
    trigger = 'milestone_match_result';
  } else if (scoreboard.status === 'innings_break' || match.status === 'innings_break') {
    trigger = 'milestone_innings_break';
  } else if (ball.isWicket) {
    trigger = 'wicket';
  } else if (
    scoreboard.totalRuns >= 50 &&
    Math.floor(Math.max(0, scoreboard.totalRuns - ball.totalRuns) / 50) <
      Math.floor(scoreboard.totalRuns / 50)
  ) {
    trigger = 'milestone_team_50';
  } else if (
    ball.innings === 2 &&
    scoreboard.ballsRemaining !== null &&
    scoreboard.ballsRemaining <= 6 &&
    scoreboard.runsNeeded !== null &&
    scoreboard.runsNeeded <= 20
  ) {
    trigger = 'milestone_death_chase';
  } else if (includeBoundaries && isSix) {
    trigger = 'boundary_six';
  } else if (includeBoundaries && isFour) {
    trigger = 'boundary_four';
  } else if (ball.isLegal && scoreboard.legalBalls === 1) {
    trigger = 'milestone_first_ball';
  } else if (ball.isLegal && ball.ballInOver === 6) {
    trigger = 'end_of_over';
  }

  if (!trigger) {
    return { useAi: false, reason: 'routine_delivery' };
  }

  return passesSample()
    ? { useAi: true, reason: trigger }
    : { useAi: false, reason: 'sample_skipped' };
}

export function getSafeCommentaryConfigInfo() {
  const quota = geminiQuota.getSnapshot();
  return {
    configured: isGeminiConfigured(env.geminiApiKey),
    model: env.geminiCommentaryModel,
    timeoutMs: env.geminiCommentaryTimeoutMs,
    matchId: env.geminiCommentaryMatchId,
    mode: env.geminiCommentaryMode,
    includeBoundaries: env.geminiCommentaryIncludeBoundaries,
    sampleRate: env.geminiCommentarySampleRate,
    dailyLimit: env.geminiCommentaryDailyLimit,
    perMatchLimit: env.geminiCommentaryPerMatchLimit,
    minIntervalMs: env.geminiCommentaryMinIntervalMs,
    maxAttempts: GEMINI_COMMENTARY_MAX_ATTEMPTS,
    sdkRetriesDisabled: true,
    cooldownActive: quota.cooldownActive,
    ...(quota.cooldownActive
      ? {
          cooldownCategory: quota.cooldownCategory,
          cooldownRemainingMs: quota.cooldownRemainingMs,
        }
      : {}),
    quota,
  };
}

function sanitizeLogReason(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

class CommentaryParseError extends Error {
  readonly failureCategory: 'empty_output' | 'invalid_json' | 'invalid_schema';

  constructor(
    failureCategory: 'empty_output' | 'invalid_json' | 'invalid_schema',
    message: string
  ) {
    super(message);
    this.name = 'CommentaryParseError';
    this.failureCategory = failureCategory;
  }
}

class CommentaryTimeoutError extends Error {
  constructor(timeoutMs: number, model: string) {
    super(`Gemini commentary timed out after ${timeoutMs}ms (model=${model})`);
    this.name = 'CommentaryTimeoutError';
  }
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  if ('status' in err && typeof err.status === 'number' && Number.isFinite(err.status)) {
    return err.status;
  }
  if ('statusCode' in err && typeof err.statusCode === 'number' && Number.isFinite(err.statusCode)) {
    return err.statusCode;
  }
  return undefined;
}

export function classifyCommentaryError(err: unknown): {
  failureCategory: CommentaryFailureCategory;
  httpStatus?: number;
  errorCode?: string;
  errorName?: string;
  retryAfterMs?: number;
  reason: string;
} {
  if (err instanceof CommentaryTimeoutError) {
    return {
      failureCategory: 'timeout',
      errorName: err.name,
      reason: sanitizeLogReason(err.message),
    };
  }
  if (err instanceof CommentaryParseError) {
    return {
      failureCategory: err.failureCategory,
      errorName: err.name,
      reason: sanitizeLogReason(err.message),
    };
  }
  if (!err || typeof err !== 'object') {
    return {
      failureCategory: 'unknown_error',
      reason: sanitizeLogReason(String(err ?? 'Unknown error')),
    };
  }

  const code =
    'code' in err && typeof err.code === 'string' && err.code.trim()
      ? err.code.trim()
      : undefined;
  const httpStatus = extractHttpStatus(err);
  const errorName = 'name' in err && typeof err.name === 'string' && err.name.trim() ? err.name.trim() : undefined;
  const rawMessage =
    'message' in err && typeof err.message === 'string' ? err.message : errorName || 'Unknown error';
  const lower = rawMessage.toLowerCase();
  const retryAfterMs = parseGeminiRetryAfterMs(rawMessage);

  let failureCategory: CommentaryFailureCategory = 'unknown_error';
  if (
    httpStatus === 429 ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted')
  ) {
    failureCategory = isDailyQuotaExhaustedError(err) ? 'quota_exhausted' : 'rate_limited';
  } else if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('invalid api key')
  ) {
    failureCategory = 'auth_error';
  } else if (httpStatus === 404 || lower.includes('not_found')) {
    failureCategory = 'model_not_found';
  } else if (httpStatus === 400 || lower.includes('invalid_argument')) {
    failureCategory = 'invalid_request';
  } else if (
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    lower.includes('overloaded') ||
    lower.includes('high demand') ||
    lower.includes('temporarily unavailable')
  ) {
    failureCategory = 'provider_unavailable';
  } else if (
    errorName === 'AbortError' ||
    errorName === 'TimeoutError' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    failureCategory = 'timeout';
  } else if (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ECONNABORTED' ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    failureCategory = 'network_error';
  }

  return {
    failureCategory,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(code ? { errorCode: code } : {}),
    ...(errorName ? { errorName } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    reason: sanitizeLogReason(rawMessage),
  };
}

function logCommentaryEvent(
  level: 'log' | 'warn' | 'error',
  payload: {
    matchId: string;
    ballSeq: number;
    status: string;
    durationMs?: number;
    latencyMs?: number;
    timeoutMs?: number;
    source?: LiveCommentarySource;
    model?: string;
    attempt?: number;
    maxAttempts?: number;
    failureCategory?: CommentaryFailureCategory;
    errorCode?: string;
    errorName?: string;
    httpStatus?: number;
    statusCode?: number;
    retryAfterMs?: number;
    cooldownRemainingMs?: number;
    reason?: string;
  }
): void {
  const line = `[commentary] ${JSON.stringify(payload)}`;
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

function isTransientGeminiError(err: unknown): boolean {
  const { failureCategory } = classifyCommentaryError(err);
  return (
    failureCategory === 'rate_limited' ||
    failureCategory === 'provider_unavailable' ||
    failureCategory === 'network_error'
  );
}

function setGeminiCooldownFromError(
  classified: ReturnType<typeof classifyCommentaryError>,
  now = Date.now()
): void {
  if (classified.failureCategory === 'quota_exhausted') {
    geminiQuota.recordQuotaError(
      'commentary',
      'quota_exhausted',
      classified.reason,
      classified.retryAfterMs,
      now
    );
  } else if (classified.failureCategory === 'rate_limited') {
    geminiQuota.recordQuotaError(
      'commentary',
      'rate_limited',
      classified.reason,
      classified.retryAfterMs,
      now
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

export function formatCommentaryContextLabel(
  ball: BallEvent,
  scoreboard: ScoreboardSnapshot
): string {
  return `Over ${ball.over}.${ball.ballInOver} · ${ball.battingTeam} ${scoreboard.totalRuns}/${scoreboard.wickets}`;
}

export function buildCommentaryContext(
  ball: BallEvent,
  match: MatchSummary,
  scoreboard: ScoreboardSnapshot
): CommentaryGenerationContext {
  return {
    matchId: match.id,
    matchTitle: match.title,
    format: match.format,
    innings: ball.innings,
    overBall: `${ball.over}.${ball.ballInOver}`,
    seq: ball.seq,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    extraType: ball.extraType ?? null,
    isLegal: ball.isLegal,
    isBoundaryFour: ball.isBoundaryFour || ball.runsOffBat === 4,
    isBoundarySix: ball.isBoundarySix || ball.runsOffBat === 6,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType ?? null,
    dismissedBatter: ball.dismissedBatter ?? null,
    fielder: ball.fielder ?? null,
    scoreAfter: `${scoreboard.totalRuns}/${scoreboard.wickets}`,
    oversAfter: scoreboard.overs,
    runRate: Number(scoreboard.runRate.toFixed(2)),
    targetScore: scoreboard.targetScore,
    runsNeeded: scoreboard.runsNeeded,
    ballsRemaining: scoreboard.ballsRemaining,
    resultText: scoreboard.resultText,
  };
}

function pluralRuns(n: number): string {
  return n === 1 ? '1 run' : `${n} runs`;
}

/**
 * Deterministic, strictly grounded broadcast commentary used whenever Gemini
 * is unconfigured, times out, fails, or produces an unsupported claim.
 */
export function buildDeterministicCommentary(
  ball: BallEvent,
  _match: MatchSummary,
  scoreboard: ScoreboardSnapshot
): string {
  const overLabel = `${ball.over}.${ball.ballInOver}`;
  const scoreSuffix = `${ball.battingTeam} ${scoreboard.totalRuns}/${scoreboard.wickets}`;
  const bowler = ball.bowler;
  const striker = ball.striker;
  const extraType = ball.extraType ?? null;
  const isSix = ball.isBoundarySix || ball.runsOffBat === 6;
  const isFour = ball.isBoundaryFour || ball.runsOffBat === 4;

  if (ball.isWicket) {
    const outBatter = ball.dismissedBatter || striker;
    const method = (ball.wicketType || 'out').toLowerCase();
    if (method === 'caught') {
      const fielderPart = ball.fielder ? ` by ${ball.fielder}` : '';
      return `${overLabel}: WICKET! ${outBatter} caught${fielderPart} off ${bowler}. ${scoreSuffix}.`;
    }
    if (method === 'bowled') {
      return `${overLabel}: WICKET! ${bowler} bowls ${outBatter}. ${scoreSuffix}.`;
    }
    if (method === 'lbw') {
      return `${overLabel}: WICKET! ${outBatter} is out lbw to ${bowler}. ${scoreSuffix}.`;
    }
    if (method === 'run out' || method === 'runout') {
      const fielderPart = ball.fielder ? ` (${ball.fielder})` : '';
      return `${overLabel}: WICKET! ${outBatter} is run out${fielderPart}. ${scoreSuffix}.`;
    }
    if (method === 'stumped') {
      const fielderPart = ball.fielder ? ` by ${ball.fielder}` : '';
      return `${overLabel}: WICKET! ${outBatter} stumped${fielderPart} off ${bowler}. ${scoreSuffix}.`;
    }
    return `${overLabel}: WICKET! ${outBatter} dismissed (${method}) off ${bowler}. ${scoreSuffix}.`;
  }

  if (extraType === 'wide') {
    const extraDetail =
      ball.totalRuns > 1 ? `wide (${pluralRuns(ball.totalRuns)} added)` : 'wide (1 run added)';
    return `${overLabel}: ${bowler} to ${striker}, ${extraDetail}. ${scoreSuffix}.`;
  }

  if (extraType === 'noball') {
    if (isSix) {
      return `${overLabel}: No-ball from ${bowler}! ${striker} hits a six off it, ${pluralRuns(ball.totalRuns)} total. ${scoreSuffix}.`;
    }
    if (isFour) {
      return `${overLabel}: No-ball from ${bowler}! ${striker} hits a four off it, ${pluralRuns(ball.totalRuns)} total. ${scoreSuffix}.`;
    }
    if (ball.runsOffBat > 0) {
      return `${overLabel}: No-ball from ${bowler}, ${striker} takes ${pluralRuns(ball.runsOffBat)} (${pluralRuns(ball.totalRuns)} total). ${scoreSuffix}.`;
    }
    return `${overLabel}: No-ball from ${bowler} to ${striker}, ${pluralRuns(ball.totalRuns)} added. ${scoreSuffix}.`;
  }

  if (extraType === 'bye') {
    return `${overLabel}: ${bowler} to ${striker}, ${ball.totalRuns === 1 ? '1 bye' : `${ball.totalRuns} byes`}. ${scoreSuffix}.`;
  }

  if (extraType === 'legbye') {
    return `${overLabel}: ${bowler} to ${striker}, ${ball.totalRuns === 1 ? '1 leg-bye' : `${ball.totalRuns} leg-byes`}. ${scoreSuffix}.`;
  }

  if (isSix) {
    return `${overLabel}: SIX! ${striker} clears the rope off ${bowler} for 6 runs. ${scoreSuffix}.`;
  }

  if (isFour) {
    return `${overLabel}: FOUR! ${striker} finds the boundary off ${bowler} for 4 runs. ${scoreSuffix}.`;
  }

  if (ball.totalRuns === 0) {
    return `${overLabel}: Dot ball from ${bowler} to ${striker}, no run scored. ${scoreSuffix}.`;
  }

  return `${overLabel}: ${striker} takes ${pluralRuns(ball.totalRuns)} off ${bowler}. ${scoreSuffix}.`;
}

function collectAllowedNumbers(
  ball: BallEvent,
  scoreboard: ScoreboardSnapshot
): Set<string> {
  const allowed = new Set<string>(['0', '1']);
  const addNum = (value: number | null | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    allowed.add(String(value));
    allowed.add(String(Math.trunc(value)));
    allowed.add(value.toFixed(1));
    allowed.add(value.toFixed(2));
  };

  addNum(ball.innings);
  addNum(ball.over);
  addNum(ball.over + 1);
  addNum(ball.ballInOver);
  addNum(ball.runsOffBat);
  addNum(ball.extraRuns);
  addNum(ball.totalRuns);
  addNum(scoreboard.totalRuns);
  addNum(scoreboard.wickets);
  addNum(scoreboard.legalBalls);
  addNum(scoreboard.runRate);
  addNum(scoreboard.targetScore);
  addNum(scoreboard.runsNeeded);
  addNum(scoreboard.ballsRemaining);
  addNum(scoreboard.requiredRunRate);

  for (const part of scoreboard.overs.split('.')) {
    if (part) allowed.add(part);
  }
  allowed.add(scoreboard.overs);
  allowed.add(`${ball.over}.${ball.ballInOver}`);
  return allowed;
}

/**
 * Lightweight factual safety check to catch obvious hallucinations or
 * outcome contradictions before persisting AI-generated commentary.
 */
export function validateCommentaryClaim(
  text: string,
  ball: BallEvent,
  scoreboard: ScoreboardSnapshot
): { valid: true } | { valid: false; reason: string } {
  const trimmed = text.trim();
  if (trimmed.length < MIN_COMMENTARY_LENGTH) {
    return { valid: false, reason: 'too_short' };
  }
  if (trimmed.length > MAX_COMMENTARY_LENGTH) {
    return { valid: false, reason: 'too_long' };
  }

  const lower = trimmed.toLowerCase();
  const isSix = ball.isBoundarySix || ball.runsOffBat === 6;
  const isFour = ball.isBoundaryFour || ball.runsOffBat === 4;

  // Wicket consistency
  const mentionsWicketClaim =
    /\b(wicket|dismissed|bowled out|caught out|lbw|run out|stumped|departs|gone!|falls!|loses? (?:his|their) wicket)\b/i.test(
      lower
    );
  if (!ball.isWicket && mentionsWicketClaim) {
    return { valid: false, reason: 'unexpected_wicket_claim' };
  }
  if (
    ball.isWicket &&
    !/\b(wicket|out|caught|bowled|lbw|stumped|run\s*out|dismiss\w*|depart\w*|gone|scalp|breakthrough|falls?)\b/i.test(
      lower
    )
  ) {
    return { valid: false, reason: 'missing_wicket_mention' };
  }

  // Boundary consistency
  if (!isSix && /\b(for\s+(?:a\s+)?six|sixer|maximum|clears?\s+the\s+(?:rope|boundary))\b/i.test(lower)) {
    return { valid: false, reason: 'unexpected_six_claim' };
  }
  if (
    !isFour &&
    !isSix &&
    /\b(for\s+(?:a\s+)?four|hits?\s+(?:a\s+)?four|smashes?\s+(?:a\s+)?four|boundary)\b/i.test(lower)
  ) {
    return { valid: false, reason: 'unexpected_four_claim' };
  }
  if (isSix && !/\b(six|6|maximum)\b/i.test(lower)) {
    return { valid: false, reason: 'missing_six_mention' };
  }
  if (isFour && !/\b(four|4|boundary)\b/i.test(lower)) {
    return { valid: false, reason: 'missing_four_mention' };
  }

  // Extras consistency
  const extraType = ball.extraType ?? null;
  if (extraType === 'wide' && !/\bwide\b/i.test(lower)) {
    return { valid: false, reason: 'missing_wide_mention' };
  }
  if (extraType === 'noball' && !/\bno[\s-]*ball\b/i.test(lower)) {
    return { valid: false, reason: 'missing_noball_mention' };
  }
  if (extraType === 'bye' && !/\bbyes?\b/i.test(lower)) {
    return { valid: false, reason: 'missing_bye_mention' };
  }
  if (extraType === 'legbye' && !/\bleg[\s-]*byes?\b/i.test(lower)) {
    return { valid: false, reason: 'missing_legbye_mention' };
  }

  // Dot-ball consistency
  if (
    !ball.isWicket &&
    ball.totalRuns === 0 &&
    !extraType &&
    /\b(single|double|triple|four|six|boundary|maximum)\b/i.test(lower)
  ) {
    return { valid: false, reason: 'dot_ball_contradiction' };
  }

  // Reject ungrounded standalone numbers (ignoring decimal composite tokens already allowed)
  const allowedNumbers = collectAllowedNumbers(ball, scoreboard);
  const scorePattern = new RegExp(`${scoreboard.totalRuns}/${scoreboard.wickets}`, 'g');
  const scrubbed = trimmed.replace(scorePattern, ' ');
  const tokens = scrubbed.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  for (const token of tokens) {
    if (allowedNumbers.has(token)) continue;
    const asNum = Number(token);
    if (Number.isFinite(asNum) && allowedNumbers.has(String(Math.trunc(asNum))) && token.includes('.')) {
      continue;
    }
    return { valid: false, reason: `ungrounded_number:${token}` };
  }

  return { valid: true };
}

export function hasUnsupportedCommentaryClaim(
  text: string,
  ball: BallEvent,
  scoreboard: ScoreboardSnapshot
): boolean {
  return !validateCommentaryClaim(text, ball, scoreboard).valid;
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function parseCommentaryJson(rawText: string | undefined): string {
  if (!rawText || !rawText.trim()) {
    throw new CommentaryParseError('empty_output', 'Commentary model returned empty output.');
  }
  const cleaned = stripJsonCodeFence(rawText);
  let parsed: { commentary?: unknown };
  try {
    parsed = JSON.parse(cleaned) as { commentary?: unknown };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'invalid JSON';
    throw new CommentaryParseError('invalid_json', `Commentary response was not valid JSON: ${detail}`);
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.commentary !== 'string' || !parsed.commentary.trim()) {
    throw new CommentaryParseError(
      'invalid_schema',
      'Commentary response missing non-empty "commentary" string.'
    );
  }
  return parsed.commentary.replace(/\s+/g, ' ').trim();
}

async function generateWithGemini(
  client: CommentaryClientLike,
  context: CommentaryGenerationContext,
  model: string,
  timeoutMs: number
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const prompt = `VERIFIED_BALL_JSON:\n${JSON.stringify(context)}`;
    const requestPromise = client.interactions.create(
      {
        model,
        system_instruction: COMMENTARY_SYSTEM_INSTRUCTION,
        input: prompt,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: COMMENTARY_RESPONSE_SCHEMA,
        },
        store: false,
      },
      {
        timeout_ms: timeoutMs,
        retries: { strategy: 'none' },
      }
    );

    // Prevent unhandledRejection if the provider promise rejects after our wall-clock timeout fires.
    requestPromise.catch(() => undefined);

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new CommentaryTimeoutError(timeoutMs, model));
      }, timeoutMs);
      timer.unref?.();
    });

    const response = await Promise.race([requestPromise, timeoutPromise]);
    return parseCommentaryJson(response.output_text);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export const commentaryService = {
  async getRecentCommentary(matchId: string, limit = 30): Promise<CommentaryHistoryResponse> {
    const records = await commentaryRepository.listRecent(matchId, limit);
    const ordered = [...records].sort((a, b) => {
      if (a.ballSeq !== b.ballSeq) return b.ballSeq - a.ballSeq;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    const lastSeq = ordered.reduce((max, item) => Math.max(max, item.ballSeq), 0);
    return { commentary: ordered, lastSeq };
  },

  async getCommentarySince(
    matchId: string,
    sinceSeq: number,
    limit = 100
  ): Promise<CommentaryHistoryResponse> {
    const records = await commentaryRepository.listSince(matchId, sinceSeq, limit);
    const ordered = [...records].sort((a, b) => a.ballSeq - b.ballSeq);
    const lastSeq = ordered.reduce((max, item) => Math.max(max, item.ballSeq), sinceSeq);
    return { commentary: ordered, lastSeq };
  },

  /**
   * Generates, verifies, persists, and broadcasts commentary for a single committed ball.
   * Safe against duplicate deliveries via in-flight tracking + PostgreSQL unique constraint.
   */
  async generateForBall(
    ball: BallEvent,
    match: MatchSummary,
    scoreboard: ScoreboardSnapshot
  ): Promise<GenerateCommentaryResult> {
    const startedAt = Date.now();
    const dedupeKey = `${ball.matchId}:${ball.seq}`;
    if (inFlightKeys.has(dedupeKey)) {
      logCommentaryEvent('log', {
        matchId: ball.matchId,
        ballSeq: ball.seq,
        status: 'skipped_in_flight',
      });
      return { record: null, inserted: false, skippedDuplicate: true };
    }

    inFlightKeys.add(dedupeKey);
    try {
      const existing = await commentaryRepository.findByMatchAndSeq(ball.matchId, ball.seq);
      if (existing) {
        logCommentaryEvent('log', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'skipped_duplicate',
          source: existing.source,
          durationMs: Date.now() - startedAt,
        });
        return {
          record: existing,
          inserted: false,
          skippedDuplicate: true,
          source: existing.source,
        };
      }

      // Reset per-match commentary budget cleanly whenever a match restarts/rolls over
      if (ball.seq <= 1) {
        geminiQuota.resetMatchCommentaryBudget(ball.matchId);
      }

      const context = buildCommentaryContext(ball, match, scoreboard);
      const contextLabel = formatCommentaryContextLabel(ball, scoreboard);
      const fallbackText = buildDeterministicCommentary(ball, match, scoreboard);

      let commentaryText = fallbackText;
      let source: LiveCommentarySource = 'fallback';
      let fallbackReason: string | undefined;
      let fallbackCategory: CommentaryFailureCategory | undefined;
      let fallbackHttpStatus: number | undefined;
      let fallbackRetryAfterMs: number | undefined;
      const model = env.geminiCommentaryModel;
      const timeoutMs = env.geminiCommentaryTimeoutMs;

      const selection = selectCommentaryStrategy(ball, match, scoreboard);

      const client: CommentaryClientLike | null =
        customClientForTest ??
        (isGeminiConfigured(env.geminiApiKey)
          ? (getGeminiClient(env.geminiApiKey, timeoutMs) as unknown as CommentaryClientLike)
          : null);

      let skippedByPolicy = false;
      if (!selection.useAi) {
        skippedByPolicy = true;
        fallbackReason = selection.reason;
        logCommentaryEvent('log', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'deterministic_selected',
          source: 'fallback',
          reason: selection.reason,
        });
      } else if (!client) {
        fallbackCategory = 'not_configured';
        fallbackReason = 'gemini_not_configured';
      } else {
        const quotaCheck = geminiQuota.canCall('commentary', { matchId: ball.matchId });
        if (!quotaCheck.allowed) {
          const isCooldown =
            quotaCheck.reason === 'cooldown_quota_exhausted' ||
            quotaCheck.reason === 'cooldown_rate_limited';
          fallbackCategory = isCooldown ? 'cooldown_active' : 'budget_exhausted';
          fallbackReason = quotaCheck.reason ?? 'budget_exhausted';
          fallbackRetryAfterMs = quotaCheck.retryAfterMs;
          logCommentaryEvent(isCooldown ? 'warn' : 'log', {
            matchId: ball.matchId,
            ballSeq: ball.seq,
            status: isCooldown ? 'gemini_cooldown' : 'skipped_budget',
            failureCategory: fallbackCategory,
            model,
            timeoutMs,
            ...(quotaCheck.retryAfterMs !== undefined
              ? { cooldownRemainingMs: quotaCheck.retryAfterMs }
              : {}),
            reason: sanitizeLogReason(
              isCooldown
                ? geminiQuota.getCooldownReason() ?? fallbackReason
                : fallbackReason
            ),
          });
        } else {
          for (let attempt = 1; attempt <= GEMINI_COMMENTARY_MAX_ATTEMPTS; attempt += 1) {
            const attemptStart = Date.now();
            geminiQuota.recordAttempt('commentary', { matchId: ball.matchId });
            try {
              const candidate = await generateWithGemini(client, context, model, timeoutMs);
              const validation = validateCommentaryClaim(candidate, ball, scoreboard);
              const latencyMs = Date.now() - attemptStart;
              if (!validation.valid) {
                fallbackCategory = 'grounding_rejected';
                fallbackReason = `rejected:${validation.reason}`;
                logCommentaryEvent('warn', {
                  matchId: ball.matchId,
                  ballSeq: ball.seq,
                  status: 'gemini_rejected',
                  failureCategory: 'grounding_rejected',
                  model,
                  timeoutMs,
                  attempt,
                  maxAttempts: GEMINI_COMMENTARY_MAX_ATTEMPTS,
                  latencyMs,
                  durationMs: latencyMs,
                  reason: validation.reason,
                });
                break;
              }
              geminiQuota.recordSuccess();
              commentaryText = candidate;
              source = 'ai';
              logCommentaryEvent('log', {
                matchId: ball.matchId,
                ballSeq: ball.seq,
                status: 'gemini_success',
                source: 'ai',
                model,
                timeoutMs,
                attempt,
                latencyMs,
                durationMs: latencyMs,
                reason: selection.reason,
              });
              break;
            } catch (err) {
              const classified = classifyCommentaryError(err);
              const latencyMs = Date.now() - attemptStart;
              const budgetAllowsRetry =
                attempt < GEMINI_COMMENTARY_MAX_ATTEMPTS &&
                isTransientGeminiError(err) &&
                Date.now() - startedAt < timeoutMs &&
                geminiQuota.getSnapshot().remainingTotal >
                  env.geminiReservedForAsk + env.geminiReservedForModeration;

              fallbackCategory = classified.failureCategory;
              fallbackHttpStatus = classified.httpStatus;
              fallbackRetryAfterMs = classified.retryAfterMs;
              fallbackReason = classified.reason;

              logCommentaryEvent('warn', {
                matchId: ball.matchId,
                ballSeq: ball.seq,
                status: budgetAllowsRetry ? 'gemini_retry' : 'gemini_failed',
                model,
                timeoutMs,
                attempt,
                maxAttempts: GEMINI_COMMENTARY_MAX_ATTEMPTS,
                latencyMs,
                durationMs: latencyMs,
                failureCategory: classified.failureCategory,
                ...(classified.httpStatus !== undefined
                  ? { httpStatus: classified.httpStatus, statusCode: classified.httpStatus }
                  : {}),
                ...(classified.errorCode ? { errorCode: classified.errorCode } : {}),
                ...(classified.errorName ? { errorName: classified.errorName } : {}),
                ...(classified.retryAfterMs !== undefined
                  ? { retryAfterMs: classified.retryAfterMs }
                  : {}),
                reason: classified.reason,
              });

              if (budgetAllowsRetry) {
                await sleep(TRANSIENT_RETRY_DELAY_MS * attempt);
                continue;
              }

              setGeminiCooldownFromError(classified);
              break;
            }
          }
        }
      }

      if (source === 'fallback' && !skippedByPolicy) {
        logCommentaryEvent('warn', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'fallback_used',
          source: 'fallback',
          model,
          timeoutMs,
          ...(fallbackCategory ? { failureCategory: fallbackCategory } : {}),
          ...(fallbackHttpStatus !== undefined
            ? { httpStatus: fallbackHttpStatus, statusCode: fallbackHttpStatus }
            : {}),
          ...(fallbackRetryAfterMs !== undefined ? { retryAfterMs: fallbackRetryAfterMs } : {}),
          reason: fallbackReason ?? 'fallback',
          durationMs: Date.now() - startedAt,
        });
      }

      // Verify the delivery still exists in PostgreSQL with the same identity after async generation
      // so a match reset during a slow Gemini call cannot re-insert or broadcast stale commentary.
      const currentBall = await ballRepository.findByMatchAndSeq(ball.matchId, ball.seq);
      if (
        !currentBall ||
        currentBall.id !== ball.id ||
        currentBall.innings !== ball.innings ||
        currentBall.over !== ball.over
      ) {
        logCommentaryEvent('warn', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'skipped_stale',
          source,
          durationMs: Date.now() - startedAt,
          reason: !currentBall ? 'ball_missing' : 'ball_identity_changed',
        });
        return {
          record: null,
          inserted: false,
          skippedDuplicate: false,
          skippedStale: true,
        };
      }

      const persisted = await commentaryRepository.insertIfAbsent({
        matchId: ball.matchId,
        ballSeq: ball.seq,
        innings: ball.innings,
        overNumber: ball.over,
        contextLabel,
        commentary: commentaryText,
        source,
      });

      if (!persisted.record) {
        logCommentaryEvent('warn', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'skipped_stale',
          source,
          durationMs: Date.now() - startedAt,
          reason: 'insert_found_no_active_ball',
        });
        return {
          record: null,
          inserted: false,
          skippedDuplicate: false,
          skippedStale: persisted.skippedStale ?? true,
        };
      }

      if (persisted.inserted) {
        // Best-effort mirror onto balls table so REST ball replay also includes generated commentary
        try {
          if (typeof ballRepository.updateCommentary === 'function') {
            await ballRepository.updateCommentary(
              ball.matchId,
              ball.seq,
              persisted.record.commentary,
              persisted.record.source
            );
          }
        } catch (syncErr) {
          const info = classifyCommentaryError(syncErr);
          logCommentaryEvent('warn', {
            matchId: ball.matchId,
            ballSeq: ball.seq,
            status: 'balls_sync_failed',
            failureCategory: info.failureCategory,
            ...(info.errorCode ? { errorCode: info.errorCode } : {}),
            ...(info.errorName ? { errorName: info.errorName } : {}),
            reason: info.reason,
          });
        }

        publishCommentary(persisted.record);
        logCommentaryEvent('log', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'persisted_and_broadcast',
          source: persisted.record.source,
          durationMs: Date.now() - startedAt,
        });
      } else {
        logCommentaryEvent('log', {
          matchId: ball.matchId,
          ballSeq: ball.seq,
          status: 'skipped_duplicate_on_insert',
          source: persisted.record.source,
          durationMs: Date.now() - startedAt,
        });
      }

      return {
        record: persisted.record,
        inserted: persisted.inserted,
        skippedDuplicate: !persisted.inserted,
        source: persisted.record.source,
      };
    } catch (err) {
      const info = classifyCommentaryError(err);
      logCommentaryEvent('error', {
        matchId: ball.matchId,
        ballSeq: ball.seq,
        status: 'persist_failed',
        durationMs: Date.now() - startedAt,
        failureCategory: info.failureCategory,
        ...(info.errorCode ? { errorCode: info.errorCode } : {}),
        ...(info.errorName ? { errorName: info.errorName } : {}),
        reason: info.reason,
      });
      throw err;
    } finally {
      inFlightKeys.delete(dedupeKey);
    }
  },

  /**
   * Fire-and-forget post-commit hook. Never throws and never delays scoring,
   * database transactions, simulator ticks, or WebSocket ball broadcasts.
   */
  scheduleForBall(
    ball: BallEvent,
    match: MatchSummary,
    scoreboard: ScoreboardSnapshot
  ): void {
    if (!shouldGenerateCommentaryForMatch(ball.matchId)) {
      return;
    }

    logCommentaryEvent('log', {
      matchId: ball.matchId,
      ballSeq: ball.seq,
      status: 'scheduled',
      model: env.geminiCommentaryModel,
      timeoutMs: env.geminiCommentaryTimeoutMs,
    });

    void this.generateForBall(ball, match, scoreboard).catch((err) => {
      const info = classifyCommentaryError(err);
      logCommentaryEvent('error', {
        matchId: ball.matchId,
        ballSeq: ball.seq,
        status: 'background_failed',
        failureCategory: info.failureCategory,
        ...(info.errorCode ? { errorCode: info.errorCode } : {}),
        ...(info.errorName ? { errorName: info.errorName } : {}),
        reason: info.reason,
      });
    });
  },
};
