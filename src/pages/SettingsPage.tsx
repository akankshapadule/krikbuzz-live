import { useState } from 'react';
import type { DataMode } from '../hooks/useMatchCentre';
import type { PreviewViewState, UserProfile } from '../types/contract';

interface SettingsPageProps {
  dataMode: DataMode;
  liveError: string | null;
  backendAvailable: boolean;
  user: UserProfile | null;
  previewViewState: PreviewViewState;
  onRetryLiveMode: () => Promise<boolean>;
  onSwitchToPreviewMode: () => void;
  onChangePreviewViewState: (state: PreviewViewState) => void;
  onLogout: () => void;
}

const API_CONTRACT_ROUTES = [
  'GET /api/health',
  'POST /api/auth/signup',
  'POST /api/auth/login',
  'GET /api/matches',
  'GET /api/matches/:id/balls?since=<seq>',
  'POST /api/matches/:id/predictions',
  'GET /api/matches/:id/leaderboard',
  'GET /api/matches/:id/chat',
  'POST /api/matches/:id/chat',
  'POST /api/matches/:id/ask',
  'POST /api/matches/:id/simulate',
  'WS /ws?matchId=<id>&since=<seq>',
];

export function SettingsPage({
  dataMode,
  liveError,
  backendAvailable,
  user,
  previewViewState,
  onRetryLiveMode,
  onSwitchToPreviewMode,
  onChangePreviewViewState,
  onLogout,
}: SettingsPageProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [soundAlerts, setSoundAlerts] = useState(false);
  const [connecting, setConnecting] = useState(false);

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
          Settings
        </h1>
        <p className="text-sm text-slate-400 mt-0.5">
          Match centre preferences and backend integration contract status
        </p>
      </div>

      <section className="rounded-2xl bg-[#111827] border border-slate-400/15 divide-y divide-slate-400/12">
        <div className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Data source mode</div>
              <div className="text-xs text-slate-400">
                {dataMode === 'live'
                  ? 'Live Mode active — reading & writing through Express + PostgreSQL.'
                  : 'Preview Mode active — local sample data only (not saved to a server).'}
              </div>
            </div>
            <div className="inline-flex items-center p-1 rounded-lg bg-[#0B0F17] border border-slate-400/15">
              <button
                type="button"
                disabled={connecting}
                onClick={() => {
                  setConnecting(true);
                  void onRetryLiveMode().finally(() => setConnecting(false));
                }}
                className={`min-h-[34px] px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  dataMode === 'live'
                    ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {connecting ? 'Connecting...' : 'Live API'}
              </button>
              <button
                type="button"
                onClick={onSwitchToPreviewMode}
                className={`min-h-[34px] px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  dataMode === 'preview'
                    ? 'bg-slate-700 text-white font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Preview
              </button>
            </div>
          </div>
          {liveError && (
            <p role="alert" className="text-xs text-amber-300 bg-amber-500/10 border border-amber-400/25 rounded-lg px-3 py-2">
              Live API unreachable: {liveError}
            </p>
          )}
        </div>

        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-white">Auto-focus newest delivery</div>
            <div className="text-xs text-slate-400">
              Subtle highlight on latest ball arriving in the commentary feed
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoScroll}
            onClick={() => setAutoScroll((p) => !p)}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
              autoScroll ? 'bg-[#22C55E]' : 'bg-slate-700'
            }`}
          >
            <span
              className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                autoScroll ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-white">Wicket & boundary chime</div>
            <div className="text-xs text-slate-400">Optional audio alert preference (demo)</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={soundAlerts}
            onClick={() => setSoundAlerts((p) => !p)}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
              soundAlerts ? 'bg-[#22C55E]' : 'bg-slate-700'
            }`}
          >
            <span
              className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                soundAlerts ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {!backendAvailable && (
          <div className="p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">UI state preview</div>
              <div className="text-xs text-slate-400">
                Inspect loading, reconnecting, error, and empty views across the app
              </div>
            </div>
            <select
              aria-label="Select UI preview state"
              value={previewViewState}
              onChange={(e) => onChangePreviewViewState(e.target.value as PreviewViewState)}
              className="min-h-[40px] px-3 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-xs text-slate-200 focus:border-[#22C55E] focus:outline-none cursor-pointer"
            >
              <option value="ready">Demo feed (Ready)</option>
              <option value="loading">Loading skeleton</option>
              <option value="reconnecting">Reconnecting banner</option>
              <option value="error">Error panel</option>
              <option value="empty">Empty state</option>
            </select>
          </div>
        )}

        {user && (
          <div className="p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">{user.name}</div>
              <div className="text-xs text-slate-400">
                {user.email} · Role: {user.role}
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[40px] px-4 rounded-lg text-xs font-medium text-red-300 border border-red-400/30 hover:bg-red-500/10 cursor-pointer"
            >
              Sign out
            </button>
          </div>
        )}
      </section>

      <section className="rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-400/15 flex items-baseline justify-between gap-2">
          <h2 className="font-display text-xl font-semibold text-white">
            Prepared API & WebSocket contract
          </h2>
          <span className="font-mono text-xs text-slate-400">
            {backendAvailable ? 'Live backend' : 'Mock preview adapter'}
          </span>
        </div>
        <ul className="divide-y divide-slate-400/10 font-mono text-xs">
          {API_CONTRACT_ROUTES.map((endpoint) => (
            <li key={endpoint} className="px-5 py-2.5 flex items-center justify-between gap-3">
              <span className="text-slate-200 truncate">{endpoint}</span>
              <span className="text-slate-500 shrink-0">
                {backendAvailable ? 'connected' : 'ready for Phase 2+'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
