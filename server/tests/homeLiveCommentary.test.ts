import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import App from '../../src/App.tsx';
import { AICommentaryCard } from '../../src/components/ai/AICommentaryCard.tsx';
import { LiveCommentaryPanel } from '../../src/components/ai/LiveCommentaryPanel.tsx';
import { PREVIEW_AI_COMMENTARY } from '../../src/services/previewData.ts';
import type { BallEvent, LiveCommentaryRecord, MatchSummary } from '../../src/types/contract.ts';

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
  toss: 'Australia won toss',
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

const LIVE_BALL_1: BallEvent = {
  type: 'ball',
  seq: 1,
  id: 'live-ball-1',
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
  runsOffBat: 4,
  extraRuns: 0,
  totalRuns: 4,
  extraType: null,
  isBoundaryFour: true,
  isBoundarySix: false,
  isWicket: false,
  wicketType: null,
  dismissedBatter: null,
  fielder: null,
  commentary: 'FOUR! T. Head drives J. Bumrah through cover.',
  commentarySource: 'fallback',
  timestamp: '2026-12-23T18:00:00.000Z',
};

const AI_ENTRY: LiveCommentaryRecord = {
  id: 'comm-ai-1',
  matchId: 'demo',
  ballSeq: 1,
  innings: 1,
  overNumber: 0,
  contextLabel: 'Over 0.1 · AUS 4/0',
  commentary: 'FOUR! T. Head crunches J. Bumrah through extra cover, AUS 4/0.',
  source: 'ai',
  createdAt: '2026-12-23T18:00:01.000Z',
};

const FALLBACK_ENTRY: LiveCommentaryRecord = {
  id: 'comm-fb-2',
  matchId: 'demo',
  ballSeq: 2,
  innings: 1,
  overNumber: 0,
  contextLabel: 'Over 0.2 · AUS 5/0',
  commentary: '0.2: T. Head takes 1 run off J. Bumrah. AUS 5/0.',
  source: 'fallback',
  createdAt: '2026-12-23T18:00:04.000Z',
};

const OTHER_MATCH_ENTRY: LiveCommentaryRecord = {
  id: 'comm-other-9',
  matchId: 'match-eng-sa',
  ballSeq: 9,
  innings: 1,
  overNumber: 1,
  contextLabel: 'Over 1.3 · ENG 18/0',
  commentary: 'Other match commentary that must never appear for demo.',
  source: 'ai',
  createdAt: '2026-12-23T18:00:09.000Z',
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

describe('Phase 21.5 — Match-grounded Home Live AI Commentary', () => {
  it('never renders static preview text or Demo note selector in Live Mode, and isolates commentary by matchId', () => {
    const html = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: PREVIEW_AI_COMMENTARY,
        dataMode: 'live',
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        liveItems: [OTHER_MATCH_ENTRY, AI_ENTRY],
      })
    );

    expect(html).not.toContain('Demo note');
    expect(html).not.toContain('· Demo');
    expect(html).not.toContain('Static demo commentary');
    expect(html).not.toContain(PREVIEW_AI_COMMENTARY[0].text);
    expect(html).not.toContain(OTHER_MATCH_ENTRY.commentary);
    expect(html).not.toContain('<select');

    expect(html).toContain(AI_ENTRY.commentary);
    expect(html).toContain('Over 0.1 · AUS 4/0');
    expect(html).toContain('Gemini AI commentary');
    expect(html).toContain('Ball #1 · Innings 1');
  });

  it('labels deterministic live fallback honestly and never calls it Gemini AI commentary', () => {
    const html = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: [],
        dataMode: 'live',
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        liveItems: [FALLBACK_ENTRY],
      })
    );

    expect(html).toContain('Verified fallback commentary');
    expect(html).not.toContain('Gemini AI commentary');
    expect(html).toContain(FALLBACK_ENTRY.commentary);
  });

  it('shows honest loading, empty, pending, delayed, and error states in Live Mode', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: [],
        dataMode: 'live',
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        liveItems: [],
        loading: true,
      })
    );
    expect(loadingHtml).toContain('Loading live commentary');

    const emptyHtml = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: PREVIEW_AI_COMMENTARY,
        dataMode: 'live',
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        liveItems: [OTHER_MATCH_ENTRY],
      })
    );
    expect(emptyHtml).toContain('No live commentary available for India vs Australia yet');
    expect(emptyHtml).not.toContain(PREVIEW_AI_COMMENTARY[0].text);

    const errorHtml = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: [],
        dataMode: 'live',
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        liveItems: [],
        error: 'Unable to load commentary history right now.',
        onRetry: () => {},
      })
    );
    expect(errorHtml).toContain('Unable to load commentary history right now.');
    expect(errorHtml).toContain('Retry');

    const delayedHtml = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: [],
        dataMode: 'live',
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        liveItems: [],
        pendingBallSeq: 2,
        pendingStatus: 'delayed',
        onRetry: () => {},
      })
    );
    expect(delayedHtml).toContain('Commentary for ball #2 is delayed.');
  });

  it('preserves Preview Mode demo commentary and clearly labels it Preview Mode', () => {
    const html = renderToStaticMarkup(
      createElement(AICommentaryCard, {
        items: PREVIEW_AI_COMMENTARY,
        dataMode: 'preview',
      })
    );

    expect(html).toContain('Preview Mode');
    expect(html).toContain('Demo note');
    expect(html).toContain(PREVIEW_AI_COMMENTARY[0].text);
    expect(html).toContain('static fixture data only');
  });

  it('avoids Demo note metadata label inside LiveCommentaryPanel in Live Mode', () => {
    const liveHtml = renderToStaticMarkup(
      createElement(LiveCommentaryPanel, {
        items: [{ ...AI_ENTRY, ballSeq: 0 }],
        loading: false,
        pendingBallSeq: null,
        error: null,
        dataMode: 'live',
      })
    );
    expect(liveHtml).toContain('Match note');
    expect(liveHtml).not.toContain('Demo note');
  });
});

describe('Phase 21.5 — Full App Home page live WebSocket commentary updates', () => {
  let dom: JSDOM;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let latestSocket: MockWebSocket | null = null;

  class MockWebSocket {
    static OPEN = 1;
    readyState = MockWebSocket.OPEN;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_url: string) {
      latestSocket = this;
    }
    send(_data: string) {}
    close() {}
    emitMessage(payload: unknown) {
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
  }

  beforeEach(() => {
    latestSocket = null;
    dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
      url: 'http://localhost:3000/#/home',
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

  it('updates Home AI commentary card from live REST and WebSocket events and never renders PREVIEW_AI_COMMENTARY', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/health')) return jsonResponse({ status: 'ok' });
        if (url.endsWith('/api/matches')) return jsonResponse({ matches: [LIVE_MATCH_DEMO] });
        if (url.includes('/api/matches/demo/balls')) return jsonResponse({ balls: [LIVE_BALL_1] });
        if (url.includes('/api/matches/demo/commentary')) {
          return jsonResponse({ commentary: [AI_ENTRY], lastSeq: 1 });
        }
        if (url.includes('/api/matches/demo/leaderboard')) {
          return jsonResponse({ leaderboard: [] });
        }
        if (url.includes('/api/matches/demo/chat')) {
          return jsonResponse({
            messages: [],
            pagination: { limit: 50, hasMore: false, nextBefore: null, nextBeforeId: null },
            moderation: { mode: 'fallback_rules', aiEnabled: false },
          });
        }
        if (url.endsWith('/api/matches/demo')) {
          return jsonResponse({
            match: LIVE_MATCH_DEMO,
            scoreboard: {
              matchId: 'demo',
              status: 'live',
              currentInnings: 1,
              battingTeam: 'AUS',
              bowlingTeam: 'IND',
              totalRuns: 4,
              wickets: 0,
              legalBalls: 1,
              overs: '0.1',
              runRate: 24,
              extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
              striker: 'T. Head',
              nonStriker: 'M. Marsh',
              bowler: 'J. Bumrah',
              targetScore: null,
              runsNeeded: null,
              ballsRemaining: null,
              requiredRunRate: null,
              resultText: null,
              lastSeq: 1,
            },
          });
        }
        return jsonResponse({ error: 'Not found' }, 404);
      })
    );

    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
    });
    await flushAsync();

    // Home renders live REST commentary, never static Preview Mode text or Demo note dropdown
    expect(container.textContent).toContain(AI_ENTRY.commentary);
    expect(container.textContent).toContain('Gemini AI commentary');
    expect(container.textContent).not.toContain('Demo note');
    expect(container.textContent).not.toContain(PREVIEW_AI_COMMENTARY[0].text);
    expect(container.textContent).not.toContain('Phases 2–3');

    // Emit live ball #2 + fallback commentary #2 over WebSocket + cross-match commentary (must be ignored)
    expect(latestSocket).not.toBeNull();
    await act(async () => {
      latestSocket?.onopen?.();
      latestSocket?.emitMessage({
        ...LIVE_BALL_1,
        seq: 2,
        id: 'live-ball-2',
        ballInOver: 2,
        runsOffBat: 1,
        totalRuns: 1,
        isBoundaryFour: false,
      });
      latestSocket?.emitMessage({
        type: 'commentary',
        matchId: 'match-eng-sa',
        commentary: OTHER_MATCH_ENTRY,
      });
      latestSocket?.emitMessage({
        type: 'commentary',
        matchId: 'demo',
        commentary: FALLBACK_ENTRY,
      });
    });
    await flushAsync();

    expect(container.textContent).toContain(FALLBACK_ENTRY.commentary);
    expect(container.textContent).toContain('Verified fallback commentary');
    expect(container.textContent).not.toContain(OTHER_MATCH_ENTRY.commentary);
    expect(container.textContent).not.toContain(PREVIEW_AI_COMMENTARY[0].text);
  });
});
