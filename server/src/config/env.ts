import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().trim().optional().default(''),
  DATABASE_SSL_CA: z.string().trim().optional().default(''),
  DATABASE_POOL_MAX: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(2).max(50).default(10)
  ),
  JWT_SECRET: z.string().trim().optional().default(''),
  JWT_EXPIRES_IN: z.string().trim().default('1d'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  CLIENT_ORIGIN: z.string().trim().default('http://localhost:3000'),
  ADMIN_BOOTSTRAP_SECRET: z.string().trim().optional().default(''),
  AUTO_SIMULATE_ENABLED: z.string().trim().optional(),
  AUTO_SIMULATE_MATCH_ID: z.string().trim().min(1).max(64).default('demo'),
  AUTO_SIMULATE_INTERVAL_MS: z.coerce.number().int().min(250).max(60000).default(3000),
  AUTO_SIMULATE_LOOP_ON_COMPLETE: z.string().trim().optional(),
  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_MODERATION_MODEL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).default('gemini-3.5-flash-lite')
  ),
  GEMINI_MODERATION_TIMEOUT_MS: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(1000).max(30000).default(15000)
  ),
  GEMINI_MODERATION_FALLBACK_ON_QUOTA: z.string().trim().optional(),
  GEMINI_MODERATION_FALLBACK_ON_ERROR: z.string().trim().optional(),
  GEMINI_ASK_MODEL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).default('gemini-3.5-flash-lite')
  ),
  GEMINI_ASK_TIMEOUT_MS: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(1000).max(30000).default(12000)
  ),
  GEMINI_COMMENTARY_MODEL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).default('gemini-3.5-flash-lite')
  ),
  GEMINI_COMMENTARY_TIMEOUT_MS: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(1000).max(30000).default(8000)
  ),
  GEMINI_COMMENTARY_MATCH_ID: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).max(64).optional()
  ),
  GEMINI_COMMENTARY_MODE: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(['highlights', 'all', 'off']).default('highlights')
  ),
  GEMINI_COMMENTARY_INCLUDE_BOUNDARIES: z.string().trim().optional(),
  GEMINI_COMMENTARY_SAMPLE_RATE: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().min(0).max(1).default(1)
  ),
  GEMINI_COMMENTARY_DAILY_LIMIT: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(100000).default(200)
  ),
  GEMINI_COMMENTARY_PER_MATCH_LIMIT: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(1000).default(24)
  ),
  GEMINI_COMMENTARY_MIN_INTERVAL_MS: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(3600000).default(30000)
  ),
  GEMINI_DAILY_BUDGET: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(200000).default(450)
  ),
  GEMINI_RESERVED_FOR_ASK: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(100000).default(60)
  ),
  GEMINI_RESERVED_FOR_MODERATION: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(100000).default(60)
  ),
});

function parseOptionalBoolean(value: string | undefined): boolean | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return undefined;
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  databaseSslCa: string;
  databasePoolMax: number;
  jwtSecret: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
  clientOrigins: string[];
  adminBootstrapSecret: string;
  autoSimulateEnabled: boolean;
  autoSimulateMatchId: string;
  autoSimulateIntervalMs: number;
  autoSimulateLoopOnComplete: boolean;
  geminiApiKey: string;
  geminiModerationModel: string;
  geminiModerationTimeoutMs: number;
  geminiModerationFallbackOnQuota: boolean;
  geminiModerationFallbackOnError: boolean;
  geminiAskModel: string;
  geminiAskTimeoutMs: number;
  geminiCommentaryModel: string;
  geminiCommentaryTimeoutMs: number;
  geminiCommentaryMatchId: string;
  geminiCommentaryMode: 'highlights' | 'all' | 'off';
  geminiCommentaryIncludeBoundaries: boolean;
  geminiCommentarySampleRate: number;
  geminiCommentaryDailyLimit: number;
  geminiCommentaryPerMatchLimit: number;
  geminiCommentaryMinIntervalMs: number;
  geminiDailyBudget: number;
  geminiReservedForAsk: number;
  geminiReservedForModeration: number;
  isProduction: boolean;
}

let ephemeralJwtSecret: string | null = null;

export function loadConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  const parsed = EnvSchema.safeParse({
    ...process.env,
    ...overrides,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const raw = parsed.data;
  const isProduction = raw.NODE_ENV === 'production';

  if (isProduction && !raw.DATABASE_URL) {
    throw new Error('DATABASE_URL must be configured in production.');
  }

  if (isProduction && raw.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters in production.');
  }

  let jwtSecret = raw.JWT_SECRET;
  if (!jwtSecret) {
    if (!ephemeralJwtSecret) {
      ephemeralJwtSecret = crypto.randomBytes(32).toString('hex');
    }
    jwtSecret = ephemeralJwtSecret;
  }

  const clientOrigins = raw.CLIENT_ORIGIN.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  // Automatically enable continuous demo simulation in production unless explicitly disabled.
  // Remains OFF by default in development and test so tests/previews never mutate data accidentally.
  const explicitAutoSim = parseOptionalBoolean(raw.AUTO_SIMULATE_ENABLED);
  const autoSimulateEnabled = explicitAutoSim ?? isProduction;
  const explicitLoop = parseOptionalBoolean(raw.AUTO_SIMULATE_LOOP_ON_COMPLETE);
  const autoSimulateLoopOnComplete = explicitLoop ?? true;

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    databaseUrl: raw.DATABASE_URL,
    databaseSslCa: raw.DATABASE_SSL_CA,
    databasePoolMax: raw.DATABASE_POOL_MAX,
    jwtSecret,
    jwtExpiresIn: raw.JWT_EXPIRES_IN,
    bcryptRounds: raw.BCRYPT_ROUNDS,
    clientOrigins,
    adminBootstrapSecret: raw.ADMIN_BOOTSTRAP_SECRET,
    autoSimulateEnabled,
    autoSimulateMatchId: raw.AUTO_SIMULATE_MATCH_ID,
    autoSimulateIntervalMs: raw.AUTO_SIMULATE_INTERVAL_MS,
    autoSimulateLoopOnComplete,
    geminiApiKey: raw.GEMINI_API_KEY,
    geminiModerationModel: raw.GEMINI_MODERATION_MODEL,
    geminiModerationTimeoutMs: raw.GEMINI_MODERATION_TIMEOUT_MS,
    geminiModerationFallbackOnQuota:
      parseOptionalBoolean(raw.GEMINI_MODERATION_FALLBACK_ON_QUOTA) ?? true,
    geminiModerationFallbackOnError:
      parseOptionalBoolean(raw.GEMINI_MODERATION_FALLBACK_ON_ERROR) ?? false,
    geminiAskModel: raw.GEMINI_ASK_MODEL,
    geminiAskTimeoutMs: raw.GEMINI_ASK_TIMEOUT_MS,
    geminiCommentaryModel: raw.GEMINI_COMMENTARY_MODEL,
    geminiCommentaryTimeoutMs: raw.GEMINI_COMMENTARY_TIMEOUT_MS,
    geminiCommentaryMatchId: raw.GEMINI_COMMENTARY_MATCH_ID ?? raw.AUTO_SIMULATE_MATCH_ID,
    geminiCommentaryMode: raw.GEMINI_COMMENTARY_MODE,
    geminiCommentaryIncludeBoundaries:
      parseOptionalBoolean(raw.GEMINI_COMMENTARY_INCLUDE_BOUNDARIES) ?? true,
    geminiCommentarySampleRate: raw.GEMINI_COMMENTARY_SAMPLE_RATE,
    geminiCommentaryDailyLimit: raw.GEMINI_COMMENTARY_DAILY_LIMIT,
    geminiCommentaryPerMatchLimit: raw.GEMINI_COMMENTARY_PER_MATCH_LIMIT,
    geminiCommentaryMinIntervalMs: raw.GEMINI_COMMENTARY_MIN_INTERVAL_MS,
    geminiDailyBudget: raw.GEMINI_DAILY_BUDGET,
    geminiReservedForAsk: raw.GEMINI_RESERVED_FOR_ASK,
    geminiReservedForModeration: raw.GEMINI_RESERVED_FOR_MODERATION,
    isProduction,
  };
}

export const env = loadConfig();
