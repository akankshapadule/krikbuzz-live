import { isDatabaseConfigured, sanitizeDatabaseErrorMessage } from '../config/database.ts';
import { matchService, type AutoTickResult } from './matchService.ts';

export interface AutoSimulatorConfig {
  enabled: boolean;
  matchId: string;
  intervalMs: number;
  loopOnComplete: boolean;
  /** Optional custom tick runner (used by tests to verify loop/error behavior without DB). */
  runTick?: () => Promise<AutoTickResult>;
  /** Optional database readiness guard (defaults to `isDatabaseConfigured`). */
  isReady?: () => boolean;
}

export interface AutoSimulatorStatus {
  running: boolean;
  tickInFlight: boolean;
  matchId: string;
  intervalMs: number;
  loopOnComplete: boolean;
  consecutiveErrors: number;
  completedTicks: number;
}

const MAX_BACKOFF_MS = 15_000;
const SINGLETON_KEY = Symbol.for('krikbuzz.autoSimulator.instance');

/**
 * Single-loop, non-overlapping continuous match simulator.
 *
 * - Uses chained `setTimeout` instead of `setInterval`, guaranteeing slow DB writes never overlap.
 * - Guards against double `start()` calls and duplicate module imports within a process.
 * - Handles temporary PostgreSQL outages safely with sanitized logging and capped retry backoff.
 * - Relies on `matchService.simulateAutoTick()` for advisory-locked, transactional writes and
 *   strictly post-commit WebSocket broadcasts.
 */
export class AutoMatchSimulator {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private activeTick: Promise<void> | null = null;
  private running = false;
  private consecutiveErrors = 0;
  private completedTicks = 0;
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly loopOnComplete: boolean;
  private readonly enabled: boolean;
  private readonly runTick: () => Promise<AutoTickResult>;
  private readonly isReady: () => boolean;

  constructor(config: AutoSimulatorConfig) {
    this.enabled = config.enabled;
    this.matchId = config.matchId;
    this.intervalMs = Math.max(250, Math.floor(config.intervalMs));
    this.loopOnComplete = config.loopOnComplete;
    this.isReady = config.isReady ?? isDatabaseConfigured;

    // Allow a small tolerance below the timer interval for multi-instance jitter while still
    // preventing two instances from double-emitting deliveries inside the same cycle.
    const minIntervalMs = Math.floor(this.intervalMs * 0.75);
    this.runTick =
      config.runTick ??
      (() =>
        matchService.simulateAutoTick(this.matchId, {
          minIntervalMs,
          loopOnComplete: this.loopOnComplete,
        }));
  }

  /** Idempotent start — calling multiple times never creates duplicate timers or loops. */
  start(): boolean {
    if (!this.enabled) {
      return false;
    }
    if (this.running) {
      return false;
    }
    if (!this.isReady()) {
      console.warn(
        `[auto-sim] Skipping auto-simulator for "${this.matchId}" because DATABASE_URL is not configured.`
      );
      return false;
    }

    this.running = true;
    this.consecutiveErrors = 0;
    console.log(
      `[auto-sim] Started continuous simulator for match "${this.matchId}" (interval=${this.intervalMs}ms, loop=${this.loopOnComplete}).`
    );
    this.scheduleNext(this.intervalMs);
    return true;
  }

  /** Gracefully stops future ticks and awaits any currently executing tick. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeTick) {
      await this.activeTick;
    }
    console.log(`[auto-sim] Stopped simulator for match "${this.matchId}".`);
  }

  getStatus(): AutoSimulatorStatus {
    return {
      running: this.running,
      tickInFlight: this.activeTick !== null,
      matchId: this.matchId,
      intervalMs: this.intervalMs,
      loopOnComplete: this.loopOnComplete,
      consecutiveErrors: this.consecutiveErrors,
      completedTicks: this.completedTicks,
    };
  }

  /** Runs one guarded cycle. Exported for deterministic unit testing. */
  async executeOnce(): Promise<void> {
    if (this.activeTick) {
      return;
    }

    const work = (async () => {
      try {
        const result = await this.runTick();
        this.consecutiveErrors = 0;

        if (result.action === 'simulated') {
          this.completedTicks += 1;
          console.log(
            `[auto-sim] match=${result.match.id} seq=${result.ball.seq} ${result.scoreboard.battingTeam} ${result.scoreboard.totalRuns}/${result.scoreboard.wickets} (${result.scoreboard.overs}) status=${result.match.status}`
          );
        } else if (result.action === 'reset') {
          this.completedTicks += 1;
          console.log(
            `[auto-sim] match=${result.match.id} completed — reset cleanly to start a new continuous demo match.`
          );
        } else if (result.action === 'skipped_missing') {
          console.warn(
            `[auto-sim] Match "${this.matchId}" was not found in PostgreSQL; retrying on next cycle.`
          );
        } else if (result.action === 'skipped_completed') {
          console.log(
            `[auto-sim] Match "${this.matchId}" is completed and loopOnComplete=false; pausing simulator.`
          );
          this.running = false;
        }
      } catch (err) {
        this.consecutiveErrors += 1;
        const message = sanitizeDatabaseErrorMessage(
          err instanceof Error ? err.message : 'Unknown simulator error'
        );
        console.error(
          `[auto-sim] Tick failed for "${this.matchId}" (attempt ${this.consecutiveErrors}): ${message}`
        );
      }
    })();

    this.activeTick = work;
    try {
      await work;
    } finally {
      this.activeTick = null;
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.running) return;

      void this.executeOnce().then(() => {
        if (!this.running) return;
        const nextDelay =
          this.consecutiveErrors === 0
            ? this.intervalMs
            : Math.min(
                MAX_BACKOFF_MS,
                Math.round(this.intervalMs * Math.pow(1.5, Math.min(this.consecutiveErrors, 6)))
              );
        this.scheduleNext(nextDelay);
      });
    }, delayMs);
    this.timer.unref?.();
  }
}

/**
 * Returns the process-wide singleton auto-simulator instance (stored on `globalThis`
 * so repeated module evaluation never spawns duplicate timers).
 */
export function getAutoSimulator(config: AutoSimulatorConfig): AutoMatchSimulator {
  const g = globalThis as Record<symbol, AutoMatchSimulator | undefined>;
  if (!g[SINGLETON_KEY]) {
    g[SINGLETON_KEY] = new AutoMatchSimulator(config);
  }
  return g[SINGLETON_KEY]!;
}

/** Test-only helper to clear the singleton registry between isolated tests. */
export async function resetAutoSimulatorSingletonForTests(): Promise<void> {
  const g = globalThis as Record<symbol, AutoMatchSimulator | undefined>;
  const existing = g[SINGLETON_KEY];
  if (existing) {
    await existing.stop();
    delete g[SINGLETON_KEY];
  }
}
