import type { BallEvent, LiveCommentaryRecord } from '../types/contract';

export const COMMENTARY_LIMIT = 30;
export const COMMENTARY_MAX_IN_MEMORY = 60;

export interface MergeCommentaryOptions {
  matchId?: string;
  maxBallSeq?: number | null;
  enforceMaxSeq?: boolean;
}

function toTimestampMs(iso: string): number {
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function sortCommentaryEntries(entries: LiveCommentaryRecord[]): LiveCommentaryRecord[] {
  return [...entries].sort((a, b) => {
    if (a.ballSeq !== b.ballSeq) return b.ballSeq - a.ballSeq;
    const tDiff = toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt);
    if (tDiff !== 0) return tDiff;
    return b.id.localeCompare(a.id);
  });
}

export function isCommentaryAllowedForCeiling(
  entry: LiveCommentaryRecord,
  options: MergeCommentaryOptions = {}
): boolean {
  if (options.matchId && entry.matchId !== options.matchId) {
    return false;
  }
  if (!Number.isFinite(entry.ballSeq) || entry.ballSeq < 0) {
    return false;
  }
  if (
    options.enforceMaxSeq &&
    options.maxBallSeq !== null &&
    options.maxBallSeq !== undefined &&
    Number.isFinite(options.maxBallSeq) &&
    entry.ballSeq > options.maxBallSeq
  ) {
    return false;
  }
  return true;
}

export function mergeCommentaryBySeq(
  existing: LiveCommentaryRecord[],
  incoming: LiveCommentaryRecord[],
  options: MergeCommentaryOptions = {}
): LiveCommentaryRecord[] {
  const byKey = new Map<string, LiveCommentaryRecord>();

  for (const entry of existing) {
    if (!isCommentaryAllowedForCeiling(entry, options)) continue;
    const key = entry.ballSeq > 0 ? `seq:${entry.ballSeq}` : `id:${entry.id}`;
    byKey.set(key, entry);
  }

  for (const entry of incoming) {
    if (!isCommentaryAllowedForCeiling(entry, options)) continue;
    const key = entry.ballSeq > 0 ? `seq:${entry.ballSeq}` : `id:${entry.id}`;
    byKey.set(key, entry);
  }

  return sortCommentaryEntries(Array.from(byKey.values())).slice(0, COMMENTARY_MAX_IN_MEMORY);
}

export function reconcileCommentarySnapshot(params: {
  existing: LiveCommentaryRecord[];
  incoming: LiveCommentaryRecord[];
  matchId: string;
  serverLastSeq: number;
  currentLastSeq: number;
  maxBallSeq: number | null;
}): { entries: LiveCommentaryRecord[]; lastSeq: number; replaced: boolean } {
  const { existing, incoming, matchId, serverLastSeq, currentLastSeq, maxBallSeq } = params;
  const options: MergeCommentaryOptions = {
    matchId,
    maxBallSeq,
    enforceMaxSeq: maxBallSeq !== null,
  };

  const validIncoming = mergeCommentaryBySeq([], incoming, options);
  const incomingMaxSeq = validIncoming.reduce((max, item) => Math.max(max, item.ballSeq), 0);

  // If the backend cursor dropped (match reset or orphan purged), replace local state completely
  const serverResetOrPurged = serverLastSeq < currentLastSeq || incomingMaxSeq < currentLastSeq;

  const entries = serverResetOrPurged
    ? validIncoming
    : mergeCommentaryBySeq(existing, validIncoming, options);

  const lastSeq = entries.reduce((max, item) => Math.max(max, item.ballSeq), 0);

  return {
    entries,
    lastSeq,
    replaced: serverResetOrPurged,
  };
}

export const COMMENTARY_DELAYED_AFTER_MS = 25_000;

export type PendingCommentaryStatus = 'idle' | 'generating' | 'delayed';

export interface PendingCommentaryState {
  ballSeq: number | null;
  status: PendingCommentaryStatus;
}

export function computePendingCommentaryState(params: {
  dataMode: 'live' | 'preview';
  matchId: string | null | undefined;
  activeBalls: BallEvent[];
  commentary: LiveCommentaryRecord[];
  nowMs?: number;
}): PendingCommentaryState {
  const { dataMode, matchId, activeBalls, commentary, nowMs = Date.now() } = params;
  if (dataMode !== 'live' || !matchId || matchId !== 'demo') {
    return { ballSeq: null, status: 'idle' };
  }
  if (activeBalls.length === 0) {
    return { ballSeq: null, status: 'idle' };
  }

  const latestBall = activeBalls[activeBalls.length - 1];
  const latestBallSeq = latestBall.seq;
  if (!Number.isFinite(latestBallSeq) || latestBallSeq <= 0) {
    return { ballSeq: null, status: 'idle' };
  }

  const latestValidCommentarySeq = commentary.reduce((max, entry) => {
    if (entry.matchId !== matchId) return max;
    if (entry.ballSeq > latestBallSeq) return max;
    return Math.max(max, entry.ballSeq);
  }, 0);

  if (latestValidCommentarySeq >= latestBallSeq) {
    return { ballSeq: null, status: 'idle' };
  }

  const ballTimeMs = toTimestampMs(latestBall.timestamp);
  const ageMs = ballTimeMs > 0 ? Math.max(0, nowMs - ballTimeMs) : 0;
  return {
    ballSeq: latestBallSeq,
    status: ageMs >= COMMENTARY_DELAYED_AFTER_MS ? 'delayed' : 'generating',
  };
}

export function computePendingCommentaryBallSeq(params: {
  dataMode: 'live' | 'preview';
  matchId: string | null | undefined;
  activeBalls: BallEvent[];
  commentary: LiveCommentaryRecord[];
}): number | null {
  return computePendingCommentaryState(params).ballSeq;
}
