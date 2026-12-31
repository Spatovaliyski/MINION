// Names the rules that a change may have made wrong, and source folders that no harness file names.
// Only a report: whether a rule still holds takes somebody who reads both.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { exists, git, gitFiles, manualFiles, read, readRules, root, setting } from './harness.mjs';

const firstOf = (...tries) => {
  for (const attempt of tries) {
    try {
      return attempt().trim();
    } catch {
      // This branch or remote doesn't exist here.
    }
  }
  return 'HEAD';
};

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const findStale = wanted => {
  const base = wanted ?? firstOf(() => git('merge-base', 'HEAD', 'origin/main'), () => git('merge-base', 'HEAD', 'main'));
  const added = gitFiles('ls-files', '--others', '--exclude-standard');
  // Without renames, so that the old name counts too: a rule may still name it.
  const changed = [...new Set([...gitFiles('diff', '--name-only', '--no-renames', base), ...added])];
  // Only code. A rule's own text, or a document that mentions a name, doesn't change what the name means.
  const lines = [
    ...git('diff', '-U0', '--no-renames', base, '--', 'apps', 'packages', 'scripts').split('\n').filter(line => /^[+-](?!\+\+ |-- )/.test(line)),
    ...added.filter(file => /^(?:apps|packages|scripts)\/.*\.(?:tsx?|mjs|scss|json)$/.test(file)).map(read),
  ].join('\n');

  const stale = readRules()
    // Whoever changed the rule as well has just looked at it.
    .filter(({ file }) => !changed.includes(file))
    .map(({ file, paths, symbols }) => ({
      file,
      because: [
        ...paths.flatMap(({ glob }) => (glob ? changed.filter(name => glob.matches(name)) : [])),
        ...symbols.filter(name => new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`).test(lines)),
      ],
    }))
    .filter(({ because }) => because.length > 0);

  const manual = manualFiles().map(read).join('\n');
  const unmapped = setting('source_roots')
    .split(/\s+/)
    .filter(folder => folder !== '' && exists(folder))
    .flatMap(folder => readdirSync(path.join(root, folder), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => `${folder}/${entry.name}`))
    .filter(folder => !new RegExp(`${escape(folder)}(?![\\w-])`).test(manual));

  return { base, stale, unmapped };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { base, stale, unmapped } = findStale(process.argv[2]);
  const list = items => (items.length > 0 ? items.map(item => `- ${item}`).join('\n') : '- none');
  const some = names => [...new Set(names)].slice(0, 4).map(name => `\`${name}\``).join(', ') + (new Set(names).size > 4 ? ' and more' : '');
  console.log(`Compared with ${base.slice(0, 12)}, with uncommitted work.

Rules to read again:
${list(stale.map(({ file, because }) => `${file}, because of ${some(because)}`))}

Source folders that no harness file names:
${list(unmapped)}`);
}
