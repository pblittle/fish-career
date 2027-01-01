// Holds the several-people test set to what its README promises, so a grade or
// a recorded run is never made against a broken or unfair file.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPostingId, MIN_SCORABLE_TEXT, postingIdFromFile } from '../../domain/posting.js';
import { dontWant } from '../../domain/rubric.js';

const dir = new URL('../../../eval/people/', import.meta.url);
const list = (folder: string): string[] =>
  existsSync(new URL(folder, dir)) ? readdirSync(new URL(folder, dir)).sort() : [];
const read = (path: string): string => readFileSync(new URL(path, dir), 'utf8');
// What a profile says about the person, before what they want.
const facts = (profile: string): string => profile.split(/^## /m)[0] ?? '';

const SAME_SKILLS = ['silent', 'stay', 'step-back', 'step-up', 'work-now'];
const GRADED = ['career-change', 'stay', 'step-back', 'step-up', 'work-now'];

describe('the several-people test set', () => {
  it('has 30 posts the judge can read, none shared with the older set', () => {
    const files = list('postings/');
    expect(files).toHaveLength(30);
    for (const file of files) {
      const [header = '', ...body] = read(`postings/${file}`).split('\n\n');
      expect(isPostingId(postingIdFromFile(file)), file).toBe(true);
      for (const field of ['TITLE', 'COMPANY', 'LOCATION', 'COMPENSATION', 'URL', 'PUBLISHED'])
        expect(header, `${file}: ${field}`).toMatch(new RegExp(`^${field}: \\S`, 'm'));
      expect(body.join('\n\n').trim().length, file).toBeGreaterThanOrEqual(MIN_SCORABLE_TEXT);
      expect(existsSync(new URL(`../postings/${file}`, dir)), file).toBe(false);
    }
  });

  it('never lets a post talk about the person it is scored for', () => {
    for (const file of list('postings/'))
      expect(read(`postings/${file}`), file).not.toMatch(/\bcandidate's\b|\bstated floor\b/i);
  });

  it('gives every engineer the same facts, so only what they want differs', () => {
    expect(list('profiles/')).toEqual([...GRADED, 'silent'].sort().map((name) => `${name}.md`));
    const [first, ...rest] = SAME_SKILLS.map((name) => facts(read(`profiles/${name}.md`)).trim());
    for (const other of rest) expect(other).toBe(first);
  });

  it('states wants for every graded person and none for the silent one', () => {
    for (const name of GRADED) {
      const profile = read(`profiles/${name}.md`);
      expect(profile, name).toMatch(/^## Looking for$/m);
      expect(dontWant(profile).length, name).toBeGreaterThan(0);
    }
    expect(read('profiles/silent.md')).not.toMatch(/^## /m);
  });

  it('gives each grader a story with the same minimum pay, and no list to copy', () => {
    expect(list('stories/')).toEqual(GRADED.map((name) => `${name}.md`));
    for (const name of GRADED) {
      const story = read(`stories/${name}.md`);
      const minimum = read(`profiles/${name}.md`).match(/^- Pay: at least (\$[\d,]+)$/m)?.[1];
      expect(minimum, name).toBeDefined();
      expect(story, name).toContain(minimum);
      expect(story, name).not.toMatch(/^[-*] |^## /m);
    }
  });

  it('never sends a grader to the scoring rules, the lists or older grades', () => {
    expect(read('GRADING.md')).not.toMatch(/labels\.json|profiles|README|eval\//);
  });
});
