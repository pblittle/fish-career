import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { homePaths } from './home.js';
import { filePreferencesStore } from './preferences-store.js';

const home = () => homePaths(mkdtempSync(join(tmpdir(), 'fish-preferences-')));

describe('filePreferencesStore', () => {
  it('is empty when the file is missing', async () => {
    expect(await filePreferencesStore(home()).read()).toEqual([]);
  });

  it('keeps valid pairs as posting IDs and skips the rest', async () => {
    const paths = home();
    const pair = { better: 'a-1.txt', worse: 'b-1', source: 'line' };
    writeFileSync(paths.preferences, JSON.stringify({ preferences: [pair, { better: 'a-1' }] }));
    expect(await filePreferencesStore(paths).read()).toEqual([{ ...pair, better: 'a-1' }]);
  });

  it('reports a file it cannot read instead of calling it missing', async () => {
    const paths = home();
    for (const raw of ['{"preferences": [', '[]', 'null']) {
      writeFileSync(paths.preferences, raw);
      await expect(filePreferencesStore(paths).read()).rejects.toMatchObject({
        code: 'PREFERENCES_UNREADABLE',
      });
    }
  });
});
