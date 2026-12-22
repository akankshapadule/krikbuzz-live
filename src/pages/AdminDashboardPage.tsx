import { Lock } from 'lucide-react';
import { AdminControls } from '../components/AdminControls';
import { PREVIEW_ADMIN_USERS } from '../services/previewData';
import type {
  MatchComputedState,
  MatchSummary,
  PageRoute,
  SimulateBallRequest,
  UserProfile,
} from '../types/contract';

interface AdminDashboardPageProps {
  matches: MatchSummary[];
  demoMatchState: MatchComputedState | null;
  user: UserProfile | null;
  backendAvailable: boolean;
  onNavigate: (route: PageRoute) => void;
  onSimulate: (req: SimulateBallRequest) => Promise<{ ok: boolean; message: string }>;
}

const READINESS_ITEMS = [
  { label: 'Frontend architecture & responsive UI', status: 'Phase 1 ready' },
  { label: 'Express API & PostgreSQL schema', status: 'Phase 2 pending' },
  { label: 'Always-running simulator & WebSocket replay', status: 'Phase 3 pending' },
  { label: 'Gemini commentary, Q&A & moderation', status: 'Phase 4 pending' },
  { label: 'Redis Pub/Sub scaling, tests & Docker', status: 'Phase 5 pending' },
];

export function AdminDashboardPage({
  matches,
  demoMatchState,
  user,
  backendAvailable,
  onNavigate,
  onSimulate,
}: AdminDashboardPageProps) {
  const isAdmin = user?.role === 'admin';
  const liveCount = matches.filter((m) => m.status === 'live').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
            Admin foundation
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Demo-only operator console · Server-side role enforcement connects in Phase 2
          </p>
        </div>
        {!isAdmin && (
          <button
            type="button"
            onClick={() => onNavigate('login')}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-lg text-xs font-medium text-slate-200 border border-slate-400/25 hover:bg-slate-800 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign in as admin (demo)</span>
          </button>
        )}
      </div>

      {/* Overview metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5">
          <div className="text-xs text-slate-400">Matches listed</div>
          <div className="font-display text-4xl font-bold text-white tabular-nums mt-1">
            {matches.length}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5">
          <div className="text-xs text-slate-400">Live fixtures</div>
          <div className="font-display text-4xl font-bold text-[#22C55E] tabular-nums mt-1">
            {liveCount}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5">
          <div className="text-xs text-slate-400">Demo seq pointer</div>
          <div className="font-display text-4xl font-bold text-white tabular-nums mt-1">
            #{demoMatchState?.lastSeq ?? 0}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5">
          <div className="text-xs text-slate-400">Simulator state</div>
          <div className="font-display text-2xl font-bold text-amber-300 mt-2">
            {backendAvailable ? 'Connected' : 'Demo only'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 space-y-6">
          <AdminControls
            user={user}
            backendAvailable={backendAvailable}
            onOpenAuth={() => onNavigate('login')}
            onSimulate={onSimulate}
          />

          <section className="rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-400/15">
              <h2 className="font-display text-xl font-semibold text-white">Phase readiness</h2>
            </div>
            <ul className="divide-y divide-slate-400/10 text-xs">
              {READINESS_ITEMS.map((item) => (
                <li key={item.label} className="px-5 py-3 flex items-center justify-between gap-3">
                  <span className="text-slate-200">{item.label}</span>
                  <span
                    className={`font-mono shrink-0 ${
                      item.status.includes('ready') ? 'text-[#22C55E]' : 'text-slate-400'
                    }`}
                  >
                    {item.status}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section className="lg:col-span-7 rounded-2xl bg-[#111827] border border-slate-400/15 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-400/15 flex items-baseline justify-between gap-2">
            <h2 className="font-display text-xl font-semibold text-white">User overview</h2>
            <span className="text-xs text-slate-400">Sample directory (demo)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-400/12 text-xs text-slate-400 font-medium">
                  <th className="py-3 px-5">User</th>
                  <th className="py-3 px-3">Role</th>
                  <th className="py-3 px-3 text-right">Picks</th>
                  <th className="py-3 px-5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-400/10 text-sm">
                {PREVIEW_ADMIN_USERS.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-800/25">
                    <td className="py-3 px-5">
                      <div className="font-medium text-white">{u.name}</div>
                      <div className="text-xs text-slate-400">{u.email}</div>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-300 capitalize">
                      {u.role}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-300 tabular-nums">
                      {u.predictions}
                    </td>
                    <td className="py-3 px-5 text-right font-mono text-xs">
                      <span
                        className={
                          u.status === 'active' ? 'text-[#22C55E]' : 'text-amber-300'
                        }
                      >
                        {u.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
