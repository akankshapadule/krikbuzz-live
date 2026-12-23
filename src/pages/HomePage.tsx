import { ArrowRight } from 'lucide-react';
import { AICommentaryCard } from '../components/ai/AICommentaryCard';
import { MatchCard } from '../components/match/MatchCard';
import { MatchStatsPanel } from '../components/match/MatchStatsPanel';
import { ScoreboardHero } from '../components/ScoreboardHero';
import type { PendingCommentaryStatus } from '../domain/commentary';
import type {
  AICommentaryItem,
  LiveCommentaryRecord,
  MatchComputedState,
  MatchSummary,
  PageRoute,
  StreamStatus,
} from '../types/contract';

interface HomePageProps {
  matches: MatchSummary[];
  heroMatch: MatchSummary;
  heroState: MatchComputedState;
  streamStatus: StreamStatus;
  lastUpdatedSeq: number | null;
  aiCommentary: AICommentaryItem[];
  dataMode?: 'live' | 'preview';
  liveCommentary?: LiveCommentaryRecord[];
  commentaryLoading?: boolean;
  commentaryError?: string | null;
  commentaryPendingBallSeq?: number | null;
  commentaryPendingStatus?: PendingCommentaryStatus;
  onRetryCommentary?: () => void;
  searchQuery: string;
  onOpenMatch: (matchId: string) => void;
  onNavigate: (route: PageRoute) => void;
}

export function HomePage({
  matches,
  heroMatch,
  heroState,
  streamStatus,
  lastUpdatedSeq,
  aiCommentary,
  dataMode = 'preview',
  liveCommentary = [],
  commentaryLoading = false,
  commentaryError = null,
  commentaryPendingBallSeq = null,
  commentaryPendingStatus = 'idle',
  onRetryCommentary,
  searchQuery,
  onOpenMatch,
  onNavigate,
}: HomePageProps) {
  const q = searchQuery.trim().toLowerCase();
  const otherMatches = matches
    .filter((m) => m.id !== heroMatch.id)
    .filter(
      (m) =>
        !q ||
        m.title.toLowerCase().includes(q) ||
        m.venue.toLowerCase().includes(q) ||
        m.series.toLowerCase().includes(q)
    );

  return (
    <div className="space-y-6">
      {/* Hero live match focal card */}
      <div className="space-y-3">
        <ScoreboardHero
          match={heroMatch}
          state={heroState}
          streamStatus={streamStatus}
          lastUpdatedSeq={lastUpdatedSeq}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <p className="text-xs text-slate-400">
            {dataMode === 'live'
              ? `Live match data · Synchronized with PostgreSQL & WebSockets`
              : 'Preview Mode sample data · Switch to Live Mode for real-time updates'}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('predictions')}
              className="text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              Predict next over
            </button>
            <button
              type="button"
              onClick={() => onOpenMatch(heroMatch.id)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>Open match centre</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Match stats + AI Commentary spotlight */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8">
          <MatchStatsPanel match={heroMatch} state={heroState} />
        </div>
        <div className="xl:col-span-4 space-y-6">
          <AICommentaryCard
            items={dataMode === 'live' ? [] : aiCommentary}
            dataMode={dataMode}
            matchId={heroMatch.id}
            matchTitle={heroMatch.title}
            liveItems={dataMode === 'live' ? liveCommentary : []}
            loading={commentaryLoading}
            error={commentaryError}
            pendingBallSeq={commentaryPendingBallSeq}
            pendingStatus={commentaryPendingStatus}
            onRetry={onRetryCommentary}
          />

          {/* Quick community / ask shortcuts */}
          <div className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-3">
            <h2 className="font-display text-xl font-semibold text-white">Quick actions</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onNavigate('community')}
                className="min-h-[42px] px-3 rounded-lg text-xs font-medium text-slate-200 bg-[#0B0F17] border border-slate-400/15 hover:border-[#22C55E]/50 transition-colors cursor-pointer"
              >
                Fan chat
              </button>
              <button
                type="button"
                onClick={() => onNavigate('ask')}
                className="min-h-[42px] px-3 rounded-lg text-xs font-medium text-slate-200 bg-[#0B0F17] border border-slate-400/15 hover:border-[#22C55E]/50 transition-colors cursor-pointer"
              >
                Ask the match
              </button>
              <button
                type="button"
                onClick={() => onNavigate('leaderboard')}
                className="min-h-[42px] px-3 rounded-lg text-xs font-medium text-slate-200 bg-[#0B0F17] border border-slate-400/15 hover:border-[#22C55E]/50 transition-colors cursor-pointer"
              >
                Leaderboard
              </button>
              <button
                type="button"
                onClick={() => onNavigate('matches')}
                className="min-h-[42px] px-3 rounded-lg text-xs font-medium text-slate-200 bg-[#0B0F17] border border-slate-400/15 hover:border-[#22C55E]/50 transition-colors cursor-pointer"
              >
                All matches
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Upcoming & other matches */}
      <section aria-label="Upcoming and other matches" className="space-y-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Upcoming & other matches
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('matches')}
            className="text-xs font-medium text-[#22C55E] hover:underline cursor-pointer whitespace-nowrap"
          >
            View all fixtures
          </button>
        </div>

        {otherMatches.length === 0 ? (
          <p className="text-sm text-slate-400 rounded-2xl bg-[#111827] border border-slate-400/15 p-6">
            No other matches match “{searchQuery}”.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {otherMatches.map((m) => (
              <MatchCard key={m.id} match={m} onSelect={onOpenMatch} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
