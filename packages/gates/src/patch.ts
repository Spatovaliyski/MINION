/** The changed lines of one file, from a unified diff. */
export interface FileChanges {
  added: string[];
  removed: string[];
  /** The diff was cut off inside or before this file. */
  truncated: boolean;
}

/** Git quotes paths with quotes, backslashes or control characters as C strings, bytes as octal. */
const unquote = (quoted: string): string => {
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11 };
  for (const [, octal, escaped, plain] of quoted.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
    if (octal) bytes.push(parseInt(octal, 8));
    else if (escaped) bytes.push(escapes[escaped] ?? escaped.charCodeAt(0));
    else bytes.push(...Buffer.from(plain!));
  }
  return Buffer.from(bytes).toString('utf8');
};

const pathOf = (field: string): string => {
  const value = field.startsWith('"') ? unquote(field) : field.replace(/\t$/, '');
  return value.replace(/^[ab]\//, '');
};

/** For sections without ---/+++ lines, where both names in the header are the same. */
const headerPath = (header: string): string => {
  const rest = header.slice('diff --git '.length);
  const quoted = /("(?:[^"\\]|\\.)*")$/.exec(rest);
  if (quoted) return pathOf(quoted[1]!);
  return rest.slice(2, 2 + (rest.length - 5) / 2);
};

/** Keyed by the new path, or the old one for a deleted file. */
export const readPatch = (patch: string): Map<string, FileChanges> => {
  const files = new Map<string, FileChanges>();
  let header: string | null = null;
  let path = '';
  let added: string[] = [];
  let removed: string[] = [];
  let truncated = false;
  let inHunk = false;

  const finish = () => {
    if (header === null) return;
    const name = path || headerPath(header);
    const file = files.get(name) ?? { added: [], removed: [], truncated: false };
    // A file that changes its type has two sections.
    for (const line of added) file.added.push(line);
    for (const line of removed) file.removed.push(line);
    file.truncated ||= truncated;
    files.set(name, file);
  };

  for (const raw of patch.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      finish();
      [header, path, added, removed, truncated, inHunk] = [line, '', [], [], false, false];
    } else if (line.startsWith('\\ The rest of')) {
      truncated = true;
    } else if (line.startsWith('@@')) {
      inHunk = true;
    } else if (inHunk) {
      if (line.startsWith('+')) added.push(line.slice(1));
      else if (line.startsWith('-')) removed.push(line.slice(1));
    } else if (line.startsWith('rename to ')) {
      path = pathOf(line.slice(10));
    } else if (line.startsWith('+++ ') && line !== '+++ /dev/null') {
      path = pathOf(line.slice(4));
    } else if (line.startsWith('--- ') && line !== '--- /dev/null') {
      path ||= pathOf(line.slice(4));
    }
  }
  finish();
  return files;
};
