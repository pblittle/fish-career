import { describe, expect, it } from 'vitest';
import type { TriageRow } from './answers.js';
import { collapseVariants, rankRows, renderTable } from './ranking.js';

const tableRow = (
  postingId: string,
  composite: number,
  blocker = 0,
  over: Partial<TriageRow> = {},
): TriageRow => ({
  postingId,
  title: `Role ${postingId}`,
  company: 'Acme',
  composite,
  dims: {},
  blocker,
  ...over,
});

describe('rankRows', () => {
  it('sorts clean rows by composite, best first', () => {
    const rows = rankRows([tableRow('low', 0.4), tableRow('high', 0.9)]);
    expect(rows.map((r) => r.postingId)).toEqual(['high', 'low']);
  });

  it('demotes a blocker row below clean rows however high its composite', () => {
    const rows = rankRows([tableRow('blocked', 0.99, 0.8), tableRow('clean', 0.5)]);
    expect(rows.map((r) => r.postingId)).toEqual(['clean', 'blocked']);
  });

  it('demotes a job that likely includes something the profile does not want', () => {
    const travel = (probability: number) => ({
      dontWant: [
        { item: 'Weekend shifts', probability: 0.1 },
        { item: 'Frequent travel', probability },
      ],
    });
    const rows = rankRows([
      tableRow('travels', 0.99, 0, travel(0.75)),
      tableRow('stays', 0.6, 0, travel(0.74)),
      tableRow('clean', 0.5),
    ]);
    expect(rows.map((r) => r.postingId)).toEqual(['stays', 'clean', 'travels']);
  });

  it('sorts within the blocker class by composite', () => {
    const rows = rankRows([tableRow('bad-low', 0.3, 0.6), tableRow('bad-high', 0.8, 0.6)]);
    expect(rows.map((r) => r.postingId)).toEqual(['bad-high', 'bad-low']);
  });
});

describe('collapseVariants', () => {
  it('collapses one vacancy posted per office into one row naming the others', () => {
    const rows = collapseVariants([
      tableRow('la', 0.9, 0, { title: 'Deployed Architect (Remote)' }),
      tableRow('dal', 0.8, 0, { title: 'Deployed Architect (Dallas)', location: 'Dallas, TX' }),
      tableRow('ny', 0.7, 0, { title: 'Deployed Architect (New York)', location: 'New York, NY' }),
    ]);
    expect(rows).toMatchObject([
      { postingId: 'la', variants: ['Dallas', 'New York'], foldedIds: ['dal', 'ny'] },
    ]);
  });

  it('keeps two postings with the same bare title apart', () => {
    const rows = collapseVariants([
      tableRow('a', 0.9, 0, { title: 'Senior Backend Engineer', location: 'Remote' }),
      tableRow('b', 0.8, 0, { title: 'Senior Backend Engineer', location: 'Remote' }),
    ]);
    expect(rows.map((r) => r.postingId)).toEqual(['a', 'b']);
  });

  it('keeps apart two postings at the same office, and folds a third office once', () => {
    const at = (postingId: string, office: string, composite: number) =>
      tableRow(postingId, composite, 0, { title: `Engineer (${office})`, location: office });
    const rows = collapseVariants([
      at('ny-1', 'New York', 0.9),
      at('ny-2', 'New York', 0.8),
      at('dal', 'Dallas', 0.7),
    ]);
    expect(rows.map((r) => [r.postingId, r.foldedIds])).toEqual([
      ['ny-1', ['dal']],
      ['ny-2', undefined],
    ]);
  });

  it('keeps apart titles whose last words name the work, not the place', () => {
    const rows = collapseVariants([
      tableRow('be', 0.9, 0, { title: 'Engineer (Backend)', location: 'Remote (US)' }),
      tableRow('fe', 0.8, 0, { title: 'Engineer (Frontend)', location: 'Remote (US)' }),
      // "AI" is inside "Mumbai" as letters, not as a word.
      tableRow('ai', 0.7, 0, { title: 'Engineer (AI)', location: 'Mumbai' }),
      tableRow('blank', 0.6, 0, { title: 'Engineer ()', location: 'Remote (US)' }),
    ]);
    expect(rows).toHaveLength(4);
  });

  it('keeps distinct roles and distinct companies apart', () => {
    const rows = collapseVariants([
      tableRow('a', 0.9, 0, { title: 'Architect (Remote)' }),
      tableRow('b', 0.8, 0, { title: 'Engineer (Remote)' }),
      tableRow('c', 0.7, 0, { title: 'Architect (Remote)', company: 'Other' }),
    ]);
    expect(rows).toHaveLength(3);
  });

  it('keeps a bare base title separate from its region-labelled variants', () => {
    const rows = collapseVariants([
      tableRow('atl', 0.8, 0, { title: 'Deployed Engineer, Professional Services' }),
      tableRow('apac', 0.6, 0, { title: 'Deployed Engineer, Professional Services (APAC)' }),
    ]);
    expect(rows).toHaveLength(2);
  });
});

describe('renderTable', () => {
  const row: TriageRow = {
    postingId: 'acme-1',
    title: 'Platform Lead',
    company: 'Acme',
    composite: 0.812,
    dims: {
      skills: { value: 0.66, confidence: 0.4 },
      level: { value: 1, confidence: 0.9 },
      location: { value: 1, confidence: 0.9 },
      comp: { value: 0.5, confidence: 0.9 },
      domain: { value: 0.75, confidence: 0.9 },
      track: { value: 1, confidence: 0.9 },
    },
    blocker: 0.55,
  };

  it('flags low confidence with ? and says a high blocker is likely', () => {
    const out = renderTable([row]);
    expect(out).toContain('66%?');
    expect(out).toContain('100% ');
    expect(out).toContain('0.55  Acme: Platform Lead [acme-1]  <- likely blocker');
    expect(out).toContain('81%');
  });

  it('names what a job likely includes that the profile does not want', () => {
    const out = renderTable([
      {
        ...row,
        blocker: 0.1,
        dontWant: [
          { item: 'Frequent travel', probability: 0.92 },
          { item: 'Weekend shifts', probability: 0.2 },
        ],
      },
    ]);
    expect(out).toContain("[acme-1]  <- includes something you don't want");
    expect(out).toContain(
      "Acme: Platform Lead [acme-1] likely includes what you don't want: Frequent travel (92%).",
    );
    expect(out).not.toContain('Weekend shifts');
  });

  it('keeps every column in line and never cuts the posting', () => {
    const long = 'Staff Software Engineer, Distributed Storage and Query Infrastructure (Remote)';
    const out = renderTable([
      { ...row, composite: 1, title: long, postingId: 'acme-2' },
      { ...row, composite: 0.05, dims: {} },
    ]);
    const [header = '', first = '', second = ''] = out.split('\n');
    expect(first).toContain(`Acme: ${long} [acme-2]`);
    const starts = [first, second].map((l) => l.indexOf('Acme:'));
    expect(starts).toEqual([header.indexOf('posting'), header.indexOf('posting')]);
    // A percentage ends under the last letter of its heading, a flag one past it.
    const end = header.indexOf('skills') + 'skills'.length;
    expect(first.slice(end - 3, end + 1)).toBe('66%?');
    expect(second.slice(end - 3, end + 1)).toBe(' 0% ');
  });

  it('names the posting behind each folded office', () => {
    const out = renderTable([{ ...row, variants: ['Dallas'], foldedIds: ['acme-9'] }]);
    expect(out).toContain('is one vacancy; also posted at Dallas [acme-9].');
  });

  it('renders every scored dimension in the header', () => {
    const out = renderTable([row]);
    const header = out.split('\n')[0] ?? '';
    expect(header).toContain('skills');
    expect(header).toContain('domain');
    expect(header).toContain('track');
    expect(header.indexOf('domain')).toBeLessThan(header.indexOf('track'));
    expect(header.indexOf('track')).toBeLessThan(header.indexOf('blocker'));
  });
});
