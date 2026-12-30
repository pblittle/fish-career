import { readFileSync } from 'node:fs';
import type { ProfileStore } from '../../ports/stores.js';
import { type HomePaths, writeFileAtomic } from './home.js';

export const fileProfileStore = (paths: HomePaths): ProfileStore => {
  const read = (): string => {
    try {
      return readFileSync(paths.profile, 'utf8');
    } catch (err) {
      // Only a missing file is no profile. One that is there and cannot be
      // read must not be written over: there would be nothing to keep.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw err;
    }
  };
  return {
    async read(): Promise<string> {
      return read();
    },
    async write(content: string): Promise<void> {
      const previous = read();
      // Writing the same text twice must not push the older one out.
      if (previous.trim() && previous !== content) writeFileAtomic(paths.profileBackup, previous);
      writeFileAtomic(paths.profile, content);
    },
  };
};
