import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isPostingId,
  type Posting,
  type PostingId,
  type PostingRecord,
  postingIdFromFile,
  printable,
} from '../../domain/posting.js';
import type { PostingRepository } from '../../ports/posting-repository.js';
import { writeFileAtomic } from './home.js';

const safe = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export const postingFile = (company: string, key: string): string =>
  `${safe(company)}-${safe(key.split(':').pop() ?? key)}.txt`;

// One header line per field, whatever the board sent: a line break in a title
// would otherwise start a header line of its own.
const line = (name: string, value: string): string =>
  `${name}: ${value.replace(/\s+/g, ' ').trim()}`;

const parse = (file: string, raw: string): PostingRecord => {
  const text = printable(raw);
  // The header ends at the first blank line, so the body cannot fill a field.
  const header = text.trimStart().split(/\n[ \t]*\n/, 1)[0] ?? '';
  const field = (name: string): string =>
    header.match(new RegExp(`^${name}: (.+)$`, 'm'))?.[1]?.trim() ?? '';
  return {
    id: postingIdFromFile(file),
    file,
    title: field('TITLE'),
    company: field('COMPANY'),
    location: field('LOCATION'),
    compensation: field('COMPENSATION'),
    url: field('URL'),
    published: field('PUBLISHED'),
    text,
  };
};

export const filePostingRepository = (dir: string): PostingRepository => ({
  async list(): Promise<PostingRecord[]> {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names
      .filter((f) => /\.(txt|md)$/i.test(f) && isPostingId(postingIdFromFile(f)))
      .sort()
      .map((file) => {
        try {
          return parse(file, readFileSync(join(dir, file), 'utf8'));
        } catch (err) {
          throw new Error(`postings/${file} could not be read: ${(err as Error).message}`);
        }
      });
  },
  async get(id: PostingId): Promise<PostingRecord | null> {
    if (!isPostingId(id)) return null;
    for (const ext of ['txt', 'md']) {
      try {
        return parse(`${id}.${ext}`, readFileSync(join(dir, `${id}.${ext}`), 'utf8'));
      } catch {
        // Try the next extension.
      }
    }
    return null;
  },
  async save(company: string, posting: Posting): Promise<PostingId> {
    const header = [
      line('TITLE', posting.title),
      line('COMPANY', company),
      line('LOCATION', `${posting.location}${posting.workplace ? ` (${posting.workplace})` : ''}`),
      line('COMPENSATION', posting.comp || 'not stated'),
      ...(posting.category ? [line('CATEGORY', posting.category)] : []),
      line('URL', posting.url),
      line('PUBLISHED', posting.date),
    ].join('\n');
    const file = postingFile(company, posting.key);
    writeFileAtomic(join(dir, file), `${header}\n\n${posting.text}\n`);
    return postingIdFromFile(file);
  },
});
