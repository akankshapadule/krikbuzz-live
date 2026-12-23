import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../../src/App.tsx';
import { AppHeader } from '../../src/components/layout/AppHeader.tsx';
import { computeMatchState } from '../../src/domain/cricket.ts';
import { PREVIEW_BALLS, PREVIEW_MATCHES } from '../../src/services/previewData.ts';
import type { BallEvent, MatchSummary, StreamStatus, UserProfile } from '../../src/types/contract.ts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const LIVE_DEMO_MATCH: MatchSummary = {
  id: 'demo',
  title: 'Live Demo Fixture',
  series: 'Round 2 Live',
  format: 'T20I',
  venue: 'Wankhede Stadium, Mumbai',
  status: 'live',
  totalOvers: 20,
  inningsCount: 2,
  toss: 'AUS won toss',
  startTime: '19:00 IST',
  teams: [
    { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
    { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
  ],
  targetScore: null,
  resultText: null,
  lastSeq: 1,
  currentInnings: 1,
  battingTeamCode: 'AUS',
  bowlingTeamCode: 'IND',
};

const LIVE_OTHER_MATCH: MatchSummary = {
  ...LIVE_DEMO_MATCH,
  id: 'match-eng-sa',
  title: 'England vs South Africa',
  venue: "Lord's, London",
  lastSeq: 0,
  battingTeamCode: 'ENG',
  bowlingTeamCode: 'SA',
  teams: [
    { code: 'ENG', name: 'England', shortName: 'England', color: '#60A5FA' },
    { code: 'SA', name: 'South Africa', shortName: 'South Africa', color: '#22C55E' },
  ],
};

const LIVE_DEMO_BALL: BallEvent = {
  type: 'ball',
  seq: 1,
  id: 'live-demo-ball-1',
  matchId: 'demo',
  innings: 1,
  over: 0,
  ballInOver: 1,
  isLegal: true,
  battingTeam: 'AUS',
  bowlingTeam: 'IND',
  striker: 'T. Head',
  nonStriker: 'M. Marsh',
  bowler: 'J. Bumrah',
  runsOffBat: 2,
  extraRuns: 0,
  totalRuns: 2,
  extraType: null,
  isBoundaryFour: false,
  isBoundarySix: false,
  isWicket: false,
  wicketType: null,
  dismissedBatter: null,
  fielder: null,
  commentary: 'Live-only two runs clipped to deep midwicket.',
  commentarySource: 'fallback',
  timestamp: '2026-12-23T18:00:00.000Z',
};

const SAMPLE_USER: UserProfile = {
  id: 'u-1',
  name: 'Riya Sharma',
  email: 'riya@example.com',
  role: 'fan',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushAsync(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function clickButtonByText(container: HTMLElement, text: string) {
  const buttons = Array.from(container.querySelectorAll('button'));
  const target = buttons.find((b) => b.textContent?.trim() === text);
  if (!target) {
    throw new Error(
      `Button "${text}" not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(', ')}`
    );
  }
  target.click();
}

function clickSidebarLink(container: HTMLElement, label: string) {
  const nav = container.querySelector('nav[aria-label="Sidebar navigation"]');
  if (!nav) throw new Error('Sidebar navigation not found');
  const buttons = Array.from(nav.querySelectorAll('button'));
  const target = buttons.find((b) => b.textContent?.trim() === label);
  if (!target) {
    throw new Error(`Sidebar link "${label}" not found`);
  }
  target.click();
}

describe('Phase 21 — Live Mode UX defect regression tests', () => {
  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let sockets: MockWebSocket[] = [];

  class MockWebSocket {
    static OPEN = 1;
    readyState = MockWebSocket.OPEN;
    url: string;
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send(_data: string) {}
    close() {
      this.closed = true;
    }
    simulateOpen() {
      this.onopen?.();
    }
    simulateDisconnect() {
      this.onclose?.();
    }
  }

  function installDom(initialHash = '#/home') {
    dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
      url: `http://localhost:3000/${initialHash}`,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('navigator', dom.window.navigator);
    vi.stubGlobal('location', dom.window.location);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('HTMLInputElement', dom.window.HTMLInputElement);
    vi.stubGlobal('HTMLButtonElement', dom.window.HTMLButtonElement);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('MouseEvent', dom.window.MouseEvent);
    vi.stubGlobal('DOMException', dom.window.DOMException);
    vi.stubGlobal('WebSocket', MockWebSocket);
    dom.window.scrollTo = vi.fn();
    container = dom.window.document.getElementById('root') as HTMLDivElement;
  }

  function installFetchMock(options: {
    healthy?: boolean;
    matches?: MatchSummary[];
    ballsByMatch?: Record<string, BallEvent[]>;
  } = {}) {
    const healthy = options.healthy ?? true;
    const matches = options.matches ?? [LIVE_DEMO_MATCH, LIVE_OTHER_MATCH];
    const ballsByMatch = options.ballsByMatch ?? {
      demo: [LIVE_DEMO_BALL],
      'match-eng-sa': [],
    };
    const requestedUrls: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.endsWith('/api/health')) {
        if (!healthy) {
          throw new TypeError('Failed to fetch');
        }
        return jsonResponse({ status: 'ok' });
      }
      if (url.endsWith('/api/matches')) {
        return jsonResponse({ matches });
      }
      const ballsMatch = url.match(/\/api\/matches\/([^/?]+)\/balls/);
      if (ballsMatch) {
        return jsonResponse({ balls: ballsByMatch[ballsMatch[1]] ?? [] });
      }
      if (/\/api\/matches\/([^/]+)\/leaderboard/.test(url)) {
        return jsonResponse({ leaderboard: [] });
      }
      if (/\/api\/matches\/([^/]+)\/chat/.test(url)) {
        return jsonResponse({
          messages: [],
          pagination: { limit: 50, hasMore: false, nextBefore: null, nextBeforeId: null },
          moderation: { mode: 'fallback_rules', aiEnabled: false },
        });
      }
      if (/\/api\/matches\/([^/]+)\/commentary/.test(url)) {
        return jsonResponse({ commentary: [], lastSeq: 0 });
      }
      const detailMatch = url.match(/\/api\/matches\/([^/?]+)$/);
      if (detailMatch) {
        const m = matches.find((item) => item.id === detailMatch[1]);
        if (!m) {
          return jsonResponse({ error: 'Match not found' }, 404);
        }
        return jsonResponse({
          match: m,
          scoreboard: {
            matchId: m.id,
            status: m.status,
            currentInnings: 1,
            battingTeam: m.battingTeamCode,
            bowlingTeam: m.bowlingTeamCode,
            totalRuns: 0,
            wickets: 0,
            legalBalls: 0,
            overs: '0.0',
            runRate: 0,
            extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
            striker: null,
            nonStriker: null,
            bowler: null,
            targetScore: null,
            runsNeeded: null,
            ballsRemaining: null,
            requiredRunRate: null,
            resultText: null,
            lastSeq: m.lastSeq,
          },
        });
      }
      return jsonResponse({ error: `Unexpected URL: ${url}` }, 404);
    });

    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, requestedUrls };
  }

  beforeEach(() => {
    sockets = [];
    installDom('#/home');
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('triggers genuine REST resync and WebSocket reconnect when clicking Retry now in Live Mode', async () => {
    const { requestedUrls } = installFetchMock();
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    expect(sockets.length).toBe(1);
    const initialSocket = sockets[0];
    await act(async () => {
      initialSocket.simulateOpen();
    });
    await flushAsync();

    const ballsCallsBefore = requestedUrls.filter((u) => u.includes('/api/matches/demo/balls')).length;
    const matchCallsBefore = requestedUrls.filter((u) => u.endsWith('/api/matches/demo')).length;

    // Simulate real WebSocket drop -> ReconnectingNotice appears
    await act(async () => {
      initialSocket.simulateDisconnect();
    });
    await flushAsync();

    expect(container.textContent).toContain('Reconnecting to live ball stream');
    expect(container.textContent).toContain('Retry now');

    // Click Retry now -> must re-sync REST endpoints and open a fresh WebSocket
    await act(async () => {
      clickButtonByText(container, 'Retry now');
    });
    await flushAsync();

    expect(initialSocket.closed).toBe(true);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    expect(requestedUrls.filter((u) => u.includes('/api/matches/demo/balls')).length).toBe(
      ballsCallsBefore + 1
    );
    expect(requestedUrls.filter((u) => u.endsWith('/api/matches/demo')).length).toBe(
      matchCallsBefore + 1
    );
  });

  it('clears simulated reconnect banner in Preview Mode without making Live REST/WS requests', async () => {
    const { requestedUrls } = installFetchMock({ healthy: false });
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    expect(sockets.length).toBe(0);
    await act(async () => {
      clickSidebarLink(container, 'Settings');
    });
    await flushAsync();

    const select = container.querySelector(
      'select[aria-label="Select UI preview state"]'
    ) as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    await act(async () => {
      if (select) {
        select.value = 'reconnecting';
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      }
    });
    await flushAsync();

    expect(container.textContent).toContain('Simulated reconnect state');
    const callsBeforeRetry = requestedUrls.length;

    await act(async () => {
      clickButtonByText(container, 'Retry now');
    });
    await flushAsync();

    expect(container.textContent).not.toContain('Simulated reconnect state');
    expect(requestedUrls.length).toBe(callsBeforeRetry);
    expect(sockets.length).toBe(0);
  });

  it('does not leak PREVIEW_BALLS.demo in Live Mode when switching away from demo match', async () => {
    const previewState = computeMatchState(PREVIEW_MATCHES[0], PREVIEW_BALLS.demo);
    const previewScore = `${previewState.currentScorecard?.totalRuns}/${previewState.currentScorecard?.wickets}`;

    installFetchMock({ matches: [LIVE_DEMO_MATCH, LIVE_OTHER_MATCH] });
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // Open Live Matches and switch selected match to match-eng-sa
    await act(async () => {
      clickSidebarLink(container, 'Live Matches');
    });
    await flushAsync();

    const engCardButton = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('England') && b.textContent?.includes('South Africa')
    );
    expect(engCardButton).toBeDefined();
    await act(async () => {
      engCardButton?.click();
    });
    await flushAsync();

    // Return to Live Matches: demo card must NOT display PREVIEW_BALLS.demo score
    await act(async () => {
      clickSidebarLink(container, 'Live Matches');
    });
    await flushAsync();

    const demoCardText =
      Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.includes('India') && b.textContent?.includes('Australia')
      )?.textContent ?? '';
    expect(demoCardText).not.toContain(previewScore);
    expect(container.textContent).not.toContain(previewScore);

    // Visit Admin: Demo seq pointer must NOT leak PREVIEW_BALLS.demo lastSeq
    await act(async () => {
      clickSidebarLink(container, 'Admin');
    });
    await flushAsync();

    expect(container.textContent).not.toContain(`#${previewState.lastSeq}`);
  });

  it('shows honest error/empty state on Home in Live Mode when no live matches exist (never PREVIEW_MATCHES)', async () => {
    installFetchMock({ matches: [] });
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // Must never leak PREVIEW_MATCHES or PREVIEW_BALLS when Live API returns zero matches
    expect(container.textContent).not.toContain(PREVIEW_MATCHES[0].series);
    expect(
      container.textContent?.includes('No live match data available right now') ||
        container.textContent?.includes('Unable to load live match data')
    ).toBe(true);
  });

  it('renders honest stream labels and omits "(demo)" role suffix in Live Mode, while keeping them in Preview Mode', async () => {
    const cases: Array<{ status: StreamStatus; expected: string }> = [
      { status: 'live', expected: 'Live feed' },
      { status: 'reconnecting', expected: 'Reconnecting' },
      { status: 'connecting', expected: 'Connecting' },
      { status: 'replaying', expected: 'Syncing' },
      { status: 'error', expected: 'Stream error' },
    ];

    root = createRoot(container);

    for (const { status, expected } of cases) {
      await act(async () => {
        root?.render(
          createElement(AppHeader, {
            pageTitle: 'Match Centre',
            searchQuery: '',
            onSearchChange: vi.fn(),
            notifications: [],
            onMarkAllRead: vi.fn(),
            streamStatus: status,
            dataMode: 'live',
            user: SAMPLE_USER,
            onOpenMobileMenu: vi.fn(),
            onNavigate: vi.fn(),
            onLogout: vi.fn(),
          })
        );
      });
      expect(container.textContent).toContain(expected);
      expect(container.textContent).not.toContain('Demo mode');
    }

    // Open profile menu in Live Mode -> must NOT append (demo)
    const profileBtnLive = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(SAMPLE_USER.name)
    );
    expect(profileBtnLive).toBeDefined();
    await act(async () => {
      profileBtnLive?.click();
    });
    expect(container.textContent).toContain('fan');
    expect(container.textContent).not.toContain('(demo)');

    // Render in Preview Mode -> must show "Demo mode" and "(demo)"
    await act(async () => {
      root?.render(
        createElement(AppHeader, {
          pageTitle: 'Match Centre',
          searchQuery: '',
          onSearchChange: vi.fn(),
          notifications: [],
          onMarkAllRead: vi.fn(),
          streamStatus: 'preview',
          dataMode: 'preview',
          user: SAMPLE_USER,
          onOpenMobileMenu: vi.fn(),
          onNavigate: vi.fn(),
          onLogout: vi.fn(),
        })
      );
    });
    expect(container.textContent).toContain('Demo mode');
    expect(container.textContent).toContain('fan (demo)');
  });
});
