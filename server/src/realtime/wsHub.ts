import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { env } from '../config/env.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import { commentaryRepository } from '../repositories/commentaryRepository.ts';
import { matchRepository } from '../repositories/matchRepository.ts';
import { buildScoreboardSnapshot } from '../services/cricketSimulator.ts';
import type { CommittedDeliveryPublisher } from './broadcaster.ts';
import type {
  BallEvent,
  LiveCommentaryRecord,
  MatchSummary,
  ScoreboardSnapshot,
  WebSocketInboundMessage,
} from '../../../src/types/contract.ts';

interface QueuedLiveEvent {
  ball: BallEvent;
  match: MatchSummary;
  scoreboard: ScoreboardSnapshot;
}

interface SubscribedClient {
  socket: WebSocket;
  matchId: string;
  clientIp: string;
  replaying: boolean;
  lastSentSeq: number;
  liveQueue: QueuedLiveEvent[];
  commentaryQueue: LiveCommentaryRecord[];
  isAlive: boolean;
}

export interface WsHubLimits {
  maxConnections?: number;
  maxConnectionsPerIp?: number;
}

export interface MatchWsHub extends CommittedDeliveryPublisher {
  close(): Promise<void>;
  getSubscriberCount(matchId?: string): number;
}

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const REPLAY_BATCH_SIZE = 1000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_REPLAY_QUEUE = 500;
const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB backpressure ceiling per client
const DEFAULT_MAX_WS_CONNECTIONS = 500;
const DEFAULT_MAX_WS_CONNECTIONS_PER_IP = 60;
const CLOSE_FORCE_TERMINATE_MS = 2_000;

function extractClientIp(headers: Record<string, string | string[] | undefined>, remoteAddress?: string): string {
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    // Behind a single trusted reverse proxy, the rightmost entry is proxy-appended.
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }
  return remoteAddress ?? 'unknown';
}

function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return true;
  const normalized = origin.trim().replace(/\/+$/, '');
  return allowedOrigins.includes(normalized);
}

function safeSendRaw(socket: WebSocket, serialized: string): boolean {
  if (socket.readyState !== WebSocket.OPEN) {
    return false;
  }
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
    socket.terminate();
    return false;
  }
  socket.send(serialized);
  return true;
}

function safeSend(socket: WebSocket, payload: WebSocketInboundMessage): boolean {
  if (socket.readyState !== WebSocket.OPEN) {
    return false;
  }
  return safeSendRaw(socket, JSON.stringify(payload));
}

export function attachMatchWebSocketHub(
  httpServer: HttpServer,
  allowedOrigins: string[] = env.clientOrigins,
  limits: WsHubLimits = {}
): MatchWsHub {
  const maxConnections = limits.maxConnections ?? DEFAULT_MAX_WS_CONNECTIONS;
  const maxConnectionsPerIp = limits.maxConnectionsPerIp ?? DEFAULT_MAX_WS_CONNECTIONS_PER_IP;

  const rooms = new Map<string, Set<SubscribedClient>>();
  const connectionsByIp = new Map<string, number>();
  const resetEpochs = new Map<string, number>();
  let totalConnections = 0;

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: 16 * 1024,
    verifyClient: ({ origin, req }, callback) => {
      if (!isOriginAllowed(origin, allowedOrigins)) {
        callback(false, 403, 'Origin not permitted by WebSocket policy.');
        return;
      }
      if (totalConnections >= maxConnections) {
        callback(false, 503, 'WebSocket server capacity reached.');
        return;
      }
      const clientIp = extractClientIp(req.headers, req.socket.remoteAddress);
      if ((connectionsByIp.get(clientIp) ?? 0) >= maxConnectionsPerIp) {
        callback(false, 429, 'Too many WebSocket connections from this IP.');
        return;
      }
      callback(true);
    },
  });

  const addClient = (client: SubscribedClient) => {
    let set = rooms.get(client.matchId);
    if (!set) {
      set = new Set();
      rooms.set(client.matchId, set);
    }
    if (!set.has(client)) {
      set.add(client);
      totalConnections += 1;
      connectionsByIp.set(client.clientIp, (connectionsByIp.get(client.clientIp) ?? 0) + 1);
    }
  };

  const removeClient = (client: SubscribedClient) => {
    const set = rooms.get(client.matchId);
    if (!set || !set.has(client)) return;
    set.delete(client);
    if (set.size === 0) {
      rooms.delete(client.matchId);
    }
    totalConnections = Math.max(0, totalConnections - 1);
    const nextIpCount = (connectionsByIp.get(client.clientIp) ?? 1) - 1;
    if (nextIpCount <= 0) {
      connectionsByIp.delete(client.clientIp);
    } else {
      connectionsByIp.set(client.clientIp, nextIpCount);
    }
  };

  const heartbeat = setInterval(() => {
    for (const set of rooms.values()) {
      for (const client of set) {
        if (!client.isAlive) {
          client.socket.terminate();
          removeClient(client);
          continue;
        }
        client.isAlive = false;
        if (client.socket.readyState === WebSocket.OPEN) {
          client.socket.ping();
        }
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  wss.on('connection', (socket, req) => {
    const rawUrl = req.url ?? '/ws';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
    } catch {
      safeSend(socket, { type: 'error', message: 'Invalid WebSocket request URL.' });
      socket.close(1008, 'Invalid URL');
      return;
    }

    const matchId = (parsedUrl.searchParams.get('matchId') ?? '').trim();
    if (!MATCH_ID_PATTERN.test(matchId)) {
      safeSend(socket, { type: 'error', message: 'Query parameter matchId is invalid.' });
      socket.close(1008, 'Invalid matchId');
      return;
    }

    const rawSince = parsedUrl.searchParams.get('since') ?? '0';
    const sinceSeq = Number(rawSince);
    if (!Number.isInteger(sinceSeq) || sinceSeq < 0 || !Number.isSafeInteger(sinceSeq)) {
      safeSend(socket, { type: 'error', message: 'Query parameter since must be a non-negative integer.' });
      socket.close(1008, 'Invalid since');
      return;
    }

    const rawCommentarySince = parsedUrl.searchParams.get('commentarySince');
    let commentarySinceSeq: number | null = null;
    if (rawCommentarySince !== null && rawCommentarySince.trim() !== '') {
      const parsedCommentarySince = Number(rawCommentarySince);
      if (
        !Number.isInteger(parsedCommentarySince) ||
        parsedCommentarySince < 0 ||
        !Number.isSafeInteger(parsedCommentarySince)
      ) {
        safeSend(socket, {
          type: 'error',
          message: 'Query parameter commentarySince must be a non-negative integer.',
        });
        socket.close(1008, 'Invalid commentarySince');
        return;
      }
      commentarySinceSeq = parsedCommentarySince;
    }

    const clientIp = extractClientIp(req.headers, req.socket.remoteAddress);
    if (totalConnections >= maxConnections || (connectionsByIp.get(clientIp) ?? 0) >= maxConnectionsPerIp) {
      safeSend(socket, { type: 'error', message: 'WebSocket connection limit reached.' });
      socket.close(1013, 'Connection limit reached');
      return;
    }

    const startResetEpoch = resetEpochs.get(matchId) ?? 0;
    const client: SubscribedClient = {
      socket,
      matchId,
      clientIp,
      replaying: true,
      lastSentSeq: sinceSeq,
      liveQueue: [],
      commentaryQueue: [],
      isAlive: true,
    };

    // Register BEFORE awaiting PostgreSQL replay so live broadcasts arriving during replay
    // are buffered and flushed strictly in ascending order with zero gaps or duplicates.
    addClient(client);

    socket.on('pong', () => {
      client.isAlive = true;
    });

    socket.on('close', () => {
      removeClient(client);
    });

    socket.on('error', () => {
      removeClient(client);
    });

    void (async () => {
      try {
        const match = await matchRepository.findById(matchId);
        if (!match) {
          safeSend(socket, { type: 'error', message: `Match "${matchId}" was not found.` });
          socket.close(1008, 'Match not found');
          removeClient(client);
          return;
        }

        let effectiveSinceSeq = sinceSeq;
        const currentMaxSeq = await ballRepository.getMaxSeq(matchId);
        let rolledOver = false;
        if (sinceSeq > currentMaxSeq) {
          effectiveSinceSeq = 0;
          rolledOver = true;
        }

        const replayed: BallEvent[] = [];
        let cursor = effectiveSinceSeq;
        while (true) {
          const batch = await ballRepository.listSince(matchId, cursor, REPLAY_BATCH_SIZE);
          if (batch.length === 0) break;
          replayed.push(...batch);
          cursor = batch[batch.length - 1].seq;
          if (batch.length < REPLAY_BATCH_SIZE) break;
        }

        if (socket.readyState !== WebSocket.OPEN) {
          removeClient(client);
          return;
        }

        const latestMatch = (await matchRepository.findById(matchId)) ?? match;
        const snapshotBalls =
          effectiveSinceSeq === 0 ? replayed : await ballRepository.listAllForMatch(matchId);
        if (socket.readyState !== WebSocket.OPEN) {
          removeClient(client);
          return;
        }
        const currentScoreboard = buildScoreboardSnapshot(latestMatch, snapshotBalls);

        const resetOccurredMidReplay = (resetEpochs.get(matchId) ?? 0) !== startResetEpoch;
        const effectiveReplayed = resetOccurredMidReplay ? [] : replayed;
        const effectiveScoreboard = resetOccurredMidReplay
          ? buildScoreboardSnapshot(latestMatch, [])
          : currentScoreboard;
        if (resetOccurredMidReplay) {
          effectiveSinceSeq = 0;
          rolledOver = true;
        }

        if (rolledOver) {
          safeSend(socket, {
            type: 'match_reset',
            matchId,
            match: latestMatch,
            scoreboard: buildScoreboardSnapshot(latestMatch, []),
          });
          client.lastSentSeq = 0;
        }

        safeSend(socket, {
          type: 'replay_start',
          matchId,
          fromSeq: effectiveSinceSeq,
          count: effectiveReplayed.length,
        });

        let maxReplaySeq = effectiveSinceSeq;
        for (const ball of effectiveReplayed) {
          if (ball.seq > maxReplaySeq) {
            safeSend(socket, ball);
            maxReplaySeq = ball.seq;
          }
        }

        safeSend(socket, {
          type: 'replay_end',
          matchId,
          lastSeq: maxReplaySeq,
        });

        client.lastSentSeq = maxReplaySeq;

        // Flush authoritative current state summary for matches with no new balls or status updates
        safeSend(socket, {
          type: 'match_state',
          matchId,
          match: latestMatch,
          scoreboard: effectiveScoreboard,
        });

        const flushLiveQueue = () => {
          const pending = client.liveQueue
            .filter((item) => item.ball.seq > client.lastSentSeq)
            .sort((a, b) => a.ball.seq - b.ball.seq);
          client.liveQueue = [];

          for (const item of pending) {
            if (item.ball.seq > client.lastSentSeq) {
              safeSend(socket, item.ball);
              safeSend(socket, {
                type: 'match_state',
                matchId: item.ball.matchId,
                match: item.match,
                scoreboard: item.scoreboard,
              });
              client.lastSentSeq = item.ball.seq;
            }
          }
        };

        // Flush any live deliveries committed while replay was running (strictly ascending, deduped)
        flushLiveQueue();

        // Replay missed AI/fallback commentary entries safely without ever blocking ball streaming
        const effectiveCommentarySince = rolledOver
          ? 0
          : commentarySinceSeq !== null
          ? commentarySinceSeq > currentMaxSeq
            ? 0
            : commentarySinceSeq
          : effectiveSinceSeq;
        const sentCommentarySeqs = new Set<number>();
        if (typeof commentaryRepository.listSince === 'function') {
          try {
            const missedCommentary = await commentaryRepository.listSince(
              matchId,
              effectiveCommentarySince,
              200
            );
            if (socket.readyState !== WebSocket.OPEN) {
              removeClient(client);
              return;
            }
            const resetByNow = (resetEpochs.get(matchId) ?? 0) !== startResetEpoch;
            if (!resetByNow) {
              const missedCeiling = Math.max(currentMaxSeq, client.lastSentSeq);
              for (const entry of missedCommentary) {
                if (
                  entry.matchId === matchId &&
                  entry.ballSeq <= missedCeiling &&
                  !sentCommentarySeqs.has(entry.ballSeq)
                ) {
                  safeSend(socket, { type: 'commentary', matchId, commentary: entry });
                  sentCommentarySeqs.add(entry.ballSeq);
                }
              }
            }
          } catch (commentaryErr) {
            console.warn(
              '[ws] Commentary replay failed (non-fatal):',
              commentaryErr instanceof Error ? commentaryErr.message : 'Unknown error'
            );
          }
        }

        if (socket.readyState !== WebSocket.OPEN) {
          removeClient(client);
          return;
        }

        // Flush any live deliveries queued while awaiting commentary replay (no await before replaying = false)
        flushLiveQueue();

        const resetBeforeFinish = (resetEpochs.get(matchId) ?? 0) !== startResetEpoch;
        const commentaryCeiling = resetBeforeFinish
          ? client.lastSentSeq
          : Math.max(currentMaxSeq, client.lastSentSeq);
        const pendingCommentary = client.commentaryQueue
          .filter(
            (entry) =>
              entry.matchId === matchId &&
              entry.ballSeq <= commentaryCeiling &&
              !sentCommentarySeqs.has(entry.ballSeq)
          )
          .sort((a, b) => a.ballSeq - b.ballSeq);
        client.commentaryQueue = [];
        for (const entry of pendingCommentary) {
          if (!sentCommentarySeqs.has(entry.ballSeq)) {
            safeSend(socket, { type: 'commentary', matchId, commentary: entry });
            sentCommentarySeqs.add(entry.ballSeq);
          }
        }

        client.replaying = false;
      } catch (err) {
        console.error(
          '[ws] Replay initialization failed:',
          err instanceof Error ? err.message : 'Unknown error'
        );
        if (socket.readyState === WebSocket.OPEN) {
          safeSend(socket, { type: 'error', message: 'Unable to synchronize match stream.' });
          socket.close(1011, 'Replay error');
        }
        removeClient(client);
      }
    })();
  });

  const publishBall = (ball: BallEvent, match: MatchSummary, scoreboard: ScoreboardSnapshot) => {
    const set = rooms.get(ball.matchId);
    if (!set || set.size === 0) return;

    let ballRaw: string | null = null;
    let stateRaw: string | null = null;

    for (const client of Array.from(set)) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }
      if (client.replaying) {
        if (client.liveQueue.length >= MAX_REPLAY_QUEUE) {
          client.socket.close(1011, 'Replay buffer overflow');
          removeClient(client);
          continue;
        }
        client.liveQueue.push({ ball, match, scoreboard });
        continue;
      }
      if (ball.seq <= client.lastSentSeq) {
        continue;
      }
      if (ballRaw === null) {
        ballRaw = JSON.stringify(ball);
        stateRaw = JSON.stringify({
          type: 'match_state',
          matchId: ball.matchId,
          match,
          scoreboard,
        } satisfies WebSocketInboundMessage);
      }
      if (!safeSendRaw(client.socket, ballRaw) || !safeSendRaw(client.socket, stateRaw!)) {
        removeClient(client);
        continue;
      }
      client.lastSentSeq = ball.seq;
    }
  };

  const broadcastToRoom = (matchId: string, payload: WebSocketInboundMessage) => {
    const set = rooms.get(matchId);
    if (!set || set.size === 0) return;

    const raw = JSON.stringify(payload);
    for (const client of Array.from(set)) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }
      if (!safeSendRaw(client.socket, raw)) {
        removeClient(client);
      }
    }
  };

  const publishReset = (match: MatchSummary, scoreboard: ScoreboardSnapshot) => {
    resetEpochs.set(match.id, (resetEpochs.get(match.id) ?? 0) + 1);
    const set = rooms.get(match.id);
    if (!set || set.size === 0) return;

    const raw = JSON.stringify({
      type: 'match_reset',
      matchId: match.id,
      match,
      scoreboard,
    } satisfies WebSocketInboundMessage);

    for (const client of Array.from(set)) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }
      client.liveQueue = [];
      client.commentaryQueue = [];
      client.lastSentSeq = 0;
      if (!safeSendRaw(client.socket, raw)) {
        removeClient(client);
      }
    }
  };

  return {
    publishBall,
    publishReset,
    publishPredictionSubmitted(matchId, innings, over) {
      broadcastToRoom(matchId, { type: 'prediction_submitted', matchId, innings, over });
    },
    publishPredictionLocked(matchId, innings, over) {
      broadcastToRoom(matchId, { type: 'prediction_locked', matchId, innings, over });
    },
    publishPredictionScored(event) {
      broadcastToRoom(event.matchId, {
        type: 'prediction_scored',
        matchId: event.matchId,
        innings: event.innings,
        over: event.over,
        actualRuns: event.actualRuns,
        actualBucket: event.actualBucket,
        scoredCount: event.scoredCount,
      });
    },
    publishLeaderboardUpdated(matchId, leaderboard) {
      broadcastToRoom(matchId, { type: 'leaderboard_updated', matchId, leaderboard });
    },
    publishChatMessage(message) {
      broadcastToRoom(message.matchId, {
        type: 'chat',
        matchId: message.matchId,
        message,
      });
    },
    publishCommentary(commentary) {
      const set = rooms.get(commentary.matchId);
      if (!set || set.size === 0) return;

      let raw: string | null = null;
      for (const client of Array.from(set)) {
        if (client.socket.readyState !== WebSocket.OPEN) {
          removeClient(client);
          continue;
        }
        if (client.replaying) {
          if (client.commentaryQueue.length >= MAX_REPLAY_QUEUE) {
            client.commentaryQueue.shift();
          }
          client.commentaryQueue.push(commentary);
          continue;
        }
        if (raw === null) {
          raw = JSON.stringify({
            type: 'commentary',
            matchId: commentary.matchId,
            commentary,
          } satisfies WebSocketInboundMessage);
        }
        if (!safeSendRaw(client.socket, raw)) {
          removeClient(client);
        }
      }
    },
    getSubscriberCount(matchId?: string): number {
      if (matchId) return rooms.get(matchId)?.size ?? 0;
      let total = 0;
      for (const set of rooms.values()) total += set.size;
      return total;
    },
    close(): Promise<void> {
      clearInterval(heartbeat);
      const activeSockets: WebSocket[] = [];
      for (const set of rooms.values()) {
        for (const client of set) {
          activeSockets.push(client.socket);
          try {
            client.socket.close(1001, 'Server shutting down');
          } catch {
            // ignore closing error
          }
        }
      }
      rooms.clear();
      connectionsByIp.clear();
      totalConnections = 0;
      const forceTimer = setTimeout(() => {
        for (const s of activeSockets) {
          if (s.readyState !== WebSocket.CLOSED) {
            try {
              s.terminate();
            } catch {
              // ignore terminate error
            }
          }
        }
      }, CLOSE_FORCE_TERMINATE_MS);
      forceTimer.unref();
      return new Promise((resolve) => {
        wss.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
      });
    },
  };
}
