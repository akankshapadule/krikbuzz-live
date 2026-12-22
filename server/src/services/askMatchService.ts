import { computeMatchState } from '../../../src/domain/cricket.ts';
import { ballRepository } from '../repositories/ballRepository.ts';
import type { AskMatchResponse } from '../../../src/types/contract.ts';
import { matchService } from './matchService.ts';

/**
 * Phase 2 deterministic match Q&A service backed strictly by persisted PostgreSQL deliveries.
 * Gemini natural-language interpretation is scheduled for a later AI phase.
 */
export const askMatchService = {
  async answerQuestion(matchId: string, question: string): Promise<AskMatchResponse> {
    const match = await matchService.requireMatch(matchId);
    const balls = await ballRepository.listAllForMatch(matchId);
    const state = computeMatchState(match, balls);
    const current = state.currentScorecard;
    const q = question.toLowerCase().trim();

    if (!current || balls.length === 0) {
      return {
        answer:
          'No persisted deliveries are recorded for this match yet, so live statistics are unavailable.',
        grounded: true,
        refusalReason: 'empty_match_data',
      };
    }

    const allBatters = [
      ...(state.innings[1]?.batters ?? []).map((b) => ({ ...b, team: state.innings[1]!.battingTeam })),
      ...(state.innings[2]?.batters ?? []).map((b) => ({ ...b, team: state.innings[2]!.battingTeam })),
    ];

    if (q.includes('top scorer') || q.includes('highest') || q.includes('most runs')) {
      const top = [...allBatters].sort((a, b) => b.runs - a.runs)[0];
      if (!top) {
        return { answer: 'No batter statistics are available yet.', grounded: false };
      }
      return {
        answer: `${top.name} (${top.team}) is the top scorer with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`,
        grounded: true,
        citations: [
          { label: 'Batter', value: top.name },
          { label: 'Runs (Balls)', value: `${top.runs} (${top.balls})` },
        ],
      };
    }

    if (q.includes('score') || q.includes('total') || q.includes('status')) {
      return {
        answer: `${current.battingTeam} are ${current.totalRuns}/${current.wickets} after ${current.oversDisplay} overs (CRR ${current.runRate.toFixed(2)}).`,
        grounded: true,
        citations: [
          { label: 'Score', value: `${current.totalRuns}/${current.wickets}` },
          { label: 'Overs', value: current.oversDisplay },
          { label: 'Current RR', value: current.runRate.toFixed(2) },
        ],
      };
    }

    if (q.includes('wicket')) {
      return {
        answer: `${current.wickets} wicket${current.wickets === 1 ? '' : 's'} have fallen in the current innings (${current.battingTeam}).`,
        grounded: true,
        citations: [{ label: 'Wickets', value: String(current.wickets) }],
      };
    }

    if (q.includes('run rate') || q.includes('crr') || q.includes('rrr')) {
      return {
        answer: `Current run rate for ${current.battingTeam} is ${current.runRate.toFixed(2)} runs per over.${
          state.requiredRunRate !== null ? ` Required run rate is ${state.requiredRunRate.toFixed(2)}.` : ''
        }`,
        grounded: true,
        citations: [{ label: 'CRR', value: current.runRate.toFixed(2) }],
      };
    }

    if (q.includes('last over') || q.includes('previous over')) {
      const completed = current.overSummaries.filter((o) => o.isComplete);
      const last = completed[completed.length - 1];
      if (!last) {
        return {
          answer: 'No completed over is recorded in the current innings yet.',
          grounded: true,
        };
      }
      return {
        answer: `Over ${last.overNumber} yielded ${last.runs} runs and ${last.wickets} wicket${last.wickets === 1 ? '' : 's'}.`,
        grounded: true,
        citations: [
          { label: 'Over', value: String(last.overNumber) },
          { label: 'Runs', value: String(last.runs) },
        ],
      };
    }

    if (q.includes('bowler') || q.includes('bowling')) {
      const bowler = current.bowlers.find((b) => b.isCurrent);
      if (!bowler) {
        return { answer: 'No active bowler is recorded yet.', grounded: false };
      }
      return {
        answer: `${bowler.name} is bowling right now with figures ${bowler.wickets}/${bowler.runsConceded} in ${bowler.overs} overs.`,
        grounded: true,
        citations: [
          { label: 'Bowler', value: bowler.name },
          { label: 'Figures', value: `${bowler.wickets}/${bowler.runsConceded}` },
        ],
      };
    }

    return {
      answer:
        'I cannot answer that question from the persisted match data currently stored. Try asking about score, wickets, run rate, top scorer, current bowler, or last completed over.',
      grounded: false,
      refusalReason: 'insufficient_match_context',
    };
  },
};
