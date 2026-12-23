import http from 'node:http';
import type { PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import * as dbModule from '../src/config/database.ts';
import { loadConfig } from '../src/config/env.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { attachMatchWebSocketHub, type MatchWsHub } from '../src/realtime/wsHub.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { commentaryRepository } from '../src/repositories/commentaryRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import {
  AutoMatchSimulator,
  getAutoSimulator,
  resetAutoSimulatorSingletonForTests,
} from '../src/services/autoSimulator.ts';
import { buildScoreboardSnapshot } from '../src/services/cricketSimulator.ts';
import { computeSimulatorLockKey, matchService } from '../src/services/matchService.ts';
import { MatchStreamClient } from '../../src/services/matchSocket.ts';
import type {
  BallEvent,
  MatchSummary,
  ScoreboardSnapshot,
  WebSocketInboundMessage,
} from '../../src/types/contract.ts';

function makeDemoMatch(overrides: Partial<MatchSummary> = {}): MatchSummary {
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

describe('Phase 7 Auto-Simulator Configuration', () => {
  it('defaults to enabled in production, disabled in dev/test, and respects explicit overrides', () => {
    const prodDefault = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/krikbuzz',
      JWT_SECRET: 'a'.repeat(40),
      AUTO_SIMULATE_ENABLED: undefined,
      AUTO_SIMULATE_INTERVAL_MS: undefined,
      AUTO_SIMULATE_MATCH_ID: undefined,
    });
    expect(prodDefault.autoSimulateEnabled).toBe(true);
    expect(prodDefault.autoSimulateMatchId).toBe('demo');
    expect(prodDefault.autoSimulateIntervalMs).toBe(3000);
    expect(prodDefault.autoSimulateLoopOnComplete).toBe(true);

    const prodDisabled = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/krikbuzz',
      JWT_SECRET: 'a'.repeat(40),
      AUTO_SIMULATE_ENABLED: 'false',
    });
    expect(prodDisabled.autoSimulateEnabled).toBe(false);

    const testDefault = loadConfig({
      NODE_ENV: 'test',
      AUTO_SIMULATE_ENABLED: undefined,
    });
    expect(testDefault.autoSimulateEnabled).toBe(false);

    const devEnabled = loadConfig({
      NODE_ENV: 'development',
      AUTO_SIMULATE_ENABLED: 'true',
      AUTO_SIMULATE_MATCH_ID: 'custom-demo',
      AUTO_SIMULATE_INTERVAL_MS: '4500',
    });
    expect(devEnabled.autoSimulateEnabled).toBe(true);
    expect(devEnabled.autoSimulateMatchId).toBe('custom-demo');
    expect(devEnabled.autoSimulateIntervalMs).toBe(4500);
  });
});

describe('Phase 7 AutoMatchSimulator Loop, Safety & Idempotency', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await resetAutoSimulatorSingletonForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not start when disabled or when database is unavailable', () => {
    const runTick = vi.fn(async () => ({ action: 'skipped_missing' as const }));

    const disabledSim = new AutoMatchSimulator({
      enabled: false,
      matchId: 'demo',
      intervalMs: 3000,
      loopOnComplete: true,
      isReady: () => true,
      runTick,
    });
    expect(disabledSim.start()).toBe(false);
    expect(disabledSim.getStatus().running).toBe(false);

    const noDbSim = new AutoMatchSimulator({
      enabled: true,
      matchId: 'demo',
      intervalMs: 3000,
      loopOnComplete: true,
      isReady: () => false,
      runTick,
    });
    expect(noDbSim.start()).toBe(false);
    expect(runTick).not.toHaveBeenCalled();
  });

  it('runs continuously at configured interval and never starts duplicate loops', async () => {
    let seq = 0;
    const match = makeDemoMatch();
    const runTick = vi.fn(async () => {
      seq += 1;
      const ball: BallEvent = {
        type: 'ball',
        seq,
        id: `b-${seq}`,
        matchId: 'demo',
        innings: 1,
        over: 0,
        ballInOver: seq,
        isLegal: true,
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        striker: 'T. Head',
        nonStriker: 'M. Marsh',
        bowler: 'J. Bumrah',
        runsOffBat: 1,
        extraRuns: 0,
        totalRuns: 1,
        isBoundaryFour: false,
        isBoundarySix: false,
        isWicket: false,
        commentary: `Ball ${seq}`,
        timestamp: new Date().toISOString(),
      };
      return {
        action: 'simulated' as const,
        ball,
        match: { ...match, lastSeq: seq },
        scoreboard: buildScoreboardSnapshot(match, [ball]),
      };
    });

    const sim = getAutoSimulator({
      enabled: true,
      matchId: 'demo',
      intervalMs: 3000,
      loopOnComplete: true,
      isReady: () => true,
      runTick,
    });
    const sameInstance = getAutoSimulator({
      enabled: true,
      matchId: 'demo',
      intervalMs: 1000,
      loopOnComplete: true,
      isReady: () => true,
      runTick,
    });
    expect(sameInstance).toBe(sim);

    expect(sim.start()).toBe(true);
    // Repeated start calls must be ignored (no duplicate timer)
    expect(sim.start()).toBe(false);

    await vi.advanceTimersByTimeAsync(3000);
    expect(runTick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000);
    expect(runTick).toHaveBeenCalledTimes(2);

    await sim.stop();
    await vi.advanceTimersByTimeAsync(9000);
    expect(runTick).toHaveBeenCalledTimes(2);
    expect(sim.getStatus().completedTicks).toBe(2);
  });

  it('survives temporary database errors without crashing and retries cleanly', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let attempts = 0;
    const match = makeDemoMatch();
    const runTick = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('connection timeout postgres://user:secret@db.supabase.co/postgres');
      }
      const ball: BallEvent = {
        type: 'ball',
        seq: 1,
        id: 'b-1',
        matchId: 'demo',
        innings: 1,
        over: 0,
        ballInOver: 1,
        isLegal: true,
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        striker: 'T. Head',
        nonStriker: 'M. Marsh',
        bowler: 'J. Bumrah',
        runsOffBat: 4,
        extraRuns: 0,
        totalRuns: 4,
        isBoundaryFour: true,
        isBoundarySix: false,
        isWicket: false,
        commentary: 'FOUR!',
        timestamp: new Date().toISOString(),
      };
      return {
        action: 'simulated' as const,
        ball,
        match: { ...match, lastSeq: 1 },
        scoreboard: buildScoreboardSnapshot(match, [ball]),
      };
    });

    const sim = new AutoMatchSimulator({
      enabled: true,
      matchId: 'demo',
      intervalMs: 1000,
      loopOnComplete: true,
      isReady: () => true,
      runTick,
    });

    expect(sim.start()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runTick).toHaveBeenCalledTimes(1);
    expect(sim.getStatus().consecutiveErrors).toBe(1);
    // Ensure database credentials are redacted from logs
    expect(errSpy.mock.calls[0]?.[0]).toContain('[redacted]@');
    expect(errSpy.mock.calls[0]?.[0]).not.toContain('secret');

    // Next cycle retries with backoff (1500ms) and recovers automatically
    await vi.advanceTimersByTimeAsync(1500);
    expect(runTick).toHaveBeenCalledTimes(2);
    expect(sim.getStatus().consecutiveErrors).toBe(0);
    expect(sim.getStatus().completedTicks).toBe(1);

    await sim.stop();
  });
});

describe('Phase 7 Transactional Auto-Tick, Advisory Lock & Rollover', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists sequentially, keeps scoreboard consistent, and broadcasts strictly AFTER commit', async () => {
    const events: string[] = [];
    let currentMatch = makeDemoMatch();
    const persistedBalls: BallEvent[] = [];

    setDeliveryPublisher({
      publishBall: (ball) => {
        events.push(`broadcast:${ball.seq}`);
      },
      publishReset: () => {
        events.push('broadcast:reset');
      },
    });

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => {
      events.push('tx:begin');
      const result = await fn({} as PoolClient);
      events.push('tx:commit');
      return result;
    });
    vi.spyOn(matchRepository, 'tryAcquireSimulatorLock').mockImplementation(async (_c, key) => {
      expect(key).toBe(computeSimulatorLockKey('demo'));
      events.push('lock:acquire');
      return true;
    });
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockImplementation(async () => currentMatch);
    vi.spyOn(ballRepository, 'getLatestBallTimestampWithClient').mockImplementation(async () =>
      persistedBalls.length > 0
        ? new Date(Date.parse(persistedBalls[persistedBalls.length - 1].timestamp))
        : null
    );
    vi.spyOn(ballRepository, 'listAllForMatchWithClient').mockImplementation(async () => [
      ...persistedBalls,
    ]);
    vi.spyOn(ballRepository, 'getNextSeq').mockImplementation(async () => persistedBalls.length + 1);
    vi.spyOn(ballRepository, 'insertWithClient').mockImplementation(async (_c, insert) => {
      const saved: BallEvent = {
        type: 'ball',
        seq: insert.seq,
        id: `b-${insert.seq}`,
        matchId: insert.matchId,
        innings: insert.innings,
        over: insert.overNumber,
        ballInOver: insert.ballNumber,
        isLegal: insert.isLegal,
        battingTeam: insert.battingTeam,
        bowlingTeam: insert.bowlingTeam,
        striker: insert.striker,
        nonStriker: insert.nonStriker,
        bowler: insert.bowler,
        runsOffBat: insert.runsBatter,
        extraRuns: insert.runsExtras,
        totalRuns: insert.totalRuns,
        extraType: insert.extrasType,
        isBoundaryFour: insert.runsBatter === 4,
        isBoundarySix: insert.runsBatter === 6,
        isWicket: insert.isWicket,
        wicketType: insert.wicketType,
        dismissedBatter: insert.dismissedPlayer,
        fielder: insert.fielder,
        commentary: insert.commentary,
        commentarySource: insert.commentarySource,
        timestamp: new Date(1_700_000_000_000 + insert.seq * 4000).toISOString(),
      };
      persistedBalls.push(saved);
      events.push(`db:insert:${saved.seq}`);
      return saved;
    });
    vi.spyOn(matchRepository, 'updateState').mockImplementation(async (_c, _id, patch, lastSeq) => {
      currentMatch = { ...currentMatch, ...patch, lastSeq };
      events.push(`db:update:${lastSeq}`);
      return currentMatch;
    });

    const first = await matchService.simulateAutoTick('demo', {
      minIntervalMs: 2250,
      now: () => 1_700_000_000_000,
      rng: () => 0.75, // four
    });
    expect(first.action).toBe('simulated');
    if (first.action === 'simulated') {
      expect(first.ball.seq).toBe(1);
      expect(first.scoreboard.totalRuns).toBe(4);
      expect(first.scoreboard.legalBalls).toBe(1);
    }

    // Strict commit-before-broadcast ordering
    expect(events).toEqual([
      'tx:begin',
      'lock:acquire',
      'db:insert:1',
      'db:update:1',
      'tx:commit',
      'broadcast:1',
    ]);

    // Second tick within spacing window must be skipped (prevents multi-instance double-tick)
    const tooSoon = await matchService.simulateAutoTick('demo', {
      minIntervalMs: 2250,
      now: () => 1_700_000_005_000, // only 1s after ball 1 timestamp (4s)
    });
    expect(tooSoon.action).toBe('skipped_recent');
    expect(persistedBalls).toHaveLength(1);

    // Next tick after interval persists seq=2 and updates cumulative total
    const second = await matchService.simulateAutoTick('demo', {
      minIntervalMs: 2250,
      now: () => 1_700_000_008_000,
      rng: () => 0.85, // six
    });
    expect(second.action).toBe('simulated');
    if (second.action === 'simulated') {
      expect(second.ball.seq).toBe(2);
      expect(second.scoreboard.totalRuns).toBe(10);
      expect(second.scoreboard.legalBalls).toBe(2);
    }
  });

  it('skips cleanly when another backend instance holds the advisory lock', async () => {
    const publishSpy = vi.fn();
    setDeliveryPublisher({ publishBall: publishSpy });

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => fn({} as PoolClient));
    vi.spyOn(matchRepository, 'tryAcquireSimulatorLock').mockResolvedValue(false);
    const findSpy = vi.spyOn(matchRepository, 'findByIdForUpdate');

    const res = await matchService.simulateAutoTick('demo', { minIntervalMs: 2250 });
    expect(res.action).toBe('skipped_locked');
    expect(findSpy).not.toHaveBeenCalled();
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('does not broadcast when PostgreSQL transaction fails', async () => {
    const publishSpy = vi.fn();
    setDeliveryPublisher({ publishBall: publishSpy, publishReset: publishSpy });

    vi.spyOn(dbModule, 'withTransaction').mockRejectedValue(new Error('DB temporarily unavailable'));

    await expect(matchService.simulateAutoTick('demo')).rejects.toThrow('DB temporarily unavailable');
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('atomically resets completed demo match and broadcasts match_reset strictly after commit', async () => {
    const events: string[] = [];
    const completedMatch = makeDemoMatch({
      status: 'completed',
      currentInnings: 2,
      battingTeamCode: 'IND',
      bowlingTeamCode: 'AUS',
      targetScore: 165,
      resultText: 'IND won by 4 wickets',
      lastSeq: 220,
    });

    setDeliveryPublisher({
      publishBall: () => events.push('broadcast:ball'),
      publishReset: () => events.push('broadcast:reset'),
    });

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => {
      events.push('tx:begin');
      const res = await fn({} as PoolClient);
      events.push('tx:commit');
      return res;
    });
    vi.spyOn(matchRepository, 'tryAcquireSimulatorLock').mockResolvedValue(true);
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(completedMatch);
    vi.spyOn(ballRepository, 'getLatestBallTimestampWithClient').mockResolvedValue(
      new Date(Date.now() - 5000)
    );
    const deleteSpy = vi
      .spyOn(ballRepository, 'deleteAllForMatchWithClient')
      .mockImplementation(async () => {
        events.push('db:deleteBalls');
      });
    const deleteCommentarySpy = vi
      .spyOn(commentaryRepository, 'deleteAllForMatchWithClient')
      .mockResolvedValue();
    vi.spyOn(matchRepository, 'updateState').mockImplementation(async (_c, _id, patch, lastSeq) => {
      events.push('db:resetMatch');
      return { ...completedMatch, ...patch, lastSeq };
    });

    const result = await matchService.simulateAutoTick('demo', {
      minIntervalMs: 2250,
      loopOnComplete: true,
    });
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteCommentarySpy).toHaveBeenCalledTimes(1);
    expect(result.action).toBe('reset');
    if (result.action === 'reset') {
      expect(result.match.status).toBe('live');
      expect(result.match.currentInnings).toBe(1);
      // Matches demo toss: Australia won the toss and elected to bat first
      expect(result.match.battingTeamCode).toBe('AUS');
      expect(result.match.bowlingTeamCode).toBe('IND');
      expect(result.match.targetScore).toBeNull();
      expect(result.scoreboard.totalRuns).toBe(0);
    }
    expect(events).toEqual([
      'tx:begin',
      'db:deleteBalls',
      'db:resetMatch',
      'tx:commit',
      'broadcast:reset',
    ]);
  });
});

describe('Phase 7 WebSocket Rollover Sync & Frontend Reset Handling', () => {
  let server: http.Server;
  let wsHub: MatchWsHub;
  let port = 0;

  beforeEach(async () => {
    const freshMatch = makeDemoMatch({ lastSeq: 1 });
    const ball1: BallEvent = {
      type: 'ball',
      seq: 1,
      id: 'rollover-b-1',
      matchId: 'demo',
      innings: 1,
      over: 0,
      ballInOver: 1,
      isLegal: true,
      battingTeam: 'AUS',
      bowlingTeam: 'IND',
      striker: 'T. Head',
      nonStriker: 'M. Marsh',
      bowler: 'J. Bumrah',
      runsOffBat: 2,
      extraRuns: 0,
      totalRuns: 2,
      isBoundaryFour: false,
      isBoundarySix: false,
      isWicket: false,
      commentary: 'Fresh match opening delivery',
      timestamp: new Date().toISOString(),
    };

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(freshMatch);
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(1);
    vi.spyOn(ballRepository, 'listSince').mockImplementation(async (_id, since) =>
      [ball1].filter((b) => b.seq > since)
    );
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([ball1]);

    server = http.createServer();
    wsHub = attachMatchWebSocketHub(server, ['http://localhost:3000']);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('emits match_reset and replays from 0 when a client reconnects with stale since > maxSeq', async () => {
    const received: WebSocketInboundMessage[] = [];
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=99`);

    await new Promise<void>((resolve, reject) => {
      client.on('error', reject);
      client.on('message', (d) => {
        const msg = JSON.parse(d.toString()) as WebSocketInboundMessage;
        received.push(msg);
        if (msg.type === 'match_state') resolve();
      });
    });

    expect(received[0].type).toBe('match_reset');
    expect(received[1]).toEqual({ type: 'replay_start', matchId: 'demo', fromSeq: 0, count: 1 });
    expect(received[2].type).toBe('ball');
    if (received[2].type === 'ball') {
      expect(received[2].seq).toBe(1);
    }
    client.close();
  });

  it('MatchStreamClient resets sequence tracking cleanly on match_reset and accepts seq=1 again', () => {
    const receivedBalls: BallEvent[] = [];
    const resets: MatchSummary[] = [];
    const client = new MatchStreamClient({
      matchId: 'demo',
      getLastSeq: () => 50,
      onBalls: (balls) => receivedBalls.push(...balls),
      onMatchReset: (match) => resets.push(match),
      onStatusChange: () => undefined,
    });

    const resetMatch = makeDemoMatch({ lastSeq: 0 });
    const resetSnap: ScoreboardSnapshot = buildScoreboardSnapshot(resetMatch, []);
    client.handleMessage({
      type: 'match_reset',
      matchId: 'demo',
      match: resetMatch,
      scoreboard: resetSnap,
    });

    expect(resets).toHaveLength(1);

    client.handleMessage({
      type: 'ball',
      seq: 1,
      id: 'new-1',
      matchId: 'demo',
      innings: 1,
      over: 0,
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
      isBoundaryFour: false,
      isBoundarySix: false,
      isWicket: false,
      commentary: 'Single',
      timestamp: new Date().toISOString(),
    });

    expect(receivedBalls.map((b) => b.seq)).toEqual([1]);
  });
});
