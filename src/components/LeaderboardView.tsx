import { useState } from 'react';
import { Award } from 'lucide-react';
import type { LeaderboardEntry, LeaderboardScope } from '../types/contract';
import { EmptyStatePanel } from './StateViews';

interface LeaderboardViewProps {
  entries: LeaderboardEntry[];
  weeklyEntries?: LeaderboardEntry[];
  currentUserId?: string;
  showTabs?: boolean;
  mode?: 'live' | 'preview';
  loading?: boolean;
}

export function LeaderboardView({
  entries,
  weeklyEntries,
  currentUserId,
  showTabs = false,
  mode = 'preview',
  loading = false,
}: LeaderboardViewProps) {
  const [scope, setScope] = useState<LeaderboardScope>('match');

  const activeEntries =
    scope === 'weekly' && weeklyEntries && weeklyEntries.length > 0 ? weeklyEntries : entries;

  if (loading) {
    return (
      <section
        aria-label="Prediction leaderboard"
        className="rounded-2xl bg-[#111827] border border-slate-400/15 p-6 text-sm text-slate-400"
      >
        Loading live leaderboard...
      </section>
    );
  }

  if (activeEntries.length === 0) {
    return (
      <EmptyStatePanel
        title="No standings yet"
        description="Leaderboard scores update automatically after the first predicted over completes."
      />
    );
  }

  return (
    <section
      aria-label="Prediction leaderboard"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden"
    >
      <div className="px-4 sm:px-5 py-4 border-b border-slate-400/15 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">Leaderboard</h2>
          <p className="text-xs text-slate-400">
            {scope === 'match' ? 'Current match standings' : 'Weekly community standings'} ·{' '}
            {mode === 'live' ? 'Live' : 'Preview'}
          </p>
        </div>

        {showTabs && weeklyEntries && (
          <div
            role="tablist"
            aria-label="Leaderboard timeframe"
            className="inline-flex items-center p-1 rounded-lg bg-[#0B0F17] border border-slate-400/15"
          >
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'match'}
              onClick={() => setScope('match')}
              className={`min-h-[34px] px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                scope === 'match'
                  ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Match
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'weekly'}
              onClick={() => setScope('weekly')}
              className={`min-h-[34px] px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                scope === 'weekly'
                  ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Weekly
            </button>
          </div>
        )}
      </div>

      {/* Top 3 highlight strip on wider leaderboard view */}
      {showTabs && activeEntries.length >= 3 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-400/12 border-b border-slate-400/12 bg-[#0E1522]">
          {activeEntries.slice(0, 3).map((leader) => {
            const acc =
              leader.predictionsCount > 0
                ? Math.round((leader.exactHits / leader.predictionsCount) * 100)
                : 0;
            return (
              <div key={leader.userId} className="p-4 flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center font-mono text-xs font-bold shrink-0 ${
                    leader.rank === 1
                      ? 'bg-[#22C55E]/20 text-[#22C55E] border border-[#22C55E]/40'
                      : 'bg-slate-800 text-slate-200 border border-slate-600/40'
                  }`}
                >
                  {leader.name
                    .split(' ')
                    .map((p) => p[0])
                    .join('')
                    .slice(0, 2)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-mono text-slate-400">
                    {leader.rank === 1 && (
                      <Award className="w-3.5 h-3.5 text-[#22C55E]" aria-hidden="true" />
                    )}
                    <span>Rank #{leader.rank}</span>
                  </div>
                  <div className="text-sm font-semibold text-white truncate">{leader.name}</div>
                  <div className="font-mono text-xs text-slate-300 tabular-nums">
                    {leader.points} pts · {acc}% exact
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-400/12 text-xs text-slate-400 font-medium">
              <th className="py-3 pl-4 sm:pl-5 pr-2 w-12">Rank</th>
              <th className="py-3 px-2">Fan</th>
              <th className="py-3 px-2 text-right">Exact</th>
              <th className="py-3 px-2 text-right hidden sm:table-cell">Near</th>
              <th className="py-3 pl-2 pr-4 sm:pr-5 text-right">Pts</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-400/10 text-sm">
            {activeEntries.map((entry) => {
              const isSelf = Boolean(currentUserId) && entry.userId === currentUserId;
              const initials = entry.name
                .split(' ')
                .map((p) => p[0])
                .join('')
                .slice(0, 2);
              return (
                <tr
                  key={entry.userId}
                  className={`transition-colors ${
                    isSelf ? 'bg-[#22C55E]/10' : 'hover:bg-slate-800/30'
                  }`}
                >
                  <td className="py-3.5 pl-4 sm:pl-5 pr-2 font-mono text-sm font-semibold tabular-nums">
                    <span
                      className={
                        entry.rank === 1
                          ? 'text-[#22C55E]'
                          : entry.rank <= 3
                          ? 'text-slate-100'
                          : 'text-slate-400'
                      }
                    >
                      #{entry.rank}
                    </span>
                  </td>
                  <td className="py-3.5 px-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        aria-hidden="true"
                        className="w-7 h-7 rounded-full bg-slate-800 border border-slate-600/30 font-mono text-[10px] font-semibold text-slate-200 flex items-center justify-center shrink-0"
                      >
                        {initials}
                      </span>
                      <div className="min-w-0">
                        <div className="font-medium text-white truncate max-w-[150px] sm:max-w-[220px]">
                          {entry.name}
                          {isSelf ? ' (You)' : ''}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                          {entry.predictionsCount} picks
                          {entry.streak > 1 ? ` · ${entry.streak} streak` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3.5 px-2 text-right font-mono text-slate-300 tabular-nums">
                    {entry.exactHits}
                  </td>
                  <td className="py-3.5 px-2 text-right font-mono text-amber-300/90 tabular-nums hidden sm:table-cell">
                    {entry.adjacentHits}
                  </td>
                  <td className="py-3.5 pl-2 pr-4 sm:pr-5 text-right font-mono font-semibold text-white tabular-nums">
                    {entry.points}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
