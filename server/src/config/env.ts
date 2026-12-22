import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().trim().optional().default(''),
  DATABASE_SSL_CA: z.string().trim().optional().default(''),
  JWT_SECRET: z.string().trim().optional().default(''),
  JWT_EXPIRES_IN: z.string().trim().default('1d'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  CLIENT_ORIGIN: z.string().trim().default('http://localhost:3000'),
  ADMIN_BOOTSTRAP_SECRET: z.string().trim().optional().default(''),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  databaseSslCa: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
  clientOrigins: string[];
  adminBootstrapSecret: string;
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

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    databaseUrl: raw.DATABASE_URL,
    databaseSslCa: raw.DATABASE_SSL_CA,
    jwtSecret,
    jwtExpiresIn: raw.JWT_EXPIRES_IN,
    bcryptRounds: raw.BCRYPT_ROUNDS,
    clientOrigins,
    adminBootstrapSecret: raw.ADMIN_BOOTSTRAP_SECRET,
    isProduction,
  };
}

export const env = loadConfig();
