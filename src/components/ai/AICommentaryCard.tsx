import { useState } from 'react';
import { AlertCircle, RefreshCw, Sparkles } from 'lucide-react';
import type { AICommentaryItem } from '../../types/contract';

interface AICommentaryCardProps {
  items: AICommentaryItem[];
}

type CardState = 'ready' | 'loading' | 'empty' | 'error';

export function AICommentaryCard({ items }: AICommentaryCardProps) {
  const [viewState, setViewState] = useState<CardState>('ready');
  const latest = items[0] ?? null;

  return (
    <section
      aria-label="AI commentary preview"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#22C55E]" aria-hidden="true" />
          <h2 className="font-display text-xl font-semibold text-white">AI commentary</h2>
          <span className="text-[11px] font-mono text-slate-400">· Demo</span>
        </div>

        <select
          aria-label="Preview AI commentary state"
          value={viewState}
          onChange={(e) => setViewState(e.target.value as CardState)}
          className="h-7 px-2 rounded-md bg-[#0B0F17] border border-slate-400/20 text-[11px] text-slate-300 focus:border-[#22C55E] focus:outline-none cursor-pointer"
        >
          <option value="ready">Demo note</option>
          <option value="loading">Loading</option>
          <option value="empty">Empty</option>
          <option value="error">Error</option>
        </select>
      </div>

      {viewState === 'loading' && (
        <div role="status" aria-label="Generating commentary" className="space-y-2 animate-pulse">
          <div className="h-3 w-40 rounded bg-slate-800" />
          <div className="h-4 w-full rounded bg-slate-800" />
          <div className="h-4 w-4/5 rounded bg-slate-800" />
        </div>
      )}

      {viewState === 'empty' && (
        <p className="text-sm text-slate-400 py-2">
          No AI commentary note available for this over yet. Live commentary continues unaffected.
        </p>
      )}

      {viewState === 'error' && (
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
            onClick={() => setViewState('ready')}
            className="inline-flex items-center gap-1 text-slate-200 hover:text-white shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {viewState === 'ready' && latest && (
        <div className="space-y-2">
          <div className="text-xs font-mono text-emerald-300">{latest.contextLabel}</div>
          <p className="text-sm text-slate-200 leading-relaxed max-w-prose">
            “{latest.text}”
          </p>
          <p className="text-[11px] text-slate-500 pt-1">
            Static demo commentary — live Gemini generation connects asynchronously in Phase 4.
          </p>
        </div>
      )}
    </section>
  );
}
