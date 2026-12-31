/**
 * Reads the small part of YAML that front matter uses: `key: text` with or without quotes,
 * texts over several lines (`>`, `|` or indented) and lists (`[a, b]` or lines with a dash).
 * Anything nested deeper is left out.
 *
 * Not a YAML library on purpose. Skills are repository text, and a few thousand characters of
 * `? ` keep the `yaml` package busy for minutes. This reads every line once. It also accepts
 * descriptions with a colon in them, which people write and strict YAML refuses.
 */
export function readFields(yaml: string): Partial<Record<string, string | string[]>> {
  const fields = Object.create(null) as Record<string, string | string[]>;
  let key: string | null = null;
  let first = '';
  let more: string[] = [];
  const finish = (): void => {
    if (key !== null) fields[key] = valueOf(first, more);
  };
  for (const line of yaml.slice(0, MAX_LENGTH).split(/\r?\n/)) {
    const start = /^([A-Za-z_][\w-]{0,63})[ \t]*:(?:[ \t]+|$)/.exec(line);
    if (start) {
      finish();
      key = start[1]!.toLowerCase();
      first = line.slice(start[0].length).trim();
      more = [];
    } else if (line.trim() !== '' && !line.trimStart().startsWith('#')) more.push(line.trim());
  }
  finish();
  return fields;
}

const MAX_LENGTH = 20_000;

function valueOf(first: string, more: string[]): string | string[] {
  if (first === '' && more[0] !== undefined && /^-(?:\s|$)/.test(more[0])) {
    return more.filter(line => /^-\s/.test(line)).map(line => unquote(line.slice(1).trim()));
  }
  if (first.startsWith('[')) {
    const text = [first, ...more].join(' ').trim();
    return splitList(text.slice(1, text.endsWith(']') ? -1 : undefined)).map(item => unquote(item.trim()));
  }
  const isBlock = /^[>|][+-]?\d?$/.test(first);
  return unquote([...(isBlock || first === '' ? [] : [first]), ...more].join(' '));
}

function unquote(text: string): string {
  const quote = text[0];
  if ((quote !== '"' && quote !== "'") || text.length < 2 || !text.endsWith(quote)) return text;
  const inside = text.slice(1, -1);
  return quote === "'" ? inside.replaceAll("''", "'") : inside.replace(/\\(["\\])/g, '$1');
}

/** Braces may contain commas, so `src/{a,b}/**` stays in one piece. */
export function splitList(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth = Math.max(0, depth - 1);
    else if (text[i] === ',' && depth === 0) {
      items.push(text.slice(from, i));
      from = i + 1;
    }
  }
  items.push(text.slice(from));
  return items;
}
