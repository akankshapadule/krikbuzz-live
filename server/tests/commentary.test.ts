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
  classifyCommentaryError,
  clearCommentaryInFlightForTest,
  commentaryService,
  getSafeCommentaryConfigInfo,
  hasUnsupportedCommentaryClaim,
  setCommentaryClientOverride,
  type CommentaryClientLike,
} from '../src/services/commentaryService.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { matchService } from '../src/services/matchService.ts';
import { LiveCommentaryPanel } from '../../src/components/ai/LiveCommentaryPanel.tsx';
import {
  COMMENTARY_DELAYED_AFTER_MS,
  computePendingCommentaryBallSeq,
  computePendingCommentaryState,
  mergeCommentaryBySeq,
  reconcileCommentarySnapshot,
} from '../../src/domain/commentary.ts';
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
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockResolvedValue(ball);
    const result = await commentaryService.generateForBall(ball, makeMatch(), makeScoreboard());

    expect(createSpy).toHaveBeenCalledTimes(1);
    const callArgs = createSpy.mock.calls[0][0] as Record<string, unknown>;
    const callOpts = createSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(callArgs.store).toBe(false);
    expect(callArgs.generation_config).toEqual({ thinking_level: 'minimal' });
    expect(callArgs.response_format).toMatchObject({
      type: 'text',
      mime_type: 'application/json',
    });
    expect(callOpts).toEqual({
      timeout_ms: env.geminiCommentaryTimeoutMs,
      retries: { strategy: 'none' },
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
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockResolvedValue(ball);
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
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockImplementation(async (_matchId, seq) =>
      makeBall({ seq, id: `ball-${seq}` })
    );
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
    const res429 = await commentaryService.generateForBall(
      makeBall({ seq: 21, id: 'ball-21' }),
      makeMatch(),
      makeScoreboard()
    );
    expect(res429.source).toBe('fallback');

    // Clear cooldown before exercising unrelated parse/grounding sub-cases
    clearCommentaryInFlightForTest();

    // 2. Empty / invalid JSON
    setCommentaryClientOverride({
      interactions: { create: async () => ({ output_text: '{not-json' }) },
    });
    const resBadJson = await commentaryService.generateForBall(
      makeBall({ seq: 22, id: 'ball-22' }),
      makeMatch(),
      makeScoreboard()
    );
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
      makeBall({ seq: 23, id: 'ball-23', runsOffBat: 0, totalRuns: 0, isWicket: false }),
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
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockResolvedValueOnce(makeBall());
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

describe('AI-Powered Live Cricket Commentary — Stale Ball #262 Regression Guards', () => {
  beforeEach(() => {
    clearCommentaryInFlightForTest();
    setCommentaryClientOverride(null);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearCommentaryInFlightForTest();
    setCommentaryClientOverride(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('joins ai_commentary against balls on read and guards insertIfAbsent atomically against resets', async () => {
    const querySpy = vi.spyOn(dbModule, 'query').mockResolvedValue({
      rows: [
        {
          id: 'c-122',
          match_id: 'demo',
          ball_seq: 122,
          innings: 1,
          over_number: 19,
          context_label: 'Over 19.2 · AUS 181/9',
          commentary: 'Dot ball to close out over 19.2.',
          source: 'ai',
          created_at: '2026-12-23T15:40:37.679Z',
        },
      ],
    } as never);

    const recent = await commentaryRepository.listRecent('demo', 10);
    expect(recent).toHaveLength(1);
    expect(recent[0].ballSeq).toBe(122);
    const listRecentSql = String(querySpy.mock.calls[0][0]);
    expect(listRecentSql).toContain('INNER JOIN balls b');
    expect(listRecentSql).toContain('b.innings = c.innings');
    expect(listRecentSql).toContain('b.over_number = c.over_number');
    expect(listRecentSql).toContain('ORDER BY c.ball_seq DESC, c.created_at DESC');

    await commentaryRepository.listSince('demo', 100, 50);
    const listSinceSql = String(querySpy.mock.calls[1][0]);
    expect(listSinceSql).toContain('INNER JOIN balls b');
    expect(listSinceSql).toContain('c.ball_seq > $2');

    // Simulate ball deleted by match reset before insertIfAbsent completes
    querySpy.mockResolvedValueOnce({ rows: [] } as never);
    querySpy.mockResolvedValueOnce({ rows: [] } as never);
    const staleInsert = await commentaryRepository.insertIfAbsent({
      matchId: 'demo',
      ballSeq: 262,
      innings: 2,
      overNumber: 19,
      contextLabel: 'Over 19.6 · IND 195/6',
      commentary: 'Stale orphan commentary.',
      source: 'ai',
    });
    expect(staleInsert).toEqual({ record: null, inserted: false, skippedStale: true });
    const insertSql = String(querySpy.mock.calls[2][0]);
    expect(insertSql).toContain('FROM balls b');
    expect(insertSql).toContain('b.match_id = $1');
    expect(insertSql).toContain('b.seq = $2');
    expect(insertSql).toContain('b.innings = $3');
    expect(insertSql).toContain('b.over_number = $4');
    expect(insertSql).toContain('$5::varchar(200)');
    expect(insertSql).toContain('$6::text');
    expect(insertSql).toContain('$7::varchar(16)');
    expect(insertSql).not.toMatch(/SELECT\s+\$1,/);
  });

  it('discards stale in-flight commentary when match resets while Gemini is running', async () => {
    setCommentaryClientOverride({
      interactions: {
        create: async () => ({
          output_text: JSON.stringify({
            commentary: 'FOUR! R. Sharma hits P. Cummins cleanly for four, IND 18/1.',
          }),
        }),
      },
    });

    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    // Ball disappeared or replaced by a different delivery UUID after match reset
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    const insertSpy = vi.spyOn(commentaryRepository, 'insertIfAbsent');
    const updateBallSpy = vi.spyOn(ballRepository, 'updateCommentary');
    const published: LiveCommentaryRecord[] = [];
    setDeliveryPublisher({
      publishBall: () => {},
      publishCommentary: (c) => published.push(c),
    });

    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const staleBall = makeBall({ seq: 262, id: 'old-cycle-uuid', innings: 2, over: 19 });
    const result = await commentaryService.generateForBall(staleBall, makeMatch(), makeScoreboard());

    expect(result.inserted).toBe(false);
    expect(result.record).toBeNull();
    expect(result.skippedStale).toBe(true);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(updateBallSpy).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);
  });

  it('sets Cache-Control: no-store and recovers cleanly when GET commentary receives a stale since cursor', async () => {
    const app = createApp();
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch({ lastSeq: 122 }));

    const currentRows: LiveCommentaryRecord[] = [
      {
        id: 'c-122',
        matchId: 'demo',
        ballSeq: 122,
        innings: 1,
        overNumber: 19,
        contextLabel: 'Over 19.2 · AUS 181/9',
        commentary: 'Current match latest commentary.',
        source: 'ai',
        createdAt: '2026-12-23T15:40:37.679Z',
      },
    ];
    const recentSpy = vi.spyOn(commentaryRepository, 'listRecent').mockResolvedValue(currentRows);
    const sinceSpy = vi.spyOn(commentaryRepository, 'listSince').mockResolvedValue([]);

    // Client sends stale cursor 262 from before reset while match.lastSeq is 122
    const res = await request(app).get('/api/matches/demo/commentary?since=262&limit=30');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(recentSpy).toHaveBeenCalledWith('demo', 30);
    expect(sinceSpy).not.toHaveBeenCalled();
    expect(res.body.lastSeq).toBe(122);
    expect(res.body.commentary[0].ballSeq).toBe(122);
  });

  it('clamps stale commentarySince cursors above currentMaxSeq during WebSocket replay', async () => {
    const server = http.createServer();
    const hub: MatchWsHub = attachMatchWebSocketHub(server, ['http://localhost:3000']);

    const validEntry: LiveCommentaryRecord = {
      id: 'c-122',
      matchId: 'demo',
      ballSeq: 122,
      innings: 1,
      overNumber: 19,
      contextLabel: 'Over 19.2 · AUS 181/9',
      commentary: 'Latest valid delivery commentary.',
      source: 'ai',
      createdAt: '2026-12-23T15:40:37.679Z',
    };
    const orphanEntry: LiveCommentaryRecord = {
      id: 'c-262',
      matchId: 'demo',
      ballSeq: 262,
      innings: 2,
      overNumber: 19,
      contextLabel: 'Over 19.6 · IND 195/6',
      commentary: 'Stale orphan from previous match.',
      source: 'ai',
      createdAt: '2026-12-23T15:32:53.533Z',
    };

    vi.spyOn(matchRepository, 'findById').mockResolvedValue(makeMatch({ lastSeq: 122 }));
    vi.spyOn(ballRepository, 'getMaxSeq').mockResolvedValue(122);
    vi.spyOn(ballRepository, 'listSince').mockResolvedValue([]);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([]);
    const listSinceSpy = vi
      .spyOn(commentaryRepository, 'listSince')
      .mockResolvedValue([validEntry, orphanEntry]);

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    const received: WebSocketInboundMessage[] = [];
    const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=demo&since=122&commentarySince=262`);

    await new Promise<void>((resolve, reject) => {
      ws.on('message', (data) => {
        const parsed = JSON.parse(String(data)) as WebSocketInboundMessage;
        received.push(parsed);
        if (parsed.type === 'commentary') {
          resolve();
        }
      });
      ws.on('error', reject);
    });

    // Give a brief tick to verify orphan 262 is NOT sent
    await new Promise((r) => setTimeout(r, 30));

    expect(listSinceSpy).toHaveBeenCalledWith('demo', 0, 200);
    const commentaryEvents = received.filter(
      (msg): msg is Extract<WebSocketInboundMessage, { type: 'commentary' }> =>
        msg.type === 'commentary'
    );
    expect(commentaryEvents.map((e) => e.commentary.ballSeq)).toEqual([122]);

    ws.close();
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('orders, deduplicates, isolates by match, reconciles resets, and rejects stale ball #262 on the frontend', () => {
    const staleOrphan: LiveCommentaryRecord = {
      id: 'c-262',
      matchId: 'demo',
      ballSeq: 262,
      innings: 2,
      overNumber: 19,
      contextLabel: 'Over 19.6 · IND 195/6',
      commentary: 'Stale orphan commentary.',
      source: 'ai',
      createdAt: '2026-12-23T15:32:53.533Z',
    };
    const latest122: LiveCommentaryRecord = {
      id: 'c-122',
      matchId: 'demo',
      ballSeq: 122,
      innings: 1,
      overNumber: 19,
      contextLabel: 'Over 19.2 · AUS 181/9',
      commentary: 'Newest delivery commentary.',
      source: 'ai',
      createdAt: '2026-12-23T15:40:37.679Z',
    };
    const prev121: LiveCommentaryRecord = {
      id: 'c-121',
      matchId: 'demo',
      ballSeq: 121,
      innings: 1,
      overNumber: 19,
      contextLabel: 'Over 19.1 · AUS 181/9',
      commentary: 'Previous delivery commentary.',
      source: 'fallback',
      createdAt: '2026-12-23T15:40:34.000Z',
    };
    const otherMatch: LiveCommentaryRecord = {
      ...latest122,
      id: 'other-122',
      matchId: 'other-match',
    };

    const merged = mergeCommentaryBySeq([staleOrphan, prev121], [latest122, otherMatch], {
      matchId: 'demo',
      maxBallSeq: 122,
      enforceMaxSeq: true,
    });
    expect(merged.map((e) => e.ballSeq)).toEqual([122, 121]);

    // Reconnect snapshot after server reset/purge replaces stale local state completely
    const reconciled = reconcileCommentarySnapshot({
      existing: [staleOrphan],
      incoming: [prev121, latest122],
      matchId: 'demo',
      serverLastSeq: 122,
      currentLastSeq: 262,
      maxBallSeq: 122,
    });
    expect(reconciled.replaced).toBe(true);
    expect(reconciled.lastSeq).toBe(122);
    expect(reconciled.entries.map((e) => e.ballSeq)).toEqual([122, 121]);

    // Pending indicator ignores stale #262 and accurately flags ball #123
    const pending = computePendingCommentaryBallSeq({
      dataMode: 'live',
      matchId: 'demo',
      activeBalls: [makeBall({ seq: 122 }), makeBall({ seq: 123 })],
      commentary: [staleOrphan, latest122],
    });
    expect(pending).toBe(123);

    const caughtUp = computePendingCommentaryBallSeq({
      dataMode: 'live',
      matchId: 'demo',
      activeBalls: [makeBall({ seq: 122 })],
      commentary: [latest122],
    });
    expect(caughtUp).toBeNull();
  });

  it('renders latest entry first with ball number, innings, context, and timestamp on both latest and history cards', () => {
    const html = renderToStaticMarkup(
      createElement(LiveCommentaryPanel, {
        items: [
          {
            id: 'c-121',
            matchId: 'demo',
            ballSeq: 121,
            innings: 1,
            overNumber: 19,
            contextLabel: 'Over 19.1 · AUS 181/9',
            commentary: 'Earlier delivery text.',
            source: 'fallback',
            createdAt: '2026-12-23T15:40:34.000Z',
          },
          {
            id: 'c-122',
            matchId: 'demo',
            ballSeq: 122,
            innings: 1,
            overNumber: 19,
            contextLabel: 'Over 19.2 · AUS 181/9',
            commentary: 'Newest delivery text.',
            source: 'ai',
            createdAt: '2026-12-23T15:40:37.679Z',
          },
        ],
        loading: false,
        pendingBallSeq: 123,
        error: null,
        dataMode: 'live',
      })
    );

    expect(html.indexOf('Newest delivery text.')).toBeLessThan(
      html.indexOf('Earlier delivery text.')
    );
    expect(html).toContain('Ball #122');
    expect(html).toContain('Ball #121');
    expect(html).toContain('Innings 1');
    expect(html).toContain('Over 19.2 · AUS 181/9');
    expect(html).toContain('Over 19.1 · AUS 181/9');
    expect(html).toContain('AI Commentary');
    expect(html).toContain('Verified · Fallback');
    expect(html).toContain('Generating commentary for ball #123');
    expect(html).toContain('Showing latest completed entry (#122)');
  });

  it('retries transient Gemini 503 errors once and persists+broadcasts AI commentary on success', async () => {
    let calls = 0;
    const createSpy = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new Error('503 temporarily unavailable'), { status: 503 });
      }
      return {
        output_text: '```json\n{"commentary":"FOUR! R. Sharma punches P. Cummins away for four, IND 18/1."}\n```',
      };
    });
    setCommentaryClientOverride({ interactions: { create: createSpy } });

    const ball = makeBall({ seq: 16, id: 'ball-16', runsOffBat: 4, totalRuns: 4, isBoundaryFour: true });
    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockResolvedValue(ball);
    vi.spyOn(ballRepository, 'updateCommentary').mockResolvedValue();
    vi.spyOn(commentaryRepository, 'insertIfAbsent').mockImplementation(async (input) => ({
      record: {
        id: 'comm-16',
        matchId: input.matchId,
        ballSeq: input.ballSeq,
        innings: input.innings,
        overNumber: input.overNumber,
        contextLabel: input.contextLabel,
        commentary: input.commentary,
        source: input.source,
        createdAt: '2026-12-23T16:00:01.000Z',
      },
      inserted: true,
    }));
    const published: LiveCommentaryRecord[] = [];
    setDeliveryPublisher({
      publishBall: () => {},
      publishCommentary: (c) => published.push(c),
    });

    const result = await commentaryService.generateForBall(ball, makeMatch(), makeScoreboard());
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(result.inserted).toBe(true);
    expect(result.source).toBe('ai');
    expect(published).toHaveLength(1);
    expect(published[0].ballSeq).toBe(16);
    expect(published[0].source).toBe('ai');
  });

  it('does not retry non-transient 403 errors and immediately persists labeled fallback commentary', async () => {
    const createSpy = vi.fn(async () => {
      throw Object.assign(new Error('403 permission denied'), { status: 403 });
    });
    setCommentaryClientOverride({ interactions: { create: createSpy } });

    const ball = makeBall({ seq: 17, id: 'ball-17', runsOffBat: 1, totalRuns: 1 });
    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockResolvedValue(ball);
    vi.spyOn(ballRepository, 'updateCommentary').mockResolvedValue();
    vi.spyOn(commentaryRepository, 'insertIfAbsent').mockImplementation(async (input) => ({
      record: {
        id: 'comm-17',
        matchId: input.matchId,
        ballSeq: input.ballSeq,
        innings: input.innings,
        overNumber: input.overNumber,
        contextLabel: input.contextLabel,
        commentary: input.commentary,
        source: input.source,
        createdAt: '2026-12-23T16:00:02.000Z',
      },
      inserted: true,
    }));

    const result = await commentaryService.generateForBall(ball, makeMatch(), makeScoreboard());
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(result.source).toBe('fallback');
    expect(result.record?.ballSeq).toBe(17);
  });

  it('transitions pending status from generating to delayed and clears when matching commentary arrives, without exposing secrets in config info', () => {
    const safeInfo = getSafeCommentaryConfigInfo();
    expect(Object.keys(safeInfo)).not.toContain('apiKey');
    expect(Object.keys(safeInfo)).not.toContain('geminiApiKey');
    expect(safeInfo).toMatchObject({
      model: env.geminiCommentaryModel,
      timeoutMs: env.geminiCommentaryTimeoutMs,
      matchId: env.geminiCommentaryMatchId,
    });

    const ballTime = '2026-12-23T16:00:00.000Z';
    const ball16 = makeBall({ seq: 16, id: 'ball-16', timestamp: ballTime });
    const baseMs = new Date(ballTime).getTime();

    expect(
      computePendingCommentaryState({
        dataMode: 'live',
        matchId: 'demo',
        activeBalls: [ball16],
        commentary: [],
        nowMs: baseMs + 5_000,
      })
    ).toEqual({ ballSeq: 16, status: 'generating' });

    expect(
      computePendingCommentaryState({
        dataMode: 'live',
        matchId: 'demo',
        activeBalls: [ball16],
        commentary: [],
        nowMs: baseMs + COMMENTARY_DELAYED_AFTER_MS + 1_000,
      })
    ).toEqual({ ballSeq: 16, status: 'delayed' });

    expect(
      computePendingCommentaryState({
        dataMode: 'live',
        matchId: 'demo',
        activeBalls: [ball16],
        commentary: [
          {
            id: 'comm-16',
            matchId: 'demo',
            ballSeq: 16,
            innings: 1,
            overNumber: 1,
            contextLabel: 'Over 1.6 · IND 18/1',
            commentary: '1 run taken off P. Cummins.',
            source: 'fallback',
            createdAt: '2026-12-23T16:00:05.000Z',
          },
        ],
        nowMs: baseMs + COMMENTARY_DELAYED_AFTER_MS + 1_000,
      })
    ).toEqual({ ballSeq: null, status: 'idle' });

    const delayedHtml = renderToStaticMarkup(
      createElement(LiveCommentaryPanel, {
        items: [],
        loading: false,
        pendingBallSeq: 16,
        pendingStatus: 'delayed',
        error: null,
        dataMode: 'live',
        onRetry: () => {},
      })
    );
    expect(delayedHtml).toContain('Commentary for ball #16 is delayed.');
    expect(delayedHtml).toContain('Retry');
    expect(delayedHtml).not.toContain('animate-pulse');
  });

  it('does not retry daily 429 quota exhaustion, activates cooldown, logs safe diagnostics, and recovers after cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T16:00:00.000Z'));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const secretKey = 'AIzaSyFakeSecretValueForRedactionTest12345';
    let calls = 0;
    const createSpy = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(
          new Error(
            `429 Rate limit exceeded for model gemini-3.5-flash-lite (limit: 500 requests per day on Free Tier). Please retry in 15h13m26s. key=${secretKey}`
          ),
          { status: 429, name: 'RateLimitError' }
        );
      }
      return {
        output_text: JSON.stringify({
          commentary: 'R. Sharma takes 1 run off P. Cummins, moving IND to 18/1.',
        }),
      };
    });
    setCommentaryClientOverride({ interactions: { create: createSpy } });

    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockImplementation(async (_m, seq) =>
      makeBall({ seq, id: `ball-${seq}` })
    );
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
        createdAt: new Date().toISOString(),
      },
      inserted: true,
    }));

    // Ball 30 hits daily 429 quota -> NO retry (called once), labeled fallback, logs sanitized diagnostics
    const res30 = await commentaryService.generateForBall(
      makeBall({ seq: 30, id: 'ball-30' }),
      makeMatch(),
      makeScoreboard()
    );
    expect(res30.source).toBe('fallback');
    expect(createSpy).toHaveBeenCalledTimes(1);

    const warnLogs = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnLogs.some((l) => l.includes('"failureCategory":"quota_exhausted"'))).toBe(true);
    expect(warnLogs.some((l) => l.includes('"httpStatus":429'))).toBe(true);
    expect(warnLogs.some((l) => l.includes(`"model":"${env.geminiCommentaryModel}"`))).toBe(true);
    expect(warnLogs.some((l) => l.includes(`"timeoutMs":${env.geminiCommentaryTimeoutMs}`))).toBe(true);
    expect(warnLogs.every((l) => !l.includes(secretKey))).toBe(true);

    expect(getSafeCommentaryConfigInfo()).toMatchObject({
      cooldownActive: true,
      cooldownCategory: 'quota_exhausted',
      sdkRetriesDisabled: true,
    });

    // Ball 31 during cooldown immediately persists fallback without calling Gemini again
    const res31 = await commentaryService.generateForBall(
      makeBall({ seq: 31, id: 'ball-31' }),
      makeMatch(),
      makeScoreboard()
    );
    expect(res31.source).toBe('fallback');
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('"status":"gemini_cooldown"'))).toBe(true);

    // After max quota cooldown expires (61 minutes), automatically probes Gemini again and recovers to source: "ai"
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    const res32 = await commentaryService.generateForBall(
      makeBall({ seq: 32, id: 'ball-32' }),
      makeMatch(),
      makeScoreboard()
    );
    expect(res32.source).toBe('ai');
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(getSafeCommentaryConfigInfo().cooldownActive).toBe(false);
  });

  it('classifies auth, model_not_found, parse, rate_limited, and redacts sensitive tokens safely', () => {
    const auth = classifyCommentaryError(
      Object.assign(new Error('401 API_KEY_INVALID Bearer super.secret.token'), { status: 401 })
    );
    expect(auth.failureCategory).toBe('auth_error');
    expect(auth.httpStatus).toBe(401);
    expect(auth.reason).toContain('Bearer [REDACTED]');
    expect(auth.reason).not.toContain('super.secret.token');

    const notFound = classifyCommentaryError(
      Object.assign(new Error('404 NOT_FOUND model missing'), { statusCode: 404 })
    );
    expect(notFound.failureCategory).toBe('model_not_found');
    expect(notFound.httpStatus).toBe(404);

    const burstLimit = classifyCommentaryError(
      Object.assign(new Error('429 Resource exhausted. Please retry in 12s.'), { status: 429 })
    );
    expect(burstLimit.failureCategory).toBe('rate_limited');
    expect(burstLimit.retryAfterMs).toBe(12_000);

    const keyLeak = classifyCommentaryError(
      new Error('Request failed: https://example.com?key=AIzaSyAnotherFakeKey99999999999&x=1')
    );
    expect(keyLeak.reason).not.toContain('AIzaSyAnotherFakeKey99999999999');
    expect(keyLeak.reason).toContain('key=[REDACTED]');
  });

  it('retries transient 429 rate_limited errors once and distinguishes empty_output, invalid_json, and invalid_schema', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(commentaryRepository, 'findByMatchAndSeq').mockResolvedValue(null);
    vi.spyOn(ballRepository, 'findByMatchAndSeq').mockImplementation(async (_m, seq) =>
      makeBall({ seq, id: `ball-${seq}` })
    );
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
        createdAt: new Date().toISOString(),
      },
      inserted: true,
    }));

    // Transient 429 recovers on attempt 2
    let attempts = 0;
    setCommentaryClientOverride({
      interactions: {
        create: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw Object.assign(new Error('429 rate limit exceeded, retry in 2s'), { status: 429 });
          }
          return {
            output_text: JSON.stringify({
              commentary: '1 run taken by R. Sharma off P. Cummins, IND 18/1.',
            }),
          };
        },
      },
    });
    const recovered = await commentaryService.generateForBall(
      makeBall({ seq: 40, id: 'ball-40' }),
      makeMatch(),
      makeScoreboard()
    );
    expect(recovered.source).toBe('ai');
    expect(attempts).toBe(2);

    // empty_output
    setCommentaryClientOverride({ interactions: { create: async () => ({ output_text: '' }) } });
    await commentaryService.generateForBall(makeBall({ seq: 41, id: 'ball-41' }), makeMatch(), makeScoreboard());

    // invalid_json
    setCommentaryClientOverride({ interactions: { create: async () => ({ output_text: 'not json' }) } });
    await commentaryService.generateForBall(makeBall({ seq: 42, id: 'ball-42' }), makeMatch(), makeScoreboard());

    // invalid_schema
    setCommentaryClientOverride({
      interactions: { create: async () => ({ output_text: JSON.stringify({ text: 'wrong key' }) }) },
    });
    await commentaryService.generateForBall(makeBall({ seq: 43, id: 'ball-43' }), makeMatch(), makeScoreboard());

    const joined = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(joined).toContain('"failureCategory":"empty_output"');
    expect(joined).toContain('"failureCategory":"invalid_json"');
    expect(joined).toContain('"failureCategory":"invalid_schema"');
  });
});

