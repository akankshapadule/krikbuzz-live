import type { MatchComputedState, MatchSummary } from '../../types/contract';

interface MatchStatsPanelProps {
  match: MatchSummary;
  state: MatchComputedState;
}

export function MatchStatsPanel({ match, state }: MatchStatsPanelProps) {
  const current = state.currentScorecard;
  if (!current) {
    return (
      <section className="rounded-2xl bg-[#111827] border border-slate-400/15 p-6">
        <h2 className="font-display text-2xl font-semibold text-white">Match statistics</h2>
        <p className="text-sm text-slate-400 mt-2">
          Live run rates, boundaries, dot balls, and partnership metrics appear once play starts.
        </p>
      </section>
    );
  }

  const totalMatchBalls = match.totalOvers * 6;
  const progressPct = Math.min(100, Math.round((current.legalBalls / totalMatchBalls) * 100));
  const crrMax = Math.max(12, current.runRate, state.requiredRunRate ?? 0);
  const crrPct = Math.min(100, Math.round((current.runRate / crrMax) * 100));
  const rrrPct =
    state.requiredRunRate !== null
      ? Math.min(100, Math.round((state.requiredRunRate / crrMax) * 100))
      : 0;

  const striker = current.batters.find((b) => b.isOnStrike) ?? current.batters.find((b) => b.isAtCrease);
  const activeBowler = current.bowlers.find((b) => b.isCurrent);

  const metrics = [
    { label: 'Boundaries', value: `${current.totalFours + current.totalSixes}`, sub: `${current.totalFours}x4 · ${current.totalSixes}x6` },
    { label: 'Dot balls', value: `${current.dotBalls}`, sub: `of ${current.legalBalls} legal balls` },
    { label: 'Partnership', value: `${current.partnership.runs}`, sub: `${current.partnership.balls} balls` },
    { label: 'Extras', value: `${current.extras.total}`, sub: `${current.extras.wides} wd · ${current.extras.noBalls} nb` },
  ];

  return (
    <section
      aria-label="Match statistics"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 sm:p-6 space-y-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-2xl font-semibold text-white">Match statistics</h2>
        <span className="text-xs text-slate-400 font-mono tabular-nums">
          {current.battingTeam} · Innings {current.innings}
        </span>
      </div>

      {/* 4 compact stat readouts */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {metrics.map((m) => (
          <div key={m.label} className="space-y-0.5 pb-3 border-b border-slate-400/12">
            <div className="text-xs text-slate-400">{m.label}</div>
            <div className="font-display text-3xl font-bold text-white tabular-nums leading-tight">
              {m.value}
            </div>
            <div className="font-mono text-[11px] text-slate-400 tabular-nums">{m.sub}</div>
          </div>
        ))}
      </div>

      {/* Run rate & innings progress bars */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-medium">Current run rate</span>
            <span className="font-mono text-white tabular-nums">{current.runRate.toFixed(2)} rpo</span>
          </div>
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-[#22C55E] transition-all"
              style={{ width: `${crrPct}%` }}
            />
          </div>

          {state.requiredRunRate !== null && (
            <>
              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-slate-300 font-medium">Required run rate</span>
                <span className="font-mono text-sky-300 tabular-nums">
                  {state.requiredRunRate.toFixed(2)} rpo
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all"
                  style={{ width: `${rrrPct}%` }}
                />
              </div>
            </>
          )}
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-medium">Innings progress</span>
            <span className="font-mono text-white tabular-nums">
              {current.oversDisplay} / {match.totalOvers}.0 ov ({progressPct}%)
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-slate-200 transition-all"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1 text-xs">
            <div>
              <span className="text-slate-400 block">Key batter</span>
              <span className="text-white font-medium truncate block">
                {striker ? `${striker.name} · ${striker.runs} (${striker.balls})` : '—'}
              </span>
            </div>
            <div>
              <span className="text-slate-400 block">Current bowler</span>
              <span className="text-white font-medium truncate block">
                {activeBowler
                  ? `${activeBowler.name} · ${activeBowler.wickets}/${activeBowler.runsConceded}`
                  : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
