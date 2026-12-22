import { useMemo, useState } from 'react';
import { formatBallBadge } from '../domain/cricket';
import type { BallEvent, InningsScorecard } from '../types/contract';
import { EmptyStatePanel } from './StateViews';

interface CommentaryFeedProps {
  balls: BallEvent[];
  currentScorecard: InningsScorecard | null;
  inningsOptions: Array<1 | 2>;
}

type CommentaryFilter = 'all' | 'boundaries' | 'wickets' | 'extras';

function outcomeClass(tone: ReturnType<typeof formatBallBadge>['tone']): string {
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
      return 'bg-slate-800 text-slate-100 border-slate-500/30';
    default:
      return 'bg-slate-900 text-slate-400 border-slate-600/30';
  }
}

export function CommentaryFeed({ balls, currentScorecard, inningsOptions }: CommentaryFeedProps) {
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(
    currentScorecard?.innings ?? inningsOptions[inningsOptions.length - 1] ?? 1
  );
  const [filter, setFilter] = useState<CommentaryFilter>('all');
  const [visibleLimit, setVisibleLimit] = useState<number>(24);

  const filteredBalls = useMemo(() => {
    const inInnings = balls
      .filter((b) => b.innings === selectedInnings)
      .sort((a, b) => b.seq - a.seq);

    return inInnings.filter((b) => {
      if (filter === 'boundaries') return b.isBoundaryFour || b.isBoundarySix;
      if (filter === 'wickets') return b.isWicket;
      if (filter === 'extras') return b.extraRuns > 0;
      return true;
    });
  }, [balls, selectedInnings, filter]);

  const displayedBalls = filteredBalls.slice(0, visibleLimit);

  if (balls.length === 0) {
    return (
      <EmptyStatePanel
        title="Ball-by-ball commentary awaits first delivery"
        description="Once play begins, every delivery arrives in strict sequence order with live commentary and over summaries."
      />
    );
  }

  return (
    <section
      aria-label="Ball-by-ball commentary"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden"
    >
      {/* Header & interactive filter bar */}
      <div className="p-4 sm:px-6 sm:py-4 border-b border-slate-400/15 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">
            Ball-by-ball commentary
          </h2>
          {inningsOptions.length > 1 && (
            <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0B0F17] border border-slate-400/15">
              {inningsOptions.map((inn) => (
                <button
                  key={inn}
                  type="button"
                  onClick={() => {
                    setSelectedInnings(inn);
                    setVisibleLimit(24);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    selectedInnings === inn
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Inn {inn}
                </button>
              ))}
            </div>
          )}
        </div>

        <div
          role="group"
          aria-label="Filter commentary"
          className="inline-flex items-center p-0.5 rounded-lg bg-[#0B0F17] border border-slate-400/15 overflow-x-auto no-scrollbar"
        >
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'boundaries', label: '4s & 6s' },
              { id: 'wickets', label: 'Wickets' },
              { id: 'extras', label: 'Extras' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              aria-pressed={filter === item.id}
              className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                filter === item.id
                  ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Commentary rows */}
      {displayedBalls.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-400">
          No deliveries match this filter in Innings {selectedInnings}.
        </div>
      ) : (
        <ul className="divide-y divide-slate-400/12">
          {displayedBalls.map((ball, idx) => {
            const badge = formatBallBadge(ball);
            const overBallLabel = ball.isLegal
              ? `${ball.over}.${ball.ballInOver}`
              : `${ball.over}.${ball.ballInOver}*`;

            return (
              <li
                key={ball.seq}
                className={`px-4 sm:px-6 py-4 flex items-start gap-4 hover:bg-slate-800/30 transition-colors ${
                  idx === 0 ? 'animate-ball-arrive' : ''
                }`}
              >
                <div className="w-12 shrink-0 pt-0.5 text-right">
                  <div className="font-mono text-sm font-medium text-slate-200 tabular-nums">
                    {overBallLabel}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                    #{ball.seq}
                  </div>
                </div>

                <div
                  aria-label={badge.accessibleLabel}
                  className={`min-w-[40px] h-9 px-1.5 rounded-lg border font-mono text-xs font-semibold flex items-center justify-center shrink-0 tabular-nums ${outcomeClass(
                    badge.tone
                  )}`}
                >
                  {badge.label}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                    <span className="font-medium text-slate-200">
                      {ball.bowler} to {ball.striker}
                    </span>
                    {!ball.isLegal && ball.extraType && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-300">
                          {ball.extraType === 'wide' ? 'Wide (not legal)' : 'No-ball (not legal)'}
                        </span>
                      </>
                    )}
                    {ball.isWicket && ball.dismissedBatter && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-300 font-medium">
                          Out: {ball.dismissedBatter}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="text-sm leading-relaxed text-slate-200 max-w-prose">
                    {ball.commentary}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {filteredBalls.length > visibleLimit && (
        <div className="p-4 border-t border-slate-400/12 text-center">
          <button
            type="button"
            onClick={() => setVisibleLimit((prev) => prev + 24)}
            className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-200 border border-slate-400/20 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Load older deliveries ({filteredBalls.length - visibleLimit} remaining)
          </button>
        </div>
      )}
    </section>
  );
}
