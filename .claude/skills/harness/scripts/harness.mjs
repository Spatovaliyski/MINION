// What the scripts of this skill share. Rules are read with MINION's own code, so that the skill
// and the app never disagree about what a rule covers.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readFields } from '../../../../packages/brain/src/front-matter.ts';
import { compileGlob } from '../../../../packages/brain/src/glob.ts';
import { frontMatter } from '../../../../packages/brain/src/markdown.ts';
import { readSkill } from '../../../../packages/brain/src/skill-file.ts';

export const root = path.resolve(import.meta.dirname, '../../../..');

export const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
/** With -z, or Git puts quotes around names with special characters. */
export const gitFiles = (...args) => git(...args, '-z').split('\0').filter(Boolean);
export const exists = file => existsSync(path.join(root, file));
export const read = file => readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '');

const filesIn = folder => (exists(folder) ? readdirSync(path.join(root, folder), { recursive: true }).map(name => `${folder}/${name.replaceAll('\\', '/')}`) : []);
export const manualFiles = () => ['AGENTS.md', 'CLAUDE.md', 'TESTS.md', ...filesIn('.ai').filter(file => file.endsWith('.md'))].filter(exists);

export const readRules = () =>
  filesIn('.ai/rules')
    .filter(file => file.endsWith('.md'))
    .map(file => {
      const lines = read(file).split(/\r?\n/);
      const { globs, problems } = readSkill(file, lines);
      const symbols = readFields(frontMatter(lines).yaml ?? '').symbols ?? [];
      return { file, problems, symbols: [symbols].flat(), paths: globs.map(source => ({ source, glob: compileGlob(source) })) };
    });

export const setting = name => new RegExp(`^${name}=(.*)$`, 'm').exec(read('.ai/harness.conf'))?.[1].trim() ?? '';
