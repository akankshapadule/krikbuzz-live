import { useMemo, useState } from 'react';
import { AlertCircle, Clock, Radio, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { mergeCommentaryBySeq, type PendingCommentaryStatus } from '../../domain/commentary';
import type { AICommentaryItem, LiveCommentaryRecord } from '../../types/contract';

interface AICommentaryCardProps {
  /** Static Preview Mode sample notes — ignored in Live Mode. */
  items: AICommentaryItem[];
  dataMode?: 'live' | 'preview';
  matchId?: string;
  matchTitle?: string;
  liveItems?: LiveCommentaryRecord[];
  loading?: boolean;
  error?: string | null;
  pendingBallSeq?: number | null;
  pendingStatus?: PendingCommentaryStatus;
  onRetry?: () => void;
}

type PreviewCardState = 'ready' | 'loading' | 'empty' | 'error';

function formatTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function AICommentaryCard({
  items,
  dataMode = 'preview',
  matchId,
  matchTitle,
  liveItems = [],
  loading = false,
  error = null,
  pendingBallSeq = null,
  pendingStatus = 'idle',
  onRetry,
}: AICommentaryCardProps) {
  const [previewState, setPreviewState] = useState<PreviewCardState>('ready');
  const isLiveMode = dataMode === 'live';

  const latestLive = useMemo(() => {
    if (!isLiveMode || !matchId) return null;
    const ordered = mergeCommentaryBySeq([], liveItems, { matchId });
    return ordered[0] ?? null;
  }, [isLiveMode, liveItems, matchId]);

  if (isLiveMode) {
    return (
      <section
        aria-label="Live AI commentary spotlight"
        className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[#22C55E] shrink-0" aria-hidden="true" />
            <h2 className="font-display text-xl font-semibold text-white truncate">
              AI commentary
            </h2>
          </div>

          <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-400 shrink-0">
            <Radio className="w-3 h-3 text-[#22C55E]" aria-hidden="true" />
            Live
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
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-lg bg-red-500/10 border border-red-400/20 px-3 py-2.5 text-xs text-red-200"
          >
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

        {loading && !latestLive ? (
          <div role="status" aria-label="Loading live commentary" className="space-y-2 animate-pulse">
            <div className="h-3 w-40 rounded bg-slate-800" />
            <div className="h-4 w-full rounded bg-slate-800" />
            <div className="h-4 w-4/5 rounded bg-slate-800" />
          </div>
        ) : latestLive ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-mono text-emerald-300">
                {latestLive.contextLabel ||
                  (latestLive.ballSeq > 0 ? `Over ${latestLive.overNumber + 1}` : matchTitle ?? 'Live match')}
              </span>
              {latestLive.source === 'ai' ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-400/25 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                  Gemini AI commentary
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 rounded-md bg-amber-500/12 border border-amber-400/25 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                  title="Deterministic fallback generated directly from verified match and ball data"
                >
                  <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                  Verified fallback commentary
                </span>
              )}
            </div>
            <p className="text-sm text-slate-100 leading-relaxed max-w-prose">
              {latestLive.commentary}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500 font-mono pt-1 border-t border-slate-400/12">
              <span>
                {matchTitle ? `${matchTitle} · ` : ''}
                {latestLive.ballSeq > 0
                  ? `Ball #${latestLive.ballSeq} · Innings ${latestLive.innings}`
                  : 'Match update'}
              </span>
              {formatTimeLabel(latestLive.createdAt) && (
                <span>{formatTimeLabel(latestLive.createdAt)}</span>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-400 py-2">
            {matchTitle
              ? `No live commentary available for ${matchTitle} yet. Updates appear automatically as deliveries are committed.`
              : 'No live commentary available yet. Updates appear automatically as deliveries are committed.'}
          </p>
        )}
      </section>
    );
  }

  const latestPreview = items[0] ?? null;

  return (
    <section
      aria-label="AI commentary preview"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#22C55E]" aria-hidden="true" />
          <h2 className="font-display text-xl font-semibold text-white">AI commentary</h2>
          <span className="text-[11px] font-mono text-slate-400">· Preview Mode</span>
        </div>

        <select
          aria-label="Preview AI commentary state"
          value={previewState}
          onChange={(e) => setPreviewState(e.target.value as PreviewCardState)}
          className="h-7 px-2 rounded-md bg-[#0B0F17] border border-slate-400/20 text-[11px] text-slate-300 focus:border-[#22C55E] focus:outline-none cursor-pointer"
        >
          <option value="ready">Demo note</option>
          <option value="loading">Loading</option>
          <option value="empty">Empty</option>
          <option value="error">Error</option>
        </select>
      </div>

      {previewState === 'loading' && (
        <div role="status" aria-label="Generating commentary" className="space-y-2 animate-pulse">
          <div className="h-3 w-40 rounded bg-slate-800" />
          <div className="h-4 w-full rounded bg-slate-800" />
          <div className="h-4 w-4/5 rounded bg-slate-800" />
        </div>
      )}

      {previewState === 'empty' && (
        <p className="text-sm text-slate-400 py-2">
          No preview commentary note selected. Live commentary is unaffected in Live Mode.
        </p>
      )}

      {previewState === 'error' && (
        <div className="flex items-start justify-between gap-3 py-1 text-xs text-red-300">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              AI commentary unavailable (preview error). Ball delivery and scoreboard updates are
              never blocked.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setPreviewState('ready')}
            className="inline-flex items-center gap-1 text-slate-200 hover:text-white shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {previewState === 'ready' && latestPreview && (
        <div className="space-y-2">
          <div className="text-xs font-mono text-emerald-300">{latestPreview.contextLabel}</div>
          <p className="text-sm text-slate-200 leading-relaxed max-w-prose">
            “{latestPreview.text}”
          </p>
          <p className="text-[11px] text-slate-500 pt-1">
            Preview Mode sample commentary — static fixture data only. Switch to Live Mode for
            match-grounded commentary.
          </p>
        </div>
      )}
    </section>
  );
}
