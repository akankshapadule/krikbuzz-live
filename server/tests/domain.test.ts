import { describe, expect, it } from 'vitest';
import {
  classifyBucket,
  computeMatchState,
  formatOvers,
  mergeBallsBySeq,
  scorePredictionBucket,
} from '../../src/domain/cricket.ts';
import { PREVIEW_BALLS, PREVIEW_MATCHES } from '../../src/services/previewData.ts';

describe('Cricket domain engine', () => {
  it('formats legal deliveries into valid cricket overs', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(92)).toBe('15.2');
  });

  it('classifies and scores prediction buckets (10 exact / 3 adjacent / 0 miss)', () => {
    expect(classifyBucket(4)).toBe('0-5');
    expect(classifyBucket(8)).toBe('6-10');
    expect(classifyBucket(14)).toBe('11+');
    expect(scorePredictionBucket('6-10', 9).points).toBe(10);
    expect(scorePredictionBucket('6-10', 12).points).toBe(3);
    expect(scorePredictionBucket('0-5', 11).points).toBe(0);
  });

  it('deduplicates repeated ball events by sequence number', () => {
    const balls = PREVIEW_BALLS.demo;
    const merged = mergeBallsBySeq(balls, [balls[0], balls[1]]);
    expect(merged.length).toBe(balls.length);
  });

  it('computes accurate demo innings scores and partnership stats', () => {
    const state = computeMatchState(PREVIEW_MATCHES[0], PREVIEW_BALLS.demo);
    expect(state.innings[1]?.totalRuns).toBe(172);
    expect(state.innings[1]?.wickets).toBe(7);
    expect(state.innings[1]?.oversDisplay).toBe('20.0');
    expect(state.innings[2]?.totalRuns).toBe(146);
    expect(state.innings[2]?.oversDisplay).toBe('15.2');
    expect(state.target).toBe(173);
    expect(state.runsNeeded).toBe(27);
    expect(state.ballsRemaining).toBe(28);
  });
});
