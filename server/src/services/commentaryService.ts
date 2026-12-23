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

let customClientForTest: CommentaryClientLike | null = null;
const inFlightKeys = new Set<string>();

export function setCommentaryClientOverride(client: CommentaryClientLike | null): void {
  customClientForTest = client;
}

export function clearCommentaryInFlightForTest(): void {
  inFlightKeys.clear();
}

export function shouldGenerateCommentaryForMatch(matchId: string): boolean {
  const configured = env.geminiCommentaryMatchId.trim();
  return Boolean(matchId && configured && matchId === configured);
}

class CommentaryTimeoutError extends Error {
  constructor(timeoutMs: number, model: string) {
    super(`Gemini commentary timed out after ${timeoutMs}ms (model=${model})`);
    this.name = 'CommentaryTimeoutError';
  }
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
export function hasUnsupportedCommentaryClaim(
  text: string,
  ball: BallEvent,
  scoreboard: ScoreboardSnapshot
): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_COMMENTARY_LENGTH || trimmed.length > MAX_COMMENTARY_LENGTH) {
    return true;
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
    return true;
  }
  if (
    ball.isWicket &&
    !/\b(wicket|out|caught|bowled|lbw|stumped|run\s*out|dismiss\w*|depart\w*|gone|scalp|breakthrough|falls?)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // Boundary consistency
  if (!isSix && /\b(for\s+(?:a\s+)?six|sixer|maximum|clears?\s+the\s+(?:rope|boundary))\b/i.test(lower)) {
    return true;
  }
  if (
    !isFour &&
    !isSix &&
    /\b(for\s+(?:a\s+)?four|hits?\s+(?:a\s+)?four|smashes?\s+(?:a\s+)?four|boundary)\b/i.test(lower)
  ) {
    return true;
  }
  if (isSix && !/\b(six|6|maximum)\b/i.test(lower)) {
    return true;
  }
  if (isFour && !/\b(four|4|boundary)\b/i.test(lower)) {
    return true;
  }

  // Extras consistency
  const extraType = ball.extraType ?? null;
  if (extraType === 'wide' && !/\bwide\b/i.test(lower)) {
    return true;
  }
  if (extraType === 'noball' && !/\bno[\s-]*ball\b/i.test(lower)) {
    return true;
  }
  if (extraType === 'bye' && !/\bbyes?\b/i.test(lower)) {
    return true;
  }
  if (extraType === 'legbye' && !/\bleg[\s-]*byes?\b/i.test(lower)) {
    return true;
  }

  // Dot-ball consistency
  if (
    !ball.isWicket &&
    ball.totalRuns === 0 &&
    !extraType &&
    /\b(single|double|triple|four|six|boundary|maximum)\b/i.test(lower)
  ) {
    return true;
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
    return true;
  }

  return false;
}

function parseCommentaryJson(rawText: string | undefined): string {
  if (!rawText || !rawText.trim()) {
    throw new Error('Commentary model returned empty output.');
  }
  const parsed = JSON.parse(rawText.trim()) as { commentary?: unknown };
  if (typeof parsed.commentary !== 'string' || !parsed.commentary.trim()) {
    throw new Error('Commentary response missing non-empty "commentary" string.');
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
      { timeout: timeoutMs }
    );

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
    const dedupeKey = `${ball.matchId}:${ball.seq}`;
    if (inFlightKeys.has(dedupeKey)) {
      return { record: null, inserted: false, skippedDuplicate: true };
    }

    inFlightKeys.add(dedupeKey);
    try {
      const existing = await commentaryRepository.findByMatchAndSeq(ball.matchId, ball.seq);
      if (existing) {
        return {
          record: existing,
          inserted: false,
          skippedDuplicate: true,
          source: existing.source,
        };
      }

      const context = buildCommentaryContext(ball, match, scoreboard);
      const contextLabel = formatCommentaryContextLabel(ball, scoreboard);
      const fallbackText = buildDeterministicCommentary(ball, match, scoreboard);

      let commentaryText = fallbackText;
      let source: LiveCommentarySource = 'fallback';

      const client: CommentaryClientLike | null =
        customClientForTest ??
        (isGeminiConfigured(env.geminiApiKey)
          ? (getGeminiClient(env.geminiApiKey, env.geminiCommentaryTimeoutMs) as unknown as CommentaryClientLike)
          : null);

      if (client) {
        try {
          const candidate = await generateWithGemini(
            client,
            context,
            env.geminiCommentaryModel,
            env.geminiCommentaryTimeoutMs
          );
          if (hasUnsupportedCommentaryClaim(candidate, ball, scoreboard)) {
            console.warn(
              `[commentary] Rejected ungrounded AI output for ${ball.matchId}#${ball.seq}; using deterministic fallback.`
            );
          } else {
            commentaryText = candidate;
            source = 'ai';
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Unknown error';
          console.warn(
            `[commentary] Gemini generation failed for ${ball.matchId}#${ball.seq} (${reason}); using deterministic fallback.`
          );
        }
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
        console.warn(
          `[commentary] Discarding stale commentary for ${ball.matchId}#${ball.seq}; ball no longer matches active match.`
        );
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
          console.warn(
            `[commentary] Non-fatal balls table commentary sync failed for ${ball.matchId}#${ball.seq}:`,
            syncErr instanceof Error ? syncErr.message : 'Unknown error'
          );
        }

        publishCommentary(persisted.record);
      }

      return {
        record: persisted.record,
        inserted: persisted.inserted,
        skippedDuplicate: !persisted.inserted,
        source: persisted.record.source,
      };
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

    void this.generateForBall(ball, match, scoreboard).catch((err) => {
      console.error(
        `[commentary] Background generation failed for ${ball.matchId}#${ball.seq}:`,
        err instanceof Error ? err.message : 'Unknown error'
      );
    });
  },
};
