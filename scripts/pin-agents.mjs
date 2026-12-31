// Sets which Claude Code and Codex MINION installs: `pnpm pin-agents 2.1.358 0.180.0`. It asks the
// npm registry for the checksums and sizes and writes them into packages/platform. Look at the
// change before you commit it: whatever is in that list gets started on people's computers.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const FILE = path.resolve(import.meta.dirname, '..', 'packages', 'platform', 'src', 'agentPackages.ts');
const REGISTRY = 'https://registry.npmjs.org';
const SYSTEMS = { 'windows-x64': 'win32-x64', 'windows-arm64': 'win32-arm64', 'macos-arm64': 'darwin-arm64', 'macos-x64': 'darwin-x64' };

const [claude, codex] = process.argv.slice(2);
if (![claude, codex].every(version => /^\d+\.\d+\.\d+$/.test(version ?? ''))) {
  console.error('Say both versions, first Claude Code and then Codex: pnpm pin-agents 2.1.358 0.180.0');
  process.exit(1);
}

const read = async (name, version) => {
  const answer = await fetch(`${REGISTRY}/${name}/${version}`);
  if (!answer.ok) throw new Error(`${name} ${version}: ${answer.status}`);
  const { dist } = await answer.json();
  if (!dist.tarball.startsWith(`${REGISTRY}/`) || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity)) throw new Error(`${name} ${version} has an unexpected address or checksum`);
  const first = await fetch(dist.tarball, { headers: { range: 'bytes=0-0' } });
  await first.arrayBuffer();
  const bytes = Number(/\/(\d+)$/.exec(first.headers.get('content-range') ?? '')?.[1]);
  if (!(bytes > 0)) throw new Error(`${name} ${version} doesn't say how large it is`);
  return { url: dist.tarball, integrity: dist.integrity, bytes, unpackedBytes: dist.unpackedSize };
};

const list = async (version, nameOf) => ({
  version,
  systems: Object.fromEntries(await Promise.all(Object.entries(SYSTEMS).map(async ([system, target]) => [system, await read(...nameOf(target))]))),
});
const packages = {
  claude: await list(claude, target => [`@anthropic-ai/claude-code-${target}`, claude]),
  codex: await list(codex, target => ['@openai/codex', `${codex}-${target}`]),
};

const literal = (value, indent = '') =>
  typeof value === 'object'
    ? `{\n${Object.entries(value).map(([key, inner]) => `${indent}  ${/^\w+$/.test(key) ? key : `'${key}'`}: ${literal(inner, `${indent}  `)},`).join('\n')}\n${indent}}`
    : typeof value === 'number' ? String(value) : `'${value}'`;
writeFileSync(
  FILE,
  `// Written by \`pnpm pin-agents\`. Only what matches a checksum here is ever unpacked or started.
import type { ProviderId } from '@orc/contracts';

export interface AgentDownload {
  url: string;
  integrity: string;
  bytes: number;
  unpackedBytes: number;
}
/** By system and processor. A computer that isn't listed gets the maker's own instructions instead. */
export type AgentPackages = Record<ProviderId, { version: string; systems: Record<string, AgentDownload> }>;

export const AGENT_PACKAGES: AgentPackages = ${literal(packages)};
`,
);
console.log(`Claude Code ${claude} and Codex ${codex} are in ${path.relative(process.cwd(), FILE)}.`);
