import type { ConnectionOptions } from 'node:tls';
import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { env } from './env.ts';

let pool: Pool | null = null;

export type DatabaseCheckStage = 'config' | 'pool_init' | 'connect_query' | 'ready';

export interface SafeDatabaseTargetInfo {
  configured: boolean;
  validUrl: boolean;
  hasSurroundingQuotes: boolean;
  protocol?: string;
  host?: string;
  port?: string;
  isSupabaseHost?: boolean;
  isPoolerHost?: boolean;
  hasPoolerUsernameFormat?: boolean;
  tlsEnabled?: boolean;
  hasCustomCa?: boolean;
  sslModeParam?: string;
}

export interface DatabaseHealthResult {
  connected: boolean;
  stage: DatabaseCheckStage;
  code?: string;
  error?: string;
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

function isSupabaseHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized.endsWith('.supabase.co') || normalized.endsWith('.pooler.supabase.com');
}

function isSupabasePoolerHostname(hostname: string): boolean {
  return hostname.toLowerCase().endsWith('.pooler.supabase.com');
}

function hasSurroundingQuotes(value: string): boolean {
  return (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  );
}

function normalizePem(pem: string): string {
  return pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem;
}

export function sanitizeDatabaseErrorMessage(message: string): string {
  let clean = message;
  if (env.databaseUrl && env.databaseUrl.length > 0) {
    clean = clean.split(env.databaseUrl).join('[redacted-database-url]');
  }
  clean = clean.replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://[redacted]@');
  clean = clean.replace(/(password|secret|token)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
  return clean.slice(0, 400);
}

function getDiagnosticHint(code: string | undefined, message: string): string | undefined {
  const upperCode = (code ?? '').toUpperCase();
  const lowerMsg = message.toLowerCase();

  if (
    upperCode === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    upperCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    upperCode === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    upperCode === 'CERT_HAS_EXPIRED' ||
    lowerMsg.includes('self-signed certificate') ||
    lowerMsg.includes('unable to verify')
  ) {
    return 'TLS certificate verification failed. Set DATABASE_SSL_CA to the Supabase root CA certificate (PEM). Do not disable TLS verification.';
  }
  if (upperCode === 'ENETUNREACH' || upperCode === 'EHOSTUNREACH') {
    return 'Network unreachable (common when an IPv4-only host connects to an IPv6-only direct Supabase endpoint). Use the Supabase Session Pooler URI (port 5432, *.pooler.supabase.com).';
  }
  if (upperCode === 'ENOTFOUND' || upperCode === 'EAI_AGAIN') {
    return 'DNS lookup failed for the PostgreSQL host. Double-check the hostname in DATABASE_URL.';
  }
  if (upperCode === 'ECONNREFUSED') {
    return 'Connection refused by host/port. Confirm the port (5432 for Session Pooler, 6543 for Transaction Pooler) and that the Supabase project is active.';
  }
  if (upperCode === 'ETIMEDOUT' || lowerMsg.includes('connection terminated due to connection timeout') || lowerMsg.includes('timeout')) {
    return 'Connection timed out. Confirm the Supabase project is awake and use the Session Pooler URI.';
  }
  if (upperCode === '28P01' || lowerMsg.includes('password authentication failed')) {
    return 'Authentication failed. Confirm the password is URL-encoded and the pooler username is postgres.<project-ref>.';
  }
  if (upperCode === 'XX000' && lowerMsg.includes('tenant or user not found')) {
    return 'Supabase pooler rejected tenant/user. Copy the exact region host and postgres.<project-ref> username from Supabase Connect.';
  }
  if (upperCode === '3D000') {
    return 'Target database does not exist. Supabase default database path is typically /postgres.';
  }
  return undefined;
}

function extractErrorDetails(err: unknown): {
  code?: string;
  errno?: string | number;
  syscall?: string;
  message: string;
} {
  if (err && typeof err === 'object') {
    const rec = err as {
      code?: unknown;
      errno?: unknown;
      syscall?: unknown;
      message?: unknown;
    };
    return {
      ...(typeof rec.code === 'string' && rec.code ? { code: rec.code } : {}),
      ...(typeof rec.errno === 'string' || typeof rec.errno === 'number'
        ? { errno: rec.errno }
        : {}),
      ...(typeof rec.syscall === 'string' && rec.syscall ? { syscall: rec.syscall } : {}),
      message: sanitizeDatabaseErrorMessage(
        typeof rec.message === 'string' && rec.message
          ? rec.message
          : 'Database connectivity check failed.'
      ),
    };
  }
  return { message: 'Database connectivity check failed.' };
}

export function getSafeDatabaseTargetInfo(
  databaseUrl = env.databaseUrl,
  sslCaPem = env.databaseSslCa
): SafeDatabaseTargetInfo {
  const trimmed = (databaseUrl ?? '').trim();
  if (!trimmed) {
    return { configured: false, validUrl: false, hasSurroundingQuotes: false };
  }

  const quoted = hasSurroundingQuotes(trimmed);
  if (quoted) {
    return {
      configured: true,
      validUrl: false,
      hasSurroundingQuotes: true,
      hasCustomCa: sslCaPem.trim().length > 0,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      configured: true,
      validUrl: false,
      hasSurroundingQuotes: false,
      hasCustomCa: sslCaPem.trim().length > 0,
    };
  }

  const hostname = parsed.hostname;
  const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase() ?? 'unspecified';
  const hasCustomCa = sslCaPem.trim().length > 0;
  const isLocal = isLocalHostname(hostname);
  const isSupabaseHost = isSupabaseHostname(hostname);
  const isPoolerHost = isSupabasePoolerHostname(hostname);
  const protocolValid = parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  const decodedUser = (() => {
    try {
      return decodeURIComponent(parsed.username);
    } catch {
      return parsed.username;
    }
  })();

  const tlsEnabled =
    hasCustomCa ||
    isSupabaseHost ||
    sslMode === 'require' ||
    sslMode === 'verify-ca' ||
    sslMode === 'verify-full' ||
    (!isLocal && sslMode !== 'disable');

  return {
    configured: true,
    validUrl: protocolValid && Boolean(hostname),
    hasSurroundingQuotes: false,
    protocol: parsed.protocol,
    host: hostname,
    port: parsed.port || '5432',
    isSupabaseHost,
    isPoolerHost,
    hasPoolerUsernameFormat: decodedUser.includes('.'),
    tlsEnabled,
    hasCustomCa,
    sslModeParam: sslMode,
  };
}

export function buildPoolConfig(databaseUrl: string, sslCaPem = ''): PoolConfig {
  const trimmed = databaseUrl.trim();
  if (hasSurroundingQuotes(trimmed)) {
    throw new Error(
      'DATABASE_URL appears to be wrapped in quotes. Remove surrounding quotes in environment settings.'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'DATABASE_URL is not a valid PostgreSQL connection URL. If your password contains special characters (@, #, %, :, /), URL-encode it.'
    );
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `DATABASE_URL protocol must be postgres: or postgresql: (received ${parsed.protocol}).`
    );
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    throw new Error('DATABASE_URL is missing a database hostname.');
  }

  const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase() ?? '';
  const hasExplicitCa = sslCaPem.trim().length > 0;
  const isLocal = isLocalHostname(hostname);
  const isSupabase = isSupabaseHostname(hostname);

  const shouldUseTls =
    hasExplicitCa ||
    isSupabase ||
    sslMode === 'require' ||
    sslMode === 'verify-ca' ||
    sslMode === 'verify-full' ||
    (!isLocal && sslMode !== 'disable');

  if (isSupabase && sslMode === 'disable') {
    throw new Error('TLS cannot be disabled for Supabase PostgreSQL connections.');
  }

  // Strip sslmode only when we supply an explicit verified TLS config so pg-connection-string
  // cannot override or weaken our strict certificate verification settings.
  let connectionString = trimmed;
  let ssl: ConnectionOptions | undefined;

  if (shouldUseTls) {
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('uselibpqcompat');
    connectionString = parsed.toString();

    ssl = {
      rejectUnauthorized: true,
      ...(hostname && !hostname.includes(':') && !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)
        ? { servername: hostname }
        : {}),
      ...(hasExplicitCa ? { ca: normalizePem(sslCaPem) } : {}),
    };
  }

  return {
    connectionString,
    ...(ssl ? { ssl } : {}),
    max: env.databasePoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };
}

export function isDatabaseConfigured(): boolean {
  return Boolean(env.databaseUrl && env.databaseUrl.trim().length > 0);
}

export function getPool(): Pool {
  if (!isDatabaseConfigured()) {
    throw new Error(
      'PostgreSQL is not configured. Set DATABASE_URL in your environment before calling database endpoints.'
    );
  }

  if (!pool) {
    pool = new Pool(buildPoolConfig(env.databaseUrl, env.databaseSslCa));

    pool.on('error', (err) => {
      const details = extractErrorDetails(err);
      console.error('[db] Unexpected idle client error:', JSON.stringify(details));
    });
  }

  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params);
}

export interface PoolStats {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

export function getPoolStats(): PoolStats | null {
  if (!pool) return null;
  return {
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  };
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let rollbackErr: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rbError) {
      rollbackErr = rbError instanceof Error ? rbError : new Error('Transaction rollback failed');
      console.error(
        '[db] Transaction rollback failed; discarding client:',
        JSON.stringify(extractErrorDetails(rollbackErr))
      );
    }
    throw error;
  } finally {
    client.release(rollbackErr);
  }
}

export async function checkDatabaseHealth(
  context: 'startup' | 'readiness' = 'readiness'
): Promise<DatabaseHealthResult> {
  if (!isDatabaseConfigured()) {
    const message = 'DATABASE_URL is not configured.';
    console.error(
      '[db] Connectivity check failed:',
      JSON.stringify({ context, stage: 'config', message })
    );
    return { connected: false, stage: 'config', error: message };
  }

  let activePool: Pool;
  try {
    // Validate configuration separately so errors clearly distinguish config vs connect/query
    buildPoolConfig(env.databaseUrl, env.databaseSslCa);
  } catch (err) {
    const details = extractErrorDetails(err);
    console.error(
      '[db] Connectivity check failed:',
      JSON.stringify({ context, stage: 'config', ...details })
    );
    return {
      connected: false,
      stage: 'config',
      ...(details.code ? { code: details.code } : {}),
      error: details.message,
    };
  }

  try {
    activePool = getPool();
  } catch (err) {
    const details = extractErrorDetails(err);
    console.error(
      '[db] Connectivity check failed:',
      JSON.stringify({ context, stage: 'pool_init', ...details })
    );
    return {
      connected: false,
      stage: 'pool_init',
      ...(details.code ? { code: details.code } : {}),
      error: details.message,
    };
  }

  try {
    await activePool.query('SELECT 1');
    return { connected: true, stage: 'ready' };
  } catch (err) {
    const details = extractErrorDetails(err);
    const hint = getDiagnosticHint(details.code, details.message);
    console.error(
      '[db] Connectivity check failed:',
      JSON.stringify({
        context,
        stage: 'connect_query',
        ...details,
        ...(hint ? { hint } : {}),
      })
    );
    return {
      connected: false,
      stage: 'connect_query',
      ...(details.code ? { code: details.code } : {}),
      error: details.message,
    };
  }
}

export async function closeDatabase(): Promise<void> {
  if (pool) {
    const closing = pool;
    pool = null;
    await closing.end();
  }
}
