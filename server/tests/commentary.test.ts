import http from 'node:http';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.ts';
import * as dbModule from '../src/config/database.ts';
import { env, loadConfig } from '../src/config/env.ts';
import { setDeliveryPublisher } from '../src/realtime/broadcaster.ts';
import { attachMatchWebSocketHub, type MatchWsHub } from '../src/realtime/wsHub.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { commentaryRepository } from '../src/repositories/commentaryRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import {
  buildDeterministicCommentary,
  clearCommentaryInFlightForTest,
  commentaryService,
  hasUnsupportedCommentaryClaim,
  setCommentaryClientOverride,
  type CommentaryClientLike,
} from '../src/services/commentaryService.ts';
import { matchService } from '../src/services/matchService.ts';
import { MatchStreamClient } from '../../src/services/matchSocket.ts';
import type {
  BallEvent,
  LiveCommentaryRecord,
  MatchSummary,
  ScoreboardSnapshot,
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
    toss: 'India won the toss and elected to bat first',
    startTime: '19:00 IST',
    teams: [
      { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
      { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
    ],
    targetScore: null,
    resultText: null,
    lastSeq: 12,
    currentInnings: 1,
    battingTeamCode: 'IND',
    bowlingTeamCode: 'AUS',
    ...overrides,
  };
}

function makeBall(overrides: Partial<BallEvent> = {}): BallEvent {
  return {
    type: 'ball',
    seq: 12,
    id: 'ball-12',
    matchId: 'demo',
    innings: 1,
    over: 1,
    ballInOver: 6,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'P. Cummins',
    runsOffBat: 1,
    extraRuns: 0,
    totalRuns: 1,
    extraType: null,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    fielder: null,
    commentary: 'Single pushed to cover.',
    commentarySource: 'fallback',
    timestamp: '2026-12-23T12:00:00.000Z',
    ...overrides,
  };
}

function makeScoreboard(overrides: Partial<ScoreboardSnapshot> = {}): ScoreboardSnapshot {
  return {
    matchId: 'demo',
    status: 'live',
    currentInnings: 1,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    totalRuns: 18,
    wickets: 1,
    legalBalls: 12,
    overs: '2.0',
    runRate: 9.0,
    extras: { total: 1, wides: 1, noBalls: 0, byes: 0, legByes: 0 },
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'P. Cummins',
    targetScore: null,
    runsNeeded: null,
    ballsRemaining: null,
    requiredRunRate: null,
    resultText: null,
    lastSeq: 12,
    ...overrides,
  };
}

describe('AI-Powered Live Cricket Commentary — Config & Deterministic Fallbacks', () => {
  it('loads commentary env defaults and respects explicit overrides', () => {
    const defaults = loadConfig({
      NODE_ENV: 'test',
      GEMINI_COMMENTARY_MODEL: '',
      GEMINI_COMMENTARY_TIMEOUT_MS: '',
      GEMINI_COMMENTARY_MATCH_ID: '',
      AUTO_SIMULATE_MATCH_ID: 'demo',
    });
    expect(defaults.geminiCommentaryModel).toBe('gemini-3.5-flash-lite');
    expect(defaults.geminiCommentaryTimeoutMs).toBe(8000);
    expect(defaults.geminiCommentaryMatchId).toBe('demo');

    const custom = loadConfig({
      NODE_ENV: 'test',
      GEMINI_COMMENTARY_MODEL: 'gemini-2.5-flash',
      GEMINI_COMMENTARY_TIMEOUT_MS: '6000',
      GEMINI_COMMENTARY_MATCH_ID: 'live-1',
    });
    expect(custom.geminiCommentaryModel).toBe('gemini-2.5-flash');
    expect(custom.geminiCommentaryTimeoutMs).toBe(6000);
    expect(custom.geminiCommentaryMatchId).toBe('live-1');
  });

  it('produces grounded deterministic commentary for dot balls, runs, boundaries, wickets, and extras', () => {
    const match = makeMatch();
    const sb = makeScoreboard();

    const dot = buildDeterministicCommentary(
      makeBall({ runsOffBat: 0, totalRuns: 0 }),
      match,
      sb
    );
    expect(dot).toContain('Dot ball');
    expect(dot).toContain('P. Cummins');
    expect(dot).toContain('R. Sharma');
    expect(dot).toContain('IND 18/1');

    const single = buildDeterministicCommentary(makeBall({ runsOffBat: 1, totalRuns: 1 }), match, sb);
    expect(single).toContain('1 run');

    const four = buildDeterministicCommentary(
      makeBall({ runsOffBat: 4, totalRuns: 4, isBoundaryFour: true }),
      match,
      sb
    );
    expect(four).toContain('FOUR!');
    expect(four).toContain('4 runs');

    const six = buildDeterministicCommentary(
      makeBall({ runsOffBat: 6, totalRuns: 6, isBoundarySix: true }),
      match,
      sb
    );
    expect(six).toContain('SIX!');
    expect(six).toContain('6 runs');

    const caught = buildDeterministicCommentary(
      makeBall({
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'caught',
        dismissedBatter: 'R. Sharma',
        fielder: 'M. Marsh',
      }),
      match,
      sb
    );
    expect(caught).toContain('WICKET!');
    expect(caught).toContain('caught by M. Marsh');
    expect(caught).toContain('P. Cummins');

    const bowled = buildDeterministicCommentary(
      makeBall({
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'R. Sharma',
      }),
      match,
      sb
    );
    expect(bowled).toContain('bowls R. Sharma');

    const lbw = buildDeterministicCommentary(
      makeBall({
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'lbw',
        dismissedBatter: 'R. Sharma',
      }),
      match,
      sb
    );
    expect(lbw).toContain('lbw to P. Cummins');

    const wide = buildDeterministicCommentary(
      makeBall({ runsOffBat: 0, extraRuns: 1, totalRuns: 1, extraType: 'wide', isLegal: false }),
      match,
      sb
    );
    expect(wide).toContain('wide');
    expect(wide).toContain('1 run');

    const noballWithBat = buildDeterministicCommentary(
      makeBall({ runsOffBat: 2, extraRuns: 1, totalRuns: 3, extraType: 'noball', isLegal: false }),
      match,
      sb
    );
    expect(noballWithBat).toContain('No-ball');
    expect(noballWithBat).toContain('2 runs');
    expect(noballWithBat).toContain('3 runs total');

    const bye = buildDeterministicCommentary(
      makeBall({ runsOffBat: 0, extraRuns: 2, totalRuns: 2, extraType: 'bye', isLegal: true }),
      match,
      sb
    );
    expect(bye).toContain('2 byes');

    const legbye = buildDeterministicCommentary(
      makeBall({ runsOffBat: 0, extraRuns: 1, totalRuns: 1, extraType: 'legbye', isLegal: true }),
      match,
      sb
    );
    expect(legbye).toContain('1 leg-bye');
  });

  it('rejects ungrounded or contradictory AI commentary claims', () => {
    const sb = makeScoreboard();
    const dotBall = makeBall({ runsOffBat: 0, totalRuns: 0, isWicket: false });
    expect(hasUnsupportedCommentaryClaim('WICKET! R. Sharma is dismissed by P. Cummins!', dotBall, sb)).toBe(true);
    expect(hasUnsupportedCommentaryClaim('Smashed away for a huge six off P. Cummins!', dotBall, sb)).toBe(true);
    expect(hasUnsupportedCommentaryClaim('R. Sharma celebrates his 50 with a single!', dotBall, sb)).toBe(true);
    expect(hasUnsupportedCommentaryClaim('Dot ball from P. Cummins to R. Sharma, IND 18/1.', dotBall, sb)).toBe(false);

    const fourBall = makeBall({ runsOffBat: 4, totalRuns: 4, isBoundaryFour: true });
    expect(hasUnsupportedCommentaryClaim('Quiet single taken into cover by R. Sharma.', fourBall, sb)).toBe(true);
    expect(hasUnsupportedCommentaryClaim('FOUR! R. Sharma punches P. Cummins for a boundary, IND 18/1.', fourBall, sb)).toBe(false);

    const wideBall = makeBall({ runsOffBat: 0, extraRuns: 1, totalRuns: 1, extraType: 'wide', isLegal: false });
    expect(hasUnsupportedCommentaryClaim('Tidy dot ball outside off stump.', wideBall, sb)).toBe(true);
    expect(hasUnsupportedCommentaryClaim('Wide called as P. Cummins strays down leg, 1 run added.', wideBall, sb)).toBe(false);
  });
});

describe('AI-Powered Live Cricket Commentary — Generation, Fallback & Deduplication', () => {
  const originalTimeout = env.geminiCommentaryTimeoutMs;

  beforeEach(() => {
    clearCommentaryInFlightForTest();
    setCommentaryClientOverride(null);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearCommentaryInFlightForTest();
    setCommentaryClientOverride(null);
    env.geminiCommentaryTimeoutMs = originalTimeout;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('calls Gemini interactions API with store: false, minimal thinking, and broadcasts persisted AI commentary', async () => {
    const createSpy = vi.fn<
      (params: Record<string, unknown>, options?: Record<string, unknown>) => Promise<{ output_text?: string }>
    >(async () => ({
      output_text: JSON.stringify({
        commentary: 'FOUR! R. Sharma strokes P. Cummins cleanly for four, IND 18/1.',
      }),
    }));
    const mockClient: CommentaryClientLike = { interactions: { create: createSpy } };
    setCommentaryClientOverride(mockClient);

    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    const persistedRecord: LiveCommentaryRecord = {
      id: 'comm-12',
      matchId: 'demo',
      ballSeq: 12,
      innings: 1,
      overNumber: 1,
      contextLabel: 'Over 1.6 · IND 18/1',
      commentary: 'FOUR! R. Sharma strokes P. Cummins cleanly for four, IND 18/1.',
      source: 'ai',
      createdAt: '2026-12-23T12:00:01.000Z',
    };
    const insertSpy = vi
      .spyOn(commentaryRepository, 'insertIfAbsent')
      .mockResolvedValue({ record: persistedRecord, inserted: true });
    const updateBallSpy = vi.spyOn(ballRepository, 'updateCommentary').mockResolvedValue();
    const published: LiveCommentaryRecord[] = [];
    setDeliveryPublisher({
      publishBall: () => {},
      publishCommentary: (c) => published.push(c),
    });

    const ball = makeBall({ runsOffBat: 4, totalRuns: 4, isBoundaryFour: true });
    const result = await commentaryService.generateForBall(ball, makeMatch(), makeScoreboard());

    expect(createSpy).toHaveBeenCalledTimes(1);
    const callArgs = createSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(callArgs.store).toBe(false);
    expect(callArgs.generation_config).toEqual({ thinking_level: 'minimal' });
    expect(callArgs.response_format).toMatchObject({
      type: 'text',
      mime_type: 'application/json',
    });
    expect(String(callArgs.input)).toContain('"isBoundaryFour":true');
    expect(String(callArgs.input)).toContain('"bowler":"P. Cummins"');

    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(updateBallSpy).toHaveBeenCalledWith('demo', 12, persistedRecord.commentary, 'ai');
    expect(result.inserted).toBe(true);
    expect(result.source).toBe('ai');
    expect(published).toEqual([persistedRecord]);
  });

  it('falls back deterministically when Gemini times out', async () => {
    vi.useFakeTimers();
    env.geminiCommentaryTimeoutMs = 1500;

    const hangingClient: CommentaryClientLike = {
      interactions: {
        create: () => new Promise(() => {}),
      },
    };
    setCommentaryClientOverride(hangingClient);

    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    const insertSpy = vi
      .spyOn(commentaryRepository, 'insertIfAbsent')
      .mockImplementation(async (input) => ({
        record: {
          id: 'comm-timeout',
          matchId: input.matchId,
          ballSeq: input.ballSeq,
          innings: input.innings,
          overNumber: input.overNumber,
          contextLabel: input.contextLabel,
          commentary: input.commentary,
          source: input.source,
          createdAt: '2026-12-23T12:00:02.000Z',
        },
        inserted: true,
      }));
    vi.spyOn(ballRepository, 'updateCommentary').mockResolvedValue();
    const published: LiveCommentaryRecord[] = [];
    setDeliveryPublisher({
      publishBall: () => {},
      publishCommentary: (c) => published.push(c),
    });

    const ball = makeBall({ runsOffBat: 6, totalRuns: 6, isBoundarySix: true });
    const promise = commentaryService.generateForBall(ball, makeMatch(), makeScoreboard());
    await vi.advanceTimersByTimeAsync(1600);
    const result = await promise;

    expect(result.source).toBe('fallback');
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ source: 'fallback' }));
    expect(published[0].source).toBe('fallback');
    expect(published[0].commentary).toContain('SIX!');
  });

  it('falls back deterministically on Gemini failure (429/503), invalid JSON, and ungrounded text', async () => {
    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    vi.spyOn(ballRepository, 'updateCommentary').mockResolvedValue();
    vi.spyOn(commentaryRepository, 'insertIfAbsent').mockImplementation(async (input) => ({
      record: {
        id: `comm-${input.ballSeq}`,
        matchId: input.matchId,
        ballSeq: input.ballSeq,
        innings: input.innings,
        overNumber: input.overNumber,
        contextLabel: input.contextLabel,
        commentary: input.commentary,
        source: input.source,
        createdAt: '2026-12-23T12:00:02.000Z',
      },
      inserted: true,
    }));

    // 1. 429 error
    setCommentaryClientOverride({
      interactions: {
        create: async () => {
          throw Object.assign(new Error('429 rate limited'), { status: 429 });
        },
      },
    });
    const res429 = await commentaryService.generateForBall(makeBall({ seq: 21 }), makeMatch(), makeScoreboard());
    expect(res429.source).toBe('fallback');

    // 2. Empty / invalid JSON
    setCommentaryClientOverride({
      interactions: { create: async () => ({ output_text: '{not-json' }) },
    });
    const resBadJson = await commentaryService.generateForBall(makeBall({ seq: 22 }), makeMatch(), makeScoreboard());
    expect(resBadJson.source).toBe('fallback');

    // 3. Hallucinated wicket on a dot ball
    setCommentaryClientOverride({
      interactions: {
        create: async () => ({
          output_text: JSON.stringify({
            commentary: 'WICKET! R. Sharma is dismissed bowled out by P. Cummins!',
          }),
        }),
      },
    });
    const resHallucinated = await commentaryService.generateForBall(
      makeBall({ seq: 23, runsOffBat: 0, totalRuns: 0, isWicket: false }),
      makeMatch(),
      makeScoreboard()
    );
    expect(resHallucinated.source).toBe('fallback');
    expect(resHallucinated.record?.commentary).toContain('Dot ball');
  });

  it('prevents duplicate commentary generation and duplicate broadcasts for the same ball', async () => {
    const createSpy = vi.fn(async () => ({
      output_text: JSON.stringify({
        commentary: 'Single pushed by R. Sharma off P. Cummins, IND 18/1.',
      }),
    }));
    setCommentaryClientOverride({ interactions: { create: createSpy } });

    const existing: LiveCommentaryRecord = {
      id: 'comm-existing',
      matchId: 'demo',
      ballSeq: 12,
      innings: 1,
      overNumber: 1,
      contextLabel: 'Over 1.6 · IND 18/1',
      commentary: 'Single pushed by R. Sharma off P. Cummins, IND 18/1.',
      source: 'ai',
      createdAt: '2026-12-23T12:00:01.000Z',
    };

    const published: LiveCommentaryRecord[] = [];
    setDeliveryPublisher({
      publishBall: () => {},
      publishCommentary: (c) => published.push(c),
    });

    // Existing row already in DB -> skips Gemini and skips broadcast
    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValueOnce(existing);
    const dup1 = await commentaryService.generateForBall(makeBall(), makeMatch(), makeScoreboard());
    expect(dup1.skippedDuplicate).toBe(true);
    expect(dup1.inserted).toBe(false);
    expect(createSpy).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);

    // Concurrent race where DB unique constraint wins -> insertIfAbsent returns inserted: false -> skips broadcast
    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValueOnce(null);
    vi.spyOn(commentaryRepository, 'insertIfAbsent').mockResolvedValueOnce({
      record: existing,
      inserted: false,
    });
    const dup2 = await commentaryService.generateForBall(makeBall(), makeMatch(), makeScoreboard());
    expect(dup2.inserted).toBe(false);
    expect(dup2.skippedDuplicate).toBe(true);
    expect(published).toHaveLength(0);
  });

  it('never blocks simulateNextBall or simulateAutoTick when commentary generation rejects', async () => {
    const ball = makeBall({ seq: 13 });
    const match = makeMatch({ lastSeq: 12 });
    const updatedMatch = makeMatch({ lastSeq: 13 });

    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn) =>
      fn({} as PoolClient)
    );
    vi.spyOn(matchRepository, 'tryAcquireSimulatorLock').mockResolvedValue(true);
    vi.spyOn(matchRepository, 'findByIdForUpdate').mockResolvedValue(match);
    vi.spyOn(ballRepository, 'listAllForMatchWithClient').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'getNextSeq').mockResolvedValue(13);
    vi.spyOn(ballRepository, 'insertWithClient').mockResolvedValue(ball);
    vi.spyOn(matchRepository, 'updateState').mockResolvedValue(updatedMatch);

    const ballPublished: BallEvent[] = [];
    setDeliveryPublisher({
      publishBall: (b) => ballPublished.push(b),
    });

    const generateSpy = vi
      .spyOn(commentaryService, 'generateForBall')
      .mockRejectedValue(new Error('DB write failure inside commentary worker'));
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const simRes = await matchService.simulateNextBall('demo', { outcome: 'single' });
    expect(simRes.ball.seq).toBe(13);
    expect(ballPublished).toHaveLength(1);

    const tickRes = await matchService.simulateAutoTick('demo');
    expect(tickRes.action).toBe('simulated');
    expect(ballPublished).toHaveLength(2);

    // Flush microtasks to verify rejection was safely caught
    await Promise.resolve();
    await Promise.resolve();
    expect(generateSpy).toHaveBeenCalledTimes(2);
    expect(consoleErrSpy).toHaveBeenCalled();
  });
});

describe('AI-Powered Live Cricket Commentary — REST Replay & WebSocket Delivery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serves recent commentary and sequence-cursor replay via GET /api/matches/:id/commentary', async () => {
    const app = createApp();
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch());

    const rows: LiveCommentaryRecord[] = [
      {
        id: 'c-12',
        matchId: 'demo',
        ballSeq: 12,
        innings: 1,
        overNumber: 1,
        contextLabel: 'Over 1.6 · IND 18/1',
        commentary: 'Single pushed by R. Sharma off P. Cummins, IND 18/1.',
        source: 'ai',
        createdAt: '2026-12-23T12:00:05.000Z',
      },
      {
        id: 'c-11',
        matchId: 'demo',
        ballSeq: 11,
        innings: 1,
        overNumber: 1,
        contextLabel: 'Over 1.5 · IND 17/1',
        commentary: 'Dot ball from P. Cummins to R. Sharma, IND 17/1.',
        source: 'fallback',
        createdAt: '2026-12-23T12:00:02.000Z',
      },
    ];

    vi.spyOn(commentaryRepository, 'listRecent').mockResolvedValue(rows);
    vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([rows[0]]);

    const recentRes = await request(app).get('/api/matches/demo/commentary?limit=10');
    expect(recentRes.status).toBe(200);
    expect(recentRes.body.lastSeq).toBe(12);
    expect(recentRes.body.commentary).toHaveLength(2);

    const replayRes = await request(app).get('/api/matches/demo/commentary?since=11&limit=50');
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.lastSeq).toBe(12);
    expect(replayRes.body.commentary).toHaveLength(1);
    expect(replayRes.body.commentary[0].ballSeq).toBe(12);
  });

  it('replays missed commentary on WebSocket reconnect and broadcasts live commentary events', async () => {
    const server = http.createServer();
    const hub: MatchWsHub = attachMatchWebSocketHub(server, ['http://localhost:3000']);

    const missed: LiveCommentaryRecord = {
      id: 'c-10',
      matchId: 'demo',
      ballSeq: 10,
      innings: 1,
      overNumber: 1,
      contextLabel: 'Over 1.4 · IND 14/1',
      commentary: 'FOUR! R. Sharma hits P. Cummins to the rope.',
      source: 'ai',
      createdAt: '2026-12-23T12:00:00.000Z',
    };
    const live: LiveCommentaryRecord = {
      id: 'c-11',
      matchId: 'demo',
      ballSeq: 11,
      innings: 1,
      overNumber: 1,
      contextLabel: 'Over 1.5 · IND 15/1',
      commentary: '1 run taken off P. Cummins, IND 15/1.',
      source: 'fallback',
      createdAt: '2026-12-23T12:00:03.000Z',
    };

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch({ lastSeq: 10 }));
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(10);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([]);
    vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([missed]);

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    const received: WebSocketInboundMessage[] = [];
    const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=demo&since=9&commentarySince=9`);

    await new Promise<void>((resolve, reject) => {
      ws.on('message', (data) => {
        const parsed = JSON.parse(String(data)) as WebSocketInboundMessage;
        received.push(parsed);
        if (parsed.type === 'commentary' && parsed.commentary.ballSeq === 10) {
          hub.publishCommentary?.(live);
        }
        if (parsed.type === 'commentary' && parsed.commentary.ballSeq === 11) {
          resolve();
        }
      });
      ws.on('error', reject);
    });

    const commentaryEvents = received.filter(
      (msg): msg is Extract<WebSocketInboundMessage, { type: 'commentary' }> =>
        msg.type === 'commentary'
    );
    expect(commentaryEvents.map((e) => e.commentary.ballSeq)).toEqual([10, 11]);
    expect(commentaryEvents[0].commentary.source).toBe('ai');
    expect(commentaryEvents[1].commentary.source).toBe('fallback');

    ws.close();
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('delivers room-isolated commentary events to MatchStreamClient', () => {
    const received: LiveCommentaryRecord[] = [];
    const client = new MatchStreamClient({
      matchId: 'demo',
      getLastSeq: () => 0,
      onBalls: () => {},
      onCommentary: (c) => received.push(c),
      onStatusChange: () => {},
    });

    const validEntry: LiveCommentaryRecord = {
      id: 'c-1',
      matchId: 'demo',
      ballSeq: 1,
      innings: 1,
      overNumber: 0,
      contextLabel: 'Over 0.1 · IND 1/0',
      commentary: 'R. Sharma takes 1 run off P. Cummins.',
      source: 'ai',
      createdAt: '2026-12-23T12:00:00.000Z',
    };
    const otherMatchEntry: LiveCommentaryRecord = {
      ...validEntry,
      id: 'c-2',
      matchId: 'other-match',
    };

    client.handleMessage({ type: 'commentary', matchId: 'demo', commentary: validEntry });
    client.handleMessage({ type: 'commentary', matchId: 'other-match', commentary: otherMatchEntry });

    expect(received).toEqual([validEntry]);
  });
});
