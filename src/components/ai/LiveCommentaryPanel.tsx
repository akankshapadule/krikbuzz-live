import { useMemo } from 'react';
import { AlertCircle, Clock, Radio, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { mergeCommentaryBySeq, type PendingCommentaryStatus } from '../../domain/commentary';
import type { LiveCommentaryRecord } from '../../types/contract';

interface LiveCommentaryPanelProps {
  items: LiveCommentaryRecord[];
  loading: boolean;
  pendingBallSeq: number | null;
  pendingStatus?: PendingCommentaryStatus;
  error: string | null;
  dataMode: 'live' | 'preview';
  onRetry?: () => void;
}

function formatTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatContextLabel(entry: LiveCommentaryRecord): string {
  if (entry.contextLabel && entry.contextLabel.trim()) {
    return entry.contextLabel;
  }
  return entry.ballSeq > 0 ? `Over ${entry.overNumber + 1}` : 'Match note';
}

function SourceTag({ source }: { source: LiveCommentaryRecord['source'] }) {
  if (source === 'ai') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-400/25 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
        <Sparkles className="w-3 h-3" aria-hidden="true" />
        AI Commentary
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-md bg-amber-500/12 border border-amber-400/25 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
      title="Deterministic fallback generated directly from verified ball data"
    >
      <ShieldCheck className="w-3 h-3" aria-hidden="true" />
      Verified · Fallback
    </span>
  );
}

function EntryMetaRow({
  entry,
  dataMode,
}: {
  entry: LiveCommentaryRecord;
  dataMode: 'live' | 'preview';
}) {
  const timeLabel = formatTimeLabel(entry.createdAt);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500 font-mono">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span>
          {entry.ballSeq > 0
            ? `Ball #${entry.ballSeq}`
            : dataMode === 'live'
            ? 'Match note'
            : 'Demo note'}
        </span>
        {entry.ballSeq > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>Innings {entry.innings}</span>
          </>
        )}
      </div>
      {timeLabel && <span>{timeLabel}</span>}
    </div>
  );
}

export function LiveCommentaryPanel({
  items,
  loading,
  pendingBallSeq,
  pendingStatus = 'generating',
  error,
  dataMode,
  onRetry,
}: LiveCommentaryPanelProps) {
  const orderedItems = useMemo(() => mergeCommentaryBySeq([], items), [items]);
  const latest = orderedItems[0] ?? null;
  const previous = orderedItems.slice(1, 15);

  return (
    <section
      aria-label="Live AI commentary"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[#22C55E] shrink-0" aria-hidden="true" />
          <h2 className="font-display text-xl font-semibold text-white truncate">
            Live AI commentary
          </h2>
        </div>

        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-400 shrink-0">
          <Radio
            className={`w-3 h-3 ${dataMode === 'live' ? 'text-[#22C55E]' : 'text-slate-500'}`}
            aria-hidden="true"
          />
          {dataMode === 'live' ? 'Live' : 'Preview'}
        </span>
      </div>

      {pendingBallSeq !== null && !loading && (
        <div
          role="status"
          aria-live="polite"
          className={`flex items-center justify-between gap-2 rounded-lg bg-[#0B0F17] border px-3 py-2 text-xs ${
            pendingStatus === 'delayed'
              ? 'border-amber-400/25 text-amber-200'
              : 'border-slate-400/15 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {pendingStatus === 'delayed' ? (
              <Clock className="w-3.5 h-3.5 text-amber-300 shrink-0" aria-hidden="true" />
            ) : (
              <span
                className="w-2 h-2 rounded-full bg-[#22C55E] animate-pulse shrink-0"
                aria-hidden="true"
              />
            )}
            <span>
              {pendingStatus === 'delayed'
                ? `Commentary for ball #${pendingBallSeq} is delayed.`
                : `Generating commentary for ball #${pendingBallSeq}…`}
              {latest ? ` Showing latest completed entry (#${latest.ballSeq}).` : ''}
            </span>
          </div>
          {pendingStatus === 'delayed' && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 text-amber-100 hover:text-white shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="flex items-start justify-between gap-3 rounded-lg bg-red-500/10 border border-red-400/20 px-3 py-2.5 text-xs text-red-200">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 text-red-100 hover:text-white shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {loading && orderedItems.length === 0 ? (
        <div role="status" aria-label="Loading commentary" className="space-y-2.5 animate-pulse">
          <div className="h-3 w-36 rounded bg-slate-800" />
          <div className="h-4 w-full rounded bg-slate-800" />
          <div className="h-4 w-4/5 rounded bg-slate-800" />
        </div>
      ) : latest ? (
        <div className="space-y-3">
          <article className="rounded-xl bg-[#0B0F17] border border-emerald-500/20 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-mono text-emerald-300">
                {formatContextLabel(latest)}
              </span>
              <SourceTag source={latest.source} />
            </div>
            <p className="text-sm text-slate-100 leading-relaxed max-w-prose">
              {latest.commentary}
            </p>
            <EntryMetaRow entry={latest} dataMode={dataMode} />
          </article>

          {previous.length > 0 && (
            <div
              aria-label="Recent commentary entries"
              className="max-h-72 overflow-y-auto pr-1 space-y-2.5 border-t border-slate-400/12 pt-3"
            >
              {previous.map((entry) => (
                <article
                  key={`${entry.matchId}-${entry.ballSeq}-${entry.id}`}
                  className="rounded-lg bg-[#0B0F17]/65 border border-slate-400/12 p-3 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-slate-300">
                      {formatContextLabel(entry)}
                    </span>
                    <SourceTag source={entry.source} />
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">{entry.commentary}</p>
                  <EntryMetaRow entry={entry} dataMode={dataMode} />
                </article>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-400 py-2">
          Commentary will appear here automatically as each live delivery is bowled.
        </p>
      )}
    </section>
  );
}
