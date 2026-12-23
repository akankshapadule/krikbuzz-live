import type { AskMatchQAItem, AskMatchResponse } from '../types/contract';

export type AskDataMode = 'live' | 'preview';
export type AskHistoryMap = Record<string, AskMatchQAItem[]>;

/**
 * Keys conversation history by both data mode and match ID so:
 * - Live Mode and Preview Mode answers never mix, even for the same match ID.
 * - Answers from one match are never shown for another match.
 */
export function buildAskHistoryKey(dataMode: AskDataMode, matchId: string): string {
  return `${dataMode}:${matchId}`;
}

export function createAskHistoryItem(params: {
  matchId: string;
  dataMode: AskDataMode;
  question: string;
  response: AskMatchResponse;
  askedAt?: string;
  id?: string;
}): AskMatchQAItem {
  const askedAt = params.askedAt ?? new Date().toISOString();
  const id = params.id ?? `qa-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    matchId: params.matchId,
    dataMode: params.dataMode,
    question: params.question.trim(),
    response: params.response,
    askedAt,
  };
}

export function getAskHistoryForMatch(
  historyByKey: AskHistoryMap,
  dataMode: AskDataMode,
  matchId?: string | null
): AskMatchQAItem[] {
  if (!matchId) return [];
  const key = buildAskHistoryKey(dataMode, matchId);
  return historyByKey[key] ?? [];
}

export function appendAskHistoryItem(
  historyByKey: AskHistoryMap,
  item: AskMatchQAItem
): AskHistoryMap {
  const key = buildAskHistoryKey(item.dataMode, item.matchId);
  const existing = historyByKey[key] ?? [];
  return {
    ...historyByKey,
    [key]: [item, ...existing],
  };
}

export function clearAskHistoryForMatch(
  historyByKey: AskHistoryMap,
  dataMode: AskDataMode,
  matchId: string
): AskHistoryMap {
  const key = buildAskHistoryKey(dataMode, matchId);
  if (!(key in historyByKey)) return historyByKey;
  const next: AskHistoryMap = { ...historyByKey };
  delete next[key];
  return next;
}
