import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { composite, type JevAnswers } from './answers.js';
import { DIMENSIONS, dontWant, profileHash, questionsFor, stateFor } from './rubric.js';

const answers = (scores: Record<string, number>, blocker = 0, confidence = 0.9): JevAnswers => ({
  hard_blocker: { noul: blocker },
  ...Object.fromEntries(Object.keys(scores).map((id) => [id, { score: scores[id], confidence }])),
});

describe('DIMENSIONS', () => {
  it('weights sum to 1', () => {
    const sum = DIMENSIONS.reduce((s, d) => s + d.weight, 0);
    expect(sum).toBeCloseTo(1);
  });

  it('gives every dimension a 4-point criteria ladder', () => {
    for (const d of DIMENSIONS) expect(d.criteria).toHaveLength(4);
  });
});

describe('composite', () => {
  it('is 1 when every dimension scores its top criterion', () => {
    const all = Object.fromEntries(DIMENSIONS.map((d) => [d.id, 3]));
    expect(composite(answers(all))).toBeCloseTo(1);
  });

  it('is 0 when every dimension scores its bottom criterion', () => {
    const none = Object.fromEntries(DIMENSIONS.map((d) => [d.id, 0]));
    expect(composite(answers(none))).toBeCloseTo(0);
  });

  it('applies the weights: skills dominates comp', () => {
    // skills=3 (0.30 * 1.0) vs comp=3 (0.05 * 1.0), everything else 0.
    expect(composite(answers({ skills: 3 }))).toBeCloseTo(0.3);
    expect(composite(answers({ comp: 3 }))).toBeCloseTo(0.05);
  });

  it('treats a missing score as the bottom criterion', () => {
    expect(composite(answers({}))).toBeCloseTo(0);
  });

  it('never emits NaN for malformed judge output', () => {
    const malformed = {
      hard_blocker: { noul: Number.NaN },
      skills: { score: 'three', confidence: Number.NaN },
      level: { score: Number.POSITIVE_INFINITY },
      location: { score: -5, confidence: 2 },
      comp: null,
      domain: undefined,
    } as unknown as JevAnswers;
    const c = composite(malformed);
    expect(Number.isFinite(c)).toBe(true);
    expect(c).toBeCloseTo(0); // -5 clamps to 0; everything malformed reads 0
  });
});

describe('stateFor', () => {
  it('labels both documents so the model cannot confuse them', () => {
    const s = stateFor('PROFILE TEXT', 'POSTING TEXT');
    expect(s).toBe('CANDIDATE PROFILE:\nPROFILE TEXT\n\nJOB POSTING:\nPOSTING TEXT');
  });
});

describe('dontWant', () => {
  it('reads each line of the list, wrapped or numbered, and stops at the next heading', () => {
    const profile = [
      '# Me',
      '- Remote work',
      "## Don't want",
      '',
      '- Frequent travel',
      '* Weekend shifts, including',
      '  24/7 rotas  ',
      '2. Frequent travel',
      '',
      '## Notes',
      '- Early mornings are fine',
    ].join('\r\n');
    expect(dontWant(profile)).toEqual(['Frequent travel', 'Weekend shifts, including 24/7 rotas']);
  });

  it('knows the heading by any of its spellings', () => {
    for (const heading of [
      '## What I do not want',
      '## Don\u2019t want',
      '### do not want',
      '# DONT WANT:',
    ]) {
      expect(dontWant(`${heading}\n- Frequent travel`)).toEqual(['Frequent travel']);
    }
  });

  it('is empty for a profile without the list', () => {
    expect(dontWant("I don't want much.\n- Remote work")).toEqual([]);
    expect(dontWant("## Don't want\n\n## Notes\n- Remote work")).toEqual([]);
  });
});

describe('questionsFor', () => {
  it('asks the blocker and the dimensions, and nothing else, without a list', () => {
    expect(Object.keys(questionsFor('Senior engineer.'))).toEqual([
      'hard_blocker',
      ...DIMENSIONS.map((d) => d.id),
    ]);
  });

  it('asks one yes or no question for each line of the list', () => {
    const asked = questionsFor("## Don't want\n- Frequent travel\n- Weekend shifts");
    expect(Object.keys(asked).slice(-2)).toEqual(['dont_want_1', 'dont_want_2']);
    expect(asked.dont_want_1).toMatchObject({ type: 'noul' });
    expect(asked.dont_want_1?.instructions).toContain('Frequent travel');
    expect(asked.dont_want_2?.instructions).toContain('Weekend shifts');
  });
});

describe('profileHash', () => {
  it('leaves scores current for a profile without a list, which is asked nothing new', () => {
    const read = (name: string) =>
      readFileSync(new URL(`../../eval/${name}`, import.meta.url), 'utf8');
    expect(profileHash(read('fish.md'))).toBe(JSON.parse(read('base-run.json')).profileHash);
  });

  it('makes scores from before the list was asked about stale', () => {
    // The hash this profile had when nothing asked about its list.
    expect(profileHash("## Don't want\n- Frequent travel")).not.toBe('bf36a47c92c6');
  });

  it('is stable for the same profile and rubric', () => {
    expect(profileHash('same')).toBe(profileHash('same'));
  });

  it('changes when the profile text changes', () => {
    expect(profileHash('one')).not.toBe(profileHash('two'));
  });
});
