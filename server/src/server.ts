import http from 'node:http';
import { createApp } from './app.ts';
import {
  checkDatabaseHealth,
  closeDatabase,
  getSafeDatabaseTargetInfo,
  isDatabaseConfigured,
} from './config/database.ts';
import { env } from './config/env.ts';
import { setDeliveryPublisher } from './realtime/broadcaster.ts';
import { attachMatchWebSocketHub } from './realtime/wsHub.ts';
import { getAutoSimulator } from './services/autoSimulator.ts';
import { getSafeCommentaryConfigInfo } from './services/commentaryService.ts';
import { getSafeModerationConfigInfo } from './services/moderationService.ts';

const app = createApp();
const server = http.createServer(app);
const wsHub = attachMatchWebSocketHub(server, env.clientOrigins);
setDeliveryPublisher(wsHub);

const autoSimulator = getAutoSimulator({
  enabled: env.autoSimulateEnabled,
  matchId: env.autoSimulateMatchId,
  intervalMs: env.autoSimulateIntervalMs,
  loopOnComplete: env.autoSimulateLoopOnComplete,
});

const HOST = '0.0.0.0';
const SHUTDOWN_TIMEOUT_MS = 10_000;

server.listen(env.port, HOST, () => {
  console.log(`[server] Krikbuzz Live API + WebSocket (/ws) listening on http://${HOST}:${env.port} (${env.nodeEnv})`);
  const dbInfo = getSafeDatabaseTargetInfo();
  console.log('[db] Target config:', JSON.stringify(dbInfo));
  console.log('[moderation] Config:', JSON.stringify(getSafeModerationConfigInfo()));
  console.log('[commentary] Config:', JSON.stringify(getSafeCommentaryConfigInfo()));
  if (!isDatabaseConfigured()) {
    console.warn(
      '[server] DATABASE_URL is not set. /api/health will succeed, while database endpoints require PostgreSQL.'
    );
    return;
  }

  if (env.autoSimulateEnabled) {
    autoSimulator.start();
  } else {
    console.log(
      `[auto-sim] Disabled in ${env.nodeEnv} (set AUTO_SIMULATE_ENABLED=true to run locally).`
    );
  }

  void checkDatabaseHealth('startup').then((result) => {
    if (result.connected) {
      console.log('[db] PostgreSQL connected successfully (startup).');
    } else {
      console.error(
        '[db] PostgreSQL unavailable at startup:',
        JSON.stringify({ stage: result.stage, ...(result.code ? { code: result.code } : {}) })
      );
    }
  });
});

server.on('error', (err) => {
  console.error('[server] HTTP server failed to start:', err.message);
  process.exit(1);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] Received ${signal}. Closing auto-simulator, WebSocket hub, HTTP server, and PostgreSQL pool...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[server] Graceful shutdown timed out; forcing exit.');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  try {
    await autoSimulator.stop();
  } catch (simErr) {
    console.error(
      '[server] Error stopping auto-simulator:',
      simErr instanceof Error ? simErr.message : 'Unknown error'
    );
  }

  try {
    await wsHub.close();
  } catch (wsErr) {
    console.error(
      '[server] Error closing WebSocket hub:',
      wsErr instanceof Error ? wsErr.message : 'Unknown error'
    );
  }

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
