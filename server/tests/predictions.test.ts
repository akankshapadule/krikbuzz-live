import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.ts';
import * as dbModule from '../src/config/database.ts';
import { env } from '../src/config/env.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { attachMatchWebSocketHub, type MatchWsHub } from '../src/realtime/wsHub.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { commentaryRepository } from '../src/repositories/commentaryRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import { predictionRepository } from '../src/repositories/predictionRepository.ts';
import { matchService } from '../src/services/matchService.ts';
import {
  classifyBucket,
  derivePredictionWindow,
  evaluateOverLifecycleAfterBall,
  scorePredictionBucket,
  validatePredictionTarget,
} from '../src/services/predictionEngine.ts';
import { MatchStreamClient } from '../../src/services/matchSocket.ts';
import type {
  BallEvent,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  WebSocketInboundMessage,
} from '../../src/types/contract.ts';

function makeMatch(overrides: Partial<MatchSummary> = {}): MatchSummary {
  return {
    id: 'demo',
    title: 'India vs Australia',
    series: '2nd T20I · Bilateral Series',
    format: 'T20I',
    venue: 'Wankhede Stadium, Mumbai',
    status: 'live',
    totalOvers: 20,
    inningsCount: 2,
    toss: 'Australia won the toss and elected to bat first',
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

function makeBall(overrides: Partial<BallEvent> & { seq: number; over: number }): BallEvent {
  return {
    type: 'ball',
    id: `b-${overrides.seq}`,
    matchId: 'demo',
    innings: 1,
    ballInOver: 1,
    isLegal: true,
    battingTeam: 'AUS',
    bowlingTeam: 'IND',
    striker: 'T. Head',
    nonStriker: 'M. Marsh',
    bowler: 'J. Bumrah',
    runsOffBat: 1,
    extraRuns: 0,
    totalRuns: 1,
    extraType: null,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Test ball',
    timestamp: new Date(1_700_000_000_000 + overrides.seq * 3000).toISOString(),
    ...overrides,
  };
}

function makeToken(role: 'fan' | 'admin', sub = role === 'admin' ? 'admin-1' : 'fan-1') {
  return jwt.sign(
    {
      sub,
      email: `${sub}@example.com`,
      name: role === 'admin' ? 'Match Admin' : 'Fan User',
      role,
    },
    env.jwtSecret,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

describe('Phase 8 Prediction Engine Rules (Over Locking, Extras & Scoring)', () => {
  it('scores all 9 (predicted, actual) bucket combinations accurately', () => {
    // Exact matches = 10
    expect(scorePredictionBucket('0-5', 0)).toEqual({ actualBucket: '0-5', points: 10 });
    expect(scorePredictionBucket('0-5', 5)).toEqual({ actualBucket: '0-5', points: 10 });
    expect(scorePredictionBucket('6-10', 6)).toEqual({ actualBucket: '6-10', points: 10 });
    expect(scorePredictionBucket('6-10', 10)).toEqual({ actualBucket: '6-10', points: 10 });
    expect(scorePredictionBucket('11+', 11)).toEqual({ actualBucket: '11+', points: 10 });
    expect(scorePredictionBucket('11+', 24)).toEqual({ actualBucket: '11+', points: 10 });

    // Adjacent (distance 1) = 3
    expect(scorePredictionBucket('6-10', 0)).toEqual({ actualBucket: '0-5', points: 3 });
    expect(scorePredictionBucket('6-10', 15)).toEqual({ actualBucket: '11+', points: 3 });
    expect(scorePredictionBucket('0-5', 7)).toEqual({ actualBucket: '6-10', points: 3 });
    expect(scorePredictionBucket('11+', 9)).toEqual({ actualBucket: '6-10', points: 3 });

    // Distant (distance 2) = 0
    expect(scorePredictionBucket('0-5', 11)).toEqual({ actualBucket: '11+', points: 0 });
    expect(scorePredictionBucket('11+', 3)).toEqual({ actualBucket: '0-5', points: 0 });
  });

  it('locks an over on its very first delivery even if it is a wide or no-ball, without counting extras as legal balls', () => {
    const match = makeMatch({ lastSeq: 1 });
    const wideOpeningBall = makeBall({
      seq: 1,
      over: 0, // Over 1
      ballInOver: 0,
      isLegal: false,
      extraType: 'wide',
      runsOffBat: 0,
      extraRuns: 1,
      totalRuns: 1,
    });

    const window = derivePredictionWindow(match, [wideOpeningBall]);
    expect(window.currentOver).toBe(1);
    expect(window.ballsInCurrentOver).toBe(0); // wide is NOT a legal ball
    expect(window.lockedOvers).toEqual([1]); // Over 1 IS locked immediately
    expect(window.nextOpenOver).toBe(2); // Next open over is Over 2

    // Over 1 rejected (409), Over 2 allowed
    expect(() => validatePredictionTarget(match, [wideOpeningBall], 1, 1)).toThrow(/locked/i);
    expect(() => validatePredictionTarget(match, [wideOpeningBall], 1, 2)).not.toThrow();
  });

  it('does not score an incomplete over and counts wides/no-balls in total runs when the 6th legal ball lands', () => {
    const ballsSoFar: BallEvent[] = [
      makeBall({ seq: 1, over: 0, ballInOver: 1, runsOffBat: 1, totalRuns: 1 }),
      makeBall({ seq: 2, over: 0, ballInOver: 1, isLegal: false, extraType: 'wide', runsOffBat: 0, extraRuns: 1, totalRuns: 1 }),
      makeBall({ seq: 3, over: 0, ballInOver: 2, runsOffBat: 4, totalRuns: 4, isBoundaryFour: true }),
      makeBall({ seq: 4, over: 0, ballInOver: 2, isLegal: false, extraType: 'noball', runsOffBat: 1, extraRuns: 1, totalRuns: 2 }),
      makeBall({ seq: 5, over: 0, ballInOver: 3, runsOffBat: 0, totalRuns: 0 }),
      makeBall({ seq: 6, over: 0, ballInOver: 4, runsOffBat: 1, totalRuns: 1 }),
      makeBall({ seq: 7, over: 0, ballInOver: 5, runsOffBat: 0, totalRuns: 0 }),
    ];

    // 5 legal balls + 2 extras = 7 deliveries -> NOT complete yet!
    const beforeComplete = evaluateOverLifecycleAfterBall(ballsSoFar[6], ballsSoFar);
    expect(beforeComplete.completedOver).toBeNull();
    expect(beforeComplete.lockedOver).toBeNull();

    // 6th legal ball (dot -> 0 runs): total runs = 1 + 1 + 4 + 2 + 0 + 1 + 0 + 2 = 11 -> bucket '11+'
    const finalBall = makeBall({ seq: 8, over: 0, ballInOver: 6, runsOffBat: 2, totalRuns: 2 });
    const afterComplete = evaluateOverLifecycleAfterBall(finalBall, [...ballsSoFar, finalBall]);
    expect(afterComplete.completedOver).toEqual({
      innings: 1,
      over: 1,
      actualRuns: 11,
      actualBucket: '11+',
    });

    // Opening ball of Over 2 locks Over 2
    const over2Ball1 = makeBall({ seq: 9, over: 1, ballInOver: 1, runsOffBat: 0, totalRuns: 0 });
    const over2Lock = evaluateOverLifecycleAfterBall(over2Ball1, [...ballsSoFar, finalBall, over2Ball1]);
    expect(over2Lock.lockedOver).toEqual({ innings: 1, over: 2 });
    expect(over2Lock.completedOver).toBeNull();
  });

  it('rejects wrong innings and completed matches properly', () => {
    const secondInningsMatch = makeMatch({ currentInnings: 2, status: 'live' });
    expect(() => validatePredictionTarget(secondInningsMatch, [], 1, 5)).toThrow(/already ended/i);

    const firstInningsMatch = makeMatch({ currentInnings: 1, status: 'live' });
    expect(() => validatePredictionTarget(firstInningsMatch, [], 2, 1)).toThrow(/not started yet/i);

    const completedMatch = makeMatch({ status: 'completed', resultText: 'IND won by 5 runs' });
    expect(() => validatePredictionTarget(completedMatch, [], 1, 20)).toThrow(/completed/i);
  });
});

describe('Phase 8 Prediction API RBAC, Concurrency & Leaderboard', () => {
  const app = createApp();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces auth (401), fan-only RBAC (403 for admin), bucket validation (400), and prevents userId spoofing', async () => {
    const unauth = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(unauth.status).toBe(401);

    const adminRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${makeToken('admin')}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(adminRes.status).toBe(403);

    const badBucket = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${makeToken('fan')}`)
      .send({ innings: 1, over: 2, bucket: '99-100' });
    expect(badBucket.status).toBe(400);

    // Valid fan prediction ignores spoofed userId in request body
    const match = makeMatch();
    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => fn({} as PoolClient));
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'listAllForMatchWithClient').mockResolvedValue([]);
    const createSpy = vi
      .spyOn(predictionRepository, 'createWithClient')
      .mockImplementation(async (_c, input) => ({
        id: 'pred-spoof-check',
        ...input,
        status: 'pending',
        createdAt: new Date().toISOString(),
      }));

    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${makeToken('fan', 'real-fan-id')}`)
      .send({ innings: 1, over: 2, bucket: '6-10', userId: 'spoofed-other-user' });

    expect(res.status).toBe(201);
    expect(createSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: 'real-fan-id' })
    );
    expect(res.body.prediction.userId).toBe('real-fan-id');
  });

  it('returns 409 for locked over, wrong innings, and concurrent duplicate predictions', async () => {
    const match = makeMatch({ currentInnings: 1 });
    const over1Ball = makeBall({ seq: 1, over: 0 });
    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => fn({} as PoolClient));
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'listAllForMatchWithClient').mockResolvedValue([over1Ball]);

    const lockedRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${makeToken('fan')}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(lockedRes.status).toBe(409);

    // Concurrent duplicate inserts: first succeeds, second hits PG 23505 -> 409
    let count = 0;
    vi.spyOn(predictionRepository, 'createWithClient').mockImplementation(async (_c, input) => {
      count += 1;
      if (count > 1) {
        throw Object.assign(new Error('duplicate key value'), { code: '23505' });
      }
      return {
        id: 'pred-first',
        ...input,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
    });

    const token = makeToken('fan');
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${token}`)
        .send({ innings: 1, over: 2, bucket: '6-10' }),
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${token}`)
        .send({ innings: 1, over: 2, bucket: '6-10' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('GET /api/matches/:id/predictions derives locked status and preserves scored history across restarts/resets', async () => {
    const match = makeMatch({ lastSeq: 1 });
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([makeBall({ seq: 1, over: 0 })]);
    vi.spyOn(predictionRepository, 'listByMatchAndUser').mockResolvedValue([
      {
        id: 'p-scored',
        matchId: 'demo',
        userId: 'fan-1',
        innings: 1,
        over: 1,
        bucket: '6-10',
        status: 'scored',
        actualRuns: 8,
        actualBucket: '6-10',
        pointsAwarded: 10,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'p-open',
        matchId: 'demo',
        userId: 'fan-1',
        innings: 1,
        over: 2,
        bucket: '0-5',
        status: 'pending',
        createdAt: '2026-01-01T00:00:05.000Z',
      },
    ]);

    const res = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${makeToken('fan', 'fan-1')}`);
    expect(res.status).toBe(200);
    expect(res.body.predictions[0].status).toBe('scored');
    expect(res.body.predictions[0].pointsAwarded).toBe(10);
    expect(res.body.predictions[1].status).toBe('pending');
    expect(res.body.window.nextOpenOver).toBe(2);
  });

  it('GET /api/matches/:id/leaderboard exposes no emails/secrets and respects pagination', async () => {
    const match = makeMatch();
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    const lbSpy = vi.spyOn(predictionRepository, 'getLeaderboard').mockResolvedValue([
      {
        rank: 1,
        userId: 'u-1',
        name: 'Aarav',
        points: 20,
        exactHits: 2,
        adjacentHits: 0,
        predictionsCount: 2,
        streak: 0,
      },
      {
        rank: 2,
        userId: 'u-2',
        name: 'Maya',
        points: 13,
        exactHits: 1,
        adjacentHits: 1,
        predictionsCount: 2,
        streak: 0,
      },
    ]);

    const res = await request(app).get('/api/matches/demo/leaderboard?limit=10&offset=0');
    expect(res.status).toBe(200);
    expect(lbSpy).toHaveBeenCalledWith('demo', 10, 0);
    expect(res.body.leaderboard).toHaveLength(2);
    expect(res.body.leaderboard[0].email).toBeUndefined();
    expect(res.body.leaderboard[0].password_hash).toBeUndefined();
  });
});

describe('Phase 8 Auto-Scoring Integration, Reset History Preservation & WebSocket Events', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scores completed over once inside the simulator transaction and emits events strictly AFTER commit', async () => {
    const events: string[] = [];
    const match = makeMatch();
    const firstFiveBalls: BallEvent[] = [1, 2, 3, 4, 5].map((n) =>
      makeBall({ seq: n, over: 0, ballInOver: n, runsOffBat: 1, totalRuns: 1 })
    );
    const storedPredictions: PredictionRecord[] = [
      {
        id: 'p1',
        matchId: 'demo',
        userId: 'u1',
        innings: 1,
        over: 1,
        bucket: '6-10',
        status: 'pending',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const leaderboardSnapshot: LeaderboardEntry[] = [
      {
        rank: 1,
        userId: 'u1',
        name: 'Aarav',
        points: 10,
        exactHits: 1,
        adjacentHits: 0,
        predictionsCount: 1,
        streak: 0,
      },
    ];

    setDeliveryPublisher({
      publishBall: (b) => events.push(`ws:ball:${b.seq}`),
      publishPredictionLocked: (_m, _i, over) => events.push(`ws:locked:${over}`),
      publishPredictionScored: (e) => events.push(`ws:scored:${e.over}:${e.actualRuns}:${e.actualBucket}`),
      publishLeaderboardUpdated: () => events.push('ws:leaderboard'),
    });

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => {
      events.push('tx:begin');
      const r = await fn({} as PoolClient);
      events.push('tx:commit');
      return r;
    });
    vi.spyOn(matchRepository, 'tryAcquireSimulatorLock').mockResolvedValue(true);
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'getLatestBallTimestampWithClient').mockResolvedValue(
      new Date(Date.now() - 5000)
    );
    vi.spyOn(ballRepository, 'listAllForMatchWithClient').mockResolvedValue(firstFiveBalls);
    vi.spyOn(ballRepository, 'getNextSeq').mockResolvedValue(6);
    vi.spyOn(ballRepository, 'insertWithClient').mockImplementation(async (_c, b) => {
      events.push(`db:ball:${b.seq}`);
      return makeBall({
        seq: b.seq,
        over: b.overNumber,
        ballInOver: b.ballNumber,
        isLegal: b.isLegal,
        runsOffBat: b.runsBatter,
        extraRuns: b.runsExtras,
        totalRuns: b.totalRuns,
      });
    });
    vi.spyOn(matchRepository, 'updateState').mockImplementation(async (_c, _id, patch, lastSeq) => ({
      ...match,
      ...patch,
      lastSeq,
    }));
    vi.spyOn(predictionRepository, 'scoreOverWithClient').mockImplementation(
      async (_c, _m, _i, over, actualRuns, actualBucket: PredictionBucket) => {
        const unscored = storedPredictions.filter((p) => p.over === over && p.status !== 'scored');
        for (const p of unscored) {
          const scored = scorePredictionBucket(p.bucket, actualRuns);
          p.status = 'scored';
          p.actualRuns = actualRuns;
          p.actualBucket = actualBucket;
          p.pointsAwarded = scored.points;
        }
        events.push(`db:score:${over}:${unscored.length}`);
        return unscored;
      }
    );
    vi.spyOn(predictionRepository, 'getLeaderboardWithClient').mockResolvedValue(leaderboardSnapshot);

    // 6th legal ball (four -> 5 + 4 = 9 runs -> bucket '6-10' -> 10 points!)
    const res = await matchService.simulateAutoTick('demo', { rng: () => 0.75 });
    expect(res.action).toBe('simulated');
    expect(storedPredictions[0].pointsAwarded).toBe(10);
    expect(events).toEqual([
      'tx:begin',
      'db:ball:6',
      'db:score:1:1',
      'tx:commit',
      'ws:ball:6',
      'ws:scored:1:9:6-10',
      'ws:leaderboard',
    ]);

    // Running reset on completed match NEVER touches prediction history
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(
      makeMatch({ status: 'completed' })
    );
    vi.spyOn(ballRepository, 'deleteAllForMatchWithClient').mockResolvedValue();
    const deleteCommentarySpy = vi
      .spyOn(commentaryRepository, 'deleteAllForMatchWithClient')
      .mockResolvedValue();
    await matchService.simulateAutoTick('demo', { loopOnComplete: true });
    expect(deleteCommentarySpy).toHaveBeenCalledTimes(1);
    expect(storedPredictions[0].status).toBe('scored');
    expect(storedPredictions[0].pointsAwarded).toBe(10);
  });

  it('broadcasts prediction events over WebSocket and MatchStreamClient processes them live', async () => {
    const server = http.createServer();
    const wsHub: MatchWsHub = attachMatchWebSocketHub(server, ['http://localhost:3000']);
    const match = makeMatch();

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(0);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([]);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const received: WebSocketInboundMessage[] = [];
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    let onMsgWaiter: ((msg: WebSocketInboundMessage) => void) | null = null;
    client.on('message', (d) => {
      const msg = JSON.parse(d.toString()) as WebSocketInboundMessage;
      received.push(msg);
      onMsgWaiter?.(msg);
    });

    await new Promise<void>((resolve, reject) => {
      client.on('error', reject);
      onMsgWaiter = (msg) => {
        if (msg.type === 'match_state') {
          onMsgWaiter = null;
          resolve();
        }
      };
    });

    const gotAll = new Promise<void>((resolve) => {
      onMsgWaiter = (msg) => {
        if (msg.type === 'leaderboard_updated') {
          onMsgWaiter = null;
          resolve();
        }
      };
    });

    wsHub.publishPredictionSubmitted?.('demo', 1, 2);
    wsHub.publishPredictionLocked?.('demo', 1, 2);
    wsHub.publishPredictionScored?.({
      matchId: 'demo',
      innings: 1,
      over: 2,
      actualRuns: 8,
      actualBucket: classifyBucket(8),
      scoredCount: 1,
    });
    wsHub.publishLeaderboardUpdated?.('demo', [
      {
        rank: 1,
        userId: 'u1',
        name: 'Aarav',
        points: 10,
        exactHits: 1,
        adjacentHits: 0,
        predictionsCount: 1,
        streak: 0,
      },
    ]);

    await gotAll;
    const types = received.map((m) => m.type);
    expect(types).toContain('prediction_submitted');
    expect(types).toContain('prediction_locked');
    expect(types).toContain('prediction_scored');
    expect(types).toContain('leaderboard_updated');

    // Verify frontend MatchStreamClient dispatches all 4 events cleanly
    const seen: string[] = [];
    const stream = new MatchStreamClient({
      matchId: 'demo',
      getLastSeq: () => 0,
      onBalls: () => undefined,
      onPredictionSubmitted: (_i, over) => seen.push(`submitted:${over}`),
      onPredictionLocked: (_i, over) => seen.push(`locked:${over}`),
      onPredictionScored: (_i, over, details) => seen.push(`scored:${over}:${details?.actualRuns}`),
      onLeaderboardUpdated: (lb) => seen.push(`lb:${lb[0]?.points}`),
      onStatusChange: () => undefined,
    });
    for (const msg of received) {
      stream.handleMessage(msg);
    }
    expect(seen).toEqual(['submitted:2', 'locked:2', 'scored:2:8', 'lb:10']);

    client.close();
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
