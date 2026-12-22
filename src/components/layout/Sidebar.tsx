import {
  ChevronLeft,
  ChevronRight,
  Home,
  MessageSquare,
  Radio,
  Settings,
  Shield,
  Sparkles,
  Target,
  Trophy,
  Tv,
  X,
} from 'lucide-react';
import type { PageRoute } from '../../types/contract';

interface SidebarProps {
  route: PageRoute;
  collapsed: boolean;
  mobileOpen: boolean;
  onNavigate: (route: PageRoute) => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
}

const PRIMARY_NAV: Array<{ id: PageRoute; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'matches', label: 'Live Matches', icon: Tv },
  { id: 'match', label: 'Match Centre', icon: Radio },
  { id: 'predictions', label: 'Predictions', icon: Target },
  { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
  { id: 'community', label: 'Fan Community', icon: MessageSquare },
  { id: 'ask', label: 'Ask the Match', icon: Sparkles },
];

const SECONDARY_NAV: Array<{ id: PageRoute; label: string; icon: typeof Settings }> = [
  { id: 'admin', label: 'Admin', icon: Shield },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({
  route,
  collapsed,
  mobileOpen,
  onNavigate,
  onToggleCollapse,
  onCloseMobile,
}: SidebarProps) {
  function handleNav(next: PageRoute) {
    onNavigate(next);
    onCloseMobile();
  }

  const navContent = (isMobileDrawer: boolean) => (
    <div className="flex flex-col h-full bg-[#0E131D] border-r border-slate-400/15">
      {/* Brand header */}
      <div className="h-16 px-4 flex items-center justify-between border-b border-slate-400/12 shrink-0">
        <button
          type="button"
          onClick={() => handleNav('home')}
          className={`flex items-center gap-2.5 text-left min-w-0 cursor-pointer ${
            !isMobileDrawer && collapsed ? 'justify-center w-full' : ''
          }`}
        >
          <span
            aria-hidden="true"
            className="w-8 h-8 rounded-lg bg-[#22C55E] text-[#06210F] font-display text-lg font-bold flex items-center justify-center shrink-0"
          >
            K
          </span>
          {(isMobileDrawer || !collapsed) && (
            <span className="font-display text-2xl font-bold tracking-tight text-white whitespace-nowrap truncate">
              Krikbuzz Live
            </span>
          )}
        </button>

        {isMobileDrawer && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Primary links */}
      <nav aria-label="Sidebar navigation" className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
        {PRIMARY_NAV.map((item) => {
          const Icon = item.icon;
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              aria-current={active ? 'page' : undefined}
              title={!isMobileDrawer && collapsed ? item.label : undefined}
              className={`w-full min-h-[42px] flex items-center gap-3 px-3 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#22C55E]/14 text-[#22C55E]'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              } ${!isMobileDrawer && collapsed ? 'justify-center px-0' : ''}`}
            >
              <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
              {(isMobileDrawer || !collapsed) && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}

        <div className="my-4 border-t border-slate-400/12" />

        {SECONDARY_NAV.map((item) => {
          const Icon = item.icon;
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              aria-current={active ? 'page' : undefined}
              title={!isMobileDrawer && collapsed ? item.label : undefined}
              className={`w-full min-h-[42px] flex items-center gap-3 px-3 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#22C55E]/14 text-[#22C55E]'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              } ${!isMobileDrawer && collapsed ? 'justify-center px-0' : ''}`}
            >
              <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
              {(isMobileDrawer || !collapsed) && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Desktop collapse button */}
      {!isMobileDrawer && (
        <div className="p-3 border-t border-slate-400/12 shrink-0">
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={`w-full min-h-[40px] flex items-center gap-2 px-3 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800/60 transition-colors cursor-pointer ${
              collapsed ? 'justify-center px-0' : ''
            }`}
          >
            {collapsed ? (
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            ) : (
              <>
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                <span>Collapse sidebar</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop fixed collapsible sidebar */}
      <aside
        className={`hidden lg:block sticky top-0 h-dvh shrink-0 transition-[width] duration-200 ${
          collapsed ? 'w-[72px]' : 'w-[244px]'
        }`}
      >
        {navContent(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            aria-hidden="true"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/65 backdrop-blur-sm"
          />
          <aside className="relative z-10 w-[272px] max-w-[85vw] h-full shadow-2xl">
            {navContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
