import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { homePaths } from './home.js';
import { fileProfileStore } from './profile-store.js';

describe('fileProfileStore', () => {
  it('keeps the profile it replaces, and writing the same text again does not lose it', async () => {
    const paths = homePaths(mkdtempSync(join(tmpdir(), 'fish-profile-')));
    const store = fileProfileStore(paths);
    await store.write('first');
    expect(existsSync(paths.profileBackup)).toBe(false);
    await store.write('second');
    await store.write('second');
    expect(await store.read()).toBe('second');
    expect(readFileSync(paths.profileBackup, 'utf8')).toBe('first');
  });

  it('refuses to read past, or write over, a profile it cannot read', async () => {
    const paths = homePaths(mkdtempSync(join(tmpdir(), 'fish-profile-')));
    const store = fileProfileStore(paths);
    expect(await store.read()).toBe('');
    mkdirSync(paths.profile);
    await expect(store.read()).rejects.toThrow('EISDIR');
    await expect(store.write('new')).rejects.toThrow('EISDIR');
  });
});
