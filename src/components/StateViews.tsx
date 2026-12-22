import { AlertCircle, Inbox, RefreshCw, WifiOff } from 'lucide-react';

export function LoadingScoreboardSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading match centre"
      className="space-y-6 animate-pulse"
    >
      <div className="h-[260px] sm:h-[290px] rounded-2xl bg-[#111827] border border-slate-400/12 p-6 sm:p-8 flex flex-col justify-between">
        <div className="flex items-center justify-between">
          <div className="h-4 w-48 rounded bg-slate-800" />
          <div className="h-4 w-24 rounded bg-slate-800" />
        </div>
        <div className="space-y-3">
          <div className="h-14 w-56 rounded bg-slate-800" />
          <div className="h-4 w-72 rounded bg-slate-800" />
        </div>
        <div className="flex gap-2">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-9 w-9 rounded-lg bg-slate-800" />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 h-64 rounded-2xl bg-[#111827] border border-slate-400/12 p-6" />
        <div className="lg:col-span-4 h-64 rounded-2xl bg-[#111827] border border-slate-400/12 p-6" />
      </div>
    </div>
  );
}

export function ReconnectingNotice({
  detail,
  onRetry,
}: {
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-400/25 text-amber-200 text-sm"
    >
      <div className="flex items-center gap-2.5">
        <WifiOff className="w-4 h-4 shrink-0 text-amber-400" aria-hidden="true" />
        <span>
          Reconnecting to live ball stream
          {detail ? ` · ${detail}` : ' · Missed deliveries will replay in sequence order.'}
        </span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium text-amber-100 border border-amber-400/30 hover:bg-amber-500/20 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry now</span>
        </button>
      )}
    </div>
  );
}

export function ErrorStatePanel({
  title = 'Unable to load match data',
  description = 'Check your connection and retry to resume synchronized ball-by-ball updates.',
  onRetry,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-2xl bg-[#111827] border border-red-500/25 p-8 sm:p-12 text-center max-w-2xl mx-auto"
    >
      <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-3" aria-hidden="true" />
      <h2 className="font-display text-2xl font-semibold text-white mb-2">{title}</h2>
      <p className="text-sm text-slate-400 mb-6">{description}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          <span>Try again</span>
        </button>
      )}
    </div>
  );
}

export function EmptyStatePanel({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="rounded-2xl bg-[#111827] border border-slate-400/15 p-8 sm:p-12 text-center">
      <Inbox className="w-8 h-8 text-slate-500 mx-auto mb-3" aria-hidden="true" />
      <h3 className="font-display text-2xl font-semibold text-white mb-2">{title}</h3>
      <p className="text-sm text-slate-400 max-w-md mx-auto mb-5">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="inline-flex items-center min-h-[42px] px-4 py-2 rounded-lg text-sm font-medium text-slate-100 border border-slate-400/25 hover:bg-slate-800 transition-colors cursor-pointer"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
