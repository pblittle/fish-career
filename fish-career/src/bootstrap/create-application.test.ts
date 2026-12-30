// The composition root over a real home on disk: what it tells the operator
// when the home or a file in it is not usable.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApplicationFromHome } from './create-application.js';

const home = () => mkdtempSync(join(tmpdir(), 'fish-home-'));

afterEach(() => vi.restoreAllMocks());

describe('createApplicationFromHome', () => {
  it('names a home it cannot use, and the setting that moves it', () => {
    const file = join(home(), 'not-a-directory');
    writeFileSync(file, '');
    expect(() => createApplicationFromHome({ home: file, judge: null, loadDotEnv: false })).toThrow(
      `fish cannot use ${file} as its home`,
    );
  });

  it('says on stderr when it skips a malformed watchlist entry', async () => {
    const dir = home();
    const acme = { name: 'Acme', provider: 'ashby', slug: 'acme' };
    writeFileSync(
      join(dir, 'watchlist.json'),
      JSON.stringify({ companies: [acme, { name: 'Typo' }] }),
    );
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApplicationFromHome({ home: dir, judge: null, loadDotEnv: false });
    expect(await app.listWatchlist()).toEqual([acme]);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('1 malformed entry'));
  });
});
