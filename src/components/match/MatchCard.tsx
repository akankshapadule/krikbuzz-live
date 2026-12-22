import { ArrowRight } from 'lucide-react';
import type { MatchComputedState, MatchSummary } from '../../types/contract';

interface MatchCardProps {
  match: MatchSummary;
  state?: MatchComputedState | null;
  onSelect: (matchId: string) => void;
}

export function MatchCard({ match, state, onSelect }: MatchCardProps) {
  const isLive = match.status === 'live';
  const isCompleted = match.status === 'completed';

  const statusText = isLive ? 'Live' : isCompleted ? 'Completed' : 'Upcoming';
  const statusColor = isLive
    ? 'text-[#22C55E]'
    : isCompleted
    ? 'text-slate-300'
    : 'text-sky-300';

  const team1 = match.teams[0];
  const team2 = match.teams[1];

  const getTeamScoreText = (code: string): string => {
    if (!state) return match.status === 'upcoming' ? 'Scheduled' : 'Demo';
    const inn1 = state.innings[1];
    const inn2 = state.innings[2];
    if (inn1?.battingTeam === code) return `${inn1.totalRuns}/${inn1.wickets} (${inn1.oversDisplay})`;
    if (inn2?.battingTeam === code) return `${inn2.totalRuns}/${inn2.wickets} (${inn2.oversDisplay})`;
    return 'Yet to bat';
  };

  return (
    <button
      type="button"
      onClick={() => onSelect(match.id)}
      className="w-full text-left rounded-2xl bg-[#111827] border border-slate-400/15 hover:border-[#22C55E]/50 p-5 flex flex-col justify-between gap-4 transition-colors cursor-pointer group"
    >
      {/* Top metadata line */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-slate-400 truncate">
          {match.format} · {match.series}
        </span>
        <span className={`font-mono font-medium shrink-0 ${statusColor}`}>{statusText}</span>
      </div>

      {/* Teams & scores */}
      <div className="space-y-3">
        {[team1, team2].map((team) => (
          <div key={team.code} className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                aria-hidden="true"
                className="w-7 h-7 rounded-md font-mono text-[11px] font-bold flex items-center justify-center shrink-0 text-[#0B0F17]"
                style={{ backgroundColor: team.color }}
              >
                {team.code.slice(0, 2)}
              </span>
              <span className="font-medium text-sm text-white truncate">{team.name}</span>
            </div>
            <span className="font-mono text-xs sm:text-sm text-slate-200 tabular-nums shrink-0">
              {isCompleted
                ? team.code === 'IND'
                  ? '188/6 (19.3)'
                  : '184/7 (20.0)'
                : getTeamScoreText(team.code)}
            </span>
          </div>
        ))}
      </div>

      {/* Bottom meta & action cue */}
      <div className="pt-3 border-t border-slate-400/12 flex items-center justify-between gap-2 text-xs">
        <span className="text-slate-400 truncate">
          {match.resultText ?? (isLive ? match.venue : match.startTime)}
        </span>
        <span className="inline-flex items-center gap-1 text-slate-300 group-hover:text-[#22C55E] transition-colors shrink-0 font-medium">
          <span>Open</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </span>
      </div>
    </button>
  );
}
