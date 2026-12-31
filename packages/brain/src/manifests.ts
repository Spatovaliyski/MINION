import { manifestKind } from './languages.ts';
import { MAX_NAME } from './limits.ts';
import { oneLine } from './text.ts';
import type { Manifest } from './types.ts';

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Null for a broken file: imports through it then count as external. */
export function readManifest(path: string, text: string): Manifest | null {
  const kind = manifestKind(path);
  switch (kind) {
    case 'npm':
      return npm(text);
    case 'tsconfig':
      return tsconfig(text);
    case 'go': {
      const name = /^module[ \t]+"?([^\s"]{1,200})/m.exec(text)?.[1];
      return name ? { kind, name } : null;
    }
    case 'cargo': {
      const section = text.split(/^\[/m).find(part => part.startsWith('package]'));
      const name = section && /^name[ \t]*=[ \t]*"([\w-]{1,100})"/m.exec(section)?.[1];
      return name ? { kind, name } : null;
    }
    case 'godot':
      return { kind };
    case null:
      return null;
  }
}

function npm(text: string): Manifest | null {
  const json = parseJson(text);
  if (!json) return null;
  const main = entryOf(json['exports']) ?? json['module'] ?? json['main'];
  return {
    kind: 'npm',
    ...(typeof json['name'] === 'string' && json['name'].length <= 214 ? { name: json['name'] } : {}),
    ...(typeof json['description'] === 'string' ? { description: oneLine(json['description'], 300) } : {}),
    ...(typeof main === 'string' && main.length <= MAX_NAME ? { main } : {}),
  };
}

/** The file behind `import 'package'`, through the usual nesting of conditions. */
function entryOf(value: unknown): string | undefined {
  for (let depth = 0; depth < 5; depth++) {
    if (typeof value === 'string') return value;
    if (!isFields(value)) return undefined;
    value = value['.'] ?? value['source'] ?? value['import'] ?? value['default'] ?? value['types'];
  }
  return undefined;
}

function tsconfig(text: string): Manifest | null {
  const json = parseJson(withoutComments(text));
  const options = json && isFields(json['compilerOptions']) ? json['compilerOptions'] : null;
  if (!options) return null;
  const base = typeof options['baseUrl'] === 'string' ? options['baseUrl'] : null;
  const aliases: [string, string][] = [];
  if (isFields(options['paths'])) {
    for (const [pattern, targets] of Object.entries(options['paths']).slice(0, 100)) {
      for (const target of Array.isArray(targets) ? targets.slice(0, 5) : []) {
        if (typeof target !== 'string' || target.length > 200 || pattern.length > 200) continue;
        if (pattern.split('*').length > 2 || target.split('*').length > 2) continue;
        aliases.push([pattern, base ? `${base}/${target}` : target]);
      }
    }
  }
  if (base) aliases.push(['*', `${base}/*`]);
  return aliases.length > 0 ? { kind: 'tsconfig', aliases } : null;
}

function parseJson(text: string): Fields | null {
  try {
    const value: unknown = JSON.parse(text);
    return isFields(value) ? value : null;
  } catch {
    return null;
  }
}

/** tsconfig files allow comments and trailing commas. */
export function withoutComments(text: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      out += text.slice(from, i);
      const end = text[i + 1] === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 1;
      i = end <= 0 ? text.length : end;
      from = text[i] === '\n' ? i : i + 1;
    } else if (c === ',') {
      // Only the next character that isn't blank matters, and commas are rarely followed by long gaps.
      const next = /\S/.exec(text.slice(i + 1, i + 200))?.[0];
      if (next === '}' || next === ']') {
        out += text.slice(from, i);
        from = i + 1;
      }
    }
  }
  return out + text.slice(from);
}
