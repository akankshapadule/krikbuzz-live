import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  appendAskHistoryItem,
  clearAskHistoryForMatch,
  createAskHistoryItem,
  getAskHistoryForMatch,
  loadAskHistoryFromSession,
  saveAskHistoryToSession,
  type AskHistoryMap,
} from '../domain/askHistory';
import {
  COMMENTARY_DELAYED_AFTER_MS,
  COMMENTARY_LIMIT,
  computePendingCommentaryState,
  mergeCommentaryBySeq,
  reconcileCommentarySnapshot,
} from '../domain/commentary';
import { computeMatchState, mergeBallsBySeq, scorePredictionBucket } from '../domain/cricket';
import { ApiError, apiClient, isAbortError, isTimeoutError } from '../services/apiClient';
import { MatchStreamClient } from '../services/matchSocket';
import {
  PREVIEW_AI_COMMENTARY,
  PREVIEW_BALLS,
  PREVIEW_CHAT_MESSAGES,
  PREVIEW_LEADERBOARD,
  PREVIEW_MATCHES,
  PREVIEW_PREDICTIONS,
  buildPreviewGroundedAnswer,
} from '../services/previewData';
import { storage } from '../services/storage';
import type {
  AskMatchResponse,
  BallEvent,
  ChatMessage,
  ChatModerationInfo,
  ChatPagination,
  ExtraType,
  LeaderboardEntry,
  LiveCommentaryRecord,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  PreviewViewState,
  SimulateBallRequest,
  StreamStatus,
  UserProfile,
} from '../types/contract';

export type DataMode = 'live' | 'preview';

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;
const CHAT_MAX_LENGTH = 500;
const CHAT_PAGE_SIZE = 50;

function buildPreviewCommentaryMap(): Record<string, LiveCommentaryRecord[]> {
  const byMatch: Record<string, LiveCommentaryRecord[]> = {};
  for (const item of PREVIEW_AI_COMMENTARY) {
    const entry: LiveCommentaryRecord = {
      id: item.id,
      matchId: item.matchId,
      ballSeq: 0,
      innings: 2,
      overNumber: 14,
      contextLabel: item.contextLabel,
      commentary: item.text,
      source: 'fallback',
      createdAt: item.timestamp,
    };
    const existing = byMatch[item.matchId] ?? [];
    byMatch[item.matchId] = [...existing, entry];
  }
  return byMatch;
}

function mergeChatMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const msg of existing) {
    byId.set(msg.id, msg);
  }
  for (const msg of incoming) {
    byId.set(msg.id, msg);
  }
  return Array.from(byId.values()).sort((a, b) => {
    const tDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (tDiff !== 0) return tDiff;
    return a.id.localeCompare(b.id);
  });
}

export function useMatchCentre() {
  const [dataMode, setDataMode] = useState<DataMode>('preview');
  const [backendAvailable, setBackendAvailable] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [streamDetail, setStreamDetail] = useState<string>('');
  const [previewViewState, setPreviewViewState] = useState<PreviewViewState>('ready');

  const [matches, setMatches] = useState<MatchSummary[]>(PREVIEW_MATCHES);
  const [selectedMatchId, setSelectedMatchId] = useState<string>('demo');
  const [ballsByMatch, setBallsByMatch] = useState<Record<string, BallEvent[]>>(PREVIEW_BALLS);
  const [lastUpdatedSeq, setLastUpdatedSeq] = useState<number | null>(null);

  const [user, setUser] = useState<UserProfile | null>(() => storage.getUser());
  const [token, setToken] = useState<string | null>(() => storage.getToken());

  const [predictions, setPredictions] = useState<PredictionRecord[]>(PREVIEW_PREDICTIONS);
  const [predictionsLoading, setPredictionsLoading] = useState<boolean>(false);
  const [predictionsError, setPredictionsError] = useState<string | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>(PREVIEW_LEADERBOARD);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(PREVIEW_CHAT_MESSAGES);
  const [chatLoading, setChatLoading] = useState<boolean>(false);
  const [chatLoadingOlder, setChatLoadingOlder] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatPaginationByMatch, setChatPaginationByMatch] = useState<
    Record<string, ChatPagination>
  >({});
  const [chatModeration, setChatModeration] = useState<ChatModerationInfo | null>(null);
  const [chatTimestamps, setChatTimestamps] = useState<number[]>([]);
  const [chatQuotaTick, setChatQuotaTick] = useState<number>(0);
  const [commentaryByMatch, setCommentaryByMatch] = useState<
    Record<string, LiveCommentaryRecord[]>
  >(() => buildPreviewCommentaryMap());
  const [commentaryLoading, setCommentaryLoading] = useState<boolean>(false);
  const [commentaryError, setCommentaryError] = useState<string | null>(null);
  const [commentaryClockTick, setCommentaryClockTick] = useState<number>(0);
  const [askHistoryByKey, setAskHistoryByKey] = useState<AskHistoryMap>(() =>
    loadAskHistoryFromSession()
  );
  const askHistoryRef = useRef<AskHistoryMap>(askHistoryByKey);
  useEffect(() => {
    askHistoryRef.current = askHistoryByKey;
  }, [askHistoryByKey]);

  const lastSeqRef = useRef<number>(PREVIEW_BALLS.demo.length);
  const lastCommentarySeqRef = useRef<number>(0);
  const commentaryReqIdRef = useRef<number>(0);
  const activeMatchIdRef = useRef<string>(selectedMatchId);
  useEffect(() => {
    activeMatchIdRef.current = selectedMatchId;
  }, [selectedMatchId]);
  const wsClientRef = useRef<MatchStreamClient | null>(null);
  const wasReconnectingRef = useRef<boolean>(false);
  const chatActionAbortRef = useRef<AbortController | null>(null);
  const tokenRef = useRef<string | null>(token);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    return () => {
      chatActionAbortRef.current?.abort();
      chatActionAbortRef.current = null;
      commentaryReqIdRef.current += 1;
    };
  }, [selectedMatchId, dataMode]);

  // Smoothly refresh remaining chat quota once the oldest hit exits the 10-second rolling window
  useEffect(() => {
    const now = Date.now();
    const recent = chatTimestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (recent.length === 0) return;
    const oldest = Math.min(...recent);
    const delay = Math.max(50, oldest + RATE_LIMIT_WINDOW_MS - now + 25);
    const timer = window.setTimeout(() => {
      setChatTimestamps((prev) => prev.filter((ts) => Date.now() - ts < RATE_LIMIT_WINDOW_MS));
      setChatQuotaTick((n) => n + 1);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [chatTimestamps]);

  const selectedMatch = useMemo(
    () => matches.find((m) => m.id === selectedMatchId) ?? matches[0] ?? null,
    [matches, selectedMatchId]
  );

  const activeBalls = useMemo(
    () => (selectedMatch ? ballsByMatch[selectedMatch.id] ?? [] : []),
    [ballsByMatch, selectedMatch]
  );

  const matchState = useMemo(
    () => (selectedMatch ? computeMatchState(selectedMatch, activeBalls) : null),
    [selectedMatch, activeBalls]
  );

  const clearAuthSession = useCallback(() => {
    storage.clearSession();
    setToken(null);
    setUser(null);
  }, []);

  const handleApiAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
      }
    },
    [clearAuthSession]
  );

  // Sync lastSeqRef whenever computed state advances
  useEffect(() => {
    if (selectedMatch && matchState) {
      lastSeqRef.current = matchState.lastSeq;
      if (matchState.lastSeq > 0) {
        storage.setLastSeq(selectedMatch.id, matchState.lastSeq);
      }
    }
  }, [selectedMatch, matchState]);

  const [reconnectLiveNonce, setReconnectLiveNonce] = useState(0);

  const loadLiveMatches = useCallback(async () => {
    setLiveError(null);
    setStreamStatus('connecting');
    try {
      const health = await apiClient.health();
      if (health.status !== 'ok') {
        throw new Error('Backend health check did not return ok.');
      }
      const listRes = await apiClient.getMatches();
      const fetchedMatches = Array.isArray(listRes) ? listRes : listRes.matches;
      setBackendAvailable(true);
      setDataMode('live');
      setMatches(fetchedMatches);
      setBallsByMatch({});
      setPredictions([]);
      setLeaderboard([]);
      setChatMessages([]);
      setCommentaryByMatch({});
      setCommentaryError(null);
      if (fetchedMatches.length > 0 && !fetchedMatches.some((m) => m.id === selectedMatchId)) {
        setSelectedMatchId(fetchedMatches[0].id);
      }
      setReconnectLiveNonce((n) => n + 1);
      setStreamStatus('connecting');
      setStreamDetail('REST API connected · Opening live WebSocket stream...');
      return true;
    } catch (err) {
      setBackendAvailable(false);
      setLiveError(
        err instanceof Error
          ? err.message
          : 'Live backend API is unavailable. Check server and DATABASE_URL.'
      );
      setStreamStatus('error');
      return false;
    }
  }, [selectedMatchId]);

  const reconnectLiveStream = useCallback(() => {
    if (dataMode !== 'live') return;
    if (!backendAvailable) {
      void loadLiveMatches();
      return;
    }
    setLiveError(null);
    setStreamStatus('reconnecting');
    setStreamDetail('Reconnecting to live ball stream...');
    setReconnectLiveNonce((n) => n + 1);
  }, [dataMode, backendAvailable, loadLiveMatches]);

  const switchToPreviewMode = useCallback(() => {
    setDataMode('preview');
    setLiveError(null);
    setMatches(PREVIEW_MATCHES);
    setSelectedMatchId('demo');
    setBallsByMatch(PREVIEW_BALLS);
    setPredictions(PREVIEW_PREDICTIONS);
    setLeaderboard(PREVIEW_LEADERBOARD);
    setChatMessages(PREVIEW_CHAT_MESSAGES);
    setChatError(null);
    setChatLoading(false);
    setChatPaginationByMatch({});
    setChatModeration(null);
    setCommentaryByMatch(buildPreviewCommentaryMap());
    setCommentaryError(null);
    setCommentaryLoading(false);
    setStreamStatus('preview');
    setStreamDetail('Explicit Preview Mode · Not persisted to a server');
  }, []);

  // Initial backend probe (GET /api/health -> GET /api/matches).
  // Never mixes live data and preview data silently.
  useEffect(() => {
    let cancelled = false;

    async function probe() {
      try {
        const health = await apiClient.health();
        if (cancelled) return;
        if (health.status === 'ok') {
          const listRes = await apiClient.getMatches();
          if (cancelled) return;
          const fetchedMatches = Array.isArray(listRes) ? listRes : listRes.matches;
          setBackendAvailable(true);
          setDataMode('live');
          setMatches(fetchedMatches);
          setBallsByMatch({});
          setPredictions([]);
          setLeaderboard([]);
          setChatMessages([]);
          setCommentaryByMatch({});
          setCommentaryError(null);
          setStreamStatus('connecting');
          setStreamDetail('REST API connected · Opening live WebSocket stream...');
          return;
        }
      } catch {
        // Expected when running frontend preview without Express + PostgreSQL
      }
      if (!cancelled) {
        setBackendAvailable(false);
        setDataMode('preview');
        setStreamStatus('preview');
        setStreamDetail('Preview Mode · Express & PostgreSQL connect in Live Mode');
      }
    }

    void probe();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fetch persisted match state/balls/leaderboard, then connect live WebSocket with replay-safe `since`.
  useEffect(() => {
    if (dataMode !== 'live' || !backendAvailable || !selectedMatchId) {
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const matchId = selectedMatchId;
    const abortController = new AbortController();
    lastSeqRef.current = 0;

    async function fetchAndSubscribe() {
      try {
        setLiveError(null);
        setChatLoading(true);
        setChatError(null);
        setCommentaryLoading(true);
        setCommentaryError(null);
        lastCommentarySeqRef.current = 0;
        setStreamStatus('replaying');
        setStreamDetail('Synchronizing persisted deliveries from PostgreSQL...');

        const [detail, replay, lbRes, chatRes, commentaryRes] = await Promise.all([
          apiClient.getMatch(matchId, { signal: abortController.signal }),
          apiClient.getBalls(matchId, 0, { signal: abortController.signal }),
          apiClient.getLeaderboard(matchId, 50, 0, { signal: abortController.signal }),
          apiClient
            .getChat(matchId, { limit: CHAT_PAGE_SIZE, signal: abortController.signal })
            .catch((err) => {
              if (!cancelled && !isAbortError(err)) {
                setChatError(
                  isTimeoutError(err)
                    ? 'Chat history took too long to load. Tap retry to try again.'
                    : err instanceof Error
                    ? err.message
                    : 'Unable to load chat history.'
                );
              }
              return null;
            }),
          apiClient
            .getCommentary(matchId, { limit: COMMENTARY_LIMIT, signal: abortController.signal })
            .catch((err) => {
              if (!cancelled && !isAbortError(err)) {
                setCommentaryError('Unable to load commentary history right now.');
              }
              return null;
            }),
        ]);
        if (cancelled) return;

        setMatches((prev) => {
          const exists = prev.some((m) => m.id === detail.match.id);
          return exists
            ? prev.map((m) => (m.id === detail.match.id ? detail.match : m))
            : [...prev, detail.match];
        });

        const merged = mergeBallsBySeq([], replay.balls);
        setBallsByMatch((prev) => ({
          ...prev,
          [matchId]: merged,
        }));
        const lb = Array.isArray(lbRes) ? lbRes : lbRes.leaderboard;
        setLeaderboard(lb);

        if (chatRes) {
          setChatMessages((prev) => [
            ...prev.filter((m) => m.matchId !== matchId),
            ...mergeChatMessages([], chatRes.messages),
          ]);
          setChatPaginationByMatch((prev) => ({ ...prev, [matchId]: chatRes.pagination }));
          setChatModeration(chatRes.moderation);
        }
        setChatLoading(false);

        const initialSeq = merged.length > 0 ? merged[merged.length - 1].seq : 0;
        const authoritativeMaxSeq = Math.max(initialSeq, detail.match.lastSeq ?? 0);
        lastSeqRef.current = authoritativeMaxSeq;
        if (initialSeq > 0) {
          setLastUpdatedSeq(initialSeq);
          storage.setLastSeq(matchId, initialSeq);
        }

        if (commentaryRes) {
          const mergedCommentary = mergeCommentaryBySeq([], commentaryRes.commentary, {
            matchId,
            maxBallSeq: authoritativeMaxSeq,
            enforceMaxSeq: true,
          });
          setCommentaryByMatch((prev) => ({
            ...prev,
            [matchId]: mergedCommentary,
          }));
          lastCommentarySeqRef.current = mergedCommentary.reduce(
            (max, item) => Math.max(max, item.ballSeq),
            0
          );
        }
        setCommentaryLoading(false);

        const socket = new MatchStreamClient({
          matchId,
          getLastSeq: () => lastSeqRef.current,
          onBalls: (incoming) => {
            if (cancelled || incoming.length === 0) return;
            setBallsByMatch((prev) => ({
              ...prev,
              [matchId]: mergeBallsBySeq(prev[matchId] ?? [], incoming),
            }));
            const maxSeq = incoming[incoming.length - 1].seq;
            if (maxSeq > lastSeqRef.current) {
              lastSeqRef.current = maxSeq;
              setLastUpdatedSeq(maxSeq);
              storage.setLastSeq(matchId, maxSeq);
            }
          },
          onMatchState: (updatedMatch) => {
            if (cancelled) return;
            setMatches((prev) => {
              const exists = prev.some((m) => m.id === updatedMatch.id);
              return exists
                ? prev.map((m) => (m.id === updatedMatch.id ? updatedMatch : m))
                : [...prev, updatedMatch];
            });
          },
          onMatchReset: (resetMatch) => {
            if (cancelled) return;
            setBallsByMatch((prev) => ({
              ...prev,
              [matchId]: [],
            }));
            setCommentaryByMatch((prev) => ({
              ...prev,
              [matchId]: [],
            }));
            lastCommentarySeqRef.current = 0;
            setCommentaryError(null);
            setMatches((prev) => {
              const exists = prev.some((m) => m.id === resetMatch.id);
              return exists
                ? prev.map((m) => (m.id === resetMatch.id ? resetMatch : m))
                : [...prev, resetMatch];
            });
            lastSeqRef.current = 0;
            setLastUpdatedSeq(0);
            storage.setLastSeq(matchId, 0);
            setStreamDetail('New continuous demo match started · Prediction history preserved');
          },
          onPredictionLocked: (innings, over) => {
            if (cancelled) return;
            setPredictions((prev) =>
              prev.map((p) =>
                p.matchId === matchId &&
                p.innings === innings &&
                p.over === over &&
                p.status === 'pending'
                  ? { ...p, status: 'locked' }
                  : p
              )
            );
          },
          onPredictionScored: (innings, over) => {
            if (cancelled) return;
            setStreamDetail(`Over ${over} (Innings ${innings}) predictions scored`);
            const activeToken = tokenRef.current;
            if (activeToken) {
              void apiClient
                .getMyPredictions(matchId, activeToken)
                .then((res) => {
                  if (!cancelled) {
                    setPredictions((prev) => [
                      ...prev.filter((p) => p.matchId !== matchId),
                      ...res.predictions,
                    ]);
                  }
                })
                .catch((err) => {
                  handleApiAuthError(err);
                });
            }
          },
          onLeaderboardUpdated: (updatedLeaderboard) => {
            if (cancelled) return;
            setLeaderboard(updatedLeaderboard);
          },
          onGapDetected: (fromSeq) => {
            if (cancelled) return;
            void apiClient
              .getBalls(matchId, fromSeq)
              .then((catchup) => {
                if (cancelled || catchup.balls.length === 0) return;
                setBallsByMatch((prev) => ({
                  ...prev,
                  [matchId]: mergeBallsBySeq(prev[matchId] ?? [], catchup.balls),
                }));
                const maxSeq = catchup.balls[catchup.balls.length - 1].seq;
                if (maxSeq > lastSeqRef.current) {
                  lastSeqRef.current = maxSeq;
                  setLastUpdatedSeq(maxSeq);
                  storage.setLastSeq(matchId, maxSeq);
                  socket.advanceSeq(maxSeq);
                }
              })
              .catch(() => {
                // Next reconnect will retry replay from lastSeqRef.current
              });
          },
          onChat: (incomingMsg) => {
            if (cancelled) return;
            setChatMessages((prev) => {
              const otherMatches = prev.filter((m) => m.matchId !== incomingMsg.matchId);
              const roomMsgs = prev.filter((m) => m.matchId === incomingMsg.matchId);
              return [...otherMatches, ...mergeChatMessages(roomMsgs, [incomingMsg])];
            });
          },
          onCommentary: (incomingCommentary) => {
            if (cancelled || incomingCommentary.matchId !== matchId) return;
            // If commentary arrives momentarily ahead of its ball during a WS gap, trigger a
            // non-blocking ball+commentary catch-up instead of dropping it silently forever.
            if (
              incomingCommentary.ballSeq > 0 &&
              incomingCommentary.ballSeq > lastSeqRef.current
            ) {
              const gapFrom = lastSeqRef.current;
              void apiClient
                .getBalls(matchId, gapFrom, { signal: abortController.signal })
                .then((catchup) => {
                  if (cancelled || catchup.balls.length === 0) return;
                  const maxBallSeq = catchup.balls[catchup.balls.length - 1].seq;
                  if (maxBallSeq > lastSeqRef.current) {
                    lastSeqRef.current = maxBallSeq;
                    setLastUpdatedSeq(maxBallSeq);
                    storage.setLastSeq(matchId, maxBallSeq);
                    socket.advanceSeq(maxBallSeq);
                  }
                  setBallsByMatch((prev) => ({
                    ...prev,
                    [matchId]: mergeBallsBySeq(prev[matchId] ?? [], catchup.balls),
                  }));
                  if (incomingCommentary.ballSeq <= lastSeqRef.current) {
                    const ceiling = lastSeqRef.current;
                    setCommentaryByMatch((prev) => ({
                      ...prev,
                      [matchId]: mergeCommentaryBySeq(prev[matchId] ?? [], [incomingCommentary], {
                        matchId,
                        maxBallSeq: ceiling,
                        enforceMaxSeq: true,
                      }),
                    }));
                    if (incomingCommentary.ballSeq > lastCommentarySeqRef.current) {
                      lastCommentarySeqRef.current = incomingCommentary.ballSeq;
                    }
                    setCommentaryError(null);
                  }
                })
                .catch((err) => {
                  if (cancelled || isAbortError(err)) return;
                });
              return;
            }
            const ceiling = lastSeqRef.current;
            setCommentaryByMatch((prev) => ({
              ...prev,
              [matchId]: mergeCommentaryBySeq(prev[matchId] ?? [], [incomingCommentary], {
                matchId,
                maxBallSeq: ceiling,
                enforceMaxSeq: true,
              }),
            }));
            if (incomingCommentary.ballSeq > lastCommentarySeqRef.current) {
              lastCommentarySeqRef.current = incomingCommentary.ballSeq;
            }
            setCommentaryError(null);
          },
          onStatusChange: (status, detailMsg) => {
            if (cancelled) return;
            if (status === 'reconnecting') {
              wasReconnectingRef.current = true;
            } else if (status === 'live' && wasReconnectingRef.current) {
              wasReconnectingRef.current = false;
              // Re-sync recent chat messages after a reconnect so no fan messages are missed
              void apiClient
                .getChat(matchId, { limit: CHAT_PAGE_SIZE, signal: abortController.signal })
                .then((res) => {
                  if (cancelled) return;
                  setChatMessages((prev) => {
                    const otherMatches = prev.filter((m) => m.matchId !== matchId);
                    const roomMsgs = prev.filter((m) => m.matchId === matchId);
                    return [...otherMatches, ...mergeChatMessages(roomMsgs, res.messages)];
                  });
                  setChatModeration(res.moderation);
                  setChatError(null);
                })
                .catch((err) => {
                  if (cancelled || isAbortError(err)) return;
                  // Keep current messages visible; user can retry or wait for next sync
                });
              // Re-sync the latest commentary window (no stale `since` cursor) so missed entries
              // are recovered and any reset/orphan purge replaces outdated local state immediately.
              void apiClient
                .getCommentary(matchId, {
                  limit: COMMENTARY_LIMIT,
                  signal: abortController.signal,
                })
                .then((res) => {
                  if (cancelled || activeMatchIdRef.current !== matchId) return;
                  const ceiling = lastSeqRef.current;
                  setCommentaryByMatch((prev) => {
                    const reconciled = reconcileCommentarySnapshot({
                      existing: prev[matchId] ?? [],
                      incoming: res.commentary,
                      matchId,
                      serverLastSeq: res.lastSeq,
                      currentLastSeq: lastCommentarySeqRef.current,
                      maxBallSeq: ceiling,
                    });
                    lastCommentarySeqRef.current = reconciled.lastSeq;
                    return {
                      ...prev,
                      [matchId]: reconciled.entries,
                    };
                  });
                  setCommentaryError(null);
                })
                .catch((err) => {
                  if (cancelled || isAbortError(err)) return;
                });
            }
            setStreamStatus(status);
            if (detailMsg) {
              setStreamDetail(detailMsg);
            } else if (status === 'live') {
              setStreamDetail('Live PostgreSQL stream connected');
            } else if (status === 'replaying') {
              setStreamDetail('Replaying missed deliveries...');
            } else if (status === 'connecting') {
              setStreamDetail('Connecting to live stream...');
            }
          },
        });

        wsClientRef.current = socket;
        socket.connect();
      } catch (err) {
        if (!cancelled && !isAbortError(err)) {
          setChatLoading(false);
          setCommentaryLoading(false);
          setLiveError(err instanceof Error ? err.message : 'Failed to load match details.');
          setStreamStatus('error');
        }
      }
    }

    void fetchAndSubscribe();
    return () => {
      cancelled = true;
      abortController.abort();
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
    };
  }, [dataMode, backendAvailable, selectedMatchId, reconnectLiveNonce]);

  // Score preview predictions only in Preview Mode
  const scoreCompletedPreviewPredictions = useCallback((updatedBalls: BallEvent[], matchId: string) => {
    setPredictions((prev) =>
      prev.map((pred) => {
        if (pred.matchId !== matchId || pred.status === 'scored') return pred;
        const overIndex = pred.over - 1;
        const overBalls = updatedBalls.filter(
          (b) => b.innings === pred.innings && b.over === overIndex
        );
        const legalCount = overBalls.filter((b) => b.isLegal).length;
        if (legalCount >= 6) {
          const runs = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
          const { actualBucket, points } = scorePredictionBucket(pred.bucket, runs);
          return {
            ...pred,
            status: 'scored',
            actualRuns: runs,
            actualBucket,
            pointsAwarded: points,
          };
        }
        if (legalCount > 0 && pred.status === 'pending') {
          return { ...pred, status: 'locked' };
        }
        return pred;
      })
    );
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<{ ok: boolean; message?: string }> => {
      if (dataMode === 'live') {
        try {
          const res = await apiClient.login({ email, password });
          storage.setSession(res.token, res.user);
          setToken(res.token);
          setUser(res.user);
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Unable to sign in.',
          };
        }
      }

      // Explicit Preview Mode local session (not real JWT authentication)
      const isAdminEmail = email.toLowerCase().includes('admin');
      const previewUser: UserProfile = {
        id: 'preview-user',
        email: email.trim(),
        name: email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        role: isAdminEmail ? 'admin' : 'fan',
      };
      const previewToken = 'phase2-preview-session';
      storage.setSession(previewToken, previewUser);
      setToken(previewToken);
      setUser(previewUser);
      return {
        ok: true,
        message: `Signed in locally in Preview Mode as ${previewUser.role}. Switch to Live Mode for real JWT authentication.`,
      };
    },
    [dataMode]
  );

  const signup = useCallback(
    async (
      name: string,
      email: string,
      password: string
    ): Promise<{ ok: boolean; message?: string }> => {
      if (dataMode === 'live') {
        try {
          const res = await apiClient.signup({ name, email, password });
          storage.setSession(res.token, res.user);
          setToken(res.token);
          setUser(res.user);
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Unable to create account.',
          };
        }
      }

      // Public preview signup always assigns 'fan' role
      const previewUser: UserProfile = {
        id: 'preview-user',
        email: email.trim(),
        name: name.trim(),
        role: 'fan',
      };
      const previewToken = 'phase2-preview-session';
      storage.setSession(previewToken, previewUser);
      setToken(previewToken);
      setUser(previewUser);
      return {
        ok: true,
        message:
          'Account created locally in Preview Mode as fan. Connect PostgreSQL + Express for real account persistence.',
      };
    },
    [dataMode]
  );

  // Load authenticated user's persisted predictions in Live Mode
  useEffect(() => {
    if (dataMode !== 'live' || !backendAvailable || !selectedMatchId) {
      setPredictionsLoading(false);
      setPredictionsError(null);
      return;
    }
    if (!user || !token) {
      setPredictions((prev) => prev.filter((p) => p.matchId !== selectedMatchId));
      setPredictionsLoading(false);
      setPredictionsError(null);
      return;
    }

    let cancelled = false;
    setPredictionsLoading(true);
    setPredictionsError(null);
    void apiClient
      .getMyPredictions(selectedMatchId, token)
      .then((res) => {
        if (cancelled) return;
        setPredictions((prev) => [
          ...prev.filter((p) => p.matchId !== selectedMatchId),
          ...res.predictions,
        ]);
      })
      .catch((err) => {
        if (cancelled) return;
        handleApiAuthError(err);
        setPredictionsError(
          err instanceof Error ? err.message : 'Unable to load your predictions.'
        );
      })
      .finally(() => {
        if (!cancelled) setPredictionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [dataMode, backendAvailable, selectedMatchId, user, token, handleApiAuthError]);

  const logout = useCallback(() => {
    clearAuthSession();
    if (dataMode === 'live') {
      setPredictions([]);
      setPredictionsError(null);
    }
  }, [clearAuthSession, dataMode]);

  const submitPrediction = useCallback(
    async (
      innings: 1 | 2,
      over: number,
      bucket: PredictionBucket
    ): Promise<{ ok: boolean; message: string }> => {
      if (!selectedMatch) {
        return { ok: false, message: 'No active match selected.' };
      }
      if (!user || !token) {
        return { ok: false, message: 'Sign in required to submit over predictions.' };
      }

      if (dataMode === 'live') {
        try {
          const res = await apiClient.submitPrediction(
            selectedMatch.id,
            { innings, over, bucket },
            token
          );
          setPredictions((prev) => [
            res.prediction,
            ...prev.filter((p) => p.id !== res.prediction.id),
          ]);
          // Refresh real DB leaderboard
          const lbRes = await apiClient.getLeaderboard(selectedMatch.id);
          setLeaderboard(Array.isArray(lbRes) ? lbRes : lbRes.leaderboard);
          return { ok: true, message: `Submitted ${bucket} runs prediction for Over ${over}.` };
        } catch (err) {
          handleApiAuthError(err);
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Prediction rejected by server.',
          };
        }
      }

      if (!matchState?.currentScorecard) {
        return { ok: false, message: 'No active innings available.' };
      }
      const currentOverIndex = Math.floor(matchState.currentScorecard.legalBalls / 6);
      if (innings < matchState.activeInnings || over <= currentOverIndex + 1) {
        return { ok: false, message: `Over ${over} has already started and is locked.` };
      }

      const duplicate = predictions.some(
        (p) =>
          p.matchId === selectedMatch.id &&
          p.userId === user.id &&
          p.innings === innings &&
          p.over === over
      );
      if (duplicate) {
        return {
          ok: false,
          message: `You already locked a prediction for Over ${over} in Innings ${innings}.`,
        };
      }

      const record: PredictionRecord = {
        id: `pred-${selectedMatch.id}-${innings}-${over}`,
        matchId: selectedMatch.id,
        userId: user.id,
        innings,
        over,
        bucket,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      setPredictions((prev) => [record, ...prev]);
      return {
        ok: true,
        message: `Preview prediction locked: ${bucket} runs in Over ${over} (local only).`,
      };
    },
    [selectedMatch, matchState, user, token, predictions, dataMode, handleApiAuthError]
  );

  const remainingChatQuota = useMemo(() => {
    void chatQuotaTick;
    const now = Date.now();
    const recent = chatTimestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    return Math.max(0, RATE_LIMIT_MAX - recent.length);
  }, [chatTimestamps, chatQuotaTick]);

  const activeChatPagination = selectedMatch ? chatPaginationByMatch[selectedMatch.id] ?? null : null;

  const retryLoadChat = useCallback(async () => {
    if (dataMode !== 'live' || !selectedMatch) return;
    chatActionAbortRef.current?.abort();
    const controller = new AbortController();
    chatActionAbortRef.current = controller;

    setChatLoading(true);
    setChatError(null);
    try {
      const res = await apiClient.getChat(selectedMatch.id, {
        limit: CHAT_PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setChatMessages((prev) => [
        ...prev.filter((m) => m.matchId !== selectedMatch.id),
        ...mergeChatMessages([], res.messages),
      ]);
      setChatPaginationByMatch((prev) => ({ ...prev, [selectedMatch.id]: res.pagination }));
      setChatModeration(res.moderation);
    } catch (err) {
      if (isAbortError(err)) return;
      setChatError(
        isTimeoutError(err)
          ? 'Chat history took too long to load. Tap retry to try again.'
          : err instanceof Error
          ? err.message
          : 'Unable to load chat messages.'
      );
    } finally {
      if (chatActionAbortRef.current === controller) {
        chatActionAbortRef.current = null;
        setChatLoading(false);
      }
    }
  }, [dataMode, selectedMatch]);

  const loadOlderChat = useCallback(async () => {
    if (
      dataMode !== 'live' ||
      !selectedMatch ||
      chatLoadingOlder ||
      !activeChatPagination?.hasMore ||
      !activeChatPagination.nextBefore
    ) {
      return;
    }
    chatActionAbortRef.current?.abort();
    const controller = new AbortController();
    chatActionAbortRef.current = controller;

    setChatLoadingOlder(true);
    try {
      const res = await apiClient.getChat(selectedMatch.id, {
        limit: CHAT_PAGE_SIZE,
        before: activeChatPagination.nextBefore,
        beforeId: activeChatPagination.nextBeforeId ?? undefined,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setChatMessages((prev) => {
        const otherMatches = prev.filter((m) => m.matchId !== selectedMatch.id);
        const roomMsgs = prev.filter((m) => m.matchId === selectedMatch.id);
        return [...otherMatches, ...mergeChatMessages(res.messages, roomMsgs)];
      });
      setChatPaginationByMatch((prev) => ({ ...prev, [selectedMatch.id]: res.pagination }));
      setChatModeration(res.moderation);
    } catch (err) {
      if (isAbortError(err)) return;
      setChatError(
        isTimeoutError(err)
          ? 'Loading older messages timed out. Please try again.'
          : err instanceof Error
          ? err.message
          : 'Unable to load older chat messages.'
      );
    } finally {
      if (chatActionAbortRef.current === controller) {
        chatActionAbortRef.current = null;
        setChatLoadingOlder(false);
      }
    }
  }, [dataMode, selectedMatch, chatLoadingOlder, activeChatPagination]);

  const reconcileChat = useCallback(
    async (matchId?: string): Promise<ChatMessage[]> => {
      const targetId = matchId ?? selectedMatch?.id;
      if (dataMode !== 'live' || !targetId) return [];
      try {
        const res = await apiClient.getChat(targetId, { limit: CHAT_PAGE_SIZE });
        setChatMessages((prev) => {
          const otherMatches = prev.filter((m) => m.matchId !== targetId);
          const roomMsgs = prev.filter((m) => m.matchId === targetId);
          return [...otherMatches, ...mergeChatMessages(roomMsgs, res.messages)];
        });
        setChatModeration(res.moderation);
        return res.messages;
      } catch {
        return [];
      }
    },
    [dataMode, selectedMatch]
  );

  const sendChatMessage = useCallback(
    async (
      text: string,
      options: { clientMessageId?: string } = {}
    ): Promise<{
      ok: boolean;
      status?: number;
      code?: string;
      message?: string;
      reconciled?: boolean;
      deduplicated?: boolean;
    }> => {
      if (!selectedMatch) return { ok: false, message: 'No active match.' };
      if (!user || !token) {
        return { ok: false, status: 401, message: 'Please sign in to join match chat.' };
      }
      const trimmed = text.trim();
      if (!trimmed) {
        return { ok: false, status: 400, message: 'Message cannot be empty.' };
      }
      if (trimmed.length > CHAT_MAX_LENGTH) {
        return {
          ok: false,
          status: 400,
          message: `Keep messages under ${CHAT_MAX_LENGTH} characters.`,
        };
      }

      if (dataMode === 'live') {
        const startedAt = Date.now();
        try {
          const res = await apiClient.sendChat(
            selectedMatch.id,
            {
              text: trimmed,
              ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
            },
            token
          );
          setChatMessages((prev) => {
            const otherMatches = prev.filter((m) => m.matchId !== selectedMatch.id);
            const roomMsgs = prev.filter((m) => m.matchId === selectedMatch.id);
            return [...otherMatches, ...mergeChatMessages(roomMsgs, [res.message])];
          });
          if (res.moderation) {
            setChatModeration(res.moderation);
          }
          setChatError(null);
          if (!res.deduplicated) {
            setChatTimestamps((prev) => [
              ...prev.filter((t) => Date.now() - t < RATE_LIMIT_WINDOW_MS),
              Date.now(),
            ]);
          }
          return { ok: true, deduplicated: res.deduplicated };
        } catch (err) {
          if (isAbortError(err)) {
            return { ok: false, status: 0, code: 'REQUEST_ABORTED' };
          }
          if (isTimeoutError(err)) {
            const latest = await reconcileChat(selectedMatch.id);
            const delivered = latest.some(
              (m) =>
                m.userId === user.id &&
                m.text.trim() === trimmed &&
                new Date(m.createdAt).getTime() >= startedAt - 15_000
            );
            if (delivered) {
              setChatError(null);
              return { ok: true, reconciled: true };
            }
            return {
              ok: false,
              status: 408,
              code: 'REQUEST_TIMEOUT',
              message:
                'Delivery could not be confirmed yet. Check status before retrying — retrying uses the same message ID to prevent duplicates.',
            };
          }
          handleApiAuthError(err);
          const status = err instanceof ApiError ? err.status : 500;
          const code = err instanceof ApiError ? err.code : undefined;
          const message =
            err instanceof TypeError
              ? 'Network error — could not reach the server. Please check your connection and try again.'
              : err instanceof Error
              ? err.message
              : 'Unable to send message.';
          return {
            ok: false,
            status,
            code,
            message,
          };
        }
      }

      const now = Date.now();
      const recent = chatTimestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
      if (recent.length >= RATE_LIMIT_MAX) {
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Please wait a few seconds before sending another message.',
        };
      }

      const previewMsg: ChatMessage = {
        id: `chat-${now}-${Math.random().toString(36).slice(2, 7)}`,
        matchId: selectedMatch.id,
        userId: user.id,
        userName: user.name,
        userRole: user.role,
        text: trimmed,
        createdAt: new Date(now).toISOString(),
        moderationStatus: 'approved',
      };
      setChatTimestamps([...recent, now]);
      setChatMessages((prev) => [...prev, previewMsg]);
      return { ok: true };
    },
    [selectedMatch, user, token, dataMode, chatTimestamps, handleApiAuthError, reconcileChat]
  );

  const askMatchQuestion = useCallback(
    async (
      question: string,
      options: { signal?: AbortSignal } = {}
    ): Promise<AskMatchResponse> => {
      if (!selectedMatch) {
        return {
          answer: 'Select a match to ask questions about match statistics.',
          grounded: false,
          source: 'preview',
        };
      }
      const trimmed = question.trim();
      const targetMatchId = selectedMatch.id;
      const targetMode = dataMode;

      const response: AskMatchResponse =
        targetMode === 'live'
          ? await apiClient.askMatch(targetMatchId, { question: trimmed }, { signal: options.signal })
          : {
              ...buildPreviewGroundedAnswer(selectedMatch, activeBalls, trimmed),
              source: 'preview',
            };

      if (options.signal?.aborted) {
        throw new ApiError('Request cancelled', 0, 'REQUEST_ABORTED');
      }

      const item = createAskHistoryItem({
        matchId: targetMatchId,
        dataMode: targetMode,
        question: trimmed,
        response,
      });
      // Synchronously merge against both ref and sessionStorage and write immediately
      // so fast navigation right after response arrival can never drop the entry.
      const base =
        Object.keys(askHistoryRef.current).length > 0
          ? askHistoryRef.current
          : loadAskHistoryFromSession();
      const next = appendAskHistoryItem(base, item);
      saveAskHistoryToSession(next);
      askHistoryRef.current = next;
      setAskHistoryByKey(next);
      return response;
    },
    [selectedMatch, activeBalls, dataMode]
  );

  const clearAskHistory = useCallback(
    (matchId?: string, mode?: DataMode) => {
      const targetMatchId = matchId ?? selectedMatch?.id;
      const targetMode = mode ?? dataMode;
      if (!targetMatchId) return;
      const base =
        Object.keys(askHistoryRef.current).length > 0
          ? askHistoryRef.current
          : loadAskHistoryFromSession();
      const next = clearAskHistoryForMatch(base, targetMode, targetMatchId);
      saveAskHistoryToSession(next);
      askHistoryRef.current = next;
      setAskHistoryByKey(next);
    },
    [selectedMatch, dataMode]
  );

  const retryLoadCommentary = useCallback(async () => {
    if (dataMode !== 'live' || !selectedMatch) return;
    const targetMatchId = selectedMatch.id;
    const requestId = ++commentaryReqIdRef.current;
    setCommentaryLoading(true);
    setCommentaryError(null);
    try {
      const res = await apiClient.getCommentary(targetMatchId, { limit: COMMENTARY_LIMIT });
      if (commentaryReqIdRef.current !== requestId || activeMatchIdRef.current !== targetMatchId) {
        return;
      }
      const ceiling = lastSeqRef.current;
      setCommentaryByMatch((prev) => {
        const reconciled = reconcileCommentarySnapshot({
          existing: prev[targetMatchId] ?? [],
          incoming: res.commentary,
          matchId: targetMatchId,
          serverLastSeq: res.lastSeq,
          currentLastSeq: lastCommentarySeqRef.current,
          maxBallSeq: ceiling,
        });
        lastCommentarySeqRef.current = reconciled.lastSeq;
        return {
          ...prev,
          [targetMatchId]: reconciled.entries,
        };
      });
    } catch (err) {
      if (
        commentaryReqIdRef.current === requestId &&
        activeMatchIdRef.current === targetMatchId &&
        !isAbortError(err)
      ) {
        setCommentaryError(
          isTimeoutError(err)
            ? 'Commentary took too long to load. Please retry.'
            : 'Unable to load commentary right now.'
        );
      }
    } finally {
      if (commentaryReqIdRef.current === requestId) {
        setCommentaryLoading(false);
      }
    }
  }, [dataMode, selectedMatch]);

  const simulateDelivery = useCallback(
    async (req: SimulateBallRequest): Promise<{ ok: boolean; message: string }> => {
      if (!selectedMatch) {
        return { ok: false, message: 'No active match selected.' };
      }
      if (!user || !token || user.role !== 'admin') {
        return { ok: false, message: 'Admin role required to trigger manual deliveries.' };
      }

      if (dataMode === 'live') {
        try {
          const res = await apiClient.simulateBall(selectedMatch.id, req, token);
          setBallsByMatch((prev) => ({
            ...prev,
            [selectedMatch.id]: mergeBallsBySeq(prev[selectedMatch.id] ?? [], [res.ball]),
          }));
          setMatches((prev) =>
            prev.map((m) => (m.id === res.match.id ? res.match : m))
          );
          if (res.ball.seq > lastSeqRef.current) {
            lastSeqRef.current = res.ball.seq;
            setLastUpdatedSeq(res.ball.seq);
            wsClientRef.current?.advanceSeq(res.ball.seq);
          }
          return {
            ok: true,
            message:
              res.match.status === 'completed'
                ? `Published #${res.ball.seq} · ${res.match.resultText ?? 'Match completed'}`
                : res.match.status === 'innings_break'
                ? `Published #${res.ball.seq} · Innings break (Target ${res.match.targetScore})`
                : `Published delivery #${res.ball.seq}.`,
          };
        } catch (err) {
          handleApiAuthError(err);
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Simulation endpoint rejected request.',
          };
        }
      }

      if (!matchState?.currentScorecard) {
        return { ok: false, message: 'No active innings available.' };
      }

      const current = matchState.currentScorecard;
      const existing = ballsByMatch[selectedMatch.id] ?? [];
      const nextSeq = (existing[existing.length - 1]?.seq ?? 0) + 1;
      const completedInOver = current.legalBalls % 6;
      const overIndex = Math.floor(current.legalBalls / 6);

      const outcomePool: Array<NonNullable<SimulateBallRequest['outcome']>> = [
        'dot',
        'single',
        'double',
        'four',
        'six',
        'wicket',
        'wide',
        'noball',
      ];
      const chosen =
        req.outcome && req.outcome !== 'auto'
          ? req.outcome
          : outcomePool[nextSeq % outcomePool.length];

      let runsOffBat = 0;
      let extraRuns = 0;
      let extraType: ExtraType | null = null;
      let isLegal = true;
      let isWicket = false;
      let commentary = 'Defended cleanly back down the pitch.';

      if (chosen === 'single') {
        runsOffBat = 1;
        commentary = 'Guided calmly into the gap at deep cover for a single.';
      } else if (chosen === 'double') {
        runsOffBat = 2;
        commentary = 'Clipped wide of midwicket, sharp running brings back two.';
      } else if (chosen === 'four') {
        runsOffBat = 4;
        commentary = 'Crunched smoothly through extra cover — races away for four.';
      } else if (chosen === 'six') {
        runsOffBat = 6;
        commentary = 'Right in the slot and launched cleanly deep over long-on for six.';
      } else if (chosen === 'wicket') {
        isWicket = true;
        commentary = 'Mistimed lofted drive straight into safe hands at long-off.';
      } else if (chosen === 'wide') {
        isLegal = false;
        extraType = 'wide';
        extraRuns = 1;
        commentary = 'Drifts outside the tramline — umpire signals wide delivery.';
      } else if (chosen === 'noball') {
        isLegal = false;
        extraType = 'noball';
        extraRuns = 1;
        runsOffBat = 1;
        commentary = 'Front foot over the popping crease — no-ball plus a single taken.';
      }

      const newBall: BallEvent = {
        type: 'ball',
        seq: nextSeq,
        id: `${selectedMatch.id}-ball-${nextSeq}`,
        matchId: selectedMatch.id,
        innings: current.innings,
        over: overIndex,
        ballInOver: isLegal ? completedInOver + 1 : completedInOver,
        isLegal,
        battingTeam: current.battingTeam,
        bowlingTeam: current.bowlingTeam,
        striker: current.currentStriker ?? 'R. Pant',
        nonStriker: current.currentNonStriker ?? 'H. Pandya',
        bowler: current.currentBowler ?? 'P. Cummins',
        runsOffBat,
        extraRuns,
        totalRuns: runsOffBat + extraRuns,
        extraType,
        isBoundaryFour: runsOffBat === 4,
        isBoundarySix: runsOffBat === 6,
        isWicket,
        wicketType: isWicket ? 'caught' : null,
        dismissedBatter: isWicket ? current.currentStriker ?? 'R. Pant' : null,
        fielder: isWicket ? 'M. Marsh' : null,
        commentary,
        commentarySource: 'preview',
        timestamp: new Date().toISOString(),
      };

      const nextList = mergeBallsBySeq(existing, [newBall]);
      setBallsByMatch((prev) => ({
        ...prev,
        [selectedMatch.id]: nextList,
      }));
      setLastUpdatedSeq(newBall.seq);
      scoreCompletedPreviewPredictions(nextList, selectedMatch.id);
      const previewCommentary: LiveCommentaryRecord = {
        id: `preview-comm-${selectedMatch.id}-${newBall.seq}`,
        matchId: selectedMatch.id,
        ballSeq: newBall.seq,
        innings: newBall.innings,
        overNumber: newBall.over,
        contextLabel: `Over ${newBall.over}.${newBall.ballInOver} · ${newBall.battingTeam}`,
        commentary: newBall.commentary,
        source: 'fallback',
        createdAt: newBall.timestamp,
      };
      setCommentaryByMatch((prev) => ({
        ...prev,
        [selectedMatch.id]: mergeCommentaryBySeq(prev[selectedMatch.id] ?? [], [previewCommentary]),
      }));

      return {
        ok: true,
        message: `Preview delivery #${newBall.seq} added locally (not persisted to a database).`,
      };
    },
    [
      selectedMatch,
      matchState,
      user,
      token,
      dataMode,
      ballsByMatch,
      scoreCompletedPreviewPredictions,
      handleApiAuthError,
    ]
  );

  const matchPredictions = useMemo(
    () => predictions.filter((p) => !selectedMatch || p.matchId === selectedMatch.id),
    [predictions, selectedMatch]
  );

  const matchChatMessages = useMemo(
    () => chatMessages.filter((m) => !selectedMatch || m.matchId === selectedMatch.id),
    [chatMessages, selectedMatch]
  );

  const activeAskHistory = useMemo(
    () =>
      selectedMatch ? getAskHistoryForMatch(askHistoryByKey, dataMode, selectedMatch.id) : [],
    [askHistoryByKey, dataMode, selectedMatch]
  );

  const activeCommentary = useMemo(() => {
    if (!selectedMatch) return [];
    const raw = commentaryByMatch[selectedMatch.id] ?? [];
    if (dataMode === 'preview') {
      return mergeCommentaryBySeq([], raw, { matchId: selectedMatch.id });
    }
    const latestBallSeq =
      activeBalls.length > 0 ? activeBalls[activeBalls.length - 1].seq : 0;
    const maxBallSeq = Math.max(latestBallSeq, selectedMatch.lastSeq ?? 0);
    return mergeCommentaryBySeq([], raw, {
      matchId: selectedMatch.id,
      maxBallSeq,
      enforceMaxSeq: maxBallSeq > 0 || activeBalls.length === 0,
    });
  }, [commentaryByMatch, selectedMatch, dataMode, activeBalls]);

  const commentaryPendingState = useMemo(() => {
    void commentaryClockTick;
    return computePendingCommentaryState({
      dataMode,
      matchId: selectedMatch?.id,
      activeBalls,
      commentary: activeCommentary,
      nowMs: Date.now(),
    });
  }, [dataMode, selectedMatch, activeBalls, activeCommentary, commentaryClockTick]);

  const commentaryPendingBallSeq = commentaryPendingState.ballSeq;
  const commentaryPendingStatus = commentaryPendingState.status;

  // Bounded pending-state timeout + REST reconciliation so missed WebSocket events recover
  // automatically and slow/failed generations transition cleanly to "delayed" instead of hanging.
  useEffect(() => {
    if (dataMode !== 'live' || !backendAvailable || !selectedMatch || commentaryPendingBallSeq === null) {
      return;
    }

    const targetMatchId = selectedMatch.id;
    const latestBall = activeBalls[activeBalls.length - 1];
    const ballTimeMs = latestBall ? new Date(latestBall.timestamp).getTime() : Date.now();
    const safeBallTimeMs = Number.isFinite(ballTimeMs) && ballTimeMs > 0 ? ballTimeMs : Date.now();

    const timers: number[] = [];
    const controller = new AbortController();

    const syncLatestCommentary = () => {
      void apiClient
        .getCommentary(targetMatchId, { limit: COMMENTARY_LIMIT, signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted || activeMatchIdRef.current !== targetMatchId) return;
          const ceiling = lastSeqRef.current;
          setCommentaryByMatch((prev) => {
            const reconciled = reconcileCommentarySnapshot({
              existing: prev[targetMatchId] ?? [],
              incoming: res.commentary,
              matchId: targetMatchId,
              serverLastSeq: res.lastSeq,
              currentLastSeq: lastCommentarySeqRef.current,
              maxBallSeq: ceiling,
            });
            lastCommentarySeqRef.current = reconciled.lastSeq;
            return {
              ...prev,
              [targetMatchId]: reconciled.entries,
            };
          });
          setCommentaryError(null);
        })
        .catch((err) => {
          if (controller.signal.aborted || isAbortError(err)) return;
        });
    };

    const elapsed = Math.max(0, Date.now() - safeBallTimeMs);
    if (elapsed < 8_000) {
      timers.push(window.setTimeout(syncLatestCommentary, 8_000 - elapsed));
    }
    if (elapsed < 20_000) {
      timers.push(window.setTimeout(syncLatestCommentary, 20_000 - elapsed));
    }
    if (commentaryPendingStatus === 'generating') {
      const remainingToDelayed = Math.max(250, safeBallTimeMs + COMMENTARY_DELAYED_AFTER_MS - Date.now() + 50);
      timers.push(
        window.setTimeout(() => {
          setCommentaryClockTick((n) => n + 1);
        }, remainingToDelayed)
      );
    }

    return () => {
      controller.abort();
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [dataMode, backendAvailable, selectedMatch, commentaryPendingBallSeq, commentaryPendingStatus, activeBalls]);

  return {
    dataMode,
    liveError,
    switchToPreviewMode,
    retryLiveMode: loadLiveMatches,
    reconnectLiveStream,
    backendAvailable,
    streamStatus,
    streamDetail,
    previewViewState,
    setPreviewViewState,
    matches,
    selectedMatch,
    selectedMatchId,
    setSelectedMatchId,
    balls: activeBalls,
    matchState,
    lastUpdatedSeq,
    user,
    login,
    signup,
    logout,
    predictions: matchPredictions,
    predictionsLoading,
    predictionsError,
    submitPrediction,
    leaderboard,
    chatMessages: matchChatMessages,
    chatLoading,
    chatLoadingOlder,
    chatHasMore: activeChatPagination?.hasMore ?? false,
    chatError,
    chatModeration,
    remainingChatQuota,
    sendChatMessage,
    reconcileChat,
    loadOlderChat,
    retryLoadChat,
    commentary: activeCommentary,
    commentaryLoading,
    commentaryError,
    commentaryPendingBallSeq,
    commentaryPendingStatus,
    retryLoadCommentary,
    askHistory: activeAskHistory,
    askMatchQuestion,
    clearAskHistory,
    simulateDelivery,
  };
}

