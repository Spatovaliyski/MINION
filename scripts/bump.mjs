// Sets the version of the next release: `pnpm bump patch`, `minor`, `major` or a version such as
// 1.2.3. It only writes files. The tag that is pushed after them makes GitHub publish the release.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const PACKAGE = path.join(root, 'apps', 'desktop', 'package.json');
const DAEMON = path.join(root, 'apps', 'daemon', 'src', 'version.ts');
const PARTS = ['major', 'minor', 'patch'];

const wanted = process.argv[2] ?? '';
const text = readFileSync(PACKAGE, 'utf8');
const current = JSON.parse(text).version;
const numbers = current.split('.').map(Number);

const raised = part => numbers.map((number, index) => (index < part ? number : index === part ? number + 1 : 0)).join('.');
const next = PARTS.includes(wanted) ? raised(PARTS.indexOf(wanted)) : wanted;
if (!/^\d+\.\d+\.\d+$/.test(next)) {
  console.error(`Say patch, minor, major or a version such as 1.2.3. It is ${current} now.`);
  process.exit(1);
}
// Installed apps only take a higher version.
const isHigher = next.split('.').map(Number).reduce((order, number, index) => order || number - numbers[index], 0) > 0;
if (!isHigher) {
  console.error(`${next} is not higher than ${current}.`);
  process.exit(1);
}

const replace = (file, from, to) => {
  const before = readFileSync(file, 'utf8');
  if (!before.includes(from)) throw new Error(`${file} doesn't say ${from}`);
  writeFileSync(file, before.replace(from, to));
};
replace(DAEMON, `VERSION = '${current}'`, `VERSION = '${next}'`);
replace(PACKAGE, `"version": "${current}"`, `"version": "${next}"`);
console.log(`${current} -> ${next}. Commit both files, push them to main, then: git tag v${next} && git push origin v${next}`);
