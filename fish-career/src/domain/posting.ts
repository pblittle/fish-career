// The posting, canonical shape. Providers flatten their board responses into
// this; the cache stores it as a header plus body; the judge reads it. The
// stable identifier is the file stem, so a posting keeps one ID across the
// ledger, traces, calibrations, and every surface.

export interface Posting {
  key: string;
  // Set by a board that lists many employers. A single employer's board
  // leaves it out, and the watchlist entry names the company.
  company?: string;
  title: string;
  // The kind of work, where the board sorts its postings by one.
  category?: string;
  location: string;
  workplace: string;
  remote: boolean;
  comp: string;
  url: string;
  date: string;
  text: string;
  detailUrl?: string;
}

// Text from outside, safe to print: no escape sequence can drive a terminal,
// and no bidirectional control can make a line read as something else. Newlines
// and tabs stay, and what a person can read is untouched.
export const printable = (text: string): string =>
  text.replace(/(?![\n\t])\p{Cc}|[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '');

export type PostingId = string;

// A leading "-" is a posting cached before an employer with no Latin letters
// in its name was left out of the ID.
export const isPostingId = (id: string): boolean => /^-?[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

// Company, then the board's own key for the job. An employer named in another
// script slugs to nothing, and then the key alone names the posting; a key that
// slugs to nothing is named by its hash, so two of them stay two postings.
export const postingIdOf = (company: string, key: string): PostingId => {
  const own = key.split(':').pop() ?? key;
  return [slug(company), slug(own) || postingHash(own)].filter(Boolean).join('-');
};
export const postingIdFromFile = (file: string): PostingId => file.replace(/\.(txt|md)$/i, '');

export const postingFileFromId = (id: PostingId): string => `${id}.txt`;

// The posting text a score was made against. Recorded per trace so a later
// re-scoring can tell whether the posting itself changed under the same ID.
export const postingHash = (text: string): string => {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (Math.imul(31, hash) + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

// A posting with less text than this cannot be scored meaningfully; the
// fetch engine asks the provider for its detail endpoint instead, and drops
// the posting as thin text if that comes back thin too.
export const MIN_SCORABLE_TEXT = 80;

export interface PostingRecord {
  id: PostingId;
  file: string;
  title: string;
  company: string;
  location: string;
  compensation: string;
  url: string;
  published: string;
  text: string;
}
