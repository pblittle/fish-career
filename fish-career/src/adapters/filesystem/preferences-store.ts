import { ApplicationError } from '../../domain/errors.js';
import { postingIdFromFile } from '../../domain/posting.js';
import type { Preference } from '../../domain/preferences.js';
import type { PreferencesStore } from '../../ports/stores.js';
import { type HomePaths, readJsonFile } from './home.js';

const isPreference = (v: unknown): v is Preference => {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.better === 'string' && typeof p.worse === 'string' && typeof p.source === 'string'
  );
};

// Preferences files written before stable IDs name filenames; normalize to
// posting IDs at the boundary so the use case speaks one vocabulary.
export const filePreferencesStore = (paths: HomePaths): PreferencesStore => ({
  async read(): Promise<Preference[]> {
    const file = readJsonFile(paths.preferences);
    if (file.status === 'missing') return [];
    const parsed = file.status === 'ok' ? (file.value as { preferences?: unknown } | null) : null;
    if (!Array.isArray(parsed?.preferences)) {
      throw new ApplicationError(
        'PREFERENCES_UNREADABLE',
        `The preferences at ${paths.preferences} could not be read: the file must be JSON with a "preferences" list.`,
      );
    }
    return parsed.preferences.filter(isPreference).map((p) => ({
      better: postingIdFromFile(p.better),
      worse: postingIdFromFile(p.worse),
      source: p.source,
    }));
  },
});
