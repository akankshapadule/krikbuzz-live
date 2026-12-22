import type { ConnectionOptions } from 'node:tls';
import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { env } from './env.ts';

let pool: Pool | null = null;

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

function normalizePem(pem: string): string {
  return pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem;
}

export function buildPoolConfig(databaseUrl: string, sslCaPem = ''): PoolConfig {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URL.');
  }

  const hostname = parsed.hostname;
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
  let connectionString = databaseUrl;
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
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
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
      // Never log connection string or credentials
      console.error('[db] Unexpected idle client error:', err.message);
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

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabaseHealth(): Promise<{ connected: boolean; error?: string }> {
  if (!isDatabaseConfigured()) {
    return { connected: false, error: 'DATABASE_URL is not configured.' };
  }
  try {
    await getPool().query('SELECT 1');
    return { connected: true };
  } catch (err) {
    return {
      connected: false,
      error: err instanceof Error ? err.message : 'Database connectivity check failed.',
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
