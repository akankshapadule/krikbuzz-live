import { useState } from 'react';
import type { MatchComputedState } from '../types/contract';
import { EmptyStatePanel } from './StateViews';

interface ScorecardViewProps {
  state: MatchComputedState;
}

export function ScorecardView({ state }: ScorecardViewProps) {
  const availableInnings = ([1, 2] as const).filter((inn) => Boolean(state.innings[inn]));
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(
    state.activeInnings in state.innings ? state.activeInnings : availableInnings[0] ?? 1
  );

  const scorecard = state.innings[selectedInnings] ?? state.currentScorecard;

  if (!scorecard || availableInnings.length === 0) {
    return (
      <EmptyStatePanel
        title="Scorecard is not available yet"
        description="Batting figures, bowling spells, extras, and fall of wickets populate automatically once deliveries are recorded."
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Innings switcher bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
            Match scorecard
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Derived strictly from recorded ball-by-ball deliveries · 6 legal balls per over
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Select innings"
          className="inline-flex items-center p-1 rounded-xl bg-[#111827] border border-slate-400/15"
        >
          {availableInnings.map((inn) => {
            const card = state.innings[inn]!;
            const active = selectedInnings === inn;
            return (
              <button
                key={inn}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedInnings(inn)}
                className={`min-h-[40px] px-4 py-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                  active
                    ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {card.battingTeam} {card.totalRuns}/{card.wickets} ({card.oversDisplay})
              </button>
            );
          })}
        </div>
      </div>

      {/* Batting scorecard */}
      <section
        aria-label={`${scorecard.battingTeam} batting scorecard`}
        className="rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden"
      >
        <div className="px-4 sm:px-6 py-4 border-b border-slate-400/15 flex items-baseline justify-between gap-3">
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">
            {scorecard.battingTeam} batting
          </h2>
          <span className="font-mono text-sm text-slate-300 tabular-nums">
            {scorecard.totalRuns}/{scorecard.wickets} · {scorecard.oversDisplay} ov · RR{' '}
            {scorecard.runRate.toFixed(2)}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-400/12 text-xs text-slate-400 font-medium">
                <th className="py-3 px-4 sm:px-6">Batter</th>
                <th className="py-3 px-3 text-right">R</th>
                <th className="py-3 px-3 text-right">B</th>
                <th className="py-3 px-3 text-right hidden sm:table-cell">4s</th>
                <th className="py-3 px-3 text-right hidden sm:table-cell">6s</th>
                <th className="py-3 px-4 sm:px-6 text-right">SR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-400/10 text-sm">
              {scorecard.batters.map((batter) => (
                <tr key={batter.name} className="hover:bg-slate-800/30 transition-colors">
                  <td className="py-3 px-4 sm:px-6">
                    <div className="font-medium text-white">
                      {batter.name}
                      {batter.isOnStrike ? ' *' : ''}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {batter.isOut ? batter.dismissal : 'not out'}
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-white tabular-nums">
                    {batter.runs}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums">
                    {batter.balls}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums hidden sm:table-cell">
                    {batter.fours}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums hidden sm:table-cell">
                    {batter.sixes}
                  </td>
                  <td className="py-3 px-4 sm:px-6 text-right font-mono text-slate-300 tabular-nums">
                    {batter.strikeRate.toFixed(1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Extras & Total footer strip */}
        <div className="px-4 sm:px-6 py-4 border-t border-slate-400/15 bg-[#0E1522] flex flex-wrap items-center justify-between gap-3 text-sm">
          <div className="text-slate-300">
            <span className="font-medium text-white">Extras: </span>
            <span className="font-mono tabular-nums">{scorecard.extras.total}</span>
            <span className="text-slate-400 font-mono text-xs ml-2 tabular-nums">
              (wd {scorecard.extras.wides}, nb {scorecard.extras.noBalls}, b {scorecard.extras.byes}
              , lb {scorecard.extras.legByes})
            </span>
          </div>
          <div className="font-mono text-sm font-semibold text-white tabular-nums">
            Total {scorecard.totalRuns}/{scorecard.wickets} ({scorecard.oversDisplay} ov)
          </div>
        </div>
      </section>

      {/* Bowling figures & Fall of wickets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section
          aria-label={`${scorecard.bowlingTeam} bowling figures`}
          className="lg:col-span-8 rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden"
        >
          <div className="px-4 sm:px-6 py-4 border-b border-slate-400/15">
            <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">
              {scorecard.bowlingTeam} bowling
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-400/12 text-xs text-slate-400 font-medium">
                  <th className="py-3 px-4 sm:px-6">Bowler</th>
                  <th className="py-3 px-3 text-right">O</th>
                  <th className="py-3 px-3 text-right">M</th>
                  <th className="py-3 px-3 text-right">R</th>
                  <th className="py-3 px-3 text-right">W</th>
                  <th className="py-3 px-4 sm:px-6 text-right">Econ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-400/10 text-sm">
                {scorecard.bowlers.map((bowler) => (
                  <tr key={bowler.name} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 sm:px-6 font-medium text-white">
                      {bowler.name}
                      {bowler.isCurrent && (
                        <span className="text-xs font-normal text-[#22C55E] ml-2">Bowling</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums">
                      {bowler.overs}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-400 tabular-nums">
                      {bowler.maidens}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-200 tabular-nums">
                      {bowler.runsConceded}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-semibold text-white tabular-nums">
                      {bowler.wickets}
                    </td>
                    <td className="py-3 px-4 sm:px-6 text-right font-mono text-slate-300 tabular-nums">
                      {bowler.economy.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section
          aria-label="Fall of wickets"
          className="lg:col-span-4 rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden"
        >
          <div className="px-4 sm:px-6 py-4 border-b border-slate-400/15">
            <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">
              Fall of wickets
            </h2>
          </div>

          {scorecard.fallOfWickets.length === 0 ? (
            <p className="p-6 text-sm text-slate-400">No wickets fallen in this innings yet.</p>
          ) : (
            <ol className="divide-y divide-slate-400/10 text-sm">
              {scorecard.fallOfWickets.map((fow) => (
                <li
                  key={fow.wicketNumber}
                  className="px-4 sm:px-6 py-3 flex items-baseline justify-between gap-3"
                >
                  <div className="min-w-0">
                    <span className="font-mono text-xs text-red-300 mr-2 tabular-nums">
                      {fow.wicketNumber}-{fow.score}
                    </span>
                    <span className="text-slate-100 font-medium truncate">{fow.batter}</span>
                  </div>
                  <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
                    {fow.overs} ov
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
