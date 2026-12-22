import { useState } from 'react';
import { formatBallBadge } from '../domain/cricket';
import { HERO_STADIUM_IMAGE } from '../services/previewData';
import type {
  BallEvent,
  MatchComputedState,
  MatchSummary,
  StreamStatus,
} from '../types/contract';

interface ScoreboardHeroProps {
  match: MatchSummary;
  state: MatchComputedState;
  streamStatus: StreamStatus;
  lastUpdatedSeq: number | null;
}

const STREAM_LABELS: Record<StreamStatus, { label: string; color: string; liveDot: boolean }> = {
  live: { label: 'Live', color: 'text-[#22C55E]', liveDot: true },
  replaying: { label: 'Syncing replay', color: 'text-sky-400', liveDot: false },
  connecting: { label: 'Connecting', color: 'text-slate-300', liveDot: false },
  reconnecting: { label: 'Reconnecting', color: 'text-amber-400', liveDot: false },
  preview: { label: 'Preview mode', color: 'text-slate-300', liveDot: false },
  offline: { label: 'Offline', color: 'text-slate-400', liveDot: false },
  error: { label: 'Stream error', color: 'text-red-400', liveDot: false },
};

function ballChipStyle(tone: ReturnType<typeof formatBallBadge>['tone']): string {
  switch (tone) {
    case 'wicket':
      return 'bg-red-500/20 text-red-300 border-red-400/40';
    case 'six':
      return 'bg-[#22C55E]/20 text-emerald-300 border-[#22C55E]/45';
    case 'four':
      return 'bg-sky-500/20 text-sky-300 border-sky-400/40';
    case 'extra':
      return 'bg-amber-500/20 text-amber-200 border-amber-400/35';
    case 'run':
      return 'bg-slate-800/85 text-slate-100 border-slate-500/30';
    default:
      return 'bg-slate-900/75 text-slate-400 border-slate-600/30';
  }
}

export function ScoreboardHero({
  match,
  state,
  streamStatus,
  lastUpdatedSeq,
}: ScoreboardHeroProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const current = state.currentScorecard;
  const firstInnings = state.innings[1];
  const streamMeta = STREAM_LABELS[streamStatus];

  const activeOverSummary =
    current && current.overSummaries.length > 0
      ? current.overSummaries[current.overSummaries.length - 1]
      : null;

  const recentBalls: BallEvent[] = activeOverSummary ? activeOverSummary.balls : [];

  const atCreaseBatters = current
    ? current.batters.filter((b) => b.isAtCrease)
    : [];
  const activeBowler = current
    ? current.bowlers.find((b) => b.isCurrent) ?? null
    : null;

  const chaseSummary =
    state.target !== null && state.runsNeeded !== null && state.ballsRemaining !== null
      ? `${current?.battingTeam ?? match.battingTeamCode} need ${state.runsNeeded} runs in ${state.ballsRemaining} balls`
      : match.toss;

  return (
    <section
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-2xl border border-slate-400/15 bg-[#111827]"
    >
      {/* Stadium atmospheric background with measured contrast scrim */}
      {!imgFailed && (
        <img
          src={HERO_STADIUM_IMAGE}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="absolute inset-0 w-full h-full object-cover object-center opacity-35"
        />
      )}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-r from-[#0B0F17]/95 via-[#0B0F17]/88 to-[#0B0F17]/72"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-transparent to-[#0B0F17]/50"
      />

      <div className="relative p-5 sm:p-8 space-y-6">
        {/* Quiet unboxed match metadata line */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs sm:text-[13px] text-slate-300">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-white">{match.title}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>{match.series}</span>
            <span aria-hidden="true" className="text-slate-600 hidden sm:inline">·</span>
            <span className="hidden sm:inline text-slate-400">{match.venue}</span>
          </div>
          <div className="flex items-center gap-2 font-mono tabular-nums text-xs">
            {streamMeta.liveDot && (
              <span className="w-2 h-2 rounded-full bg-[#22C55E]" aria-hidden="true" />
            )}
            <span className={streamMeta.color}>{streamMeta.label}</span>
            {state.lastSeq > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="text-slate-400">Seq #{state.lastSeq}</span>
              </>
            )}
          </div>
        </div>

        {/* Dominant score anchor + right-aligned innings context */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-end">
          <div className="lg:col-span-7 space-y-2">
            {current ? (
              <>
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <span className="font-display text-2xl sm:text-3xl font-semibold text-slate-200 tracking-wide">
                    {current.battingTeam}
                  </span>
                  <div
                    key={lastUpdatedSeq ?? state.lastSeq}
                    className="font-display text-6xl sm:text-7xl font-bold leading-none text-white tabular-nums tracking-tight animate-ball-arrive"
                  >
                    {current.totalRuns}/{current.wickets}
                  </div>
                  <span className="font-mono text-lg sm:text-xl text-slate-300 tabular-nums">
                    ({current.oversDisplay} ov)
                  </span>
                </div>
                <p className="text-sm sm:text-[15px] text-emerald-300 font-medium">
                  {match.status === 'upcoming' ? match.startTime : chaseSummary}
                </p>
              </>
            ) : (
              <div className="space-y-2 py-2">
                <h1 className="font-display text-4xl sm:text-5xl font-bold text-white tracking-tight">
                  {match.teams[0].name} vs {match.teams[1].name}
                </h1>
                <p className="text-sm text-slate-300">
                  {match.toss} · {match.venue}
                </p>
              </div>
            )}
          </div>

          {/* Right metrics strip */}
          {current && (
            <div className="lg:col-span-5 grid grid-cols-3 sm:grid-cols-4 gap-4 lg:justify-items-end border-t lg:border-t-0 pt-4 lg:pt-0 border-slate-400/15">
              {firstInnings && state.activeInnings === 2 && (
                <div className="lg:text-right">
                  <div className="text-xs text-slate-400">{firstInnings.battingTeam} 1st</div>
                  <div className="font-mono text-base sm:text-lg font-semibold text-slate-200 tabular-nums">
                    {firstInnings.totalRuns}/{firstInnings.wickets}
                  </div>
                </div>
              )}
              <div className="lg:text-right">
                <div className="text-xs text-slate-400">CRR</div>
                <div className="font-mono text-base sm:text-lg font-semibold text-white tabular-nums">
                  {current.runRate.toFixed(2)}
                </div>
              </div>
              {state.requiredRunRate !== null && (
                <div className="lg:text-right">
                  <div className="text-xs text-slate-400">RRR</div>
                  <div className="font-mono text-base sm:text-lg font-semibold text-[#22C55E] tabular-nums">
                    {state.requiredRunRate.toFixed(2)}
                  </div>
                </div>
              )}
              {state.target !== null && (
                <div className="lg:text-right">
                  <div className="text-xs text-slate-400">Target</div>
                  <div className="font-mono text-base sm:text-lg font-semibold text-white tabular-nums">
                    {state.target}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Hairline separated active batters, current bowler & this over strip */}
        {current && (
          <div className="pt-5 border-t border-slate-400/15 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
              {atCreaseBatters.map((batter) => (
                <div key={batter.name} className="space-y-0.5">
                  <div className="text-xs text-slate-400">
                    {batter.isOnStrike ? 'On strike' : 'Non-striker'}
                  </div>
                  <div className="flex items-baseline justify-between sm:justify-start gap-2">
                    <span className="font-medium text-white truncate">
                      {batter.name}
                      {batter.isOnStrike ? ' *' : ''}
                    </span>
                    <span className="font-mono text-sm text-slate-200 tabular-nums shrink-0">
                      {batter.runs}
                      <span className="text-slate-400">({batter.balls})</span>
                    </span>
                  </div>
                </div>
              ))}
              {activeBowler && (
                <div className="space-y-0.5">
                  <div className="text-xs text-slate-400">Bowler</div>
                  <div className="flex items-baseline justify-between sm:justify-start gap-2">
                    <span className="font-medium text-white truncate">{activeBowler.name}</span>
                    <span className="font-mono text-sm text-slate-200 tabular-nums shrink-0">
                      {activeBowler.wickets}/{activeBowler.runsConceded}
                      <span className="text-slate-400"> ({activeBowler.overs})</span>
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 flex flex-wrap items-center lg:justify-end gap-2">
              <span className="text-xs text-slate-400 mr-1">
                Over {activeOverSummary ? activeOverSummary.overNumber : 1}
              </span>
              {recentBalls.map((ball) => {
                const badge = formatBallBadge(ball);
                return (
                  <span
                    key={ball.seq}
                    aria-label={badge.accessibleLabel}
                    className={`inline-flex items-center justify-center min-w-[34px] h-[34px] px-1.5 rounded-lg border font-mono text-xs font-semibold tabular-nums ${ballChipStyle(
                      badge.tone
                    )}`}
                  >
                    {badge.label}
                  </span>
                );
              })}
              {activeOverSummary && (
                <span className="text-xs font-mono text-slate-400 ml-1 tabular-nums">
                  {activeOverSummary.runs} runs
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
