// Sets which Claude Code, Codex and Git MINION installs: `pnpm pin-agents 2.1.358 0.180.0 2.56.1.windows.2`.
// It asks the npm registry, and GitHub for Git, for the checksums and sizes and writes them into
// packages/platform. Look at the change before you commit it: whatever is in that list gets started
// on people's computers.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const FILE = path.resolve(import.meta.dirname, '..', 'packages', 'platform', 'src', 'agentPackages.ts');
const REGISTRY = 'https://registry.npmjs.org';
const SYSTEMS = { 'windows-x64': 'win32-x64', 'windows-arm64': 'win32-arm64', 'macos-arm64': 'darwin-arm64', 'macos-x64': 'darwin-x64' };

/** Git for Windows without its installer, windows and manuals. A Mac gets Git from Apple. */
const GIT_RELEASES = 'https://api.github.com/repos/git-for-windows/git/releases/tags';
const GIT_DOWNLOADS = 'https://github.com/git-for-windows/git/releases/download/';
const GIT_SYSTEMS = { 'windows-x64': '64-bit', 'windows-arm64': 'arm64' };

const [claude, codex, git] = process.argv.slice(2);
if (![claude, codex].every(version => /^\d+\.\d+\.\d+$/.test(version ?? '')) || !/^\d+\.\d+\.\d+\.windows\.\d+$/.test(git ?? '')) {
  console.error('Say all versions, first Claude Code, then Codex, then Git for Windows: pnpm pin-agents 2.1.358 0.180.0 2.56.1.windows.2');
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

/** A zip ends with the list of its files, so their sizes are known without the rest. */
const unpackedSize = async (url, bytes) => {
  const part = async (from, to) => Buffer.from(await (await fetch(url, { headers: { range: `bytes=${from}-${to}` } })).arrayBuffer());
  const end = await part(Math.max(0, bytes - 65_557), bytes - 1);
  const at = end.lastIndexOf(Buffer.from('504b0506', 'hex'));
  if (at < 0) throw new Error(`${url} is no zip file`);
  const start = end.readUInt32LE(at + 16);
  const files = await part(start, start + end.readUInt32LE(at + 12) - 1);
  let sum = 0;
  for (let left = end.readUInt16LE(at + 10), here = 0; left > 0; left--) {
    sum += files.readUInt32LE(here + 24);
    here += 46 + files.readUInt16LE(here + 28) + files.readUInt16LE(here + 30) + files.readUInt16LE(here + 32);
  }
  return sum;
};

const readGit = async tag => {
  const answer = await fetch(`${GIT_RELEASES}/v${tag}`);
  if (!answer.ok) throw new Error(`Git ${tag}: ${answer.status}`);
  const { assets } = await answer.json();
  const systems = {};
  for (const [system, target] of Object.entries(GIT_SYSTEMS)) {
    const asset = assets.find(({ name }) => name.startsWith('MinGit-') && name.endsWith(`-${target}.zip`) && !name.includes('busybox'));
    const [, hex] = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '') ?? [];
    if (!hex || !asset.browser_download_url.startsWith(GIT_DOWNLOADS)) throw new Error(`Git ${tag} has an unexpected address or checksum for ${system}`);
    const { browser_download_url: url, size: bytes } = asset;
    systems[system] = { url, integrity: `sha256-${Buffer.from(hex, 'hex').toString('base64')}`, bytes, unpackedBytes: await unpackedSize(url, bytes) };
  }
  // What `git --version` says before the part of Windows.
  return { version: tag.split('.windows.')[0], systems };
};

const list = async (version, nameOf) => ({
  version,
  systems: Object.fromEntries(await Promise.all(Object.entries(SYSTEMS).map(async ([system, target]) => [system, await read(...nameOf(target))]))),
});
const packages = {
  claude: await list(claude, target => [`@anthropic-ai/claude-code-${target}`, claude]),
  codex: await list(codex, target => ['@openai/codex', `${codex}-${target}`]),
  git: await readGit(git),
};

const literal = (value, indent = '') =>
  typeof value === 'object'
    ? `{\n${Object.entries(value).map(([key, inner]) => `${indent}  ${/^\w+$/.test(key) ? key : `'${key}'`}: ${literal(inner, `${indent}  `)},`).join('\n')}\n${indent}}`
    : typeof value === 'number' ? String(value) : `'${value}'`;
writeFileSync(
  FILE,
  `// Written by \`pnpm pin-agents\`. Only what matches a checksum here is ever unpacked or started.
import type { InstallableName } from '@orc/contracts';

export interface AgentDownload {
  url: string;
  integrity: string;
  bytes: number;
  unpackedBytes: number;
}
/** By system and processor. A computer that isn't listed gets the maker's own instructions instead. */
export type AgentPackages = Record<InstallableName, { version: string; systems: Record<string, AgentDownload> }>;

export const AGENT_PACKAGES: AgentPackages = ${literal(packages)};
`,
);
console.log(`Claude Code ${claude}, Codex ${codex} and Git ${git} are in ${path.relative(process.cwd(), FILE)}.`);
