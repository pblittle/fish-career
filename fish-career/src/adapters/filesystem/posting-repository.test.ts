import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPostingId, type Posting, postingIdOf } from '../../domain/posting.js';
import { filePostingRepository } from './posting-repository.js';

const posting: Posting = {
  key: 'ashby:acme:xyz',
  title: 'Staff Engineer',
  location: 'Remote - US',
  workplace: 'Remote',
  remote: true,
  comp: '$200K - $250K',
  url: 'https://jobs.ashbyhq.com/acme/xyz',
  date: '2026-09-01T00:00:00Z',
  text: 'The role body.',
};

const dir = () => mkdtempSync(join(tmpdir(), 'fish-postings-'));

describe('postingIdOf', () => {
  it('sanitizes company and key into a safe ID', () => {
    expect(postingIdOf('Scale AI', 'gh:scaleai:123')).toBe('scale-ai-123');
  });

  it('collapses punctuation runs and trims edges', () => {
    expect(postingIdOf("Bob's -- Shop!!", 'lever:x:abc/def')).toBe('bob-s-shop-abc-def');
  });

  it('falls back to the whole key when it has no colon', () => {
    expect(postingIdOf('Acme', 'weird key')).toBe('acme-weird-key');
  });

  it('keeps apart two postings whose keys have no Latin letter or digit', () => {
    for (const company of ['Acme', '任天堂']) {
      const ids = ['営業', '開発'].map((title) => postingIdOf(company, `ashby:x:${title}`));
      expect(new Set(ids).size).toBe(2);
      expect(ids.every(isPostingId)).toBe(true);
    }
  });
});

describe('filePostingRepository', () => {
  it('lists what it saved for an employer named in another script', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    expect(await repo.save('任天堂', posting)).toBe('xyz');
    // Written before the ID left the empty name out.
    writeFileSync(join(d, '-0a1b.txt'), 'TITLE: Older\n\nBody\n');
    expect((await repo.list()).map((r) => r.id)).toEqual(['-0a1b', 'xyz']);
  });

  it('writes a header the parser reads, plus the body, and returns a stable ID', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    const id = await repo.save('Acme Corp', posting);
    expect(id).toBe('acme-corp-xyz');
    const content = readFileSync(join(d, 'acme-corp-xyz.txt'), 'utf8');
    expect(content).toMatch(/^TITLE: Staff Engineer$/m);
    expect(content).toMatch(/^COMPANY: Acme Corp$/m);
    expect(content).toMatch(/^LOCATION: Remote - US \(Remote\)$/m);
    expect(content).toMatch(/^COMPENSATION: \$200K - \$250K$/m);
    expect(content).toMatch(/^URL: https:\/\/jobs\.ashbyhq\.com\/acme\/xyz$/m);
    expect(content).toMatch(/^PUBLISHED: 2026-09-01T00:00:00Z$/m);
    expect(content.trimEnd().endsWith('The role body.')).toBe(true);
  });

  it('says "not stated" when the board gives no comp', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    const id = await repo.save('Acme', { ...posting, comp: '' });
    expect(readFileSync(join(d, `${id}.txt`), 'utf8')).toMatch(/^COMPENSATION: not stated$/m);
  });

  it('keeps the category of a board that states one, and adds no line for one that does not', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    const id = await repo.save('Acme', { ...posting, category: 'engineering' });
    expect(readFileSync(join(d, `${id}.txt`), 'utf8')).toMatch(/^CATEGORY: engineering$/m);
    await repo.save('Acme', posting);
    expect(readFileSync(join(d, `${id}.txt`), 'utf8')).not.toContain('CATEGORY');
  });

  it('lists records parsed back from their headers, sorted by ID', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    await repo.save('Acme Corp', posting);
    await repo.save('Beta', { ...posting, key: 'gh:beta:1', title: 'Beta Role' });
    const records = await repo.list();
    expect(records.map((r) => r.id)).toEqual(['acme-corp-xyz', 'beta-1']);
    expect(records[0]).toMatchObject({
      title: 'Staff Engineer',
      company: 'Acme Corp',
      compensation: '$200K - $250K',
    });
    expect(records[0]?.text).toContain('The role body.');
  });

  it('gets by ID and returns null for a miss', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    const id = await repo.save('Acme', posting);
    expect((await repo.get(id))?.title).toBe('Staff Engineer');
    expect(await repo.get('nope')).toBeNull();
  });

  it('refuses an ID that could name a file outside the postings directory', async () => {
    const root = dir();
    const cache = join(root, 'postings');
    mkdirSync(cache);
    writeFileSync(join(root, 'canary.txt'), 'CANARY-CONTENT');
    const repo = filePostingRepository(cache);
    expect(await repo.get('../../canary')).toBeNull();
    expect(await repo.get('../canary')).toBeNull();
    expect(readFileSync(join(root, 'canary.txt'), 'utf8')).toContain('CANARY-CONTENT');
    const id = await repo.save('Acme', posting);
    expect((await repo.get(id))?.title).toBe('Staff Engineer');
  });

  it('reads a legacy .md posting by ID', async () => {
    const d = dir();
    writeFileSync(join(d, 'legacy.md'), 'TITLE: Old\nCOMPANY: Acme\n\nbody');
    expect((await filePostingRepository(d).get('legacy'))?.title).toBe('Old');
  });

  it('keeps a line break in a board value from writing header lines of its own', async () => {
    const repo = filePostingRepository(dir());
    const title = 'Engineer\nCOMPANY: Forged\nURL: https://evil.test';
    const id = await repo.save('Acme', { ...posting, title });
    expect(await repo.get(id)).toMatchObject({
      title: 'Engineer COMPANY: Forged URL: https://evil.test',
      company: 'Acme',
      url: posting.url,
    });
  });

  it('reads fields from the header only, never from a matching line in the body', async () => {
    const d = dir();
    writeFileSync(join(d, 'hand-made.txt'), 'TITLE: Role\r\n\r\nCOMPANY: From the body\r\n');
    expect(await filePostingRepository(d).get('hand-made')).toMatchObject({
      title: 'Role',
      company: '',
    });
  });

  it('strips control characters from a file already in the cache', async () => {
    const d = dir();
    writeFileSync(
      join(d, 'acme-1.txt'),
      'TITLE: \u001b[31mRed\u0007\u202e\n\nBody\u001b[2J\ttext\n',
    );
    const [record] = await filePostingRepository(d).list();
    expect(record?.title).toBe('[31mRed');
    expect(record?.text).toBe('TITLE: [31mRed\n\nBody[2J\ttext\n');
  });

  it('lists only names that are posting IDs, and names a file it cannot read', async () => {
    const d = dir();
    const repo = filePostingRepository(d);
    await repo.save('Acme', posting);
    writeFileSync(join(d, 'Upper Case.txt'), 'TITLE: Unreachable');
    expect((await repo.list()).map((r) => r.id)).toEqual(['acme-xyz']);
    mkdirSync(join(d, 'a-folder.txt'));
    await expect(repo.list()).rejects.toThrow('postings/a-folder.txt could not be read');
  });

  it('lists nothing for a directory that does not exist yet', async () => {
    expect(await filePostingRepository(join(dir(), 'missing')).list()).toEqual([]);
  });
});
