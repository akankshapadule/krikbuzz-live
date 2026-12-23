import type { AskMatchQAItem, AskMatchResponse } from '../types/contract';

export type AskDataMode = 'live' | 'preview';
export type AskHistoryMap = Record<string, AskMatchQAItem[]>;

export const ASK_HISTORY_STORAGE_KEY = 'krikbuzz.ask.history.v1';
export const MAX_ASK_HISTORY_PER_MATCH = 25;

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
    [key]: [item, ...existing].slice(0, MAX_ASK_HISTORY_PER_MATCH),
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

function isValidAskItem(value: unknown): value is AskMatchQAItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<AskMatchQAItem>;
  return (
    typeof item.id === 'string' &&
    typeof item.matchId === 'string' &&
    (item.dataMode === 'live' || item.dataMode === 'preview') &&
    typeof item.question === 'string' &&
    typeof item.askedAt === 'string' &&
    Boolean(item.response) &&
    typeof item.response === 'object' &&
    typeof item.response.answer === 'string' &&
    typeof item.response.grounded === 'boolean'
  );
}

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Restores non-sensitive Ask the Match Q&A entries from sessionStorage.
 * Stores only match questions, grounded answers, timestamps, and source flags —
 * never API keys, auth tokens, or user credentials.
 */
export function loadAskHistoryFromSession(): AskHistoryMap {
  const store = getSessionStorageSafe();
  if (!store) return {};
  try {
    const raw = store.getItem(ASK_HISTORY_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const restored: AskHistoryMap = {};
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter(isValidAskItem).slice(0, MAX_ASK_HISTORY_PER_MATCH);
      if (valid.length === 0) continue;
      // Ensure every restored entry matches its bucket key so modes/matches never cross-leak
      const matchingBucket = valid.filter(
        (item) => buildAskHistoryKey(item.dataMode, item.matchId) === key
      );
      if (matchingBucket.length > 0) {
        restored[key] = matchingBucket;
      }
    }
    return restored;
  } catch {
    return {};
  }
}

export function isSessionStorageAvailable(): boolean {
  const store = getSessionStorageSafe();
  if (!store) return false;
  const probeKey = '__krikbuzz_ask_probe__';
  try {
    store.setItem(probeKey, '1');
    store.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

export function summarizeAskHistoryKeys(historyByKey: AskHistoryMap): string[] {
  return Object.entries(historyByKey)
    .filter(([, list]) => Array.isArray(list) && list.length > 0)
    .map(([key, list]) => `${key} (${list.length})`);
}

export function saveAskHistoryToSession(historyByKey: AskHistoryMap): boolean {
  const store = getSessionStorageSafe();
  if (!store) return false;
  try {
    const compact: AskHistoryMap = {};
    for (const [key, list] of Object.entries(historyByKey)) {
      if (Array.isArray(list) && list.length > 0) {
        compact[key] = list.slice(0, MAX_ASK_HISTORY_PER_MATCH);
      }
    }
    if (Object.keys(compact).length === 0) {
      store.removeItem(ASK_HISTORY_STORAGE_KEY);
    } else {
      store.setItem(ASK_HISTORY_STORAGE_KEY, JSON.stringify(compact));
    }
    return true;
  } catch {
    // Ignore storage quota or restricted-browser errors
    return false;
  }
}
