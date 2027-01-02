// Packages meet only through @orc/contracts; the daemon wires them together.
// The web app may also use the framework-free @orc/graph-view, and with the desktop app @orc/video.
// Tests may also use @orc/platform and @orc/provider-fake.
import { globSync, readFileSync } from 'node:fs';

const errors = [];
for (const file of globSync('{packages,apps}/*/src/**/*.{ts,tsx}').map(f => f.replaceAll('\\', '/'))) {
  const [kind, name] = file.split('/');
  if (kind === 'apps' && name === 'daemon') continue;
  const isTest = /\.test\.tsx?$|__tests__|\/testing\//.test(file);
  const allowed = new Set(['contracts', name, ...(name === 'web' ? ['graph-view', 'video'] : []), ...(name === 'desktop' ? ['video'] : []), ...(isTest ? ['platform', 'provider-fake'] : [])]);
  const text = readFileSync(file, 'utf8');
  for (const [, target] of text.matchAll(/from ['"]@orc\/([\w-]+)/g)) {
    if (!allowed.has(target)) errors.push(`${file} imports @orc/${target}`);
  }
  if (/process\.platform/.test(text) && name !== 'platform' && !isTest) errors.push(`${file} uses process.platform; move it to packages/platform`);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('Package boundaries are clean.');
