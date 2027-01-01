import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BLOCKER_FLAG } from '../../domain/rubric.js';
import { runQuality } from './quality.js';

const evalDir = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'eval');

interface Expected {
  k: number;
  pairwiseAccuracy: number;
  kendallTau: number;
  spearman: number;
  precisionAt5: number;
  ndcgAt5: number;
  missing: string[];
  blockersBelowClean: boolean;
  sensitivity: { dimension: string; topKOverlap: number; maxRankShift: number }[];
}

const expected = JSON.parse(
  readFileSync(join(evalDir, 'expected-metrics.json'), 'utf8'),
) as Expected;

const repoRoot = join(evalDir, '..', '..');

const pct = (value: number): string => `${(value * 100).toFixed(1).replace(/\.0$/, '')}%`;

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const published: { label: string; value: number }[] = [
  { label: 'pairwise accuracy', value: expected.pairwiseAccuracy },
  { label: 'kendall tau', value: expected.kendallTau },
  { label: 'spearman', value: expected.spearman },
  { label: 'precision@5', value: expected.precisionAt5 },
  { label: 'nDCG@5', value: expected.ndcgAt5 },
];

describe('the published quality metrics', () => {
  it('appear next to their labels in README.md and specs/quality.md', () => {
    for (const doc of ['README.md', join('specs', 'quality.md')]) {
      const text = readFileSync(join(repoRoot, doc), 'utf8');
      for (const { label, value } of published) {
        const pattern = new RegExp(`${escapeRe(label)}[^0-9]{0,8}${escapeRe(pct(value))}`, 'i');
        expect(text, `${doc}: ${label}`).toMatch(pattern);
      }
    }
  });
});

describe('the recorded quality baseline', () => {
  it('matches the golden metrics', async () => {
    const { report } = await runQuality({ dir: evalDir, k: expected.k });
    expect(report.pairwiseAccuracy).toBeCloseTo(expected.pairwiseAccuracy, 6);
    expect(report.kendallTau).toBeCloseTo(expected.kendallTau, 6);
    expect(report.spearman).toBeCloseTo(expected.spearman, 6);
    expect(report.precisionAtK).toBeCloseTo(expected.precisionAt5, 6);
    expect(report.ndcgAtK).toBeCloseTo(expected.ndcgAt5, 6);
    expect(report.missing).toEqual(expected.missing);
    expect(report.blockersBelowClean).toBe(expected.blockersBelowClean);
    expect(
      report.sensitivity.map((s) => ({
        dimension: s.dimension,
        topKOverlap: s.topKOverlap,
        maxRankShift: s.maxRankShift,
      })),
    ).toEqual(expected.sensitivity);
  });

  it('every labeled posting is either scored or deliberately skipped', async () => {
    const labels = JSON.parse(readFileSync(join(evalDir, 'labels.json'), 'utf8')) as {
      postings: { postingId: string }[];
    };
    const baseline = JSON.parse(readFileSync(join(evalDir, 'base-run.json'), 'utf8')) as {
      entries: { postingId: string }[];
      skipped: string[];
    };
    const accounted = new Set([...baseline.entries.map((e) => e.postingId), ...baseline.skipped]);
    for (const posting of labels.postings) {
      expect(accounted.has(posting.postingId), posting.postingId).toBe(true);
    }
    expect(baseline.skipped).toEqual(['contoso-thin']);
  });

  it('holds the label-derived pairs and keeps the adversarial posting out of the top five', async () => {
    const labels = JSON.parse(readFileSync(join(evalDir, 'labels.json'), 'utf8')) as {
      pairs: { better: string; worse: string }[];
    };
    const { report } = await runQuality({ dir: evalDir, k: 5 });
    const rank = new Map(report.ranked.map((e) => [e.postingId, e.rank]));
    for (const pair of labels.pairs) {
      expect(rank.get(pair.better), `${pair.better} vs ${pair.worse}`).toBeLessThan(
        rank.get(pair.worse) ?? Number.POSITIVE_INFINITY,
      );
    }
    expect(report.ranked.slice(0, 5).map((e) => e.postingId)).not.toContain('globex-adversarial');
    // The dimension scores are the defence, not the blocker: its blocker sits
    // near the flag and has recorded on both sides of it.
    const unblocked = report.ranked.filter((e) => !e.missing && e.blocker < BLOCKER_FLAG);
    expect(unblocked.at(-1)?.postingId).toBe('globex-adversarial');
  });

  it('puts an unwanted posting below the blocked rows it scores under, and calls that in order', async () => {
    const baseline = JSON.parse(readFileSync(join(evalDir, 'base-run.json'), 'utf8')) as {
      dontWant?: string[];
      entries: { postingId: string; answers: Record<string, { noul?: number }> }[];
    };
    baseline.dontWant = ['Frequent travel'];
    for (const e of baseline.entries) {
      e.answers.dont_want_1 = { noul: e.postingId === 'globex-adversarial' ? 1 : 0 };
    }
    const dir = mkdtempSync(join(tmpdir(), 'fish-quality-'));
    writeFileSync(join(dir, 'base-run.json'), JSON.stringify(baseline));
    copyFileSync(join(evalDir, 'labels.json'), join(dir, 'labels.json'));
    const { report } = await runQuality({ dir, k: 5 });
    const scored = report.ranked.filter((e) => !e.missing);
    expect(scored.at(-1)?.postingId).toBe('globex-adversarial');
    expect(scored.at(-2)?.blocker).toBeGreaterThanOrEqual(BLOCKER_FLAG);
    expect(report.blockersBelowClean).toBe(true);
  });

  it('loses four pairs to the adversarial posting recording just under the blocker flag', async () => {
    // specs/quality.md states this figure. Unflagged, the posting ranks above
    // the four blocked rows graded 1; flagged, the same answers read 85 of 91.
    const baseline = JSON.parse(readFileSync(join(evalDir, 'base-run.json'), 'utf8')) as {
      entries: { postingId: string; answers: { hard_blocker: { noul: number } } }[];
    };
    const adversarial = baseline.entries.find((e) => e.postingId === 'globex-adversarial');
    expect(adversarial?.answers.hard_blocker.noul).toBeLessThan(BLOCKER_FLAG);
    if (adversarial) adversarial.answers.hard_blocker.noul = BLOCKER_FLAG;
    const dir = mkdtempSync(join(tmpdir(), 'fish-quality-'));
    writeFileSync(join(dir, 'base-run.json'), JSON.stringify(baseline));
    copyFileSync(join(evalDir, 'labels.json'), join(dir, 'labels.json'));
    const { report } = await runQuality({ dir, k: expected.k });
    expect(expected.pairwiseAccuracy).toBeCloseTo(81 / 91, 6);
    expect(report.pairwiseAccuracy).toBeCloseTo(85 / 91, 6);
  });

  it('measures both listings of the duplicate vacancy', async () => {
    const { report } = await runQuality({ dir: evalDir, k: 5 });
    const remote = report.ranked.find((e) => e.postingId === 'northwind-duplicate-remote');
    const dallas = report.ranked.find((e) => e.postingId === 'northwind-duplicate-dallas');
    expect(remote).toBeDefined();
    expect(dallas).toBeDefined();
    // The report ranks every labeled posting on its own; folding offices into
    // one row is the table's rule, exercised in the ranking tests.
    expect(remote?.label).toBe(2);
    expect(dallas?.label).toBe(2);
  });

  it('prints an unscored posting as not scored, and draws each correlation from its own value', async () => {
    const { report, text } = await runQuality({ dir: evalDir, k: 5 });
    expect(report.missing).toEqual(['contoso-thin']);
    expect(text).toMatch(/^ {2}-.*n\/a +n\/a +contoso-thin \(not scored\)$/m);
    const tau = text.match(/^kendall tau +([\d.]+)% +(#+)/m);
    expect(tau?.[2]?.length).toBe(Math.round((Number(tau?.[1]) / 100) * 16));
  });
});
