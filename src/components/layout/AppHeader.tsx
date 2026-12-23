import { useState } from 'react';
import { Bell, LogOut, Menu, Search, User } from 'lucide-react';
import type { DataMode } from '../../hooks/useMatchCentre';
import type {
  NotificationItem,
  PageRoute,
  StreamStatus,
  UserProfile,
} from '../../types/contract';

interface AppHeaderProps {
  pageTitle: string;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  notifications: NotificationItem[];
  onMarkAllRead: () => void;
  streamStatus: StreamStatus;
  dataMode?: DataMode;
  user: UserProfile | null;
  onOpenMobileMenu: () => void;
  onNavigate: (route: PageRoute) => void;
  onLogout: () => void;
}

export function AppHeader({
  pageTitle,
  searchQuery,
  onSearchChange,
  notifications,
  onMarkAllRead,
  streamStatus,
  dataMode,
  user,
  onOpenMobileMenu,
  onNavigate,
  onLogout,
}: AppHeaderProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const unreadCount = notifications.filter((n) => !n.read).length;
  const isPreviewMode = dataMode ? dataMode === 'preview' : streamStatus === 'preview';

  return (
    <header className="sticky top-0 z-30 h-[56px] lg:h-16 bg-[#0B0F17]/92 backdrop-blur-md border-b border-slate-400/15">
      <div className="h-full px-3 sm:px-6 flex items-center justify-between gap-3">
        {/* Left: Mobile drawer button + Page Title */}
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-slate-800/70 transition-colors cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" aria-hidden="true" />
          </button>
          <span className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight truncate">
            {pageTitle}
          </span>
        </div>

        {/* Middle: Search input (desktop/tablet) */}
        <div className="hidden md:flex flex-1 max-w-sm mx-4">
          <label htmlFor="header-search" className="sr-only">
            Search matches or teams
          </label>
          <div className="relative w-full">
            <Search
              className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="header-search"
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search matches, teams, venues..."
              className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#111827] border border-slate-400/15 text-xs sm:text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
            />
          </div>
        </div>

        {/* Right: Stream status text, notifications, profile/auth */}
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <span className="hidden xl:inline text-xs font-mono text-slate-400 whitespace-nowrap">
            {streamStatus === 'live' ? (
              <span className="text-[#22C55E]">Live feed</span>
            ) : streamStatus === 'reconnecting' ? (
              <span className="text-amber-300">Reconnecting</span>
            ) : streamStatus === 'connecting' ? (
              <span className="text-sky-300">Connecting</span>
            ) : streamStatus === 'replaying' ? (
              <span className="text-sky-300">Syncing</span>
            ) : streamStatus === 'error' ? (
              <span className="text-red-300">Stream error</span>
            ) : (
              'Demo mode'
            )}
          </span>

          {/* Notifications */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setNotifOpen((prev) => !prev);
                setProfileOpen(false);
              }}
              aria-label={`Notifications (${unreadCount} unread)`}
              aria-expanded={notifOpen}
              className="relative min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <Bell className="w-[18px] h-[18px]" aria-hidden="true" />
              {unreadCount > 0 && (
                <span className="absolute top-1.5 right-1.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#22C55E] text-[#06210F] font-mono text-[10px] font-bold flex items-center justify-center leading-none">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-[300px] max-w-[90vw] rounded-xl bg-[#111827] border border-slate-400/20 shadow-2xl overflow-hidden z-50">
                <div className="px-4 py-3 border-b border-slate-400/12 flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-white">Notifications</span>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={onMarkAllRead}
                      className="text-xs text-[#22C55E] hover:underline cursor-pointer"
                    >
                      Mark all read
                    </button>
                  )}
                </div>
                <ul className="divide-y divide-slate-400/10 max-h-72 overflow-y-auto">
                  {notifications.map((n) => (
                    <li
                      key={n.id}
                      className={`px-4 py-3 space-y-0.5 ${n.read ? 'opacity-70' : 'bg-[#22C55E]/5'}`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-semibold text-white">{n.title}</span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">{n.time}</span>
                      </div>
                      <p className="text-xs text-slate-400 leading-snug">{n.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Profile or Login */}
          {user ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((prev) => !prev);
                  setNotifOpen(false);
                }}
                aria-expanded={profileOpen}
                className="flex items-center gap-2 min-h-[40px] pl-1.5 pr-2.5 rounded-lg border border-slate-400/15 hover:bg-slate-800/70 transition-colors cursor-pointer"
              >
                <span className="w-7 h-7 rounded-full bg-[#22C55E]/20 text-[#22C55E] font-mono text-xs font-semibold flex items-center justify-center shrink-0">
                  {user.name.slice(0, 2).toUpperCase()}
                </span>
                <span className="hidden sm:inline text-xs font-medium text-white max-w-[110px] truncate">
                  {user.name}
                </span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-52 rounded-xl bg-[#111827] border border-slate-400/20 shadow-2xl p-2 z-50 space-y-1">
                  <div className="px-3 py-2 border-b border-slate-400/12">
                    <div className="text-xs font-semibold text-white truncate">{user.name}</div>
                    <div className="text-[11px] text-slate-400 truncate">{user.email}</div>
                    <div className="text-[11px] text-[#22C55E] mt-0.5 capitalize">
                      {user.role}
                      {isPreviewMode ? ' (demo)' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onNavigate('settings');
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
                  >
                    Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onLogout();
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-red-300 hover:bg-red-500/10 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('login')}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <User className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Sign in</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
