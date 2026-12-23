/**
 * Standalone repeatable 50-concurrent-client load test for a live Krikbuzz Live server.
 *
 * Usage:
 *   TARGET_URL=https://your-api.onrender.com \
 *   WS_URL=wss://your-api.onrender.com/ws \
 *   MATCH_ID=demo \
 *   CLIENTS=50 \
 *   DURATION_MS=20000 \
 *   npx tsx server/scripts/loadTest.ts
 */
import WebSocket from 'ws';

const targetUrl = (process.env.TARGET_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const wsBaseUrl = (
  process.env.WS_URL ?? targetUrl.replace(/^http/i, 'ws') + '/ws'
).replace(/\/+$/, '');
const matchId = process.env.MATCH_ID ?? 'demo';
const clientCount = Math.max(1, Number(process.env.CLIENTS ?? 50));
const durationMs = Math.max(5_000, Number(process.env.DURATION_MS ?? 20_000));

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function runRestBurst(): Promise<{
  count: number;
  ok: number;
  errors: number;
  statusCounts: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}> {
  const latencies: number[] = [];
  const statusCounts: Record<string, number> = {};
  let ok = 0;
  let errors = 0;

  await Promise.all(
    Array.from({ length: clientCount }, async (_, i) => {
      const endpoint =
        i % 3 === 0
          ? `${targetUrl}/api/health/ready`
          : i % 3 === 1
          ? `${targetUrl}/api/matches/${encodeURIComponent(matchId)}`
          : `${targetUrl}/api/matches/${encodeURIComponent(matchId)}/commentary`;
      const start = performance.now();
      try {
        const res = await fetch(endpoint);
        latencies.push(performance.now() - start);
        const key = String(res.status);
        statusCounts[key] = (statusCounts[key] ?? 0) + 1;
        if (res.ok) ok += 1;
        else errors += 1;
      } catch {
        latencies.push(performance.now() - start);
        statusCounts['network_error'] = (statusCounts['network_error'] ?? 0) + 1;
        errors += 1;
      }
    })
  );

  return {
    count: clientCount,
    ok,
    errors,
    statusCounts,
    p50Ms: Number(percentile(latencies, 50).toFixed(2)),
    p95Ms: Number(percentile(latencies, 95).toFixed(2)),
    maxMs: Number(Math.max(0, ...latencies).toFixed(2)),
  };
}

async function runWsLoad(): Promise<{
  clientsConnected: number;
  clientsReplayed: number;
  connectErrors: number;
  replayP50Ms: number;
  replayP95Ms: number;
  replayMaxMs: number;
  uniqueBallsObserved: number;
  fullFanoutBalls: number;
  duplicateEvents: number;
  outOfOrderEvents: number;
  propagationP50Ms: number;
  propagationP95Ms: number;
  propagationMaxMs: number;
  droppedEvents: number;
}> {
  const sockets: WebSocket[] = [];
  const arrivalBySeq = new Map<number, number[]>();
  const seenByClient = new Map<number, Set<number>>();
  const lastSeqByClient = new Map<number, number>();
  const replayLatenciesMs: number[] = [];
  let connectErrors = 0;
  let duplicateEvents = 0;
  let outOfOrderEvents = 0;
  let clientsReplayed = 0;
  let measuring = false;

  await Promise.all(
    Array.from({ length: clientCount }, (_, idx) => {
      seenByClient.set(idx, new Set());
      lastSeqByClient.set(idx, 0);
      return new Promise<void>((resolve) => {
        const connectStart = performance.now();
        const ws = new WebSocket(`${wsBaseUrl}?matchId=${encodeURIComponent(matchId)}&since=0`);
        sockets.push(ws);
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const timer = setTimeout(finish, 12_000);
        ws.once('error', () => {
          connectErrors += 1;
          clearTimeout(timer);
          finish();
        });
        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
            if (msg.type === 'match_reset') {
              seenByClient.get(idx)?.clear();
              lastSeqByClient.set(idx, 0);
              return;
            }
            if (msg.type === 'replay_end') {
              clientsReplayed += 1;
              replayLatenciesMs.push(performance.now() - connectStart);
              clearTimeout(timer);
              finish();
              return;
            }
            if (msg.type === 'ball' && typeof msg.seq === 'number') {
              const prev = lastSeqByClient.get(idx) ?? 0;
              if (msg.seq < prev) {
                outOfOrderEvents += 1;
              }
              lastSeqByClient.set(idx, Math.max(prev, msg.seq));

              if (measuring) {
                const seen = seenByClient.get(idx)!;
                if (seen.has(msg.seq)) {
                  duplicateEvents += 1;
                  return;
                }
                seen.add(msg.seq);
                const list = arrivalBySeq.get(msg.seq) ?? [];
                list.push(performance.now());
                arrivalBySeq.set(msg.seq, list);
              }
            }
          } catch {
            // ignore malformed frame
          }
        });
      });
    })
  );

  const clientsConnected = sockets.filter((s) => s.readyState === WebSocket.OPEN).length;
  measuring = true;
  await new Promise((r) => setTimeout(r, durationMs));
  measuring = false;

  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) ws.close();
  }

  const fanoutSpreads: number[] = [];
  let droppedEvents = 0;
  let fullFanoutBalls = 0;
  for (const times of arrivalBySeq.values()) {
    const first = Math.min(...times);
    const last = Math.max(...times);
    fanoutSpreads.push(last - first);
    if (times.length >= clientsConnected) {
      fullFanoutBalls += 1;
    } else {
      droppedEvents += clientsConnected - times.length;
    }
  }

  return {
    clientsConnected,
    clientsReplayed,
    connectErrors,
    replayP50Ms: Number(percentile(replayLatenciesMs, 50).toFixed(2)),
    replayP95Ms: Number(percentile(replayLatenciesMs, 95).toFixed(2)),
    replayMaxMs: Number(Math.max(0, ...replayLatenciesMs).toFixed(2)),
    uniqueBallsObserved: arrivalBySeq.size,
    fullFanoutBalls,
    duplicateEvents,
    outOfOrderEvents,
    propagationP50Ms: Number(percentile(fanoutSpreads, 50).toFixed(2)),
    propagationP95Ms: Number(percentile(fanoutSpreads, 95).toFixed(2)),
    propagationMaxMs: Number(Math.max(0, ...fanoutSpreads).toFixed(2)),
    droppedEvents,
  };
}

async function main(): Promise<void> {
  console.log(`Starting Krikbuzz Live load test: ${clientCount} clients against ${targetUrl} (${wsBaseUrl})`);
  const rest = await runRestBurst();
  console.log('[REST]', JSON.stringify(rest));
  const ws = await runWsLoad();
  console.log('[WS]', JSON.stringify(ws));
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
