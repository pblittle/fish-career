// Where fish reads and writes. Everything hangs off one home directory so the
// npm package itself stays stateless; the default is ~/.config/fish and
// FISH_HOME overrides it for tests, worktrees, and private state checkouts.
// The paths are built by function, not at import, so a test or a second
// workspace can point at its own home without module-load order games.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface HomePaths {
  home: string;
  profile: string;
  profileBackup: string;
  watchlist: string;
  preferences: string;
  skipTitles: string;
  postings: string;
  env: string;
  state: string;
  ledger: string;
  traces: string;
  seen: string;
  verdicts: string;
  calibrations: string;
  calibrationPending: string;
}

// An empty value counts as unset: taken literally, it is the current directory.
export const defaultHome = (): string =>
  process.env.FISH_HOME || join(homedir(), '.config', 'fish');

export const homePaths = (home: string): HomePaths => {
  const state = join(home, 'state');
  return {
    home,
    profile: join(home, 'fish.md'),
    profileBackup: join(home, 'fish.md.bak'),
    watchlist: join(home, 'watchlist.json'),
    preferences: join(home, 'preferences.json'),
    skipTitles: join(home, 'skip-titles.txt'),
    postings: join(home, 'postings'),
    env: join(home, '.env'),
    state,
    ledger: join(state, 'scored.json'),
    traces: join(state, 'traces.jsonl'),
    seen: join(state, 'seen.json'),
    verdicts: join(state, 'verdicts.json'),
    calibrations: join(state, 'calibrations'),
    calibrationPending: join(state, 'calibration-pending.json'),
  };
};

export const ensureHome = (paths: HomePaths): void => {
  mkdirSync(paths.postings, { recursive: true });
  mkdirSync(paths.state, { recursive: true });
};

export const loadEnv = (paths: HomePaths): void => {
  try {
    process.loadEnvFile(paths.env);
  } catch {
    // No .env in the config dir; the key may be in the environment.
  }
};

export type JsonFile = { status: 'ok'; value: unknown } | { status: 'missing' | 'unreadable' };

// A missing file is empty; a file that is there and cannot be read or parsed is
// damage its owner must hear about.
export const readJsonFile = (path: string): JsonFile => {
  try {
    return { status: 'ok', value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    return { status: missing ? 'missing' : 'unreadable' };
  }
};

// Write-to-temp-then-rename: a crash mid-write leaves the old file intact
// instead of a truncated one. rename(2) is atomic on one disk.
export const writeFileAtomic = (path: string, data: string): void => {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
};

export const writeJson = (path: string, value: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileAtomic(path, JSON.stringify(value, null, 2));
};

// A key is usable when it is present, is not the .env.example placeholder,
// and is not an unresolved secret reference such as `op://vault/item/field`.
// A reference reaches the process when the tool that resolves it (for
// 1Password, `op run`) was skipped; sent as a bearer token it would fail
// every posting with a 401, so it counts as no key instead.
export const isUsableApiKey = (value: string | undefined): boolean => {
  const key = value?.trim() ?? '';
  if (key === '' || key.includes('your-key')) return false;
  return !/^[a-z][a-z0-9+.-]*:\/\//i.test(key);
};

export const hasApiKey = (): boolean => isUsableApiKey(process.env.TYPESAFE_API_KEY);
