import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import App from '../../src/App.tsx';
import type { MatchSummary } from '../../src/types/contract.ts';

// Tell React 19 this test environment supports act()
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const LIVE_MATCH_DEMO: MatchSummary = {
  id: 'demo',
  title: 'India vs Australia',
  series: '2nd T20I · Bilateral Series',
  format: 'T20I',
  venue: 'Wankhede Stadium, Mumbai',
  status: 'live',
  totalOvers: 20,
  inningsCount: 2,
  toss: 'Australia won the toss and elected to bat first',
  startTime: '19:00 IST',
  teams: [
    { code: 'IND', name: 'India', shortName: 'India', color: '#38BDF8' },
    { code: 'AUS', name: 'Australia', shortName: 'Australia', color: '#FACC15' },
  ],
  targetScore: null,
  resultText: null,
  lastSeq: 6,
  currentInnings: 1,
  battingTeamCode: 'AUS',
  bowlingTeamCode: 'IND',
};

const LIVE_MATCH_OTHER: MatchSummary = {
  ...LIVE_MATCH_DEMO,
  id: 'match-eng-sa',
  title: 'England vs South Africa',
  venue: "Lord's, London",
  teams: [
    { code: 'ENG', name: 'England', shortName: 'England', color: '#60A5FA' },
    { code: 'SA', name: 'South Africa', shortName: 'South Africa', color: '#22C55E' },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class MockWebSocket {
  static OPEN = 1;
  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_url: string) {
    // Keep silent in tests
  }
  send(_data: string) {}
  close() {}
}

function clickButtonByText(container: HTMLElement, text: string) {
  const buttons = Array.from(container.querySelectorAll('button'));
  const target = buttons.find((b) => b.textContent?.trim() === text);
  if (!target) {
    throw new Error(`Button "${text}" not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(', ')}`);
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

async function flushAsync(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

describe('App Ask the Match full-app navigation & session persistence regression tests', () => {
  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let askCalls: Array<{ matchId: string; question: string }> = [];
  let savedSessionStorage: Record<string, string> = {};

  function installDom(initialHash = '#/home') {
    dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
      url: `http://localhost:3000/${initialHash}`,
    });
    // Restore previous sessionStorage across simulated reloads
    for (const [k, v] of Object.entries(savedSessionStorage)) {
      dom.window.sessionStorage.setItem(k, v);
    }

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

  function snapshotSessionStorage() {
    savedSessionStorage = {};
    for (let i = 0; i < dom.window.sessionStorage.length; i += 1) {
      const k = dom.window.sessionStorage.key(i);
      if (k !== null) {
        savedSessionStorage[k] = dom.window.sessionStorage.getItem(k) ?? '';
      }
    }
  }

  function installFetchMock(options: { matches?: MatchSummary[]; healthDelayMs?: number } = {}) {
    const matches = options.matches ?? [LIVE_MATCH_DEMO, LIVE_MATCH_OTHER];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.endsWith('/api/health')) {
        if (options.healthDelayMs) {
          await new Promise((r) => setTimeout(r, options.healthDelayMs));
        }
        return jsonResponse({ status: 'ok' });
      }
      if (url.endsWith('/api/matches')) {
        return jsonResponse({ matches });
      }
      if (/\/api\/matches\/([^/]+)\/ask$/.test(url)) {
        const matchId = url.match(/\/api\/matches\/([^/]+)\/ask$/)?.[1] ?? 'demo';
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        askCalls.push({ matchId, question: body.question });
        if (matchId === 'match-eng-sa') {
          return jsonResponse({
            answer: "This match is being played at Lord's, London.",
            grounded: true,
            source: 'gemini',
            generatedAt: '2026-12-23T14:25:00.000Z',
            citations: [{ label: 'Venue', value: "Lord's, London" }],
          });
        }
        return jsonResponse({
          answer: 'This match is being played at Wankhede Stadium, Mumbai.',
          grounded: true,
          source: 'gemini',
          generatedAt: '2026-12-23T14:20:00.000Z',
          citations: [{ label: 'Venue', value: 'Wankhede Stadium, Mumbai' }],
        });
      }
      if (/\/api\/matches\/([^/]+)\/balls/.test(url)) {
        return jsonResponse({ balls: [] });
      }
      if (/\/api\/matches\/([^/]+)\/leaderboard/.test(url)) {
        return jsonResponse({ leaderboard: [] });
      }
      if (/\/api\/matches\/([^/]+)\/chat/.test(url)) {
        return jsonResponse({
          messages: [],
          pagination: { limit: 50, hasMore: false, nextBefore: null, nextBeforeId: null },
          moderation: { mode: 'gemini', aiEnabled: true },
        });
      }
      const matchDetailMatch = url.match(/\/api\/matches\/([^/?]+)$/);
      if (matchDetailMatch) {
        const m = matches.find((item) => item.id === matchDetailMatch[1]) ?? matches[0];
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
            lastSeq: 0,
          },
        });
      }
      return jsonResponse({ error: `Unexpected URL: ${url}` }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  beforeEach(() => {
    askCalls = [];
    savedSessionStorage = {};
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

  it('preserves Q&A history across Home -> Ask -> Home -> Ask sidebar navigation without re-calling Gemini', async () => {
    installFetchMock();
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // Navigate to Ask the Match via sidebar
    await act(async () => {
      clickSidebarLink(container, 'Ask the Match');
    });
    await flushAsync();

    const input = container.querySelector('#ask-match-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    // Use suggested question button (real click path) OR form submit
    await act(async () => {
      clickButtonByText(container, 'Where is this match being played and who is playing?');
    });
    await flushAsync();

    if (askCalls.length === 0) {
      throw new Error(
        `askCalls was empty! alert=${container.querySelector('[role="alert"]')?.textContent ?? 'none'} status=${container.querySelector('[role="status"]')?.textContent ?? 'none'}`
      );
    }
    expect(askCalls).toHaveLength(1);
    expect(container.textContent).toContain('Where is this match being played and who is playing?');
    expect(container.textContent).toContain('Wankhede Stadium, Mumbai.');
    expect(container.textContent).toContain('Gemini AI · grounded in live match data');

    // Navigate away to Home
    await act(async () => {
      clickSidebarLink(container, 'Home');
    });
    await flushAsync();
    expect(container.querySelector('#ask-match-input')).toBeNull();

    // Return to Ask the Match
    await act(async () => {
      clickSidebarLink(container, 'Ask the Match');
    });
    await flushAsync();

    expect(container.textContent).toContain('Where is this match being played and who is playing?');
    expect(container.textContent).toContain('Wankhede Stadium, Mumbai.');
    expect(container.textContent).toContain('Gemini AI · grounded in live match data');
    expect(askCalls).toHaveLength(1);

    const debugPanel = container.querySelector('[data-testid="ask-debug-panel"]');
    expect(debugPanel).not.toBeNull();
    expect(debugPanel?.textContent).toContain('demo');
    expect(debugPanel?.textContent).toContain('live');
    expect(debugPanel?.textContent).toContain('live:demo');
    expect(debugPanel?.textContent).toContain('1 / 1 (storage: 1)');
    expect(debugPanel?.textContent).toContain('Yes (1)');
    expect(debugPanel?.textContent).toContain('saved:live:demo');
    expect(debugPanel?.textContent).toContain('sessionStorage: available');
  });

  it('restores Ask the Match Q&A history after a full App remount/reload in the same session and updates storage on Clear', async () => {
    installFetchMock();
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // Go to Ask, ask a question
    await act(async () => {
      clickSidebarLink(container, 'Ask the Match');
    });
    await flushAsync();

    await act(async () => {
      clickButtonByText(container, 'Where is this match being played and who is playing?');
    });
    await flushAsync();

    expect(askCalls).toHaveLength(1);
    expect(container.textContent).toContain('Wankhede Stadium, Mumbai.');

    // Simulate full page reload / SPA remount with same sessionStorage
    snapshotSessionStorage();
    await act(async () => {
      root?.unmount();
    });
    root = null;

    installDom('#/ask');
    installFetchMock();
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // History MUST survive remount / reload in Live Mode without calling Gemini again
    expect(container.textContent).toContain('Where is this match being played and who is playing?');
    expect(container.textContent).toContain('Wankhede Stadium, Mumbai.');
    expect(container.textContent).toContain('Gemini AI · grounded in live match data');
    expect(askCalls).toHaveLength(1);
    const restoredDebug = container.querySelector('[data-testid="ask-debug-panel"]');
    expect(restoredDebug?.textContent).toContain('live:demo');
    expect(restoredDebug?.textContent).toContain('1 / 1 (storage: 1)');
    expect(restoredDebug?.textContent).toContain('Yes (1)');

    // Ensure stored entry contains only safe match Q&A (no tokens/secrets/emails)
    const rawStored = dom.window.sessionStorage.getItem('krikbuzz.ask.history.v1') ?? '';
    expect(rawStored).toContain('live:demo');
    expect(rawStored).not.toContain('token');
    expect(rawStored).not.toContain('password');
    expect(rawStored).not.toContain('apiKey');

    // Click Clear answers and verify storage is updated across another remount
    await act(async () => {
      clickButtonByText(container, 'Clear answers');
    });
    await flushAsync();
    expect(container.textContent).not.toContain('Wankhede Stadium, Mumbai.');
    expect(dom.window.sessionStorage.getItem('krikbuzz.ask.history.v1')).toBeNull();
    const clearedDebug = container.querySelector('[data-testid="ask-debug-panel"]');
    expect(clearedDebug?.textContent).toContain('0 / 0 (storage: 0)');
    expect(clearedDebug?.textContent).toContain('cleared:live:demo');

    snapshotSessionStorage();
    await act(async () => {
      root?.unmount();
    });
    root = null;

    installDom('#/ask');
    installFetchMock();
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();
    expect(container.textContent).not.toContain('Wankhede Stadium, Mumbai.');
  });

  it('keeps Live Mode and Preview Mode histories isolated across reload and probe transition', async () => {
    // Seed a preview answer in sessionStorage alongside a live answer for a different match
    savedSessionStorage['krikbuzz.ask.history.v1'] = JSON.stringify({
      'preview:demo': [
        {
          id: 'qa-prev',
          matchId: 'demo',
          dataMode: 'preview',
          question: 'Preview venue?',
          askedAt: '2026-12-23T14:00:00.000Z',
          response: {
            answer: 'Preview-only stadium response.',
            grounded: true,
            source: 'preview',
          },
        },
      ],
      'live:match-eng-sa': [
        {
          id: 'qa-other',
          matchId: 'match-eng-sa',
          dataMode: 'live',
          question: 'Other match venue?',
          askedAt: '2026-12-23T14:01:00.000Z',
          response: {
            answer: "Lord's, London.",
            grounded: true,
            source: 'gemini',
          },
        },
      ],
    });

    installDom('#/ask');
    installFetchMock();
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // Now in Live Mode on demo: neither preview:demo nor live:match-eng-sa may leak in
    expect(container.textContent).not.toContain('Preview-only stadium response.');
    expect(container.textContent).not.toContain("Lord's, London.");

    // Clearing demo in Live Mode must NOT remove preview:demo or live:match-eng-sa from storage
    await act(async () => {
      clickButtonByText(container, 'Where is this match being played and who is playing?');
    });
    await flushAsync();
    expect(container.textContent).toContain('Wankhede Stadium, Mumbai.');

    await act(async () => {
      clickButtonByText(container, 'Clear answers');
    });
    await flushAsync();

    const storedAfterClear = JSON.parse(
      dom.window.sessionStorage.getItem('krikbuzz.ask.history.v1') ?? '{}'
    );
    expect(storedAfterClear['live:demo']).toBeUndefined();
    expect(storedAfterClear['preview:demo']).toHaveLength(1);
    expect(storedAfterClear['live:match-eng-sa']).toHaveLength(1);
  });
});
