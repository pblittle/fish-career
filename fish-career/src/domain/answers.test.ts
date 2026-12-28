import { describe, expect, it } from 'vitest';
import { rowFromAnswers } from './answers.js';

describe('rowFromAnswers', () => {
  it('clamps malformed judge output instead of emitting NaN', () => {
    const row = rowFromAnswers(
      'x',
      {
        hard_blocker: { noul: 2 },
        skills: { score: Number.NaN, confidence: 3 },
        level: { score: 'nine' },
        location: { score: -1, confidence: -1 },
        comp: {},
        domain: { score: 2, confidence: 0.5 },
      } as never,
      { title: 'T', company: 'C' },
    );
    expect(row.blocker).toBe(1);
    expect(row.dims.skills?.value).toBe(0);
    expect(row.dims.skills?.confidence).toBe(1);
    expect(row.dims.location?.value).toBe(0);
    expect(row.dims.location?.confidence).toBe(0);
    expect(row.dims.domain?.value).toBeCloseTo(2 / 3);
    expect(row.dims.domain?.confidence).toBe(0.5);
  });

  it('names each thing the profile does not want beside its chance, clamped', () => {
    const answers = {
      hard_blocker: { noul: 0 },
      dont_want_1: { noul: 0.8 },
      dont_want_2: { noul: 7 },
    };
    const meta = { title: 'T', company: 'C' };
    expect(
      rowFromAnswers('x', answers, { ...meta, dontWant: ['Frequent travel', 'Weekend shifts'] })
        .dontWant,
    ).toEqual([
      { item: 'Frequent travel', probability: 0.8 },
      { item: 'Weekend shifts', probability: 1 },
    ]);
  });

  it('says nothing about a list the judge was not asked about', () => {
    const answers = { hard_blocker: { noul: 0 } };
    const meta = { title: 'T', company: 'C' };
    expect(rowFromAnswers('x', answers, meta)).not.toHaveProperty('dontWant');
    expect(rowFromAnswers('x', answers, { ...meta, dontWant: [] })).not.toHaveProperty('dontWant');
  });

  it('carries the stable posting ID, not a filename', () => {
    const row = rowFromAnswers(
      'acme-123',
      { hard_blocker: { noul: 0 } },
      { title: 'T', company: 'C' },
    );
    expect(row.postingId).toBe('acme-123');
  });
});
