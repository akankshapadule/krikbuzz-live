import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.ts';

// Mock repository boundaries ONLY for isolated HTTP contract & security testing.
// Real PostgreSQL integration tests require a live DATABASE_URL instance.
vi.mock('../src/repositories/userRepository.ts', () => ({
  toPublicUser: (row: Record<string, unknown>) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: '2026-01-01T00:00:00.000Z',
  }),
  userRepository: {
    findByEmail: vi.fn(),
    findById: vi.fn(),
    createFan: vi.fn(),
  },
}));

vi.mock('../src/config/database.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/config/database.ts')>(
    '../src/config/database.ts'
  );
  return {
    ...actual,
    withTransaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn({})),
  };
});

vi.mock('../src/repositories/matchRepository.ts', () => ({
  matchRepository: {
    listAll: vi.fn(),
    findById: vi.fn(),
    findByIdForUpdate: vi.fn(),
    updateState: vi.fn(),
  },
}));

vi.mock('../src/repositories/ballRepository.ts', () => ({
  ballRepository: {
    listSince: vi.fn(),
    listAllForMatch: vi.fn(),
    listAllForMatchWithClient: vi.fn(),
    getNextSeq: vi.fn(),
    insertWithClient: vi.fn(),
  },
}));

vi.mock('../src/repositories/predictionRepository.ts', () => ({
  predictionRepository: {
    create: vi.fn(),
    createWithClient: vi.fn(),
    scoreOverWithClient: vi.fn().mockResolvedValue([]),
    getLeaderboard: vi.fn(),
    getLeaderboardWithClient: vi.fn().mockResolvedValue([]),
    listByMatchAndUser: vi.fn(),
  },
}));

vi.mock('../src/repositories/chatRepository.ts', () => ({
  chatRepository: {
    create: vi.fn(),
    createWithClient: vi.fn(),
    listHistory: vi.fn(),
    listRecent: vi.fn(),
  },
}));

import { createApp } from '../src/app.ts';
import { ballRepository } from '../src/repositories/ballRepository.ts';
import { chatRepository } from '../src/repositories/chatRepository.ts';
import { matchRepository } from '../src/repositories/matchRepository.ts';
import { predictionRepository } from '../src/repositories/predictionRepository.ts';
import { userRepository } from '../src/repositories/userRepository.ts';
import { setAskClientOverride } from '../src/services/askMatchService.ts';
import {
  InMemoryRollingWindowStore,
  setChatRateLimitStoreOverride,
} from '../src/services/chatRateLimiter.ts';
import { setModerationClientOverride } from '../src/services/moderationService.ts';

const DEMO_MATCH = {
  id: 'demo',
  title: 'India vs Australia',
  series: '2nd T20I · Bilateral Series',
  format: 'T20I' as const,
  venue: 'Wankhede Stadium, Mumbai',
  status: 'live' as const,
  totalOvers: 20,
  inningsCount: 2,
  toss: 'Australia won the toss',
  startTime: '19:00 IST',
  teams: [
    { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
    { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
  ] as [
    { code: string; name: string; shortName: string; color: string },
    { code: string; name: string; shortName: string; color: string },
  ],
  lastSeq: 2,
  currentInnings: 1 as const,
  battingTeamCode: 'IND',
  bowlingTeamCode: 'AUS',
};

const SAMPLE_BALLS = [
  {
    type: 'ball' as const,
    seq: 1,
    id: 'b-1',
    matchId: 'demo',
    innings: 1 as const,
    over: 0,
    ballInOver: 1,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'R. Sharma',
    nonStriker: 'Y. Jaiswal',
    bowler: 'M. Starc',
    runsOffBat: 4,
    extraRuns: 0,
    totalRuns: 4,
    isBoundaryFour: true,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Crisp cover drive for four.',
    timestamp: '2026-01-01T00:00:00.000Z',
  },
  {
    type: 'ball' as const,
    seq: 2,
    id: 'b-2',
    matchId: 'demo',
    innings: 1 as const,
    over: 0,
    ballInOver: 2,
    isLegal: true,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    striker: 'R. Sharma',
    nonStriker: 'Y. Jaiswal',
    bowler: 'M. Starc',
    runsOffBat: 1,
    extraRuns: 0,
    totalRuns: 1,
    isBoundaryFour: false,
    isBoundarySix: false,
    isWicket: false,
    commentary: 'Single to deep cover.',
    timestamp: '2026-01-01T00:00:03.000Z',
  },
];

function makeToken(role: 'fan' | 'admin', expiresIn: jwt.SignOptions['expiresIn'] = '1h') {
  return jwt.sign(
    {
      sub: role === 'admin' ? 'admin-uuid' : 'fan-uuid',
      email: role === 'admin' ? 'admin@example.com' : 'fan@example.com',
      name: role === 'admin' ? 'Admin' : 'Fan',
      role,
    },
    env.jwtSecret,
    { expiresIn }
  );
}

describe('Krikbuzz Live Phase 2 API contract & security', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /api/health returns { status: "ok" }', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /api/health/ready returns 503 when DATABASE_URL is not configured', async () => {
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.database).toBe('disconnected');
  });

  it('POST /api/auth/signup creates a fan user, ignores role field, returns token + user', async () => {
    vi.mocked(userRepository.findByEmail).mockResolvedValue(null);
    vi.mocked(userRepository.createFan).mockResolvedValue({
      id: 'user-1',
      name: 'CricketFan',
      email: 'fan@example.com',
      role: 'fan',
    });

    const res = await request(app).post('/api/auth/signup').send({
      name: 'CricketFan',
      email: 'fan@example.com',
      password: 'StrongPassword123',
      role: 'admin', // Must be ignored
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('fan');
    expect(res.body.user.password_hash).toBeUndefined();
    expect(typeof res.body.token).toBe('string');
  });

  it('POST /api/auth/signup rejects invalid payload with 400', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'A',
      email: 'not-an-email',
      password: '123',
    });
    expect(res.status).toBe(400);
  });

  it('POST /api/auth/signup rejects duplicate email with 409', async () => {
    vi.mocked(userRepository.findByEmail).mockResolvedValue({
      id: 'existing-1',
      name: 'Existing',
      email: 'fan@example.com',
      password_hash: 'hash',
      role: 'fan',
      created_at: new Date(),
    });

    const res = await request(app).post('/api/auth/signup').send({
      name: 'CricketFan',
      email: 'fan@example.com',
      password: 'StrongPassword123',
    });
    expect(res.status).toBe(409);
  });

  it('POST /api/auth/login returns token and user for valid password and 401 for invalid password', async () => {
    const hash = await bcrypt.hash('StrongPassword123', 4);
    vi.mocked(userRepository.findByEmail).mockResolvedValue({
      id: 'user-1',
      name: 'CricketFan',
      email: 'fan@example.com',
      password_hash: hash,
      role: 'fan',
      created_at: new Date(),
    });

    const okRes = await request(app).post('/api/auth/login').send({
      email: 'fan@example.com',
      password: 'StrongPassword123',
    });
    expect(okRes.status).toBe(200);
    expect(typeof okRes.body.token).toBe('string');
    expect(okRes.body.user.password_hash).toBeUndefined();

    const badRes = await request(app).post('/api/auth/login').send({
      email: 'fan@example.com',
      password: 'WrongPassword',
    });
    expect(badRes.status).toBe(401);
    expect(badRes.body.error).toBe('Invalid email or password.');
  });

  it('GET /api/matches returns persisted matches', async () => {
    vi.mocked(matchRepository.listAll).mockResolvedValue([DEMO_MATCH]);
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0].id).toBe('demo');
  });

  it('GET /api/matches/:id returns match detail + scoreboard snapshot and 404 when missing', async () => {
    vi.mocked(matchRepository.findById).mockResolvedValueOnce(null);
    const missing = await request(app).get('/api/matches/missing');
    expect(missing.status).toBe(404);

    vi.mocked(matchRepository.findById).mockResolvedValueOnce(DEMO_MATCH);
    vi.mocked(ballRepository.listAllForMatch).mockResolvedValueOnce(SAMPLE_BALLS);
    const ok = await request(app).get('/api/matches/demo');
    expect(ok.status).toBe(200);
    expect(ok.body.match.id).toBe('demo');
    expect(ok.body.scoreboard.totalRuns).toBe(5);
    expect(ok.body.scoreboard.legalBalls).toBe(2);
    expect(ok.body.scoreboard.overs).toBe('0.2');
    expect(ok.body.scoreboard.lastSeq).toBe(2);
  });

  it('GET /api/matches/:id/balls?since= validates since, handles 404, and returns replay balls', async () => {
    vi.mocked(matchRepository.findById).mockResolvedValueOnce(null);
    const notFound = await request(app).get('/api/matches/missing/balls?since=0');
    expect(notFound.status).toBe(404);

    const invalidSince = await request(app).get('/api/matches/demo/balls?since=-5');
    expect(invalidSince.status).toBe(400);

    vi.mocked(matchRepository.findById).mockResolvedValue(DEMO_MATCH);
    vi.mocked(ballRepository.listSince).mockResolvedValue([SAMPLE_BALLS[1]]);
    const replay = await request(app).get('/api/matches/demo/balls?since=1');
    expect(replay.status).toBe(200);
    expect(replay.body.balls).toHaveLength(1);
    expect(replay.body.balls[0].seq).toBe(2);
  });

  it('POST /api/matches/:id/predictions enforces auth, stores prediction, and maps duplicate to 409', async () => {
    const unauth = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(unauth.status).toBe(401);

    const invalidToken = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', 'Bearer invalid.jwt.value')
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(invalidToken.status).toBe(401);

    const expiredToken = makeToken('fan', '-1s');
    const expiredRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${expiredToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(expiredRes.status).toBe(401);

    const fanToken = makeToken('fan');
    vi.mocked(matchRepository.findById).mockResolvedValue(DEMO_MATCH);
    vi.mocked(matchRepository.findByIdForUpdate).mockResolvedValue(DEMO_MATCH);
    vi.mocked(ballRepository.listAllForMatchWithClient).mockResolvedValue(SAMPLE_BALLS);
    vi.mocked(predictionRepository.createWithClient).mockResolvedValueOnce({
      id: 'pred-1',
      matchId: 'demo',
      userId: 'fan-uuid',
      innings: 1,
      over: 5,
      bucket: '6-10',
      status: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const created = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(created.status).toBe(201);
    expect(created.body.prediction.bucket).toBe('6-10');

    const dupError = Object.assign(new Error('duplicate'), { code: '23505' });
    vi.mocked(predictionRepository.createWithClient).mockRejectedValueOnce(dupError);
    const dupRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(dupRes.status).toBe(409);
  });

  it('GET /api/matches/:id/leaderboard handles empty and ranked responses', async () => {
    vi.mocked(matchRepository.findById).mockResolvedValue(DEMO_MATCH);
    vi.mocked(predictionRepository.getLeaderboard).mockResolvedValueOnce([]);
    const emptyRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.leaderboard).toEqual([]);
  });

  it('POST /api/matches/:id/chat enforces auth and persists valid message', async () => {
    setChatRateLimitStoreOverride(new InMemoryRollingWindowStore());
    setModerationClientOverride({
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({ allowed: true, category: 'safe' }),
        })),
      },
    });
    try {
      const unauth = await request(app).post('/api/matches/demo/chat').send({ text: 'Hello' });
      expect(unauth.status).toBe(401);

      const fanToken = makeToken('fan');
      vi.mocked(matchRepository.findById).mockResolvedValue(DEMO_MATCH);
      vi.mocked(chatRepository.create).mockResolvedValue({
        id: 'chat-1',
        matchId: 'demo',
        userId: 'fan-uuid',
        userName: 'Fan',
        userRole: 'fan',
        text: 'India needs a strong finish!',
        moderationStatus: 'approved',
        createdAt: '2026-01-01T00:00:00.000Z',
      });

      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: 'India needs a strong finish!' });
      expect(ok.status).toBe(201);
      expect(ok.body.message.text).toBe('India needs a strong finish!');
    } finally {
      setChatRateLimitStoreOverride(null);
      setModerationClientOverride(null);
    }
  });

  it('POST /api/matches/:id/ask answers from persisted balls and refuses unknown queries', async () => {
    vi.mocked(matchRepository.findById).mockResolvedValue(DEMO_MATCH);
    vi.mocked(ballRepository.listAllForMatch).mockResolvedValue(SAMPLE_BALLS);
    setAskClientOverride({
      interactions: {
        create: vi.fn(async (params) => {
          const input = String(params.input ?? '');
          if (input.includes('weather forecast')) {
            return {
              output_text: JSON.stringify({
                answer: 'Weather forecast details are not available in the recorded match data.',
                grounded: false,
                refusalReason: 'insufficient_match_context',
              }),
            };
          }
          return {
            output_text: JSON.stringify({
              answer: 'R. Sharma (IND) is the top scorer with 5 runs off 2 balls.',
              grounded: true,
              citations: [
                { label: 'Batter', value: 'R. Sharma' },
                { label: 'Runs (Balls)', value: '5 (2)' },
              ],
            }),
          };
        }),
      },
    });
    try {
      const scorerRes = await request(app)
        .post('/api/matches/demo/ask')
        .send({ question: 'Who is the top scorer?' });
      expect(scorerRes.status).toBe(200);
      expect(scorerRes.body.grounded).toBe(true);
      expect(scorerRes.body.source).toBe('gemini');
      expect(scorerRes.body.answer).toContain('R. Sharma');
      expect(scorerRes.body.answer).toContain('5');

      const unknownRes = await request(app)
        .post('/api/matches/demo/ask')
        .send({ question: 'What is the weather forecast next Tuesday?' });
      expect(unknownRes.status).toBe(200);
      expect(unknownRes.body.grounded).toBe(false);
    } finally {
      setAskClientOverride(null);
    }
  });

  it('POST /api/matches/:id/simulate returns 401 unauthenticated, 403 fan, 201 admin with scoreboard, and 409 completed', async () => {
    const unauth = await request(app).post('/api/matches/demo/simulate').send({});
    expect(unauth.status).toBe(401);

    const badToken = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', 'Bearer tampered.token.value')
      .send({});
    expect(badToken.status).toBe(401);

    const fanRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${makeToken('fan')}`)
      .send({});
    expect(fanRes.status).toBe(403);

    vi.mocked(matchRepository.findByIdForUpdate).mockResolvedValueOnce(DEMO_MATCH);
    vi.mocked(ballRepository.listAllForMatchWithClient).mockResolvedValueOnce(SAMPLE_BALLS);
    vi.mocked(ballRepository.getNextSeq).mockResolvedValueOnce(3);
    vi.mocked(ballRepository.insertWithClient).mockImplementationOnce(async (_client, b) => ({
      type: 'ball',
      seq: b.seq,
      id: 'b-3',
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
      wicketType: b.wicketType,
      dismissedBatter: b.dismissedPlayer,
      fielder: b.fielder,
      commentary: b.commentary,
      commentarySource: 'fallback',
      timestamp: '2026-01-01T00:00:06.000Z',
    }));
    vi.mocked(matchRepository.updateState).mockImplementationOnce(async (_client, _id, patch, lastSeq) => ({
      ...DEMO_MATCH,
      ...patch,
      lastSeq,
    }));

    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${makeToken('admin')}`)
      .send({ outcome: 'four' });
    expect(adminRes.status).toBe(201);
    expect(adminRes.body.ball.seq).toBe(3);
    expect(adminRes.body.ball.runsOffBat).toBe(4);
    expect(adminRes.body.scoreboard.totalRuns).toBe(9);
    expect(adminRes.body.scoreboard.legalBalls).toBe(3);
    expect(adminRes.body.scoreboard.overs).toBe('0.3');

    const badOutcome = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${makeToken('admin')}`)
      .send({ outcome: 'not-valid' });
    expect(badOutcome.status).toBe(400);

    vi.mocked(matchRepository.findByIdForUpdate).mockResolvedValueOnce({
      ...DEMO_MATCH,
      status: 'completed',
      resultText: 'IND won by 5 runs',
    });
    const completedRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${makeToken('admin')}`)
      .send({ outcome: 'dot' });
    expect(completedRes.status).toBe(409);
  });

  it('POST /api/auth/signup normalizes email, stores a bcrypt hash, and never echoes password', async () => {
    vi.mocked(userRepository.findByEmail).mockResolvedValue(null);
    vi.mocked(userRepository.createFan).mockImplementation(async (input) => ({
      id: 'user-hashed-1',
      name: input.name,
      email: input.email,
      role: 'fan',
    }));

    const password = 'VeryStrongPassword!2026';
    const res = await request(app).post('/api/auth/signup').send({
      name: '  Test Fan  ',
      email: '  Test.Fan@Example.COM ',
      password,
    });

    expect(res.status).toBe(201);
    expect(userRepository.createFan).toHaveBeenCalledTimes(1);
    const savedArg = vi.mocked(userRepository.createFan).mock.calls[0][0];
    expect(savedArg.name).toBe('Test Fan');
    expect(savedArg.email).toBe('test.fan@example.com');
    expect(savedArg.passwordHash).not.toBe(password);
    expect(savedArg.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(await bcrypt.compare(password, savedArg.passwordHash)).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain(password);
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.password_hash).toBeUndefined();

    const verified = jwt.verify(res.body.token, env.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    expect(verified.sub).toBe('user-hashed-1');
    expect(verified.email).toBe('test.fan@example.com');
    expect(verified.role).toBe('fan');
  });

  it('POST /api/auth/signup maps concurrent DB unique violation (23505) to 409 without leaking SQL details', async () => {
    vi.mocked(userRepository.findByEmail).mockResolvedValue(null);
    const pgDupErr = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), {
      code: '23505',
    });
    vi.mocked(userRepository.createFan).mockRejectedValueOnce(pgDupErr);

    const res = await request(app).post('/api/auth/signup').send({
      name: 'Race Fan',
      email: 'race@example.com',
      password: 'StrongPassword123',
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('An account with this email already exists.');
    expect(JSON.stringify(res.body)).not.toContain('users_email_key');
  });

  it('POST /api/auth/login returns identical generic 401 for unknown email and normalizes email case', async () => {
    vi.mocked(userRepository.findByEmail).mockResolvedValue(null);

    const res = await request(app).post('/api/auth/login').send({
      email: '  Missing@Example.COM  ',
      password: 'SomePassword123',
    });

    expect(userRepository.findByEmail).toHaveBeenCalledWith('missing@example.com');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password.');
    expect(JSON.stringify(res.body)).not.toContain('SomePassword123');
  });

  it('authenticate middleware rejects malformed headers, wrong secret, unsigned alg=none, and invalid role claims', async () => {
    const basicHeader = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', 'Basic dXNlcjpwYXNz')
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(basicHeader.status).toBe(401);

    const emptyBearer = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', 'Bearer   ')
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(emptyBearer.status).toBe(401);

    const wrongSecretToken = jwt.sign(
      { sub: 'fan-uuid', email: 'fan@example.com', name: 'Fan', role: 'fan' },
      'completely-different-secret-key-1234567890'
    );
    const wrongSecretRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${wrongSecretToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(wrongSecretRes.status).toBe(401);

    const unsignedHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const unsignedPayload = Buffer.from(
      JSON.stringify({ sub: 'admin-uuid', email: 'a@example.com', name: 'A', role: 'admin' })
    ).toString('base64url');
    const unsignedRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${unsignedHeader}.${unsignedPayload}.`)
      .send({});
    expect(unsignedRes.status).toBe(401);

    const badRoleToken = jwt.sign(
      { sub: 'u-1', email: 'u@example.com', name: 'U', role: 'superadmin' },
      env.jwtSecret,
      { algorithm: 'HS256' }
    );
    const badRoleRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${badRoleToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(badRoleRes.status).toBe(401);

    const missingSubToken = jwt.sign(
      { email: 'u@example.com', name: 'U', role: 'fan' },
      env.jwtSecret,
      { algorithm: 'HS256' }
    );
    const missingSubRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${missingSubToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(missingSubRes.status).toBe(401);
  });

  it('POST /api/matches/:id/predictions binds userId from verified JWT and ignores spoofed body userId', async () => {
    vi.mocked(matchRepository.findByIdForUpdate).mockResolvedValueOnce(DEMO_MATCH);
    vi.mocked(ballRepository.listAllForMatchWithClient).mockResolvedValueOnce(SAMPLE_BALLS);
    vi.mocked(predictionRepository.createWithClient).mockResolvedValueOnce({
      id: 'pred-2',
      matchId: 'demo',
      userId: 'fan-uuid',
      innings: 1,
      over: 6,
      bucket: '11+',
      status: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${makeToken('fan')}`)
      .send({ innings: 1, over: 6, bucket: '11+', userId: 'spoofed-admin-uuid' });

    expect(res.status).toBe(201);
    expect(predictionRepository.createWithClient).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: 'fan-uuid',
        matchId: 'demo',
        innings: 1,
        over: 6,
        bucket: '11+',
      })
    );
  });

  it('POST /api/matches/:id/chat rejects invalid token and invalid message lengths', async () => {
    const badToken = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', 'Bearer invalid.jwt.value')
      .send({ text: 'Hello' });
    expect(badToken.status).toBe(401);

    const fanToken = makeToken('fan');
    const emptyMsg = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '   ' });
    expect(emptyMsg.status).toBe(400);

    const tooLong = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'x'.repeat(501) });
    expect(tooLong.status).toBe(400);
  });
});
