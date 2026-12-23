import http from 'node:http';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import supertest from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type {
  BallEvent,
  MatchSummary,
  WebSocketInboundMessage,
} from '../../src/types/contract.ts';
import { createApp } from '../src/app.ts';
import * as dbModule from '../src/config/database.ts';
import { env } from '../src/config/env.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { attachMatchWebSocketHub, type MatchWsHub } from '../src/realtime/wsHub.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { commentaryRepository } from '../src/repositories/commentaryRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import { buildScoreboardSnapshot, planNextDelivery } from '../src/services/cricketSimulator.ts';
import { geminiQuota } from '../src/services/geminiQuota.ts';
import { matchService } from '../src/services/matchService.ts';

const noopPublisher = { publishBall: () => {} };

function makeMatch(overrides: Partial<MatchSummary> = {}): MatchSummary {
  return {
    id: 'load-test',
    title: 'India vs Australia',
    series: 'Reliability Series',
    format: 'T20I',
    venue: 'Wankhede',
    status: 'live',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'AUS won toss',
    startTime: '19:00 IST',
    teams: [
      { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
      { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
    ],
    targetScore: null,
    resultText: null,
    lastSeq: 0,
    currentInnings: 1,
    battingTeamCode: 'AUS',
    bowlingTeamCode: 'IND',
    ...overrides,
  };
}

function makeBallEvent(match: MatchSummary, existingBalls: BallEvent[], seq: number): BallEvent {
  const plan = planNextDelivery(match, existingBalls, seq, { outcome: 'single' }, () => 0.25);
  return {
    type: 'ball',
    seq: plan.ball.seq,
    id: `ball-${plan.ball.seq}`,
    matchId: plan.ball.matchId,
    innings: plan.ball.innings,
    over: plan.ball.overNumber,
    ballInOver: plan.ball.ballNumber,
    isLegal: plan.ball.isLegal,
    battingTeam: plan.ball.battingTeam,
    bowlingTeam: plan.ball.bowlingTeam,
    striker: plan.ball.striker,
    nonStriker: plan.ball.nonStriker,
    bowler: plan.ball.bowler,
    runsOffBat: plan.ball.runsBatter,
    extraRuns: plan.ball.runsExtras,
    totalRuns: plan.ball.totalRuns,
    extraType: plan.ball.extrasType ?? null,
    isBoundaryFour: plan.ball.runsBatter === 4 && !plan.ball.isWicket,
    isBoundarySix: plan.ball.runsBatter === 6 && !plan.ball.isWicket,
    isWicket: plan.ball.isWicket,
    wicketType: plan.ball.wicketType ?? null,
    dismissedBatter: plan.ball.dismissedPlayer ?? null,
    fielder: plan.ball.fielder ?? null,
    commentary: plan.ball.commentary,
    commentarySource: plan.ball.commentarySource,
    timestamp: new Date().toISOString(),
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 1000, reason: '' });
      return;
    }
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

function expectUpgradeRejected(url: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    ws.once('unexpected-response', (_req, res) => {
      settled = true;
      ws.terminate();
      resolve(res.statusCode ?? 0);
    });
    ws.once('open', () => {
      if (!settled) {
        settled = true;
        ws.close();
        reject(new Error(`Expected WebSocket upgrade rejection for ${url}, but connection opened`));
      }
    });
    ws.once('error', () => {
      // handled alongside unexpected-response
    });
  });
}

function startWsServer(limits?: { maxConnections?: number; maxConnectionsPerIp?: number }): Promise<{
  server: http.Server;
  hub: MatchWsHub;
  port: number;
  closeAll: () => Promise<void>;
}> {
  const server = http.createServer();
  const hub = attachMatchWebSocketHub(server, ['http://localhost:3000'], limits);
  setDeliveryPublisher(hub);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        hub,
        port,
        closeAll: async () => {
          setDeliveryPublisher(noopPublisher);
          await hub.close();
          await new Promise<void>((res) => server.close(() => res()));
        },
      });
    });
  });
}

describe('Phase 12 — Production Reliability, Security & 50-Client Load Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    geminiQuota.resetForTest();
  });

  afterEach(() => {
    setDeliveryPublisher(noopPublisher);
    vi.restoreAllMocks();
  });

  it('handles 50 concurrent WebSocket clients receiving live committed broadcasts (<1s latency, zero drops/dupes)', async () => {
    const match = makeMatch();
    const initialBalls: BallEvent[] = [];
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(0);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue(initialBalls);
    vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([]);

    const { hub, port, closeAll } = await startWsServer();
    const clients: WebSocket[] = [];
    const seenByClient = new Map<number, number[]>();
    const latenciesMs: number[] = [];

    try {
      const cpuStart = process.cpuUsage();
      const memBefore = process.memoryUsage();
      const clientCount = 50;
      const waves = 10;

      const syncedPromises: Promise<void>[] = [];
      for (let i = 0; i < clientCount; i += 1) {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=load-test&since=0`);
        clients.push(ws);
        seenByClient.set(i, []);
        syncedPromises.push(
          new Promise<void>((resolve, reject) => {
            ws.on('message', (raw) => {
              const msg = JSON.parse(raw.toString()) as WebSocketInboundMessage;
              if (msg.type === 'match_state' && msg.scoreboard.lastSeq === 0) {
                resolve();
              } else if (msg.type === 'ball') {
                seenByClient.get(i)!.push(msg.seq);
              }
            });
            ws.once('error', reject);
          })
        );
      }

      await Promise.all(syncedPromises);
      expect(hub.getSubscriberCount('load-test')).toBe(clientCount);

      const balls: BallEvent[] = [];
      for (let seq = 1; seq <= waves; seq += 1) {
        const ball = makeBallEvent(match, balls, seq);
        balls.push(ball);
        const updatedMatch: MatchSummary = { ...match, lastSeq: seq };
        const scoreboard = buildScoreboardSnapshot(updatedMatch, balls);

        const waveStart = performance.now();
        const waveReceived = clients.map(
          (ws) =>
            new Promise<void>((resolve) => {
              const handler = (raw: WebSocket.RawData) => {
                const msg = JSON.parse(raw.toString()) as WebSocketInboundMessage;
                if (msg.type === 'ball' && msg.seq === seq) {
                  latenciesMs.push(performance.now() - waveStart);
                  ws.off('message', handler);
                  resolve();
                }
              };
              ws.on('message', handler);
            })
        );

        hub.publishBall(ball, updatedMatch, scoreboard);
        await Promise.all(waveReceived);
      }

      for (let i = 0; i < clientCount; i += 1) {
        const seqs = seenByClient.get(i)!;
        expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      }

      const memAfter = process.memoryUsage();
      const cpuDelta = process.cpuUsage(cpuStart);
      const avgLatency = latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length;
      const p95Latency = percentile(latenciesMs, 95);
      const maxLatency = Math.max(...latenciesMs);

      console.info(
        '[load-test:ws-broadcast]',
        JSON.stringify({
          clients: clientCount,
          waves,
          totalDeliveries: latenciesMs.length,
          avgMs: Number(avgLatency.toFixed(2)),
          p95Ms: Number(p95Latency.toFixed(2)),
          maxMs: Number(maxLatency.toFixed(2)),
          heapDeltaMb: Number(((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024)).toFixed(2)),
          rssDeltaMb: Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2)),
          cpuUserMs: Number((cpuDelta.user / 1000).toFixed(2)),
          cpuSystemMs: Number((cpuDelta.system / 1000).toFixed(2)),
        })
      );

      expect(p95Latency).toBeLessThan(1000);
      expect(maxLatency).toBeLessThan(1000);

      // Disconnect cleanup verification
      await Promise.all(
        clients.map((ws) => {
          const closed = waitForClose(ws);
          ws.close();
          return closed;
        })
      );
      await new Promise((res) => setTimeout(res, 25));
      expect(hub.getSubscriberCount('load-test')).toBe(0);
    } finally {
      for (const ws of clients) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.terminate();
        }
      }
      await closeAll();
    }
  });

  it('replays 50 reconnecting clients with mixed cursors (0, partial, rollover) with zero gaps or duplicates', async () => {
    const match = makeMatch({ lastSeq: 8 });
    const history: BallEvent[] = [];
    for (let seq = 1; seq <= 8; seq += 1) {
      history.push(makeBallEvent(match, history, seq));
    }

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(8);
    vi.spyOn(ballRepository, 'listSince').mockImplementation(async (_mId, since) =>
      history.filter((b) => b.seq > since)
    );
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue(history);
    vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([]);

    const { port, closeAll } = await startWsServer();
    const cursors = [0, 2, 4, 6, 8, 99]; // 99 triggers rollover match_reset + replay from 0

    try {
      const results = await Promise.all(
        Array.from({ length: 50 }, (_, i) => {
          const cursor = cursors[i % cursors.length];
          return new Promise<{ cursor: number; seqs: number[]; sawReset: boolean }>((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=load-test&since=${cursor}`);
            const seqs: number[] = [];
            let sawReset = false;
            ws.on('message', (raw) => {
              const msg = JSON.parse(raw.toString()) as WebSocketInboundMessage;
              if (msg.type === 'match_reset') sawReset = true;
              if (msg.type === 'ball') seqs.push(msg.seq);
              if (msg.type === 'replay_end') {
                ws.close();
                resolve({ cursor, seqs, sawReset });
              }
            });
            ws.once('error', reject);
          });
        })
      );

      for (const r of results) {
        if (r.cursor === 99) {
          expect(r.sawReset).toBe(true);
          expect(r.seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        } else {
          expect(r.sawReset).toBe(false);
          const expected = history.filter((b) => b.seq > r.cursor).map((b) => b.seq);
          expect(r.seqs).toEqual(expected);
        }
      }
    } finally {
      await closeAll();
    }
  });

  it('prevents stale pre-reset balls from leaking if publishReset fires mid-replay', async () => {
    const preResetMatch = makeMatch({ lastSeq: 2 });
    const oldBalls: BallEvent[] = [];
    oldBalls.push(makeBallEvent(preResetMatch, oldBalls, 1));
    oldBalls.push(makeBallEvent(preResetMatch, oldBalls, 2));

    let releaseSecondFind!: (m: MatchSummary | null) => void;
    let findCalls = 0;
    vi.spyOn(matchRepository, 'findById').mockImplementation(async () => {
      findCalls += 1;
      if (findCalls === 1) return preResetMatch;
      return new Promise<MatchSummary | null>((resolve) => {
        releaseSecondFind = resolve;
      });
    });
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(2);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue(oldBalls);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue(oldBalls);
    vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([
      {
        id: 'c-old-2',
        matchId: 'load-test',
        ballSeq: 2,
        innings: 1,
        overNumber: 0,
        contextLabel: 'Old',
        commentary: 'Stale pre-reset commentary',
        source: 'fallback',
        createdAt: new Date().toISOString(),
      },
    ]);

    const { hub, port, closeAll } = await startWsServer();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=load-test&since=0`);
      const received: WebSocketInboundMessage[] = [];
      const replayDone = new Promise<void>((resolve) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as WebSocketInboundMessage;
          received.push(msg);
          if (msg.type === 'match_state') resolve();
        });
      });

      await waitForOpen(ws);
      await new Promise((r) => setTimeout(r, 25));

      const resetMatch = makeMatch({ lastSeq: 0, status: 'live' });
      hub.publishReset?.(resetMatch, buildScoreboardSnapshot(resetMatch, []));
      releaseSecondFind(resetMatch);

      await replayDone;
      await new Promise((r) => setTimeout(r, 25));

      expect(received.some((m) => m.type === 'match_reset')).toBe(true);
      expect(received.some((m) => m.type === 'ball')).toBe(false);
      expect(received.some((m) => m.type === 'commentary')).toBe(false);
      ws.close();
    } finally {
      await closeAll();
    }
  });

  it('delivers live balls published during async commentary replay with zero gaps or duplicates', async () => {
    const match = makeMatch({ lastSeq: 1 });
    const ball1 = makeBallEvent(match, [], 1);
    const ball2 = makeBallEvent({ ...match, lastSeq: 2 }, [ball1], 2);

    let releaseCommentary!: () => void;
    const commentaryStarted = new Promise<void>((resolve) => {
      vi.spyOn(commentaryRepository, 'listSince').mockImplementation(() => {
        resolve();
        return new Promise((res) => {
          releaseCommentary = () => res([]);
        });
      });
    });

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(1);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([ball1]);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([ball1]);

    const { hub, port, closeAll } = await startWsServer();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=load-test&since=0`);
      const ballSeqs: number[] = [];
      const gotBall2 = new Promise<void>((resolve) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as WebSocketInboundMessage;
          if (msg.type === 'ball') {
            ballSeqs.push(msg.seq);
            if (msg.seq === 2) resolve();
          }
        });
      });

      await waitForOpen(ws);
      await commentaryStarted;

      const updatedMatch = { ...match, lastSeq: 2 };
      hub.publishBall(ball2, updatedMatch, buildScoreboardSnapshot(updatedMatch, [ball1, ball2]));
      releaseCommentary();

      await gotBall2;
      await new Promise((r) => setTimeout(r, 25));

      expect(ballSeqs).toEqual([1, 2]);
      ws.close();
    } finally {
      await closeAll();
    }
  });

  it('enforces WebSocket Origin allowlist, matchId regex, since validation, and connection caps', async () => {
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(0);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([]);
    vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([]);

    const { port, closeAll } = await startWsServer({ maxConnections: 2, maxConnectionsPerIp: 2 });
    const openSockets: WebSocket[] = [];

    try {
      // Disallowed Origin -> 403
      const originStatus = await expectUpgradeRejected(
        `ws://127.0.0.1:${port}/ws?matchId=load-test&since=0`,
        { Origin: 'https://evil.example' }
      );
      expect(originStatus).toBe(403);

      // Invalid matchId characters -> close 1008
      const badMatchWs = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=../admin&since=0`);
      const badMatchClose = await waitForClose(badMatchWs);
      expect(badMatchClose.code).toBe(1008);

      // Negative since -> close 1008
      const badSinceWs = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=load-test&since=-5`);
      const badSinceClose = await waitForClose(badSinceWs);
      expect(badSinceClose.code).toBe(1008);

      // Fill connection cap (2) then verify 3rd is rejected with 503/429
      for (let i = 0; i < 2; i += 1) {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=load-test&since=0`);
        await waitForOpen(ws);
        openSockets.push(ws);
      }

      const capStatus = await expectUpgradeRejected(
        `ws://127.0.0.1:${port}/ws?matchId=load-test&since=0`
      );
      expect([429, 503]).toContain(capStatus);
    } finally {
      for (const ws of openSockets) ws.terminate();
      await closeAll();
    }
  });

  it('serves 50 concurrent REST requests with zero 5xx errors and enforces askLimiter (429)', async () => {
    const match = makeMatch({ lastSeq: 3 });
    const balls: BallEvent[] = [];
    for (let s = 1; s <= 3; s += 1) balls.push(makeBallEvent(match, balls, s));

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue(balls);
    vi.spyOn(commentaryRepository, 'listRecent').mockResolvedValue([]);

    const app = createApp();
    const request = supertest(app);

    const apiLatencies: number[] = [];
    const responses = await Promise.all(
      Array.from({ length: 50 }, async (_, idx) => {
        const start = performance.now();
        const path = idx % 2 === 0 ? '/api/matches/load-test' : '/api/matches/load-test/commentary';
        const res = await request.get(path);
        apiLatencies.push(performance.now() - start);
        return res;
      })
    );

    const statusCodes = responses.map((r) => r.status);
    expect(statusCodes.every((c) => c === 200)).toBe(true);
    console.info(
      '[load-test:rest-api]',
      JSON.stringify({
        requests: 50,
        p50Ms: Number(percentile(apiLatencies, 50).toFixed(2)),
        p95Ms: Number(percentile(apiLatencies, 95).toFixed(2)),
        maxMs: Number(Math.max(...apiLatencies).toFixed(2)),
        errors5xx: statusCodes.filter((c) => c >= 500).length,
      })
    );

    // Ask endpoint rate limiter: 12 allowed, 13th rejected with 429
    const askStatuses: number[] = [];
    for (let i = 0; i < 14; i += 1) {
      const res = await request
        .post('/api/matches/load-test/ask')
        .send({ question: 'Who is leading?' });
      askStatuses.push(res.status);
    }
    expect(askStatuses.slice(0, 12).every((c) => c !== 429)).toBe(true);
    expect(askStatuses.slice(12).every((c) => c === 429)).toBe(true);
  });

  it('enforces JWT integrity and admin role authorization on POST /api/matches/:id/simulate', async () => {
    const app = createApp();
    const request = supertest(app);

    // Expired JWT -> 401
    const expired = jwt.sign(
      { sub: 'u-admin', email: 'admin@test.local', name: 'Admin', role: 'admin' },
      env.jwtSecret,
      { algorithm: 'HS256', expiresIn: '-10s' }
    );
    const expRes = await request
      .post('/api/matches/load-test/simulate')
      .set('Authorization', `Bearer ${expired}`)
      .send({ outcome: 'single' });
    expect(expRes.status).toBe(401);

    // Tampered / wrong secret JWT -> 401
    const forged = jwt.sign(
      { sub: 'u-admin', email: 'admin@test.local', name: 'Admin', role: 'admin' },
      'wrong-secret-key-for-testing-purposes-12345',
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const forgedRes = await request
      .post('/api/matches/load-test/simulate')
      .set('Authorization', `Bearer ${forged}`)
      .send({ outcome: 'single' });
    expect(forgedRes.status).toBe(401);

    // Fan calling admin simulate route -> 403
    const fanToken = jwt.sign(
      { sub: 'u-fan', email: 'fan@test.local', name: 'Fan', role: 'fan' },
      env.jwtSecret,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const fanRes = await request
      .post('/api/matches/load-test/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ outcome: 'single' });
    expect(fanRes.status).toBe(403);
  });

  it('serializes concurrent simulateAutoTick via advisory lock and resets commentary budget on rollover', async () => {
    const completedMatch = makeMatch({ status: 'completed', lastSeq: 12 });
    const resetSpy = vi.spyOn(geminiQuota, 'resetMatchCommentaryBudget');
    let lockTaken = false;

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => {
      const fakeClient = { query: vi.fn(async () => ({ rows: [] })) } as unknown as Parameters<typeof fn>[0];
      return fn(fakeClient);
    });
    vi.spyOn(matchRepository, 'tryAcquireSimulatorLock').mockImplementation(async () => {
      if (lockTaken) return false;
      lockTaken = true;
      return true;
    });
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(completedMatch);
    vi.spyOn(ballRepository, 'deleteAllForMatchWithClient').mockResolvedValue(undefined);
    vi.spyOn(commentaryRepository, 'deleteAllForMatchWithClient').mockResolvedValue(undefined);
    vi.spyOn(matchRepository, 'updateState').mockResolvedValue({
      ...completedMatch,
      status: 'live',
      lastSeq: 0,
      currentInnings: 1,
    });

    const [a, b] = await Promise.all([
      matchService.simulateAutoTick('load-test', { loopOnComplete: true }),
      matchService.simulateAutoTick('load-test', { loopOnComplete: true }),
    ]);

    const actions = [a.action, b.action].sort();
    expect(actions).toEqual(['reset', 'skipped_locked']);
    expect(resetSpy).toHaveBeenCalledWith('load-test');
  });

  it('preserves original error and destroys PG client if ROLLBACK itself fails', async () => {
    const originalErr = new Error('write constraint boom');
    const rollbackErr = new Error('socket closed');
    const releaseMock = vi.fn();
    const prevUrl = env.databaseUrl;
    env.databaseUrl = 'postgresql://mock:mock@127.0.0.1:5432/mock';
    const mockClient = {
      query: vi.fn(async (sql: string) => {
        if (sql === 'ROLLBACK') throw rollbackErr;
        return { rows: [] };
      }),
      release: releaseMock,
    } as unknown as pg.PoolClient;
    vi.spyOn(pg.Pool.prototype, 'connect').mockImplementation((async () => mockClient) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(
        dbModule.withTransaction(async () => {
          throw originalErr;
        })
      ).rejects.toThrow('write constraint boom');

      expect(releaseMock).toHaveBeenCalledWith(rollbackErr);
      expect(dbModule.getPoolStats()).toEqual({
        totalCount: 0,
        idleCount: 0,
        waitingCount: 0,
      });
    } finally {
      await dbModule.closeDatabase();
      env.databaseUrl = prevUrl;
    }
  });
});
