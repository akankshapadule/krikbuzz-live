import { createApp } from './app.ts';
import { closeDatabase, isDatabaseConfigured } from './config/database.ts';
import { env } from './config/env.ts';

const app = createApp();

const HOST = '0.0.0.0';
const SHUTDOWN_TIMEOUT_MS = 10_000;

const server = app.listen(env.port, HOST, () => {
  console.log(`[server] Krikbuzz Live API listening on http://${HOST}:${env.port} (${env.nodeEnv})`);
  if (!isDatabaseConfigured()) {
    console.warn(
      '[server] DATABASE_URL is not set. /api/health will succeed, while database endpoints require PostgreSQL.'
    );
  }
});

server.on('error', (err) => {
  console.error('[server] HTTP server failed to start:', err.message);
  process.exit(1);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] Received ${signal}. Closing HTTP server and PostgreSQL pool...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[server] Graceful shutdown timed out; forcing exit.');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  server.close(async (closeErr) => {
    if (closeErr) {
      console.error('[server] Error closing HTTP server:', closeErr.message);
    }
    try {
      await closeDatabase();
    } catch (dbErr) {
      console.error(
        '[server] Error closing PostgreSQL pool:',
        dbErr instanceof Error ? dbErr.message : 'Unknown error'
      );
      process.exit(1);
    } finally {
      clearTimeout(forceExitTimer);
    }
    process.exit(closeErr ? 1 : 0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
