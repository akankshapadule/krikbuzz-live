import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AskMatchPanel } from '../../src/components/AskMatchPanel.tsx';
import {
  appendAskHistoryItem,
  buildAskHistoryKey,
  clearAskHistoryForMatch,
  createAskHistoryItem,
  getAskHistoryForMatch,
  type AskHistoryMap,
} from '../../src/domain/askHistory.ts';

function renderAskRoute(params: {
  route: 'home' | 'ask';
  historyByKey: AskHistoryMap;
  matchId: string;
  matchTitle: string;
  dataMode: 'live' | 'preview';
  onAskQuestion: () => Promise<never>;
}) {
  if (params.route !== 'ask') {
    return renderToStaticMarkup(createElement('div', null, 'Home view'));
  }

  const history = getAskHistoryForMatch(
    params.historyByKey,
    params.dataMode,
    params.matchId
  );
  return renderToStaticMarkup(
    createElement(AskMatchPanel, {
      matchId: params.matchId,
      matchTitle: params.matchTitle,
      dataMode: params.dataMode,
      backendAvailable: params.dataMode === 'live',
      history,
      onAskQuestion: params.onAskQuestion,
      onClearHistory: () => undefined,
    })
  );
}

describe('Ask the Match conversation history persistence and isolation', () => {
  it('stores questions, answers, timestamps, citations, and grounding metadata under mode+match key', () => {
    let map: AskHistoryMap = {};
    const first = createAskHistoryItem({
      id: 'qa-1',
      matchId: 'demo',
      dataMode: 'live',
      question: 'Where is this match being played?',
      askedAt: '2026-12-23T14:00:00.000Z',
      response: {
        answer: 'This match is being played at Wankhede Stadium, Mumbai.',
        grounded: true,
        source: 'gemini',
        generatedAt: '2026-12-23T14:00:01.000Z',
        citations: [{ label: 'Venue', value: 'Wankhede Stadium, Mumbai' }],
      },
    });
    const second = createAskHistoryItem({
      id: 'qa-2',
      matchId: 'demo',
      dataMode: 'live',
      question: 'What is the current score?',
      askedAt: '2026-12-23T14:01:00.000Z',
      response: {
        answer: 'India are 142/3 after 15.2 overs.',
        grounded: true,
        source: 'deterministic',
        generatedAt: '2026-12-23T14:01:01.000Z',
      },
    });

    map = appendAskHistoryItem(map, first);
    map = appendAskHistoryItem(map, second);

    const history = getAskHistoryForMatch(map, 'live', 'demo');
    expect(buildAskHistoryKey('live', 'demo')).toBe('live:demo');
    expect(history).toHaveLength(2);
    expect(history[0].question).toBe('What is the current score?');
    expect(history[0].response.source).toBe('deterministic');
    expect(history[1].question).toBe('Where is this match being played?');
    expect(history[1].response.answer).toContain('Wankhede Stadium, Mumbai');
    expect(history[1].askedAt).toBe('2026-12-23T14:00:00.000Z');
    expect(history[1].response.generatedAt).toBe('2026-12-23T14:00:01.000Z');
    expect(history[1].response.citations).toEqual([
      { label: 'Venue', value: 'Wankhede Stadium, Mumbai' },
    ]);
  });

  it('survives sidebar navigation (ask -> home -> ask) without re-calling Gemini', () => {
    const onAskQuestion = vi.fn();
    let historyByKey: AskHistoryMap = {};

    historyByKey = appendAskHistoryItem(
      historyByKey,
      createAskHistoryItem({
        id: 'qa-venue',
        matchId: 'demo',
        dataMode: 'live',
        question: 'Where is this match being played?',
        askedAt: '2026-12-23T14:05:00.000Z',
        response: {
          answer: 'The match is taking place at Wankhede Stadium, Mumbai.',
          grounded: true,
          source: 'gemini',
          generatedAt: '2026-12-23T14:05:02.000Z',
          citations: [{ label: 'Venue', value: 'Wankhede Stadium, Mumbai' }],
        },
      })
    );

    const firstVisit = renderAskRoute({
      route: 'ask',
      historyByKey,
      matchId: 'demo',
      matchTitle: 'India vs Australia',
      dataMode: 'live',
      onAskQuestion,
    });
    expect(firstVisit).toContain('Where is this match being played?');
    expect(firstVisit).toContain('Wankhede Stadium, Mumbai');
    expect(firstVisit).toContain('Gemini AI · grounded in live match data');
    expect(firstVisit).toContain('dateTime="2026-12-23T14:05:02.000Z"');
    expect(firstVisit).toContain('Clear answers');

    // Navigate away to Home (AskMatchPanel unmounts)
    const homeView = renderAskRoute({
      route: 'home',
      historyByKey,
      matchId: 'demo',
      matchTitle: 'India vs Australia',
      dataMode: 'live',
      onAskQuestion,
    });
    expect(homeView).toContain('Home view');
    expect(homeView).not.toContain('Wankhede Stadium, Mumbai');

    // Return to Ask the Match (AskMatchPanel remounts with lifted state)
    const secondVisit = renderAskRoute({
      route: 'ask',
      historyByKey,
      matchId: 'demo',
      matchTitle: 'India vs Australia',
      dataMode: 'live',
      onAskQuestion,
    });
    expect(secondVisit).toContain('Where is this match being played?');
    expect(secondVisit).toContain('Wankhede Stadium, Mumbai');
    expect(secondVisit).toContain('Gemini AI · grounded in live match data');
    expect(secondVisit).toContain('dateTime="2026-12-23T14:05:02.000Z"');
    expect(onAskQuestion).not.toHaveBeenCalled();
  });

  it('prevents answers from leaking across matches or between Live Mode and Preview Mode', () => {
    const onAskQuestion = vi.fn();
    let historyByKey: AskHistoryMap = {};

    historyByKey = appendAskHistoryItem(
      historyByKey,
      createAskHistoryItem({
        id: 'qa-live-demo',
        matchId: 'demo',
        dataMode: 'live',
        question: 'Where is this match being played?',
        response: {
          answer: 'Wankhede Stadium, Mumbai.',
          grounded: true,
          source: 'gemini',
        },
      })
    );
    historyByKey = appendAskHistoryItem(
      historyByKey,
      createAskHistoryItem({
        id: 'qa-preview-demo',
        matchId: 'demo',
        dataMode: 'preview',
        question: 'Preview question only',
        response: {
          answer: 'Preview mode venue answer.',
          grounded: true,
          source: 'preview',
        },
      })
    );

    // Different match in Live Mode sees empty state, no leak from demo
    const otherMatchHtml = renderAskRoute({
      route: 'ask',
      historyByKey,
      matchId: 'match-eng-sa',
      matchTitle: 'England vs South Africa',
      dataMode: 'live',
      onAskQuestion,
    });
    expect(otherMatchHtml).not.toContain('Wankhede Stadium, Mumbai');
    expect(otherMatchHtml).not.toContain('Preview mode venue answer');
    expect(otherMatchHtml).not.toContain('Clear answers');

    // Same match ID in Preview Mode sees only preview history
    const previewHtml = renderAskRoute({
      route: 'ask',
      historyByKey,
      matchId: 'demo',
      matchTitle: 'India vs Australia',
      dataMode: 'preview',
      onAskQuestion,
    });
    expect(previewHtml).toContain('Preview mode venue answer.');
    expect(previewHtml).toContain('Verified against preview match data');
    expect(previewHtml).not.toContain('Wankhede Stadium, Mumbai');

    // Switching back to Live Mode demo still has its own live answer
    const liveHtml = renderAskRoute({
      route: 'ask',
      historyByKey,
      matchId: 'demo',
      matchTitle: 'India vs Australia',
      dataMode: 'live',
      onAskQuestion,
    });
    expect(liveHtml).toContain('Wankhede Stadium, Mumbai.');
    expect(liveHtml).not.toContain('Preview mode venue answer.');
  });

  it('clears only the intended match and mode history', () => {
    const onAskQuestion = vi.fn();
    let historyByKey: AskHistoryMap = {};

    historyByKey = appendAskHistoryItem(
      historyByKey,
      createAskHistoryItem({
        id: 'qa-live-demo',
        matchId: 'demo',
        dataMode: 'live',
        question: 'Where is demo played?',
        response: {
          answer: 'Wankhede Stadium, Mumbai.',
          grounded: true,
          source: 'gemini',
        },
      })
    );
    historyByKey = appendAskHistoryItem(
      historyByKey,
      createAskHistoryItem({
        id: 'qa-live-other',
        matchId: 'match-2',
        dataMode: 'live',
        question: 'Where is match 2 played?',
        response: {
          answer: 'Lord’s, London.',
          grounded: true,
          source: 'gemini',
        },
      })
    );
    historyByKey = appendAskHistoryItem(
      historyByKey,
      createAskHistoryItem({
        id: 'qa-preview-demo',
        matchId: 'demo',
        dataMode: 'preview',
        question: 'Preview venue?',
        response: {
          answer: 'Preview stadium answer.',
          grounded: true,
          source: 'preview',
        },
      })
    );

    // Clear only live:demo
    historyByKey = clearAskHistoryForMatch(historyByKey, 'live', 'demo');

    expect(getAskHistoryForMatch(historyByKey, 'live', 'demo')).toEqual([]);
    expect(getAskHistoryForMatch(historyByKey, 'live', 'match-2')).toHaveLength(1);
    expect(getAskHistoryForMatch(historyByKey, 'preview', 'demo')).toHaveLength(1);

    const clearedLiveDemoHtml = renderAskRoute({
      route: 'ask',
      historyByKey,
      matchId: 'demo',
      matchTitle: 'India vs Australia',
      dataMode: 'live',
      onAskQuestion,
    });
    expect(clearedLiveDemoHtml).not.toContain('Wankhede Stadium, Mumbai.');
    expect(clearedLiveDemoHtml).not.toContain('Clear answers');

    // Other match and preview mode remain intact
    expect(
      renderAskRoute({
        route: 'ask',
        historyByKey,
        matchId: 'match-2',
        matchTitle: 'Match 2',
        dataMode: 'live',
        onAskQuestion,
      })
    ).toContain('Lord’s, London.');
    expect(
      renderAskRoute({
        route: 'ask',
        historyByKey,
        matchId: 'demo',
        matchTitle: 'India vs Australia',
        dataMode: 'preview',
        onAskQuestion,
      })
    ).toContain('Preview stadium answer.');
  });
});
