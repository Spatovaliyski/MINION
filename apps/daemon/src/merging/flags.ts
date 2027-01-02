import { posix } from 'node:path';
import { isRulePath, MAX_RULE_BYTES, outdatedRules, type RuleFile } from '@orc/brain';
import type { ProjectConfig, ReviewFlag, Sha } from '@orc/contracts';
import type { Gates } from '@orc/gates';
import type { BlobReader, CommittedFile, CommittedFiles, Git } from '@orc/git';

const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
/** Far more than a manual should have. The rest is not looked at. */
const MAX_RULES = 200;
/**
 * About 6 million characters. Each page costs Git more time than the one before, and a large data
 * file would keep the queue waiting for half an hour. A file whose lines are missing is judged
 * with suspicion, so nothing gets past the flags this way.
 */
const MAX_PAGES = 100;
/** What a manual takes in with `@TESTS.md`, as Claude Code does, belongs to it. */
const IMPORT = /(?:^|[\s(])@([^\s`)]+)/g;
const isManual = (path: string): boolean => /(?:^|\/)(?:AGENTS|CLAUDE)(?:\.\w+)?\.md$/i.test(path);
const MAX_MANUAL_BYTES = 256 * 1024;
/** Claude Code follows as many steps. */
const MAX_STEPS = 5;
/** Flagged when the repository is a sparse checkout. */
export const SPARSE_FILE = '.git/info/sparse-checkout';

export interface FlagInput {
  rootPath: string;
  from: Sha;
  to: Sha;
  /** Where the rules come from: always a commit of the base branch, never one of the task. */
  base: Sha;
  config: ProjectConfig;
}

export type ReadFlags = (input: FlagInput) => Promise<ReviewFlag[]>;

/** By path. Without those that Git doesn't have. */
const textsOf = async (reader: BlobReader, files: readonly CommittedFile[], maxBytes: number): Promise<Map<string, string>> => {
  const texts = await Promise.all(files.map(async ({ path, blob }) => ({ path, bytes: await reader.read(blob, maxBytes) })));
  return new Map(texts.flatMap(({ path, bytes }) => (bytes ? [[path, Buffer.from(bytes).toString('utf8')] as const] : [])));
};

/** What in a change needs a closer look, judged by the complete diff, however long it is. */
export const createFlagReader = (parts: { git: Pick<Git, 'diff' | 'isSparse'>; committed: Pick<CommittedFiles, 'list' | 'open'>; gates: Pick<Gates, 'flags'> }): ReadFlags => {
  const { git, committed, gates } = parts;

  /** `manifests`: the scripts in them say which files a gate such as `pnpm test` really starts. */
  const readAt = async (rootPath: string, base: Sha): Promise<{ manifests: Map<string, string>; rules: RuleFile[]; imported: string[] }> => {
    const files = await committed.list(rootPath, base);
    const manifests = files.filter(({ path }) => /(?:^|\/)package\.json$/.test(path) && !/(?:^|\/)node_modules\//.test(path));
    const rules = files.filter(({ path }) => isRulePath(path)).slice(0, MAX_RULES);
    const manuals = files.filter(({ path }) => isManual(path)).slice(0, MAX_RULES);
    if (manifests.length + rules.length + manuals.length === 0) return { manifests: new Map(), rules: [], imported: [] };
    const reader = await committed.open(rootPath);
    try {
      const [manifestTexts, ruleTexts] = await Promise.all([textsOf(reader, manifests, MAX_MANIFEST_BYTES), textsOf(reader, rules, MAX_RULE_BYTES)]);
      const byPath = new Map(files.map(file => [file.path, file]));
      const imported = new Set<string>();
      let next = manuals;
      for (let steps = 0; next.length > 0 && steps < MAX_STEPS; steps++) {
        const found = [...(await textsOf(reader, next, MAX_MANUAL_BYTES))].flatMap(([path, text]) =>
          [...text.matchAll(IMPORT)].flatMap(([, name]) => [name!, name!.replace(/[.,;:!?'"]+$/, '')].map(given => posix.normalize(posix.join(posix.dirname(path), given)))),
        );
        next = [...new Set(found)].flatMap(path => (byPath.has(path) && !imported.has(path) ? [byPath.get(path)!] : [])).slice(0, MAX_RULES);
        for (const { path } of next) imported.add(path);
      }
      return { imported: [...imported], manifests: manifestTexts, rules: [...ruleTexts].map(([path, text]) => ({ path, text })) };
    } finally {
      await reader.close();
    }
  };

  return async ({ rootPath, from, to, base, config }) => {
    let page = await git.diff(rootPath, from, to);
    let { patch } = page;
    for (let pages = 1; page.nextCursor !== null && pages < MAX_PAGES; pages++) {
      page = await git.diff(rootPath, from, to, { cursor: page.nextCursor });
      patch += page.patch;
    }
    const { manifests, rules, imported } = await readAt(rootPath, base);
    const changed = page.files.flatMap(({ path, oldPath }) => (oldPath === null ? [path] : [path, oldPath]));
    const flags: ReviewFlag[] = [
      ...gates.flags(page.files, patch, config, manifests),
      ...outdatedRules(rules, changed).map(path => ({ kind: 'rule_maybe_outdated' as const, path })),
    ];
    // A test that isn't in the check folder can't fail, and any agent can switch this on.
    flags.push(...changed.filter(path => imported.includes(path) && !flags.some(flag => flag.kind === 'protected' && flag.path === path)).map(path => ({ kind: 'protected' as const, path })));
    return (await git.isSparse(rootPath)) ? [{ kind: 'protected', path: SPARSE_FILE }, ...flags] : flags;
  };
};
