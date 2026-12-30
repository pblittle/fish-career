import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { homePaths } from './home.js';
import { fileWatchlistStore } from './watchlist-store.js';

const store = () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'fish-watchlist-')));
  return { paths, store: fileWatchlistStore(paths) };
};

const acme = { name: 'Acme', provider: 'ashby', slug: 'acme' };
const beta = { name: 'Beta', provider: 'greenhouse', slug: 'beta' };

describe('fileWatchlistStore.read', () => {
  it('is empty when no watchlist exists', async () => {
    expect(await store().store.read()).toEqual([]);
  });

  it('skips entries it cannot trust, says so, and keeps the rest', async () => {
    const { paths } = store();
    const said: string[] = [];
    const s = fileWatchlistStore(paths, (message) => said.push(message));
    writeFileSync(paths.watchlist, JSON.stringify({ companies: [acme, { name: 'Typo' }, beta] }));
    expect(await s.read()).toEqual([acme, beta]);
    expect(said).toEqual([`The watchlist at ${paths.watchlist} has 1 malformed entry, skipped.`]);
  });

  it('is empty for a watchlist with no companies in it', async () => {
    const { paths, store: s } = store();
    writeFileSync(paths.watchlist, JSON.stringify({ companies: [] }));
    expect(await s.read()).toEqual([]);
  });

  it('reports a file that does not parse, or holds no valid entry, instead of reading it as empty', async () => {
    const { paths, store: s } = store();
    for (const raw of ['{truncated', '[]', JSON.stringify({ companies: [{ name: 'Typo' }] })]) {
      writeFileSync(paths.watchlist, raw);
      await expect(s.read()).rejects.toMatchObject({ code: 'WATCHLIST_UNREADABLE' });
    }
  });
});

describe('fileWatchlistStore.update', () => {
  it('round-trips entries through a fresh file, and resolves to the entries before', async () => {
    const { store: s } = store();
    expect(await s.update(() => [acme])).toEqual([]);
    expect(await s.update((entries) => [...entries, beta])).toEqual([acme]);
    expect(await s.read()).toEqual([acme, beta]);
  });

  it('keeps every one of several changes made at once', async () => {
    const { store: s } = store();
    const names = ['a', 'b', 'c', 'd'];
    await Promise.all(
      names.map((name) => s.update((entries) => [...entries, { ...acme, name, slug: name }])),
    );
    expect((await s.read()).map((e) => e.name)).toEqual(names);
  });

  it('writes nothing when the change returns the entries it was given', async () => {
    const { paths, store: s } = store();
    const raw = JSON.stringify({ companies: [acme, { name: 'Typo' }] });
    writeFileSync(paths.watchlist, raw);
    await s.update((entries) => entries);
    expect(readFileSync(paths.watchlist, 'utf8')).toBe(raw);
  });

  it('writes atomically: no temp file is left beside the watchlist', async () => {
    const { paths, store: s } = store();
    await s.update(() => [acme]);
    expect(readdirSync(paths.home).filter((f) => f.includes('watchlist'))).toEqual([
      'watchlist.json',
    ]);
  });

  it('refuses to write over a file holding a malformed entry, and leaves it untouched', async () => {
    const { paths, store: s } = store();
    const raw = JSON.stringify({ companies: [acme, { name: 'Typo', slug: 'typo' }] });
    writeFileSync(paths.watchlist, raw);
    await expect(s.update(() => [acme, beta])).rejects.toThrow(/1 malformed entry; refusing/);
    expect(readFileSync(paths.watchlist, 'utf8')).toBe(raw);
  });

  it('refuses to write over a file it cannot parse', async () => {
    const { paths, store: s } = store();
    writeFileSync(paths.watchlist, '{truncated');
    await expect(s.update(() => [acme])).rejects.toThrow(/could not be read/);
    expect(readFileSync(paths.watchlist, 'utf8')).toBe('{truncated');
  });
});
