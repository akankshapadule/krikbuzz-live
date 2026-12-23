import { useState } from 'react';
import { Check, Clock, Lock, Trophy, WifiOff } from 'lucide-react';
import type {
  BallEvent,
  LeaderboardEntry,
  MatchComputedState,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  StreamStatus,
  UserProfile,
} from '../types/contract';
import { LeaderboardView } from './LeaderboardView';

interface PredictionsViewProps {
  match: MatchSummary;
  state: MatchComputedState;
  balls?: BallEvent[];
  predictions: PredictionRecord[];
  leaderboard: LeaderboardEntry[];
  user: UserProfile | null;
  dataMode?: 'live' | 'preview';
  streamStatus?: StreamStatus;
  loading?: boolean;
  error?: string | null;
  onOpenAuth: () => void;
  onSubmitPrediction: (
    innings: 1 | 2,
    over: number,
    bucket: PredictionBucket
  ) => Promise<{ ok: boolean; message: string }>;
}

const BUCKETS: Array<{ id: PredictionBucket; title: string; subtitle: string }> = [
  { id: '0-5', title: '0–5 runs', subtitle: 'Tight defensive or wicket over' },
  { id: '6-10', title: '6–10 runs', subtitle: 'Balanced rotation & one boundary' },
  { id: '11+', title: '11+ runs', subtitle: 'Big hitting over or extras surge' },
];

export function PredictionsView({
  match,
  state,
  balls = [],
  predictions,
  leaderboard,
  user,
  dataMode = 'preview',
  streamStatus = 'preview',
  loading = false,
  error = null,
  onOpenAuth,
  onSubmitPrediction,
}: PredictionsViewProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const activeInnings: 1 | 2 = match.currentInnings;
  const inningsBalls = balls.filter((b) => b.matchId === match.id && b.innings === activeInnings);
  const startedOvers = new Set<number>(inningsBalls.map((b) => b.over + 1));
  const legalBallsInInnings = inningsBalls.filter((b) => b.isLegal).length;
  const ballsInCurrentOver = legalBallsInInnings % 6;
  const currentOverNumber = Math.min(match.totalOvers, Math.floor(legalBallsInInnings / 6) + 1);
  const current = state.currentScorecard;
  const isCompleted = match.status === 'completed';

  let nextOpenOver: number | null = null;
  if (!isCompleted && legalBallsInInnings < match.totalOvers * 6) {
    for (let over = 1; over <= match.totalOvers; over += 1) {
      if (!startedOvers.has(over)) {
        nextOpenOver = over;
        break;
      }
    }
  }

  const isOverAvailable = nextOpenOver !== null;
  const isAdminInLiveMode = dataMode === 'live' && user?.role === 'admin';
  const ballsUntilLock = isOverAvailable
    ? nextOpenOver === currentOverNumber
      ? 0
      : Math.max(0, 6 - ballsInCurrentOver)
    : 0;

  const existingForNext =
    user && nextOpenOver !== null
      ? predictions.find(
          (p) =>
            p.matchId === match.id &&
            p.userId === user.id &&
            p.innings === activeInnings &&
            p.over === nextOpenOver
        )
      : undefined;

  const windowStatusLabel = isCompleted
    ? 'Match completed'
    : !isOverAvailable
    ? 'Locked'
    : existingForNext
    ? existingForNext.status === 'scored'
      ? 'Scored'
      : 'Submitted'
    : 'Open';

  const windowStatusClass = isCompleted
    ? 'text-slate-400'
    : !isOverAvailable
    ? 'text-amber-300'
    : existingForNext
    ? 'text-sky-300'
    : 'text-[#22C55E]';

  async function handleLockPrediction() {
    if (!user) {
      onOpenAuth();
      return;
    }
    if (nextOpenOver === null || isAdminInLiveMode) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await onSubmitPrediction(activeInnings, nextOpenOver, selectedBucket);
      setFeedback({ ok: res.ok, text: res.message });
    } finally {
      setSubmitting(false);
    }
  }

  const totalEarned = predictions.reduce((sum, p) => sum + (p.pointsAwarded ?? 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
            Over predictions
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Exact bucket earns 10 pts · Adjacent bucket earns 3 pts · Locks on the first delivery of the over
          </p>
        </div>
        <div className="font-mono text-xs text-slate-400">
          {dataMode === 'live' ? 'Live API Mode' : 'Preview Mode (local only)'}
        </div>
      </div>

      {dataMode === 'live' && (streamStatus === 'reconnecting' || streamStatus === 'error') && (
        <div
          role="status"
          className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200 flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            {streamStatus === 'reconnecting'
              ? 'Reconnecting live WebSocket stream… predictions remain strictly validated by the server.'
              : 'Live stream interrupted. Submissions and locking are still enforced server-side.'}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Prediction card & user history */}
        <div className="lg:col-span-7 space-y-6">
          <section
            aria-label="Next over prediction"
            className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-display text-2xl font-semibold text-white">
                  {isCompleted
                    ? 'Match completed'
                    : isOverAvailable
                    ? `Predict Over ${nextOpenOver} (${current?.battingTeam ?? match.battingTeamCode})`
                    : 'Prediction window closed'}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                  Innings {activeInnings} · Current Over {currentOverNumber}.{ballsInCurrentOver}
                  {isOverAvailable && (
                    <>
                      {' · '}
                      Target Over {nextOpenOver}
                    </>
                  )}
                </p>
              </div>
              <span className={`inline-flex items-center gap-1.5 font-mono text-xs ${windowStatusClass}`}>
                {existingForNext ? (
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                ) : !isOverAvailable || isCompleted ? (
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{windowStatusLabel}</span>
              </span>
            </div>

            {isOverAvailable && nextOpenOver !== null ? (
              <>
                <div
                  role="radiogroup"
                  aria-label="Select runs bucket"
                  className="grid grid-cols-1 sm:grid-cols-3 gap-3"
                >
                  {BUCKETS.map((bucket) => {
                    const isPicked = (existingForNext?.bucket ?? selectedBucket) === bucket.id;
                    const disabled = Boolean(existingForNext) || submitting || isAdminInLiveMode;
                    return (
                      <button
                        key={bucket.id}
                        type="button"
                        role="radio"
                        aria-checked={isPicked}
                        disabled={disabled}
                        onClick={() => setSelectedBucket(bucket.id)}
                        className={`text-left p-4 rounded-xl border transition-colors min-h-[96px] flex flex-col justify-between ${
                          isPicked
                            ? 'bg-[#22C55E]/12 border-[#22C55E] text-white'
                            : 'bg-[#0B0F17]/70 border-slate-400/15 text-slate-200 hover:border-slate-300/40'
                        } ${disabled ? 'cursor-default opacity-85' : 'cursor-pointer'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display text-2xl font-bold tabular-nums">
                            {bucket.title}
                          </span>
                          {isPicked && (
                            <Check className="w-4 h-4 text-[#22C55E] shrink-0" aria-hidden="true" />
                          )}
                        </div>
                        <span className="text-xs text-slate-400 leading-snug mt-2">
                          {bucket.subtitle}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="text-xs text-slate-400">
                    {isAdminInLiveMode
                      ? 'Admin accounts manage live matches. Sign in with a fan account to submit predictions.'
                      : existingForNext
                      ? `Submitted pick: ${existingForNext.bucket} runs for Innings ${existingForNext.innings}, Over ${existingForNext.over}.`
                      : ballsUntilLock === 0
                      ? `Over ${nextOpenOver} locks on the very next delivery.`
                      : `Locks after ${ballsUntilLock} legal ball${ballsUntilLock === 1 ? '' : 's'} (when Over ${nextOpenOver} starts).`}
                  </div>
                  <button
                    type="button"
                    onClick={handleLockPrediction}
                    disabled={Boolean(existingForNext) || submitting || isAdminInLiveMode}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-400 bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white"
                  >
                    {existingForNext
                      ? `Submitted (${existingForNext.bucket})`
                      : isAdminInLiveMode
                      ? 'Fan role required'
                      : user
                      ? submitting
                        ? 'Submitting...'
                        : `Submit ${selectedBucket} for Over ${nextOpenOver}`
                      : 'Sign in to predict'}
                  </button>
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-400 py-4">
                {isCompleted
                  ? match.resultText
                    ? `This match has ended (${match.resultText}). Final standings remain below.`
                    : 'This match has ended. Final standings remain below.'
                  : 'No upcoming overs remain in this innings right now.'}
              </p>
            )}

            {feedback && (
              <p
                role="status"
                className={`text-xs pt-2 border-t border-slate-400/12 ${
                  feedback.ok ? 'text-emerald-300' : 'text-red-300'
                }`}
              >
                {feedback.text}
              </p>
            )}
          </section>

          {/* Prediction History */}
          <section
            aria-label="Your predictions"
            className="rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-400/15 flex items-center justify-between gap-2">
              <h2 className="font-display text-xl font-semibold text-white">Your picks</h2>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {totalEarned} pts earned
              </span>
            </div>

            {loading ? (
              <p className="p-6 text-sm text-slate-400">Loading your predictions...</p>
            ) : error ? (
              <p role="alert" className="p-6 text-sm text-red-300">
                {error}
              </p>
            ) : !user ? (
              <p className="p-6 text-sm text-slate-400">
                Sign in with a fan account to submit over predictions and track your history.
              </p>
            ) : predictions.length === 0 ? (
              <p className="p-6 text-sm text-slate-400">
                {isOverAvailable && nextOpenOver !== null
                  ? `No predictions logged for this match yet. Pick a runs bucket for Over ${nextOpenOver} above.`
                  : 'No predictions were submitted for this match yet.'}
              </p>
            ) : (
              <ul className="divide-y divide-slate-400/10 text-sm">
                {predictions.map((pred) => {
                  const statusLabel =
                    pred.status === 'scored'
                      ? 'Scored'
                      : pred.status === 'locked'
                      ? 'Locked'
                      : 'Submitted';
                  return (
                    <li
                      key={pred.id}
                      className="px-5 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="font-medium text-white">
                          Innings {pred.innings} · Over {pred.over}
                        </div>
                        <div className="text-xs text-slate-400 font-mono tabular-nums">
                          Pick: {pred.bucket}
                          {pred.actualRuns !== undefined && (
                            <>
                              {' · '}Actual: {pred.actualRuns} ({pred.actualBucket})
                            </>
                          )}
                        </div>
                      </div>

                      <div className="text-right font-mono tabular-nums">
                        {pred.status === 'scored' ? (
                          <span
                            className={`text-sm font-semibold ${
                              (pred.pointsAwarded ?? 0) === 10
                                ? 'text-[#22C55E]'
                                : (pred.pointsAwarded ?? 0) === 3
                                ? 'text-amber-300'
                                : 'text-slate-500'
                            }`}
                          >
                            +{pred.pointsAwarded} pts
                          </span>
                        ) : (
                          <span
                            className={`text-xs ${
                              pred.status === 'locked' ? 'text-amber-300' : 'text-sky-300'
                            }`}
                          >
                            {statusLabel}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Leaderboard */}
        <div className="lg:col-span-5">
          <div className="flex items-center gap-2 mb-3 text-xs text-slate-400">
            <Trophy className="w-3.5 h-3.5 text-[#22C55E]" aria-hidden="true" />
            <span>
              {dataMode === 'live'
                ? 'Live standings from persisted PostgreSQL scores'
                : 'Preview standings (local demo data)'}
            </span>
          </div>
          <LeaderboardView entries={leaderboard} currentUserId={user?.id} mode={dataMode} />
        </div>
      </div>
    </div>
  );
}
