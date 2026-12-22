import { useState } from 'react';
import { MatchCard } from '../components/match/MatchCard';
import { EmptyStatePanel } from '../components/StateViews';
import type { MatchComputedState, MatchStatus, MatchSummary } from '../types/contract';

interface LiveMatchesPageProps {
  matches: MatchSummary[];
  demoMatchState: MatchComputedState | null;
  searchQuery: string;
  onSelectMatch: (matchId: string) => void;
}

type StatusFilter = 'all' | MatchStatus;

export function LiveMatchesPage({
  matches,
  demoMatchState,
  searchQuery,
  onSelectMatch,
}: LiveMatchesPageProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const q = searchQuery.trim().toLowerCase();

  const filtered = matches.filter((m) => {
    const matchesStatus = statusFilter === 'all' || m.status === statusFilter;
    const matchesQuery =
      !q ||
      m.title.toLowerCase().includes(q) ||
      m.series.toLowerCase().includes(q) ||
      m.venue.toLowerCase().includes(q) ||
      m.format.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
            Matches
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Select any fixture to open its live match centre · Demo schedule
          </p>
        </div>

        <div
          role="group"
          aria-label="Filter matches by status"
          className="inline-flex items-center p-1 rounded-xl bg-[#111827] border border-slate-400/15 overflow-x-auto no-scrollbar max-w-full"
        >
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'live', label: 'Live' },
              { id: 'upcoming', label: 'Upcoming' },
              { id: 'completed', label: 'Completed' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStatusFilter(item.id)}
              aria-pressed={statusFilter === item.id}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === item.id
                  ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyStatePanel
          title="No matches found"
          description="Try clearing the search query or switching to a different status filter."
          actionLabel="Show all matches"
          onAction={() => setStatusFilter('all')}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filtered.map((match) => (
            <MatchCard
              key={match.id}
              match={match}
              state={match.id === 'demo' ? demoMatchState : null}
              onSelect={onSelectMatch}
            />
          ))}
        </div>
      )}
    </div>
  );
}
