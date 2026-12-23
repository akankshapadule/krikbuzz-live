import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { computeMatchState } from '../../src/domain/cricket.ts';
import { MatchStreamClient } from '../../src/services/matchSocket.ts';
import type {
  BallEvent,
  MatchSummary,
  SimulateBallRequest,
  WebSocketInboundMessage,
} from '../../src/types/contract.ts';
import { buildScoreboardSnapshot, planNextDelivery } from '../src/services/cricketSimulator.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { attachMatchWebSocketHub } from '../src/realtime/wsHub.ts';
import { matchService } from '../src/services/matchService.ts';
import * as dbModule from '../src/config/database.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';

function makeMatch(overrides: Partial<MatchSummary> = {}): MatchSummary {
  return {
    id: 'sim-test',
    title: 'India vs Australia',
    series: 'T20I Test',
    format: 'T20I',
    venue: 'Wankhede',
    status: 'live',
    totalOvers: 1, // 6 legal balls per innings for crisp full-match tests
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

function materialize(
  match: MatchSummary,
  balls: BallEvent[],
  outcome: SimulateBallRequest['outcome'],
  rng: () => number = () => 0.1
): { ball: BallEvent; nextMatch: MatchSummary } {
  const nextSeq = (balls[balls.length - 1]?.seq ?? 0) + 1;
  const plan = planNextDelivery(match, balls, nextSeq, { outcome }, rng);
  const ball: BallEvent = {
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
    extraType: plan.ball.extrasType,
    isBoundaryFour: plan.ball.runsBatter === 4,
    isBoundarySix: plan.ball.runsBatter === 6,
    isWicket: plan.ball.isWicket,
    wicketType: plan.ball.wicketType,
    dismissedBatter: plan.ball.dismissedPlayer,
    fielder: plan.ball.fielder,
    commentary: plan.ball.commentary,
    commentarySource: plan.ball.commentarySource,
    timestamp: new Date(1_700_000_000_000 + plan.ball.seq * 3000).toISOString(),
  };
  return {
    ball,
    nextMatch: {
      ...match,
      ...plan.matchPatch,
      lastSeq: ball.seq,
    },
  };
}

describe('Phase 3 Persistent Cricket Simulator', () => {
  it('handles wides, no-balls, runs (0,1,2,3,4,6), and completes over strictly on 6 legal balls', () => {
    let match = makeMatch({ totalOvers: 2 });
    const balls: BallEvent[] = [];

    const outcomes: Array<NonNullable<SimulateBallRequest['outcome']>> = [
      'dot',    // legal 1
      'wide',   // illegal (+1 extra)
      'single', // legal 2
      'noball', // illegal (+1 extra, rng=0.1 -> +1 bat run)
      'double', // legal 3
      'triple', // legal 4
      'four',   // legal 5
      'six',    // legal 6 -> over 0 complete!
      'dot',    // legal 7 -> over 1, ball 1, bowler changes!
    ];

    for (const outcome of outcomes) {
      const step = materialize(match, balls, outcome, () => 0.1);
      balls.push(step.ball);
      match = step.nextMatch;
    }

    // Sequence numbers strictly 1..9 with zero gaps or duplicates
    expect(balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    // Illegal balls must not advance legalBalls or ballInOver
    expect(balls[1].isLegal).toBe(false);
    expect(balls[1].extraType).toBe('wide');
    expect(balls[1].ballInOver).toBe(1);
    expect(balls[3].isLegal).toBe(false);
    expect(balls[3].extraType).toBe('noball');
    expect(balls[3].ballInOver).toBe(2);

    // 7 legal deliveries = 1.1 overs, bowler rotated for over 1
    expect(balls[7].over).toBe(0);
    expect(balls[7].ballInOver).toBe(6);
    expect(balls[8].over).toBe(1);
    expect(balls[8].ballInOver).toBe(1);
    expect(balls[8].bowler).not.toBe(balls[0].bowler);

    // Scoreboard snapshot matches frontend domain engine exactly
    const serverSnap = buildScoreboardSnapshot(match, balls);
    const clientState = computeMatchState(match, balls);
    expect(serverSnap.totalRuns).toBe(19); // 0+1+1+2+2+3+4+6+0
    expect(serverSnap.extras.total).toBe(2);
    expect(serverSnap.extras.wides).toBe(1);
    expect(serverSnap.extras.noBalls).toBe(1);
    expect(serverSnap.legalBalls).toBe(7);
    expect(serverSnap.overs).toBe('1.1');
    expect(serverSnap.totalRuns).toBe(clientState.currentScorecard?.totalRuns);
    expect(serverSnap.legalBalls).toBe(clientState.currentScorecard?.legalBalls);
    expect(serverSnap.overs).toBe(clientState.currentScorecard?.oversDisplay);
  });

  it('tracks wickets, replaces dismissed batters without reuse, and ends innings on 10 wickets', () => {
    let match = makeMatch({ totalOvers: 20 });
    const balls: BallEvent[] = [];
    const dismissedSet = new Set<string>();

    for (let i = 0; i < 10; i++) {
      const step = materialize(match, balls, 'wicket', () => 0.1);
      expect(dismissedSet.has(step.ball.dismissedBatter!)).toBe(false);
      dismissedSet.add(step.ball.dismissedBatter!);
      balls.push(step.ball);
      match = step.nextMatch;
    }

    expect(dismissedSet.size).toBe(10);
    expect(match.status).toBe('innings_break');
    expect(match.currentInnings).toBe(2);
    expect(match.targetScore).toBe(1);
    expect(match.battingTeamCode).toBe('IND');
    expect(match.bowlingTeamCode).toBe('AUS');
  });

  it('handles innings transition, chase win by wickets, defend win, tie, and refuses completed match', () => {
    // 1. Chase win by wickets
    let mChase = makeMatch({ totalOvers: 1 });
    const bChase: BallEvent[] = [];
    for (let i = 0; i < 6; i++) {
      const s = materialize(mChase, bChase, i === 0 ? 'four' : 'dot');
      bChase.push(s.ball);
      mChase = s.nextMatch;
    }
    expect(mChase.status).toBe('innings_break');
    expect(mChase.targetScore).toBe(5);
    expect(mChase.currentInnings).toBe(2);

    const winningBall = materialize(mChase, bChase, 'six');
    bChase.push(winningBall.ball);
    mChase = winningBall.nextMatch;
    expect(mChase.status).toBe('completed');
    expect(mChase.resultText).toBe('IND won by 10 wickets');
    expect(() => planNextDelivery(mChase, bChase, bChase.length + 1, { outcome: 'dot' })).toThrow(
      /completed/i
    );

    // 2. Defend win by runs
    let mDefend = makeMatch({ totalOvers: 1 });
    const bDefend: BallEvent[] = [];
    for (let i = 0; i < 6; i++) {
      const s = materialize(mDefend, bDefend, i === 0 ? 'six' : 'dot');
      bDefend.push(s.ball);
      mDefend = s.nextMatch;
    }
    for (let i = 0; i < 6; i++) {
      const s = materialize(mDefend, bDefend, i === 0 ? 'four' : 'dot');
      bDefend.push(s.ball);
      mDefend = s.nextMatch;
    }
    expect(mDefend.status).toBe('completed');
    expect(mDefend.resultText).toBe('AUS won by 2 runs');

    // 3. Tied match
    let mTie = makeMatch({ totalOvers: 1 });
    const bTie: BallEvent[] = [];
    for (let i = 0; i < 6; i++) {
      const s = materialize(mTie, bTie, i === 0 ? 'four' : 'dot');
      bTie.push(s.ball);
      mTie = s.nextMatch;
    }
    for (let i = 0; i < 6; i++) {
      const s = materialize(mTie, bTie, i === 0 ? 'four' : 'dot');
      bTie.push(s.ball);
      mTie = s.nextMatch;
    }
    expect(mTie.status).toBe('completed');
    expect(mTie.resultText).toBe('Match tied');
  });
});

describe('Phase 3 Transactional Commit & Post-Commit Broadcast Ordering', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setDeliveryPublisher({ publishBall: () => {} });
  });

  it('locks match row FOR UPDATE, commits transaction FIRST, and broadcasts strictly AFTER commit', async () => {
    const events: string[] = [];
    const baseMatch = makeMatch();

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) => {
      events.push('tx_begin');
      const result = await fn({} as never);
      events.push('tx_commit');
      return result;
    });
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockImplementation(async () => {
      events.push('lock_match');
      return baseMatch;
    });
    vi.spyOn(ballRepository, 'listAllForMatchWithClient').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'getNextSeq').mockResolvedValue(1);
    vi.spyOn(ballRepository, 'insertWithClient').mockImplementation(async (_c, b) => {
      events.push('insert_ball');
      return {
        type: 'ball',
        seq: b.seq,
        id: 'tx-ball-1',
        matchId: b.matchId,
        innings: b.innings,
        over: b.overNumber,
        ballInOver: b.ballNumber,
        isLegal: b.isLegal,
        battingTeam: b.battingTeam,
        bowlingTeam: b.bowlingTeam,
        striker: b.striker,
        nonStriker: b.nonStriker,
        bowler: b.bowler,
        runsOffBat: b.runsBatter,
        extraRuns: b.runsExtras,
        totalRuns: b.totalRuns,
        extraType: b.extrasType,
        isBoundaryFour: b.runsBatter === 4,
        isBoundarySix: b.runsBatter === 6,
        isWicket: b.isWicket,
        commentary: b.commentary,
        timestamp: '2026-01-01T00:00:00.000Z',
      };
    });
    vi.spyOn(matchRepository, 'updateState').mockImplementation(async (_c, _id, patch, lastSeq) => {
      events.push('update_match');
      return { ...baseMatch, ...patch, lastSeq };
    });

    setDeliveryPublisher({
      publishBall: () => {
        events.push('ws_broadcast');
      },
    });

    const result = await matchService.simulateNextBall('sim-test', { outcome: 'four' });
    expect(result.ball.seq).toBe(1);
    expect(events).toEqual([
      'tx_begin',
      'lock_match',
      'insert_ball',
      'update_match',
      'tx_commit',
      'ws_broadcast',
    ]);
  });

  it('does NOT broadcast when the database transaction fails/rolls back', async () => {
    const published = vi.fn();
    setDeliveryPublisher({ publishBall: published });

    vi.spyOn(dbModule, 'withTransaction').mockRejectedValueOnce(new Error('DB write failure'));
    await expect(matchService.simulateNextBall('sim-test', { outcome: 'six' })).rejects.toThrow(
      'DB write failure'
    );
    expect(published).not.toHaveBeenCalled();
  });
});

describe('Phase 3 WebSocket Replay Hub & Frontend Client', () => {
  let server: http.Server;
  let port = 0;
  let wsHub: ReturnType<typeof attachMatchWebSocketHub>;

  const match = makeMatch({ id: 'ws-match', status: 'live' });
  const storedBalls: BallEvent[] = [1, 2, 3].map((seq) => ({
    type: 'ball',
    seq,
    id: `ws-b-${seq}`,
    matchId: 'ws-match',
    innings: 1,
    over: 0,
    ballInOver: seq,
    isLegal: true,
    battingTeam: 'AUS',
    bowlingTeam: 'IND',
    striker: 'T. Head',
    nonStriker: 'M. Marsh',
    bowler: 'J. Bumrah',
    runsOffBat: seq === 2 ? 4 : 1,
    extraRuns: 0,
    totalRuns: seq === 2 ? 4 : 1,
    isBoundaryFour: seq === 2,
    isBoundarySix: false,
    isWicket: false,
    commentary: `Ball ${seq}`,
    timestamp: `2026-01-01T00:00:0${seq}.000Z`,
  }));

  beforeEach(async () => {
    vi.spyOn(matchRepository, 'findById').mockImplementation(async (id) =>
      id === 'ws-match' ? match : null
    );
    vi.spyOn(ballRepository, 'listSince').mockImplementation(async (_id, since) =>
      storedBalls.filter((b) => b.seq > since).sort((a, b) => a.seq - b.seq)
    );
    vi.spyOn(ballRepository, 'getMaxSeq').mockImplementation(async () =>
      storedBalls.reduce((max, b) => Math.max(max, b.seq), 0)
    );
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue(storedBalls);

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

  it('replays missed balls strictly ascending from since, then delivers live committed balls without duplicates', async () => {
    const received: WebSocketInboundMessage[] = [];
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=ws-match&since=1`);
    let onMessageWaiter: ((msg: WebSocketInboundMessage) => void) | null = null;

    client.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as WebSocketInboundMessage;
      received.push(msg);
      onMessageWaiter?.(msg);
    });

    await new Promise<void>((resolve, reject) => {
      client.on('error', reject);
      onMessageWaiter = (msg) => {
        if (msg.type === 'match_state') {
          onMessageWaiter = null;
          resolve();
        }
      };
    });

    const replayedBalls = received.filter((m): m is BallEvent => m.type === 'ball');
    expect(received[0]).toEqual({ type: 'replay_start', matchId: 'ws-match', fromSeq: 1, count: 2 });
    expect(replayedBalls.map((b) => b.seq)).toEqual([2, 3]);
    expect(received.find((m) => m.type === 'replay_end')).toEqual({
      type: 'replay_end',
      matchId: 'ws-match',
      lastSeq: 3,
    });

    // Duplicate seq=3 broadcast must be suppressed; seq=4 must arrive live once
    const dupBall = storedBalls[2];
    const liveBall4: BallEvent = { ...storedBalls[2], seq: 4, id: 'ws-b-4', ballInOver: 4 };
    const snap = buildScoreboardSnapshot(match, [...storedBalls, liveBall4]);

    const gotBall4 = new Promise<void>((resolve) => {
      onMessageWaiter = (msg) => {
        if (msg.type === 'ball' && msg.seq === 4) {
          onMessageWaiter = null;
          resolve();
        }
      };
    });

    wsHub.publishBall(dupBall, match, snap);
    wsHub.publishBall(liveBall4, match, snap);
    wsHub.publishBall(liveBall4, match, snap);

    await gotBall4;
    await new Promise((resolve) => setTimeout(resolve, 20));

    const allSeqs = received.filter((m): m is BallEvent => m.type === 'ball').map((b) => b.seq);
    expect(allSeqs).toEqual([2, 3, 4]);
    client.close();
  });

  it('rejects disallowed Origins and closes unknown match subscriptions safely', async () => {
    await expect(
      new Promise<void>((resolve, reject) => {
        const badOrigin = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=ws-match&since=0`, {
          origin: 'https://evil.example.com',
        });
        badOrigin.on('open', () => resolve());
        badOrigin.on('error', (err) => reject(err));
      })
    ).rejects.toThrow();

    const unknownMessages: WebSocketInboundMessage[] = [];
    const closeCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=missing&since=0`);
      ws.on('message', (d) => unknownMessages.push(JSON.parse(d.toString())));
      ws.on('close', (code) => resolve(code));
    });
    expect(closeCode).toBe(1008);
    expect(unknownMessages[0]?.type).toBe('error');
  });

  it('MatchStreamClient deduplicates replay/live events and triggers gap catch-up on missing seq', () => {
    const ingested: number[] = [];
    const gaps: number[] = [];
    const statuses: string[] = [];

    const client = new MatchStreamClient({
      matchId: 'ws-match',
      getLastSeq: () => 1,
      onBalls: (balls) => ingested.push(...balls.map((b) => b.seq)),
      onGapDetected: (fromSeq) => gaps.push(fromSeq),
      onStatusChange: (s) => statuses.push(s),
    });

    // Replay out-of-order + duplicate seq=1 & seq=2
    client.handleMessage({ type: 'replay_start', matchId: 'ws-match', fromSeq: 1, count: 2 });
    client.handleMessage({ ...storedBalls[0], seq: 1 }); // already seen
    client.handleMessage({ ...storedBalls[2], seq: 3 });
    client.handleMessage({ ...storedBalls[1], seq: 2 });
    client.handleMessage({ ...storedBalls[1], seq: 2 }); // duplicate
    client.handleMessage({ type: 'replay_end', matchId: 'ws-match', lastSeq: 3 });

    expect(ingested).toEqual([2, 3]);
    expect(gaps).toEqual([]);

    // Live duplicate ignored
    client.handleMessage({ ...storedBalls[2], seq: 3 });
    expect(ingested).toEqual([2, 3]);

    // Live gap: seq 5 arrives while highest is 3 -> triggers gap catch-up from seq 3
    client.handleMessage({ ...storedBalls[2], seq: 5, id: 'ws-b-5' });
    expect(gaps).toEqual([3]);
    expect(ingested).toEqual([2, 3, 5]);
    expect(statuses).toContain('replaying');
    expect(statuses).toContain('live');
  });
});
