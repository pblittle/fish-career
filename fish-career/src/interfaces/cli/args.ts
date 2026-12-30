// The command line's grammar: every command, the words and flags it takes, and
// one parser that refuses everything else. A flag fish does not know, or a word
// left over, is a mistake to report: a command that ran anyway could score the
// whole cache or act on another company.

import { type ParseArgsConfig, parseArgs } from 'node:util';

interface Command {
  usage: string;
  about: string;
  // How many words it takes besides its flags. None unless it says so.
  words?: readonly [min: number, max: number];
  options?: ParseArgsConfig['options'];
}

const ANY = Number.POSITIVE_INFINITY;

export const COMMANDS: Record<string, Command> = {
  'profile get': { usage: 'fish profile get', about: 'print your profile' },
  'profile set': {
    usage: 'fish profile set <path>',
    about: 'replace it; every score is made against it',
    words: [1, 1],
  },
  'watchlist list': { usage: 'fish watchlist list', about: 'the companies fish polls' },
  'watchlist probe': {
    usage: 'fish watchlist probe <slug>',
    about: 'which job boards carry a company',
    words: [1, 1],
  },
  'watchlist add': {
    usage: 'fish watchlist add <url> [name] | add <name> <provider> <slug>',
    about: '',
    words: [1, ANY],
  },
  'watchlist remove': { usage: 'fish watchlist remove <name>', about: '', words: [1, ANY] },
  fetch: {
    usage: 'fish fetch [--company X]... [--days N | --all]',
    about: 'cache new remote postings',
    options: {
      company: { type: 'string', multiple: true },
      days: { type: 'string' },
      all: { type: 'boolean' },
    },
  },
  triage: {
    usage: 'fish triage [--rescore] [postingId...] | --saved',
    about: 'score what is new; --saved reprints the ranking, free',
    words: [0, ANY],
    options: { rescore: { type: 'boolean' }, saved: { type: 'boolean' } },
  },
  'postings list': { usage: 'fish postings list', about: 'everything in the cache' },
  'postings read': {
    usage: 'fish postings read <postingId>',
    about: 'the full posting, with its link',
    words: [1, 1],
  },
  'postings explain': {
    usage: 'fish postings explain <postingId> [--dry-run]',
    about: 'what each number means; one judge call',
    words: [1, 1],
    options: { 'dry-run': { type: 'boolean' } },
  },
  arrivals: { usage: 'fish arrivals', about: 'postings waiting for your grade' },
  'arrivals grade': {
    usage: 'fish arrivals grade <postingId> <0|1|2|3>',
    about: '3 is act on it now, 0 is should not surface',
    words: [2, 2],
  },
  'arrivals summary': {
    usage: 'fish arrivals summary',
    about: 'how often fish surfaced something worth a look',
  },
  evaluate: { usage: 'fish evaluate', about: 'hold the ranking to preferences.json' },
  'calibrate start': {
    usage: 'fish calibrate start [--count N] [--seed N]',
    about: 'draw postings for you to rank blind',
    options: { count: { type: 'string' }, seed: { type: 'string' } },
  },
  'calibrate submit': {
    usage: 'fish calibrate submit <number...>',
    about: 'your order, best first, by slice number or ID',
    words: [1, ANY],
  },
  'calibrate reuse': { usage: 'fish calibrate reuse', about: 'print the drawn slice again' },
  'calibrate rescore': {
    usage: 'fish calibrate rescore',
    about: 'measure your last order against the judge now',
  },
  quality: {
    usage: 'fish quality [--k N] [--json]',
    about: 'ranking quality on the labeled dataset, offline',
    options: { k: { type: 'string' }, json: { type: 'boolean' } },
  },
  recall: {
    usage: 'fish recall <url...>',
    about: 'how far postings found elsewhere got in fish',
    words: [1, ANY],
  },
};

const section = (title: string, names: string[]): string =>
  [
    `${title}:`,
    ...Object.entries(COMMANDS)
      .filter(([name]) => names.includes(name.split(' ')[0] ?? ''))
      .map(([, c]) => `  ${c.usage.padEnd(50)}${c.about}`.trimEnd()),
  ].join('\n');

export const USAGE = `fish.career: local-first job search — an MCP server and CLI
that rank postings against your profile, explain every score, and measure the
ranking against your own judgment.

${section('Set up', ['profile', 'watchlist'])}

${section('Every day', ['fetch', 'triage', 'postings', 'arrivals'])}

${section('Measure the ranking', ['evaluate', 'calibrate', 'quality', 'recall'])}

fish with no command starts the MCP server over stdio, which is what hosts run.
fish --version prints the version, and fish --help prints this.

State lives in FISH_HOME (default ~/.config/fish); the package holds none.`;

// Asked for anywhere, help is never a run: `fish triage --help` must not score.
export const wantsHelp = (argv: string[]): boolean =>
  argv[0] === 'help' || argv.some((a) => a === '--help' || a === '-h');

export interface Flags {
  company?: string[];
  days?: string;
  all?: boolean;
  rescore?: boolean;
  saved?: boolean;
  'dry-run'?: boolean;
  count?: string;
  seed?: string;
  k?: string;
  json?: boolean;
}

export type Parsed =
  | { ok: true; command: string; words: string[]; flags: Flags }
  | { ok: false; message: string };

const usageOf = (commands: (Command | undefined)[]): string =>
  `Usage: ${commands.map((c) => c?.usage).join('\n       ')}`;

export const parseCommand = (argv: string[]): Parsed => {
  const [name = '', ...rest] = argv;
  const group = Object.keys(COMMANDS).filter((c) => c === name || c.startsWith(`${name} `));
  if (group.length === 0) {
    return { ok: false, message: name ? `Unknown command: ${name}.\n\n${USAGE}` : USAGE };
  }

  // A bare group is the command of that name, or its reading half.
  const nested = group.some((c) => c !== name);
  const sub = nested && !rest[0]?.startsWith('-') ? rest.shift() : undefined;
  const command =
    sub !== undefined
      ? `${name} ${sub}`
      : group.find((c) => c === name || c === `${name} list` || c === `${name} get`);
  const spec = command === undefined ? undefined : COMMANDS[command];
  if (command === undefined || spec === undefined) {
    const unknown = command === undefined ? '' : `Unknown command: ${command}.\n`;
    return { ok: false, message: `${unknown}${usageOf(group.map((c) => COMMANDS[c]))}` };
  }

  const refuse = (problem: string): Parsed => ({
    ok: false,
    message: `${problem}${usageOf([spec])}`,
  });
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      options: spec.options ?? {},
      strict: true,
      allowPositionals: true,
    });
    const [min, max] = spec.words ?? [0, 0];
    // An empty first word is an unset shell variable, not a name.
    if (positionals.length < min || positionals[0]?.trim() === '') return refuse('');
    if (positionals.length > max) {
      return refuse(`Unexpected: ${positionals.slice(max).join(' ')}.\n`);
    }
    return { ok: true, command, words: positionals, flags: values as Flags };
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    // Node's own advice about `--` is long; only an old posting ID needs it.
    const said = code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? message.split('. ')[0] : message;
    const dashed = /^Unknown option '-[^-]/.test(message)
      ? ' An ID that starts with - goes last, after --, as in: fish postings read -- -9zz'
      : '';
    return refuse(`${said?.replace(/\.?$/, '.')}${dashed}\n`);
  }
};
