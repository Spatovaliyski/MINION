import type { DiffFile, ProjectConfig, ReviewFlag } from '@orc/contracts';
import picomatch from 'picomatch';
import { findCalled } from './called.ts';
import { gateFlagOf } from './gateScripts.ts';
import { readPatch } from './patch.ts';
import { canHoldTests, isTestFile, testChanges } from './tests.ts';

/** On Windows, CLAUDE~1 can be another name of .claude, and nobody can tell from the text which folder it is. */
const SHORT_NAME = /(^|\/)[^/]*~\d+(\.[^/]*)?(\/|$)/;

/**
 * Windows and macOS file systems ignore case, and macOS may hand out accented names decomposed,
 * so neither may get a change past a pattern.
 */
const protectedMatcher = (patterns: string[]) => {
  const globs = patterns.flatMap(pattern => {
    const glob = pattern.normalize('NFC').replace(/^(\.\/|\/)+/, '');
    // Folders can be called (admin) or [id], which would otherwise match admin and i.
    const literal = glob.replace(/[()[\]]/g, '\\$&');
    // A folder named on its own protects what is in it.
    return [...new Set([glob, literal])].flatMap(text => (text.endsWith('/') ? [`${text}**`] : [text, `${text}/**`]));
  });
  const matches = picomatch(globs, { dot: true, nocase: true });
  return (path: string) => SHORT_NAME.test(path) || matches(path.normalize('NFC'));
};

const ORDER: ReviewFlag['kind'][] = ['protected', 'gate_script_changed', 'check_settings_changed', 'tests_removed', 'tests_skipped', 'rule_maybe_outdated'];

/**
 * `patch` has to be the whole diff: all pages of `GitPort.diff` joined. `manifests` holds the text
 * of each package.json by its path, as the base branch has it. Without it, a file that only a
 * package.json script starts isn't flagged.
 */
export const findFlags = (files: DiffFile[], patch: string, config: ProjectConfig, manifests: ReadonlyMap<string, string> = new Map()): ReviewFlag[] => {
  const isProtected = protectedMatcher(config.protectedPaths);
  const called = findCalled(config, manifests);
  const changes = readPatch(patch);
  const found = new Map<string, ReviewFlag>();
  const flag = (kind: ReviewFlag['kind'], path: string) => found.set(`${kind}\0${path}`, { kind, path });

  for (const file of files) {
    const { path, oldPath, status } = file;
    const change = changes.get(path);
    const changedLines = file.added === null || file.added + (file.removed ?? 0) > 0;
    // Without all the lines, nothing can be ruled out. Fewer than Git counted means that a page is missing.
    const unseen =
      changedLines && (file.added === null || !change || change.truncated || change.added.length < file.added || change.removed.length < (file.removed ?? 0));

    for (const name of oldPath === null ? [path] : [path, oldPath]) {
      if (isProtected(name)) flag('protected', name);
      const kind = gateFlagOf(name, { file, change, unseen, called });
      if (kind) flag(kind, name);
    }

    const before = oldPath ?? path;
    if (isTestFile(before) && (status === 'D' || (status === 'R' && !isTestFile(path)))) flag('tests_removed', before);
    if (status === 'D') {
      if (unseen ? canHoldTests(path) : change && testChanges(path, change.added, change.removed).removed) flag('tests_removed', path);
    } else if (unseen) {
      if (canHoldTests(path)) {
        if (file.removed !== 0) flag('tests_removed', path);
        if (file.added !== 0) flag('tests_skipped', path);
      }
    } else if (change) {
      const tests = testChanges(path, change.added, change.removed);
      if (tests.removed) flag('tests_removed', path);
      if (tests.skipped) flag('tests_skipped', path);
    }
  }
  return [...found.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};
