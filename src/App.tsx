import { useEffect, useState } from 'react';
import { AdminControls } from './components/AdminControls';
import { LiveCommentaryPanel } from './components/ai/LiveCommentaryPanel';
import { AskMatchPanel } from './components/AskMatchPanel';
import { ChatPanel } from './components/ChatPanel';
import { CommentaryFeed } from './components/CommentaryFeed';
import { AppHeader } from './components/layout/AppHeader';
import { Sidebar } from './components/layout/Sidebar';
import { LeaderboardView } from './components/LeaderboardView';
import { MatchStatsPanel } from './components/match/MatchStatsPanel';
import { MobileTabBar } from './components/MobileTabBar';
import { PredictionsView } from './components/PredictionsView';
import { ScoreboardHero } from './components/ScoreboardHero';
import { ScorecardView } from './components/ScorecardView';
import {
  EmptyStatePanel,
  ErrorStatePanel,
  LoadingScoreboardSkeleton,
  ReconnectingNotice,
} from './components/StateViews';
import { computeMatchState } from './domain/cricket';
import { useMatchCentre } from './hooks/useMatchCentre';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { AuthPage } from './pages/AuthPages';
import { HomePage } from './pages/HomePage';
import { LiveMatchesPage } from './pages/LiveMatchesPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  PITCH_NIGHT_IMAGE,
  PREVIEW_AI_COMMENTARY,
  PREVIEW_BALLS,
  PREVIEW_MATCHES,
  PREVIEW_NOTIFICATIONS,
  PREVIEW_WEEKLY_LEADERBOARD,
} from './services/previewData';
import type { NotificationItem, OverSummary, PageRoute } from './types/contract';

const VALID_ROUTES: PageRoute[] = [
  'home',
  'matches',
  'match',
  'predictions',
  'leaderboard',
  'community',
  'ask',
  'admin',
  'settings',
  'login',
  'signup',
];

const ROUTE_TITLES: Record<PageRoute, string> = {
  home: 'Home',
  matches: 'Live Matches',
  match: 'Match Centre',
  predictions: 'Predictions',
  leaderboard: 'Leaderboard',
  community: 'Fan Community',
  ask: 'Ask the Match',
  admin: 'Admin',
  settings: 'Settings',
  login: 'Sign In',
  signup: 'Create Account',
};

function readInitialRoute(): PageRoute {
  const hash = window.location.hash.replace(/^#\/?/, '').split('?')[0] as PageRoute;
  return VALID_ROUTES.includes(hash) ? hash : 'home';
}

function OverMomentumStrip({ overs }: { overs: OverSummary[] }) {
  if (overs.length === 0) return null;
  const recent = overs.slice(-8);
  const maxRuns = Math.max(12, ...recent.map((o) => o.runs));

  return (
    <section
      aria-label="Recent over runs"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-semibold text-white">Recent overs</h2>
        <span className="text-xs text-slate-400 font-mono">Runs per over</span>
      </div>

      <div className="grid grid-cols-8 gap-2 items-end h-28 pt-2">
        {recent.map((over) => {
          const heightPct = Math.max(10, Math.round((over.runs / maxRuns) * 100));
          const barColor =
            over.bucket === '11+'
              ? 'bg-[#22C55E]'
              : over.bucket === '6-10'
              ? 'bg-sky-400/85'
              : 'bg-slate-600';
          return (
            <div
              key={over.overNumber}
              className="flex flex-col items-center gap-1.5 h-full justify-end"
            >
              <span className="font-mono text-[11px] text-slate-200 tabular-nums">
                {over.runs}
              </span>
              <div className="w-full flex items-end justify-center flex-1 min-h-0">
                <div
                  className={`w-full max-w-[26px] rounded-t-md ${barColor} transition-all`}
                  style={{ height: `${heightPct}%` }}
                  aria-label={`Over ${over.overNumber}: ${over.runs} runs (${over.bucket})`}
                />
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {over.overNumber}
              </span>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400 pt-1 border-t border-slate-400/12">
        <span>0–5 tight</span>
        <span aria-hidden="true">·</span>
        <span className="text-sky-300">6–10 balanced</span>
        <span aria-hidden="true">·</span>
        <span className="text-emerald-300">11+ high scoring</span>
      </div>
    </section>
  );
}

type MatchCentreSubTab = 'commentary' | 'scorecard' | 'stats';

export default function App() {
  const [route, setRoute] = useState<PageRoute>(readInitialRoute);
  const [matchSubTab, setMatchSubTab] = useState<MatchCentreSubTab>('commentary');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [notifications, setNotifications] = useState<NotificationItem[]>(PREVIEW_NOTIFICATIONS);
  const [pitchImgFailed, setPitchImgFailed] = useState(false);

  const {
    dataMode,
    liveError,
    switchToPreviewMode,
    retryLiveMode,
    reconnectLiveStream,
    backendAvailable,
    streamStatus,
    streamDetail,
    previewViewState,
    setPreviewViewState,
    matches,
    selectedMatch,
    setSelectedMatchId,
    balls,
    matchState,
    lastUpdatedSeq,
    user,
    login,
    signup,
    logout,
    predictions,
    predictionsLoading,
    predictionsError,
    submitPrediction,
    leaderboard,
    chatMessages,
    chatLoading,
    chatLoadingOlder,
    chatHasMore,
    chatError,
    chatModeration,
    remainingChatQuota,
    sendChatMessage,
    reconcileChat,
    loadOlderChat,
    retryLoadChat,
    commentary,
    commentaryLoading,
    commentaryError,
    commentaryPendingBallSeq,
    commentaryPendingStatus,
    retryLoadCommentary,
    askHistory,
    askMatchQuestion,
    clearAskHistory,
    simulateDelivery,
  } = useMatchCentre();

  // Sync browser back/forward with hash route
  useEffect(() => {
    const onHashChange = () => setRoute(readInitialRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  function navigate(next: PageRoute) {
    setRoute(next);
    window.location.hash = `#/${next}`;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function handleOpenMatch(matchId: string) {
    setSelectedMatchId(matchId);
    setPreviewViewState('ready');
    setMatchSubTab('commentary');
    navigate('match');
  }

  function markAllRead() {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  }

  const isLiveMode = dataMode === 'live';
  const demoMatch = isLiveMode
    ? matches.find((m) => m.id === 'demo') ?? null
    : matches.find((m) => m.id === 'demo') ?? PREVIEW_MATCHES[0];
  const demoMatchState = isLiveMode
    ? selectedMatch?.id === 'demo' && matchState
      ? matchState
      : null
    : selectedMatch?.id === 'demo' && matchState
    ? matchState
    : computeMatchState(demoMatch ?? PREVIEW_MATCHES[0], PREVIEW_BALLS.demo);

  const homeHeroMatch = isLiveMode ? selectedMatch ?? demoMatch ?? matches[0] ?? null : demoMatch;
  const homeHeroState = isLiveMode
    ? homeHeroMatch && selectedMatch?.id === homeHeroMatch.id
      ? matchState
      : null
    : demoMatchState;

  const inningsOptions = ([1, 2] as const).filter(
    (inn) => Boolean(matchState?.innings[inn])
  ) as Array<1 | 2>;

  const isSimulatedReconnect = previewViewState === 'reconnecting';
  const effectiveStreamStatus = isSimulatedReconnect ? 'reconnecting' : streamStatus;

  function handleReconnectRetry() {
    if (isSimulatedReconnect) {
      setPreviewViewState('ready');
      return;
    }
    if (isLiveMode) {
      reconnectLiveStream();
      return;
    }
    setPreviewViewState('ready');
  }

  const isAuthPage = route === 'login' || route === 'signup';

  return (
    <div className="min-h-dvh flex bg-[#0B0F17] text-slate-100 overflow-x-clip">
      <Sidebar
        route={route}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onNavigate={navigate}
        onToggleCollapse={() => setSidebarCollapsed((p) => !p)}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <AppHeader
          pageTitle={ROUTE_TITLES[route]}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          notifications={notifications}
          onMarkAllRead={markAllRead}
          streamStatus={effectiveStreamStatus}
          dataMode={dataMode}
          user={user}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigate={navigate}
          onLogout={logout}
        />

        <main className="flex-1 w-full max-w-7xl mx-auto px-3.5 sm:px-6 py-5 sm:py-6 pb-24 lg:pb-10 space-y-6">
          {(effectiveStreamStatus === 'reconnecting' || isSimulatedReconnect) && (
            <ReconnectingNotice
              detail={
                isSimulatedReconnect
                  ? 'Simulated reconnect state · Replay buffer preserves sequence order'
                  : streamDetail
              }
              onRetry={handleReconnectRetry}
            />
          )}

          {isAuthPage ? (
            <AuthPage
              mode={route === 'signup' ? 'signup' : 'login'}
              backendAvailable={backendAvailable}
              onLogin={login}
              onSignup={signup}
              onNavigate={navigate}
            />
          ) : previewViewState === 'loading' ? (
            <LoadingScoreboardSkeleton />
          ) : previewViewState === 'error' ? (
            <ErrorStatePanel onRetry={() => setPreviewViewState('ready')} />
          ) : previewViewState === 'empty' ? (
            <EmptyStatePanel
              title="No live matches available right now"
              description="Scheduled fixtures will appear here automatically once play begins."
              actionLabel="Return to demo match"
              onAction={() => {
                setSelectedMatchId('demo');
                setPreviewViewState('ready');
                navigate('home');
              }}
            />
          ) : (
            <>
              {route === 'home' &&
                (homeHeroMatch && homeHeroState ? (
                  <HomePage
                    matches={matches}
                    heroMatch={homeHeroMatch}
                    heroState={homeHeroState}
                    streamStatus={effectiveStreamStatus}
                    lastUpdatedSeq={lastUpdatedSeq}
                    aiCommentary={isLiveMode ? [] : PREVIEW_AI_COMMENTARY}
                    dataMode={dataMode}
                    liveCommentary={isLiveMode ? commentary : []}
                    commentaryLoading={commentaryLoading}
                    commentaryError={commentaryError}
                    commentaryPendingBallSeq={commentaryPendingBallSeq}
                    commentaryPendingStatus={commentaryPendingStatus}
                    onRetryCommentary={retryLoadCommentary}
                    searchQuery={searchQuery}
                    onOpenMatch={handleOpenMatch}
                    onNavigate={navigate}
                  />
                ) : isLiveMode && streamStatus === 'error' ? (
                  <ErrorStatePanel
                    title="Unable to load live match data"
                    description={
                      liveError ??
                      'Check your connection and retry to synchronize the live match stream.'
                    }
                    onRetry={reconnectLiveStream}
                  />
                ) : isLiveMode && (streamStatus === 'connecting' || streamStatus === 'replaying') ? (
                  <LoadingScoreboardSkeleton />
                ) : (
                  <EmptyStatePanel
                    title="No live match data available right now"
                    description="Live fixtures will appear here once the backend returns active match data."
                    actionLabel="View matches"
                    onAction={() => navigate('matches')}
                  />
                ))}

              {route === 'matches' && (
                <LiveMatchesPage
                  matches={matches}
                  demoMatchState={demoMatchState}
                  searchQuery={searchQuery}
                  onSelectMatch={handleOpenMatch}
                />
              )}

              {route === 'match' && selectedMatch && matchState && (
                <div className="space-y-6">
                  <ScoreboardHero
                    match={selectedMatch}
                    state={matchState}
                    streamStatus={effectiveStreamStatus}
                    lastUpdatedSeq={lastUpdatedSeq}
                  />

                  {/* Match Centre sub-navigation */}
                  <div
                    role="tablist"
                    aria-label="Match centre views"
                    className="inline-flex items-center p-1 rounded-xl bg-[#111827] border border-slate-400/15 overflow-x-auto no-scrollbar max-w-full"
                  >
                    {(
                      [
                        { id: 'commentary', label: 'Commentary' },
                        { id: 'scorecard', label: 'Scorecard' },
                        { id: 'stats', label: 'Statistics' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={matchSubTab === tab.id}
                        onClick={() => setMatchSubTab(tab.id)}
                        className={`min-h-[38px] px-4 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          matchSubTab === tab.id
                            ? 'bg-[#22C55E] text-[#06210F] font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {matchSubTab === 'scorecard' ? (
                    <ScorecardView state={matchState} />
                  ) : matchSubTab === 'stats' ? (
                    <div className="space-y-6">
                      <MatchStatsPanel match={selectedMatch} state={matchState} />
                      <OverMomentumStrip overs={matchState.currentScorecard?.overSummaries ?? []} />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                      <div className="xl:col-span-8">
                        <CommentaryFeed
                          balls={balls}
                          currentScorecard={matchState.currentScorecard}
                          inningsOptions={inningsOptions}
                        />
                      </div>

                      <aside className="xl:col-span-4 space-y-6">
                        <LiveCommentaryPanel
                          items={commentary}
                          loading={commentaryLoading}
                          pendingBallSeq={commentaryPendingBallSeq}
                          pendingStatus={commentaryPendingStatus}
                          error={commentaryError}
                          dataMode={dataMode}
                          onRetry={retryLoadCommentary}
                        />
                        <OverMomentumStrip
                          overs={matchState.currentScorecard?.overSummaries ?? []}
                        />
                        <ChatPanel
                          matchId={selectedMatch.id}
                          messages={chatMessages}
                          user={user}
                          remainingQuota={remainingChatQuota}
                          dataMode={dataMode}
                          streamStatus={streamStatus}
                          loading={chatLoading}
                          loadingOlder={chatLoadingOlder}
                          hasMore={chatHasMore}
                          error={chatError}
                          moderationInfo={chatModeration}
                          onOpenAuth={() => navigate('login')}
                          onSendMessage={sendChatMessage}
                          onReconcileChat={reconcileChat}
                          onLoadOlder={loadOlderChat}
                          onRetry={retryLoadChat}
                          compact
                        />
                        <AdminControls
                          user={user}
                          backendAvailable={backendAvailable}
                          onOpenAuth={() => navigate('login')}
                          onSimulate={simulateDelivery}
                        />
                      </aside>
                    </div>
                  )}
                </div>
              )}

              {route === 'predictions' && selectedMatch && matchState && (
                <PredictionsView
                  match={selectedMatch}
                  state={matchState}
                  balls={balls}
                  predictions={predictions}
                  leaderboard={leaderboard}
                  user={user}
                  dataMode={dataMode}
                  streamStatus={streamStatus}
                  loading={predictionsLoading}
                  error={predictionsError}
                  onOpenAuth={() => navigate('login')}
                  onSubmitPrediction={submitPrediction}
                />
              )}

              {route === 'leaderboard' && (
                <div className="space-y-5">
                  <div>
                    <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
                      Fan leaderboard
                    </h1>
                    <p className="text-sm text-slate-400 mt-0.5">
                      {dataMode === 'live'
                        ? 'Real-time match prediction rankings from PostgreSQL'
                        : 'Match and weekly prediction rankings · Preview mode'}
                    </p>
                  </div>
                  <LeaderboardView
                    entries={leaderboard}
                    weeklyEntries={dataMode === 'preview' ? PREVIEW_WEEKLY_LEADERBOARD : undefined}
                    currentUserId={user?.id}
                    showTabs={dataMode === 'preview'}
                    mode={dataMode}
                  />
                </div>
              )}

              {route === 'community' && selectedMatch && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
                        Fan community
                      </h1>
                      <p className="text-sm text-slate-400 mt-0.5">
                        {dataMode === 'live'
                          ? `Real-time match chat room for ${selectedMatch.title}`
                          : `Local preview chat room for ${selectedMatch.title} · not persisted`}
                      </p>
                    </div>
                    {matches.length > 1 && (
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="community-match-selector"
                          className="text-xs font-medium text-slate-400 shrink-0"
                        >
                          Match room
                        </label>
                        <select
                          id="community-match-selector"
                          value={selectedMatch.id}
                          onChange={(e) => setSelectedMatchId(e.target.value)}
                          className="min-h-[40px] px-3 rounded-lg bg-[#111827] border border-slate-400/20 text-xs sm:text-sm text-white focus:border-[#22C55E] focus:outline-none cursor-pointer"
                        >
                          {matches.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.title} ({m.status})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                    <div className="xl:col-span-8">
                      <ChatPanel
                        matchId={selectedMatch.id}
                        messages={chatMessages}
                        user={user}
                        remainingQuota={remainingChatQuota}
                        dataMode={dataMode}
                        streamStatus={streamStatus}
                        loading={chatLoading}
                        loadingOlder={chatLoadingOlder}
                        hasMore={chatHasMore}
                        error={chatError}
                        moderationInfo={chatModeration}
                        onOpenAuth={() => navigate('login')}
                        onSendMessage={sendChatMessage}
                        onReconcileChat={reconcileChat}
                        onLoadOlder={loadOlderChat}
                        onRetry={retryLoadChat}
                      />
                    </div>
                    <aside className="xl:col-span-4 space-y-5">
                      <div className="relative overflow-hidden rounded-2xl border border-slate-400/15 bg-[#111827] min-h-[200px] flex items-end">
                        {!pitchImgFailed && (
                          <img
                            src={PITCH_NIGHT_IMAGE}
                            alt="Cricket pitch and wooden stumps under stadium floodlights"
                            referrerPolicy="no-referrer"
                            onError={() => setPitchImgFailed(true)}
                            className="absolute inset-0 w-full h-full object-cover object-center opacity-55"
                          />
                        )}
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17]/65 to-transparent"
                        />
                        <div className="relative p-5 space-y-1.5">
                          <h3 className="font-display text-xl font-semibold text-white">
                            {selectedMatch.title}
                          </h3>
                          <p className="text-xs text-slate-300 leading-relaxed">
                            {selectedMatch.venue} · {selectedMatch.series}
                          </p>
                          <p className="text-xs text-slate-400 pt-1">
                            Messages are rate-limited to 5 per 10 seconds per account and checked
                            by{' '}
                            {dataMode === 'live'
                              ? chatModeration?.aiEnabled
                                ? 'Gemini AI moderation'
                                : 'the server rule filter'
                              : 'local preview mode'}{' '}
                            before posting.
                          </p>
                        </div>
                      </div>
                    </aside>
                  </div>
                </div>
              )}

              {route === 'ask' && selectedMatch && (
                <AskMatchPanel
                  matchId={selectedMatch.id}
                  matchTitle={selectedMatch.title}
                  teams={selectedMatch.teams}
                  dataMode={dataMode}
                  backendAvailable={backendAvailable}
                  history={askHistory}
                  onAskQuestion={askMatchQuestion}
                  onClearHistory={() => clearAskHistory(selectedMatch.id, dataMode)}
                />
              )}

              {route === 'admin' && (
                <AdminDashboardPage
                  matches={matches}
                  demoMatchState={demoMatchState}
                  user={user}
                  backendAvailable={backendAvailable}
                  onNavigate={navigate}
                  onSimulate={simulateDelivery}
                />
              )}

              {route === 'settings' && (
                <SettingsPage
                  dataMode={dataMode}
                  liveError={liveError}
                  backendAvailable={backendAvailable}
                  user={user}
                  previewViewState={previewViewState}
                  onRetryLiveMode={retryLiveMode}
                  onSwitchToPreviewMode={switchToPreviewMode}
                  onChangePreviewViewState={setPreviewViewState}
                  onLogout={logout}
                />
              )}
            </>
          )}
        </main>

        <footer className="hidden lg:block border-t border-slate-400/12 py-5 mt-auto">
          <div className="max-w-7xl mx-auto px-6 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
            <span>Krikbuzz Live · Real-Time Cricket Match Centre</span>
            <span>
              {dataMode === 'live'
                ? 'Live Mode · Express + PostgreSQL REST API'
                : 'Preview Mode · Local sample data (switch to Live API in Settings when PostgreSQL is running)'}
            </span>
          </div>
        </footer>
      </div>

      <MobileTabBar route={route} onNavigate={navigate} />
    </div>
  );
}
