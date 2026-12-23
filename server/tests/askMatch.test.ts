import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BallEvent, MatchSummary } from '../../src/types/contract.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config/env.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import {
  askMatchService,
  buildDeterministicAnswer,
  buildGroundedMatchContext,
  hasUnsupportedNumericClaim,
  setAskClientOverride,
  type AskClientLike,
} from '../src/services/askMatchService.ts';

const MATCH: MatchSummary = {
  id: 'demo',
  title: 'India vs Australia',
  series: '2nd T20I',
  format: 'T20I',
  venue: 'Wankhede Stadium, Mumbai',
  status: 'live',
  totalOvers: 20,
  inningsCount: 2,
  toss: 'India won the toss and elected to bat',
  startTime: '19:00 IST',
  teams: [
    { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
    { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
  ],
  targetScore: null,
  resultText: null,
  lastSeq: 6,
  currentInnings: 1,
  battingTeamCode: 'IND',
  bowlingTeamCode: 'AUS',
};

const BALLS: BallEvent[] = [
  {
    type: 'ball',
    seq: 1,
    id: 'b-1',
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: 1,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    runsOffBat: 4,
    extraRuns: 0,
    totalRuns: 4,
    isBoundaryFour: true,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Crisp drive through extra cover for four.',
    timestamp: '2026-12-23T05:00:00.000Z',
  },
  {
    type: 'ball',
    seq: 2,
    id: 'b-2',
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: 2,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'R. Sharma',
    nonStriker: 'V. Kohli',
    bowler: 'M. Starc',
    runsOffBat: 1,
    extraRuns: 0,
    totalRuns: 1,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Tucked away to mid-wicket for a single.',
    timestamp: '2026-12-23T05:00:03.000Z',
  },
  {
    type: 'ball',
    seq: 3,
    id: 'b-3',
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: 3,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'V. Kohli',
    nonStriker: 'R. Sharma',
    bowler: 'M. Starc',
    runsOffBat: 6,
    extraRuns: 0,
    totalRuns: 6,
    isBoundaryFour: false,
    isBoundarySix: true,
    isWicket: false,
    commentary: 'Launched over long-on for a massive six!',
    timestamp: '2026-12-23T05:00:06.000Z',
  },
  {
    type: 'ball',
    seq: 4,
    id: 'b-4',
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: 4,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'V. Kohli',
    nonStriker: 'R. Sharma',
    bowler: 'M. Starc',
    runsOffBat: 0,
    extraRuns: 0,
    totalRuns: 0,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: true,
    wicketType: 'caught',
    dismissedBatter: 'V. Kohli',
    fielder: 'G. Maxwell',
    commentary: 'Caught at deep mid-wicket! Huge wicket for Australia.',
    timestamp: '2026-12-23T05:00:09.000Z',
  },
  {
    type: 'ball',
    seq: 5,
    id: 'b-5',
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: 5,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'S. Yadav',
    nonStriker: 'R. Sharma',
    bowler: 'M. Starc',
    runsOffBat: 0,
    extraRuns: 1,
    totalRuns: 1,
    extraType: 'wide',
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Wide down the leg side.',
    timestamp: '2026-12-23T05:00:12.000Z',
  },
  {
    type: 'ball',
    seq: 6,
    id: 'b-6',
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: 6,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'S. Yadav',
    nonStriker: 'R. Sharma',
    bowler: 'M. Starc',
    runsOffBat: 2,
    extraRuns: 0,
    totalRuns: 2,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Driven through covers for two.',
    timestamp: '2026-12-23T05:00:15.000Z',
  },
];

describe('Ask the Match AI — grounding, safety, and resilience', () => {
  const app = createApp();

  beforeEach(() => {
    vi.restoreAllMocks();
    setAskClientOverride(null);
    vi.spyOn(matchRepository, 'findById').mockResolvedValue(MATCH);
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue(BALLS);
  });

  afterEach(() => {
    setAskClientOverride(null);
  });

  it('calls Gemini server-side with verified PostgreSQL context, store=false, minimal thinking, and ignores fake frontend stats', async () => {
    let capturedParams: Record<string, unknown> | undefined;
    const mockClient: AskClientLike = {
      interactions: {
        create: vi.fn(async (params) => {
          capturedParams = params;
          return {
            output_text: JSON.stringify({
              answer: 'IND are 14/1 after 1.0 overs at Wankhede Stadium, Mumbai.',
              grounded: true,
              citations: [
                { label: 'Score', value: '14/1' },
                { label: 'Overs', value: '1.0' },
              ],
            }),
          };
        }),
      },
    };
    setAskClientOverride(mockClient);

    const res = await request(app)
      .post('/api/matches/demo/ask')
      .send({
        question: 'What is the current score?',
        // Attempted frontend spoofing — must be completely stripped/ignored
        score: '999/0',
        wickets: 0,
        topScorer: 'Fake Player',
      });

    expect(res.status).toBe(200);
    expect(res.body.grounded).toBe(true);
    expect(res.body.source).toBe('gemini');
    expect(res.body.answer).toContain('14/1');
    expect(res.body.answer).not.toContain('999/0');
    expect(res.body.answer).not.toContain('Fake Player');

    expect(capturedParams?.store).toBe(false);
    expect(capturedParams?.generation_config).toEqual({ thinking_level: 'minimal' });
    const prompt = String(capturedParams?.input ?? '');
    expect(prompt).toContain('Wankhede Stadium, Mumbai');
    expect(prompt).not.toContain('999/0');
    expect(prompt).not.toContain('Fake Player');
  });

  it('detects and blocks hallucinated numeric claims unsupported by retrieved PostgreSQL data', async () => {
    const context = buildGroundedMatchContext(MATCH, BALLS);
    expect(hasUnsupportedNumericClaim('IND are 14/1 after 1.0 overs.', context)).toBe(false);
    expect(hasUnsupportedNumericClaim('IND are 245/3 after 18.2 overs.', context)).toBe(true);
    expect(hasUnsupportedNumericClaim('Kohli scored 89 runs off 45 balls.', context)).toBe(true);
    expect(hasUnsupportedNumericClaim('The run rate is 15.75 per over.', context)).toBe(true);

    // When Gemini returns a fabricated score, askMatchService rejects it and returns verified deterministic answer
    setAskClientOverride({
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({
            answer: 'India are dominating at 245/3 after 18.2 overs!',
            grounded: true,
          }),
        })),
      },
    });

    const result = await askMatchService.answerQuestion('demo', 'What is the current score?');
    expect(result.grounded).toBe(true);
    expect(result.source).toBe('deterministic');
    expect(result.answer).not.toContain('245/3');
    expect(result.answer).toContain('14/1');
  });

  it('answers metadata questions even before deliveries exist and refuses live stats when balls are empty', async () => {
    vi.spyOn(ballRepository, 'listAllForMatch').mockResolvedValue([]);
    const context = buildGroundedMatchContext(MATCH, []);

    const venue = buildDeterministicAnswer(context, 'Where is this match being played?');
    expect(venue.grounded).toBe(true);
    expect(venue.answer).toContain('Wankhede Stadium, Mumbai');

    const teams = buildDeterministicAnswer(context, 'Which teams are playing?');
    expect(teams.grounded).toBe(true);
    expect(teams.answer).toContain('India');
    expect(teams.answer).toContain('Australia');

    const score = buildDeterministicAnswer(context, 'What is the current score?');
    expect(score.grounded).toBe(false);
    expect(score.refusalReason).toBe('empty_match_data');
    expect(score.answer).toContain('not available');
  });

  it('covers score, run rate, wickets, recent balls, innings status, teams, venue, top scorer, bowler, and extras', () => {
    const context = buildGroundedMatchContext(MATCH, BALLS);

    expect(buildDeterministicAnswer(context, 'What is the current score?').answer).toContain('14/1');
    expect(buildDeterministicAnswer(context, 'What is the run rate?').answer).toContain('14.00');
    expect(buildDeterministicAnswer(context, 'How many wickets fell?').answer).toContain('1 wicket');
    expect(buildDeterministicAnswer(context, 'What happened on the recent balls?').answer).toContain('Driven through covers');
    expect(buildDeterministicAnswer(context, 'What is the innings status?').answer).toContain('Innings 1');
    expect(buildDeterministicAnswer(context, 'Who is playing?').answer).toContain('Australia');
    expect(buildDeterministicAnswer(context, 'What is the venue?').answer).toContain('Wankhede Stadium');
    expect(buildDeterministicAnswer(context, 'Who is the top scorer?').answer).toContain('V. Kohli');
    expect(buildDeterministicAnswer(context, 'Who is bowling right now?').answer).toContain('M. Starc');
    expect(buildDeterministicAnswer(context, 'How many extras?').answer).toContain('1 extra');
    expect(buildDeterministicAnswer(context, 'Who will win next year World Cup?').grounded).toBe(false);
  });

  it('refuses unsupported weather and external questions even when they mention stadium or ground', () => {
    const context = buildGroundedMatchContext(MATCH, BALLS);

    const weather = buildDeterministicAnswer(context, 'What is the stadium weather forecast tomorrow?');
    expect(weather.grounded).toBe(false);
    expect(weather.refusalReason).toBe('insufficient_match_context');
    expect(weather.answer).not.toContain('Wankhede Stadium');

    const rain = buildDeterministicAnswer(context, 'Will it rain at the ground?');
    expect(rain.grounded).toBe(false);
    expect(rain.refusalReason).toBe('insufficient_match_context');
    expect(rain.answer).not.toContain('Wankhede Stadium');

    const venue = buildDeterministicAnswer(context, 'Where is this match being played?');
    expect(venue.grounded).toBe(true);
    expect(venue.answer).toContain('Wankhede Stadium, Mumbai');
  });

  it('handles Gemini timeout, 503 API errors, empty responses, and invalid JSON gracefully without inventing facts', async () => {
    // 1. Timeout falls back cleanly to verified deterministic answer
    const slowClient: AskClientLike = {
      interactions: {
        create: vi.fn(
          () =>
            new Promise<{ output_text?: string }>((resolve) =>
              setTimeout(
                () =>
                  resolve({
                    output_text: JSON.stringify({ answer: 'Too late', grounded: true }),
                  }),
                250
              )
            )
        ),
      },
    };
    const timeoutRes = await askMatchService.answerQuestion('demo', 'What is the current score?', {
      client: slowClient,
      timeoutMs: 30,
      fallbackModel: null,
    });
    expect(timeoutRes.grounded).toBe(true);
    expect(timeoutRes.source).toBe('deterministic');
    expect(timeoutRes.answer).toContain('14/1');

    // 2. Empty output falls back cleanly
    const emptyClient: AskClientLike = {
      interactions: { create: vi.fn(async () => ({ output_text: '   ' })) },
    };
    const emptyRes = await askMatchService.answerQuestion('demo', 'How many wickets?', {
      client: emptyClient,
      fallbackModel: null,
    });
    expect(emptyRes.grounded).toBe(true);
    expect(emptyRes.source).toBe('deterministic');
    expect(emptyRes.answer).toContain('1 wicket');

    // 3. Invalid JSON falls back cleanly
    const badJsonClient: AskClientLike = {
      interactions: { create: vi.fn(async () => ({ output_text: 'not valid json {{{' })) },
    };
    const badJsonRes = await askMatchService.answerQuestion('demo', 'What is the venue?', {
      client: badJsonClient,
      fallbackModel: null,
    });
    expect(badJsonRes.grounded).toBe(true);
    expect(badJsonRes.source).toBe('deterministic');
    expect(badJsonRes.answer).toContain('Wankhede Stadium');

    // 4. Transient 503 retries secondary Gemini AI model and succeeds
    const modelsTried: string[] = [];
    const retryClient: AskClientLike = {
      interactions: {
        create: vi.fn(async (params) => {
          const model = String(params.model);
          modelsTried.push(model);
          if (model === 'gemini-3.5-flash-lite') {
            throw new Error('503 service experiencing high demand');
          }
          return {
            output_text: JSON.stringify({
              answer: 'IND are 14/1 after 1.0 overs.',
              grounded: true,
            }),
          };
        }),
      },
    };
    const recovered = await askMatchService.answerQuestion('demo', 'Score?', {
      client: retryClient,
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-helium',
      timeoutMs: 5000,
    });
    expect(recovered.source).toBe('gemini');
    expect(recovered.grounded).toBe(true);
    expect(modelsTried).toEqual(['gemini-3.5-flash-lite', 'gemini-helium']);
  });

  it('validates match ID and question length and parses blank GEMINI_ASK_* env vars safely', async () => {
    const badMatch = await request(app)
      .post('/api/matches/bad$id!/ask')
      .send({ question: 'What is the score?' });
    expect(badMatch.status).toBe(400);

    const tooShort = await request(app).post('/api/matches/demo/ask').send({ question: 'a' });
    expect(tooShort.status).toBe(400);

    const tooLong = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'x'.repeat(301) });
    expect(tooLong.status).toBe(400);

    const cfg = loadConfig({ GEMINI_ASK_MODEL: '', GEMINI_ASK_TIMEOUT_MS: '' });
    expect(cfg.geminiAskModel).toBe('gemini-3.5-flash-lite');
    expect(cfg.geminiAskTimeoutMs).toBe(12000);
  });
});
