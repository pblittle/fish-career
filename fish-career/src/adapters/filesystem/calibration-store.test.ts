import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CalibrationRecord } from '../../domain/calibration.js';
import { fileCalibrationStore } from './calibration-store.js';
import { homePaths } from './home.js';

const setup = () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'fish-calibrations-')));
  mkdirSync(paths.calibrations, { recursive: true });
  return { paths, store: fileCalibrationStore(paths) };
};

const record: CalibrationRecord = {
  at: '2026-09-25T12:00:00.000Z',
  postingIds: ['a-1', 'b-1'],
  humanRanking: ['b-1', 'a-1'],
  rho: 1,
  rows: [],
  profileHash: 'abc',
  rubric: 2,
  model: 'jev-1',
};

describe('fileCalibrationStore', () => {
  it('has nothing on record and nothing pending in a new home', async () => {
    const { store } = setup();
    expect(await store.latest()).toBeNull();
    expect(await store.readPending()).toBeNull();
  });

  it('round-trips a record with what it was made against, and a pending slice', async () => {
    const { store } = setup();
    const pending = { postingIds: ['a-1', 'b-1'], seed: 7, startedAt: record.at };
    await store.save({ ...record, at: '2026-09-24T12:00:00.000Z', rho: 0 });
    await store.save(record);
    await store.savePending(pending);
    expect(await store.latest()).toEqual(record);
    expect(await store.readPending()).toEqual(pending);
  });

  it('names a damaged file instead of reading past it or calling it missing', async () => {
    const { paths, store } = setup();
    await store.save(record);
    writeFileSync(join(paths.calibrations, '2026-10-01.json'), '{"at": ');
    await expect(store.latest()).rejects.toMatchObject({
      code: 'CALIBRATIONS_UNREADABLE',
      message: expect.stringContaining('2026-10-01.json'),
    });
    writeFileSync(paths.calibrationPending, '{}');
    await expect(store.readPending()).rejects.toMatchObject({ code: 'CALIBRATIONS_UNREADABLE' });
  });
});
