/**
 * Removes known secret formats before text is stored, sent or logged. It catches accidents, such
 * as an agent printing a .env file. It can't recognise a password that looks like a word.
 */
export const REDACTED = '[redacted]';

interface Format {
  prefix: string;
  /** Characters a secret of this kind consists of after its prefix, as a RegExp class. */
  chars: string;
  min: number;
}

const WORD = '[A-Za-z0-9_-]';
const FORMATS: Format[] = [
  { prefix: 'sk-', chars: WORD, min: 16 }, // Anthropic (sk-ant-) and OpenAI (sk-, sk-proj-)
  { prefix: 'orc_', chars: WORD, min: 30 }, // our own device and agent tokens
  { prefix: 'ghp_', chars: WORD, min: 20 },
  { prefix: 'gho_', chars: WORD, min: 20 },
  { prefix: 'ghu_', chars: WORD, min: 20 },
  { prefix: 'ghs_', chars: WORD, min: 20 },
  { prefix: 'ghr_', chars: WORD, min: 20 },
  { prefix: 'github_pat_', chars: WORD, min: 20 },
  { prefix: 'glpat-', chars: WORD, min: 16 },
  { prefix: 'npm_', chars: WORD, min: 30 },
  { prefix: 'xoxb-', chars: WORD, min: 16 },
  { prefix: 'xoxp-', chars: WORD, min: 16 },
  { prefix: 'xoxa-', chars: WORD, min: 16 },
  { prefix: 'AKIA', chars: '[A-Z0-9]', min: 16 },
  { prefix: 'ASIA', chars: '[A-Z0-9]', min: 16 },
  { prefix: 'AIza', chars: WORD, min: 30 },
  { prefix: 'sk_live_', chars: WORD, min: 16 },
  { prefix: 'rk_live_', chars: WORD, min: 16 },
  { prefix: 'eyJ', chars: '[A-Za-z0-9_.-]', min: 40 }, // JSON web tokens
  { prefix: 'Bearer ', chars: '[A-Za-z0-9_.~+/=-]', min: 20 },
];

const KEY_BEGIN = '-----BEGIN ';
const KEY_BLOCK = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g;
const KEY_HEADER = /^-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/;
/** What a header may look like while it is still arriving. */
const KEY_HEADER_PART = /^-----BEGIN [A-Z ]{0,53}-{0,5}$/;
const KEY_END = /-----END [A-Z ]{0,40}PRIVATE KEY-----/;

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A secret starts a word: "task-…" contains "sk-…" but isn't one. */
const START = '(?<![A-Za-z0-9])';
const SECRETS = new RegExp(`${START}(?:${FORMATS.map(f => `${escape(f.prefix)}${f.chars}{${f.min},}`).join('|')})`, 'g');
/** Runs to the end of the text, so the next piece may still belong to it. */
const GROWING = new RegExp(`${START}(?:${FORMATS.map(f => `${escape(f.prefix)}${f.chars}*`).join('|')})$`);
const STARTS_WORD = /[A-Za-z0-9]$/;

export const redact = (text: string): string => text.replace(KEY_BLOCK, REDACTED).replace(SECRETS, REDACTED);

/** The same for every string inside a JSON value. */
export const redactDeep = <T>(value: T): T => {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactDeep(item)])) as T;
  }
  return value;
};

const PREFIXES = [...FORMATS.map(f => f.prefix), KEY_BEGIN];
/** The most that is held back before the rest of a very long secret is dropped as it arrives. */
const MAX_HELD = 16 * 1024;

export interface StreamRedactor {
  /** Returns what is safe to show now. Text that might be the start of a secret waits for the next piece. */
  push(piece: string): string;
  /** The rest, once nothing more will come. */
  end(): string;
}

/** The pieces it returns join to what `redact` makes of the whole text, wherever the text was split. */
export const createStreamRedactor = (): StreamRedactor => {
  let held = '';
  /** The last character already passed on. It decides whether what follows starts a word. */
  let before = '';
  /** While a secret longer than MAX_HELD is still running: how to tell where it ends. */
  let dropping: ((text: string) => number) | null = null;

  /** Where the undecided tail starts, as an index in `text`. */
  const undecided = (text: string): number => {
    let from = text.length;
    const growing = GROWING.exec(text);
    if (growing) from = growing.index;
    for (const prefix of PREFIXES) {
      for (let length = Math.min(prefix.length - 1, text.length); length > 0; length--) {
        const at = text.length - length;
        if (at >= from) continue;
        const startsWord = prefix === KEY_BEGIN || !STARTS_WORD.test(text.slice(0, at));
        if (startsWord && text.endsWith(prefix.slice(0, length))) from = at;
      }
    }
    for (let at = text.indexOf(KEY_BEGIN); at !== -1; at = text.indexOf(KEY_BEGIN, at)) {
      const tail = text.slice(at);
      if (KEY_HEADER_PART.test(tail)) return Math.min(at, from);
      if (!KEY_HEADER.test(tail)) {
        at += 1;
        continue;
      }
      const end = KEY_END.exec(tail);
      if (!end) return Math.min(at, from);
      at += end.index + end[0].length;
      // The dashes that close a key look like the start of another one, and are not.
      if (from < at) from = at;
    }
    return from;
  };

  /** Nothing before `end` is undecided any more. */
  const release = (end: number): string => {
    const text = before + held.slice(0, end);
    const safe = redact(text);
    // `before` was shown already. It is never part of a secret, because it was decided then.
    const shown = safe.slice(before.length);
    held = held.slice(end);
    before = text.slice(-1);
    return shown;
  };

  const push = (piece: string): string => {
    held += piece;
    if (dropping) {
      const end = dropping(held);
      if (end === -1) {
        // Enough to recognise an end marker that arrives in two halves.
        held = held.slice(-100);
        return '';
      }
      held = held.slice(end);
      before = '';
      dropping = null;
    }
    const from = undecided(before + held) - before.length;
    if (from < 0) return '';
    let out = release(from);
    if (held.length > MAX_HELD) {
      const isKey = KEY_HEADER.test(held);
      const format = FORMATS.find(f => held.startsWith(f.prefix));
      const allowed = format && new RegExp(`^${format.chars}*`);
      dropping = isKey
        ? text => {
            const end = KEY_END.exec(text);
            return end ? end.index + end[0].length : -1;
          }
        : text => {
            const length = allowed?.exec(text)?.[0].length ?? 0;
            return length === text.length ? -1 : length;
          };
      held = isKey ? held.slice(-100) : '';
      out += REDACTED;
    }
    return out;
  };

  return {
    push,
    end: () => {
      if (dropping) return '';
      return release(held.length);
    },
  };
};
