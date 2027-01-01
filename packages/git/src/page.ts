import type { PageProblem } from '@orc/contracts';
import { placeOf } from './push.ts';
import type { Runner } from './runner.ts';

/** Where a browser finds a repository. No part of it holds a sign-in. */
export interface WebPage {
  /** Of the place, such as GitHub. */
  name: string;
  /** For people: host and path. */
  address: string;
  /** http or https. */
  url: string;
}
export type PagePlace = ({ ok: true } & WebPage) | { ok: false; problem: PageProblem };

/** Hosts that only take SSH, for networks that block its usual port, and the sites they belong to. */
const SITES: Readonly<Record<string, string>> = { 'ssh.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com', 'altssh.bitbucket.org': 'bitbucket.org' };

/** Null for an address that no browser can open, and for one that may still hold a part of a sign-in. */
export const pageOf = (remoteUrl: string): WebPage | null => {
  const place = placeOf(remoteUrl, '');
  // Whatever follows an "@" in the path can be the rest of a password with a slash in it.
  if (!place || place.folder !== null || /[@\s\\]/.test(place.address)) return null;
  const scheme = /^(https?):\/\//i.exec(remoteUrl)?.[1]?.toLowerCase();
  const [host = '', ...rest] = place.address.split('/');
  // The port of SSH or of Git's own protocol leads no browser anywhere.
  const bare = host.replace(/:\d+$/, '');
  const site = scheme ? host : (SITES[bare] ?? bare);
  // Without a dot it is a name from the owner's SSH settings.
  if (!scheme && !site.includes('.')) return null;
  const text = `${scheme ?? 'https'}://${[site, ...rest].join('/')}`;
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.username !== '' || url.password !== '') return null;
  return { name: place.name, address: [site, ...rest].join('/'), url: url.href };
};

export const pagePlace = async (runner: Runner, repo: string, branch: string): Promise<PagePlace> => {
  const session = await runner.openSafely(repo);
  const names = (await session.run(['remote'])).stdout.split(/\r?\n/).filter(Boolean);
  if (names.length === 0) return { ok: false, problem: 'no_remote' };
  const followed = (await session.run(['for-each-ref', '--format=%(upstream:remotename)', `refs/heads/${branch}`])).stdout.split(/\r?\n/)[0] ?? '';
  const remote = [followed, 'origin'].find(name => names.includes(name)) ?? names[0]!;
  const found = await session.run(['remote', 'get-url', '--', remote], { allow: 'any' });
  const page = found.code === 0 ? pageOf(found.stdout.split(/\r?\n/)[0] ?? '') : null;
  return page ? { ok: true, ...page } : { ok: false, problem: 'no_address' };
};
