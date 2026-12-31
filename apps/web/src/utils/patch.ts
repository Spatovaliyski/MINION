/** A line of a file that can be pointed at. `old` counts in the file as it was: only removed lines are there. */
export interface PatchPlace {
  path: string;
  side: 'old' | 'new';
  line: number;
}

/** `place` is null for everything around the code, such as headers. */
export type PatchLine = { kind: 'file' | 'hunk' | 'add' | 'del' | 'same' | 'meta'; text: string; place: PatchPlace | null };

/** Where a hunk starts and how many old and new lines follow its header. A missing count means one. */
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
/** Git puts a tab after a name with spaces, and quotes around one with special characters. A side without the file is /dev/null. */
const NAME = /^(?:---|\+\+\+) "?[ab]\/(.*?)"?\t?$/;

/**
 * Characters that change the order in which text is shown. In code they can make a line read
 * differently from what runs, so they are written out.
 */
const REORDERING = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const spellOut = (text: string) => text.replace(REORDERING, char => `<U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);

/**
 * Says what each line of a unified diff is, and where it belongs. Counts the lines of every hunk,
 * because the first character isn't enough: a removed line "-- x" looks like the header "--- x".
 */
export const parsePatch = (patch: string): PatchLine[] => {
  let path = '';
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  const lines = patch.replace(/\r?\n$/, '').split('\n');

  return lines.map((raw): PatchLine => {
    const line = raw.replace(/\r$/, '');
    const text = spellOut(line);
    // No line of a hunk begins like this, so the daemon has cut the one before because of its size.
    if (line.startsWith('diff --git ')) {
      path = '';
      oldLeft = 0;
      newLeft = 0;
      return { kind: 'file', text, place: null };
    }
    if (oldLeft > 0 || newLeft > 0) {
      // "\ No newline at end of file" counts for neither side.
      if (line.startsWith('\\')) return { kind: 'meta', text, place: null };
      if (line.startsWith('-')) {
        oldLeft--;
        return { kind: 'del', text, place: { path, side: 'old', line: oldLine++ } };
      }
      const place: PatchPlace = { path, side: 'new', line: newLine++ };
      newLeft--;
      if (line.startsWith('+')) return { kind: 'add', text, place };
      oldLeft--;
      oldLine++;
      return { kind: 'same', text, place };
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
      return { kind: 'hunk', text, place: null };
    }
    // The new name comes second and wins. A deleted file only has the old one.
    path = NAME.exec(line)?.[1] ?? path;
    return { kind: 'meta', text, place: null };
  });
};
