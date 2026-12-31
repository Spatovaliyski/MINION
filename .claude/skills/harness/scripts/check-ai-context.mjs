// Finds what is broken in the manual for agents. Prints one line for each problem and ends with 1.
import path from 'node:path';
import { exists, gitFiles, manualFiles, read, readRules, root } from './harness.mjs';

/** What MINION's own brief for a manual asks for, see `MANUAL_TASK`: every agent gets it with every request. */
const MAX_AGENTS_CHARS = 4_000;
/** Text in backticks that starts like this is a path of the repository. */
const REPO_PATH = /^(?:apps|packages|docs|scripts|\.ai|\.claude|\.github)\/[\w@./-]+$/;

const problems = [];
const known = gitFiles('ls-files', '-co', '--exclude-standard').filter(exists);

for (const file of [...manualFiles(), ...known.filter(name => name.startsWith('.claude/skills/harness/') && name.endsWith('.md') && !name.includes('/templates/'))]) {
  const prose = read(file).replace(/^```[\s\S]*?^```/gm, '');
  for (const [, target] of prose.replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/.test(target)) continue;
    if (/#L\d/.test(target)) problems.push(`${file}: "${target}" names a line. Name the file or symbol instead`);
    const place = path.relative(root, path.resolve(root, path.dirname(file), target.split('#')[0])).replaceAll('\\', '/');
    if (!exists(place)) problems.push(`${file}: the link "${target}" leads nowhere`);
  }
  for (const [, text] of prose.matchAll(/`([^`\n]+)`/g)) {
    if (REPO_PATH.test(text) && !exists(text)) problems.push(`${file}: \`${text}\` does not exist`);
  }
  if (/^\{\{|[^$]\{\{/m.test(prose)) problems.push(`${file}: a {{slot}} of a template was not filled in`);
}

const agents = read('AGENTS.md');
if (agents.length > MAX_AGENTS_CHARS) problems.push(`AGENTS.md has ${agents.length} characters. At most ${MAX_AGENTS_CHARS}: every agent gets it with every request`);
if (read('CLAUDE.md').trim() !== '@AGENTS.md') problems.push('CLAUDE.md should only say @AGENTS.md, or the two drift apart');

for (const rule of readRules()) {
  for (const problem of rule.problems) problems.push(`${rule.file}: ${problem}`);
  for (const { source, glob } of rule.paths) {
    if (!glob) problems.push(`${rule.file}: "${source}" is no usable path`);
    else if (!known.some(name => glob.matches(name))) problems.push(`${rule.file}: "${source}" matches no file`);
  }
  if (!agents.includes(path.basename(rule.file))) problems.push(`${rule.file}: AGENTS.md does not name it`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else console.log('The harness is consistent.');
