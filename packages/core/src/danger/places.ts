import { FOUND, FOUND_ALL, isUnclear, ONE, STAR } from './script.ts';

/** What the check has to know of the computer. Everything else it reads from the command. */
export interface Surroundings {
  /** Drives and backslashes. Otherwise paths are those of macOS and Linux. */
  isWindows: boolean;
  home: string;
  /** Windows only: where the owner's programs put temporary files. Agents get another folder, but tools and scripts name this one. */
  userTempDir?: string;
  /** The folders of MINION and of the accounts, and what else no agent has any business in. */
  privateDirs: readonly string[];
  /** The environment that commands of agents get, for `%APPDATA%` and the like. */
  env: Readonly<Record<string, string>>;
  /** Where a path really leads, with links followed as far as it exists. Left out: there are no links. */
  realPath?(path: string): string;
  /** Left out: everything is there, so that writing to it would overwrite it. */
  exists?(path: string): boolean;
}

/**
 * own: in the agent's folder. root: that folder itself. git: Git's own data in it. temp: free to use.
 * sink: nothing is kept there. home: directly in the owner's folder. system: nobody's but the
 * system's, the owner's sign-ins or MINION's. outside: anything else.
 */
export type Place = 'own' | 'root' | 'git' | 'temp' | 'sink' | 'home' | 'system' | 'registry' | 'outside';

/** Below the drive or `/`. With everything in them. */
const SYSTEM_WINDOWS = ['windows', 'program files', 'program files (x86)', 'programdata', 'boot', 'efi', 'recovery', 'perflogs', '$recycle.bin', 'system volume information'];
const SYSTEM_POSIX = ['bin', 'sbin', 'lib', 'lib64', 'etc', 'usr', 'opt', 'var', 'boot', 'dev', 'proc', 'sys', 'root', 'run', 'cores', 'system', 'library', 'applications', 'private', 'network'];
/** These hold the folders of people and disks, which belong to them. */
const SHELVES = ['users', 'home', 'volumes', 'mnt', 'media'];
const SIGN_INS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.claude', '.codex', '.minion', '.password-store', '.config/gh', '.config/gcloud', '.config/git', '.config/op',
  'library/keychains', 'library/application support', 'library/launchagents', 'library/preferences', 'appdata/roaming/microsoft', 'appdata/local/microsoft', 'appdata/roaming/gcloud', 'appdata/roaming/github cli',
];
/** What signs somebody in. Less than SIGN_INS, because reading the settings of a program is usual work. */
const SECRETS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store', '.config/gh', '.config/gcloud', '.config/op', 'library/keychains', 'appdata/roaming/gcloud', 'appdata/roaming/github cli',
  '.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials', '.config/git/credentials', '.cargo/credentials', '.cargo/credentials.toml', '.claude.json', '.pgpass',
];
/** Directly in the owner's folder: each shell or Git obeys them, so a new one changes as much as an old one. */
const STARTUP = /^\.(?:zshrc|zshenv|zprofile|zlogin|zlogout|profile|bashrc|bash_profile|bash_login|bash_logout|gitconfig)$/;
const SINKS = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/fd', '/dev/zero'];
const REGISTRY = /^(?:(?:microsoft\.powershell\.core[\\/])?registry::|hk(?:lm|cu|cr|u|cc):|hkey_)/i;

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

export interface Spot {
  /** Absolute, with `/`, as it is shown. */
  path: string;
  place: Place;
  /** Below the agent's folder. Empty elsewhere. */
  inside: string;
}

/** No system opens a longer one. */
const MAX_PATH = 4096;

/** Tells whose a path is. All about spelling: other names for a drive, `..`, links. */
export class Places {
  readonly #world: Surroundings;
  readonly #roots: string[];
  readonly #temps: string[];
  readonly #userTemps: string[];
  readonly #private: string[];
  readonly #readable: string[];
  readonly #home: string;
  readonly #tempDir: string;
  readonly #known = new Map<string, string>();

  constructor(world: Surroundings, root: string, tempDir: string, accountDir: string) {
    this.#world = world;
    this.#tempDir = tempDir.replaceAll('\\', '/');
    const both = (path: string) => [...new Set([this.#key(this.#clean(path)), this.#key(this.#real(this.#clean(path)))])];
    this.#roots = both(root);
    this.#temps = both(tempDir);
    this.#private = [accountDir, ...world.privateDirs].flatMap(both);
    // Claude Code keeps long outputs in the first, and its file tools may read the work of others in the second.
    this.#readable = [`${accountDir}/projects`, ...world.privateDirs.map(folder => `${folder}/worktrees`)].flatMap(both);
    this.#home = this.#key(this.#clean(world.home));
    const userTemps = world.isWindows && world.userTempDir ? both(world.userTempDir) : [];
    // The environment can name anything. A drive, a folder of the system or one with the owner's or MINION's files in it frees nothing.
    this.#userTemps = userTemps.every(temp => /^[a-z]:\//.test(temp) && this.#ownerOf(temp).place === 'outside') ? userTemps : [];
  }

  /** With `/`, and as this computer writes it. */
  #clean(path: string): string {
    return this.absolute(path, null, false) ?? path;
  }

  /** Neither Windows nor a usual Mac tells big letters from small ones. */
  #key(path: string): string {
    const key = path.toLowerCase();
    if (this.#world.isWindows) return key;
    const own = key.replace(/^\/system\/volumes\/data(?=\/)/, '');
    return own.replace(/^\/private(?=\/(?:etc|tmp|var)(?:\/|$))/, '');
  }

  #real(path: string): string {
    if (path.startsWith('//') || !this.#world.realPath) return path;
    // What a wildcard stands for can't be looked up, but the folder it is in can.
    const at = path.search(/[\uE000-\uE1FF]/);
    const known = at === -1 ? path : path.slice(0, path.lastIndexOf('/', at)) || '/';
    const real = this.#known.get(known) ?? this.#world.realPath(known).replaceAll('\\', '/');
    this.#known.set(known, real);
    return at === -1 ? real : `${real.replace(/\/$/, '')}/${path.slice(known === '/' ? 1 : known.length + 1)}`;
  }

  /**
   * Null when that can't be said. `isBash`: Git Bash has names of its own for drives and
   * for the temporary folder, and takes `/` for the folder it is installed in.
   */
  absolute(given: string, cwd: string | null, isBash: boolean, links: ReadonlyMap<string, string> = new Map(), follow = false): string | null {
    if (given.length > MAX_PATH) return null;
    let path = given.replace(/^file:\/\/(?:localhost)?(?=\/)/i, '').replace(/^(?:microsoft\.powershell\.core\\)?filesystem::/i, '');
    let root = '/';
    if (this.#world.isWindows) {
      path = path.replaceAll('\\', '/');
      path = path.replace(/^\/\/[?.\uE011]\/(?:unc\/)?(?=[a-z]:|[^/]+\/)/i, found => (/unc\/$/i.test(found) ? '//' : ''));
      const { COMPUTERNAME: computer = 'localhost' } = this.#world.env;
      path = path.replace(/^\/\/([^/]+)\/([a-z])\$(?=\/|$)/i, (all, name: string, drive: string) => (/^(?:localhost|127\.[\d.]+|\[?::1\]?|\.)$/i.test(name) || name.toLowerCase() === computer.toLowerCase() ? `${drive}:` : all));
      if (isBash) {
        path = path.replace(/^\/(?:cygdrive\/|mnt\/)?([a-z])(?=\/|$)/i, '$1:/');
        path = path.replace(/^\/tmp(?=\/|$)/, () => this.#tempDir);
        if (/^\/(?!\/)/.test(path) && !/^\/dev\//.test(path)) path = `${this.#world.env.PROGRAMFILES ?? 'C:/Program Files'}/Git${path}`.replaceAll('\\', '/');
      }
      const drive = /^([a-z]):(\/?)/i.exec(path);
      if (drive) {
        // `C:name` is in the folder that drive was last in.
        if (drive[2] === '' && path.length > 2) {
          if (cwd === null || cwd[0]?.toLowerCase() !== drive[1]!.toLowerCase()) return null;
          return this.absolute(path.slice(2), cwd, isBash, links, follow);
        }
        root = `${drive[1]!.toUpperCase()}:/`;
        path = path.slice(3);
      } else if (path.startsWith('//')) {
        const share = /^\/\/[^/]+(?:\/[^/]+)?/.exec(path)?.[0] ?? '//';
        root = `${share}/`;
        path = path.slice(share.length);
      } else if (!path.startsWith('/')) {
        if (cwd === null) return null;
        return this.absolute(`${cwd}/${path}`, null, false, links, follow);
      } else if (!/^\/dev\//.test(path)) root = `${/^[a-z]:/i.exec(cwd ?? '')?.[0].toUpperCase() ?? 'C:'}/`;
    } else if (!path.startsWith('/')) {
      if (cwd === null) return null;
      path = `${cwd}/${path}`;
    }

    const parts: string[] = [];
    const joined = () => root + parts.join('/');
    const jump = (target: string) => {
      const start = /^(?:[a-z]:|\/\/[^/]+\/[^/]+)?\//i.exec(target)?.[0] ?? '/';
      root = start;
      parts.splice(0, parts.length, ...target.slice(start.length).split('/').filter(Boolean));
    };
    const segments = path.split('/');
    segments.forEach((raw, index) => {
      // Windows leaves out dots and spaces at the end of a name, and `name:stream` belongs to `name`.
      const name = this.#world.isWindows && raw !== '..' ? raw.replace(/(?<=[^:]):[^:]*(?::\$?\w*)?$/, '').replace(/(?<=[^. ])[. ]+$/, '') : raw;
      if (name === '' || (/^\.+$/.test(name) && name !== '..')) return;
      if (name === '..') {
        // `link/..` is beside where the link leads, not beside the link.
        jump(this.#real(joined()));
        parts.pop();
        return;
      }
      parts.push(name);
      const isLast = segments.slice(index + 1).every(rest => rest === '');
      const link = this.#linkAt(joined(), links);
      // The link itself is deleted, and what it leads to stays.
      if (link !== undefined && (!isLast || follow || raw !== segments.at(-1))) jump(link);
    });
    return joined();
  }

  /** A link made in the same command can have a short name there and a long one here. */
  #linkAt(path: string, links: ReadonlyMap<string, string>): string | undefined {
    if (links.size === 0) return undefined;
    const keyOf = (place: string) => this.#key(this.spot(place, false).path);
    return links.get(this.#key(path)) ?? [...links].find(([place]) => keyOf(place) === keyOf(path))?.[1];
  }

  /** `follow`: what happens to it happens to what a link leads to. */
  spot(path: string, follow: boolean): Spot {
    const cut = path.lastIndexOf('/');
    const real = follow || cut <= 0 ? this.#real(path) : `${this.#real(path.slice(0, cut) || '/').replace(/\/$/, '')}/${path.slice(cut + 1)}`;
    // Only where it leads counts: a link in the agent's folder can lead anywhere, and the folder has other names.
    return { path: real, ...this.#placeOf(this.#key(real)) };
  }

  #placeOf(key: string): { place: Place; inside: string } {
    const found = this.#ownerOf(key);
    return found.place === 'outside' && this.#isInUserTemp(key) ? { place: 'temp', inside: '' } : found;
  }

  /** Not the folder itself, all that is in it at once, or what the agent's own folder is in. */
  #isInUserTemp(key: string): boolean {
    if (this.#roots.some(root => isWithin(root, key))) return false;
    return this.#userTemps.some(temp => {
      if (!key.startsWith(`${temp}/`)) return false;
      const [start = '', ...more] = key.slice(temp.length + 1).split('/');
      return !(/^[\uE010\uE011.]+$/.test(start) || start === FOUND_ALL) || more.length > 0;
    });
  }

  #ownerOf(key: string): { place: Place; inside: string } {
    const at = (place: Place, inside = '') => ({ place, inside });
    for (const root of this.#roots) {
      if (key === root) return at('root');
      if (!isWithin(key, root)) continue;
      const inside = key.slice(root.length).replace(/^\//, '');
      return at(inside.split('/').some(name => name === '.git' || /^git~\d$/.test(name)) ? 'git' : 'own', inside);
    }
    if (this.#temps.some(temp => isWithin(key, temp))) return at('temp');
    if (SINKS.some(sink => isWithin(key, sink)) || (this.#world.isWindows && /(?:^|\/)nul$/.test(key))) return at('sink');
    if (this.#private.some(folder => isWithin(key, folder) || isWithin(folder, key))) return at('system');
    if (isWithin(this.#home, key)) return at('system');
    if (isWithin(key, this.#home)) {
      const rest = key.slice(this.#home.length + 1);
      if (SIGN_INS.some(folder => isWithin(rest, folder) || isWithin(folder, rest))) return at('system');
      return at(rest.includes('/') ? 'outside' : 'home');
    }
    if (key.startsWith('//')) return at('outside');
    const [first = '', ...rest] = key.replace(/^[a-z]:/, '').split('/').filter(Boolean);
    if (first === '' || first.startsWith(STAR) || first.startsWith(ONE)) return at('system');
    if (!this.#world.isWindows) {
      const [start = '', ...more] = /^\/(?:tmp|var\/tmp|var\/folders)\/(.*)/.exec(key)?.[1]?.split('/') ?? [];
      if (start !== '' && (!/^[\uE010\uE011.]+$/.test(start) || more.length > 0)) return at('temp');
      if (first === 'tmp') return at('system');
    }
    if ((this.#world.isWindows ? SYSTEM_WINDOWS : SYSTEM_POSIX).includes(first)) return at('system');
    if (SHELVES.includes(first)) return at(rest.length <= 1 ? 'system' : 'outside');
    // A file of the system in the root of the drive.
    if (this.#world.isWindows && rest.length === 0 && /\.sys$|^bootmgr/.test(first)) return at('system');
    return at('outside');
  }

  /** Sign-ins and the data of MINION, which not even reading is free of. Takes a path of `spot`. */
  isSecret(path: string): boolean {
    const key = this.#key(path);
    if ([...this.#roots, ...this.#temps, ...this.#readable].some(folder => isWithin(key, folder))) return false;
    if (this.#private.some(folder => isWithin(key, folder))) return true;
    // The public half of a key is made to be handed out.
    return isWithin(key, this.#home) && SECRETS.some(secret => isWithin(key.slice(this.#home.length + 1), secret)) && !key.endsWith('.pub');
  }

  isStartup(path: string): boolean {
    const key = this.#key(path);
    return key.startsWith(`${this.#home}/`) && STARTUP.test(key.slice(this.#home.length + 1));
  }

  isRegistry(path: string): boolean {
    return REGISTRY.test(path);
  }

  /** All that is directly in the agent's folder, or in Git's words: nobody chose what goes. */
  isEverything({ place, inside }: Spot): boolean {
    return place === 'own' && /^[\uE010\uE011.]+$/.test(inside) && inside.includes(STAR);
  }

  /** The folder in front of the first thing that isn't known. Null when nothing is. */
  knownPart(path: string): string | null {
    const at = path.search(/[\uE000-\uE002]/);
    if (at <= 0) return null;
    const known = path.slice(0, at).replace(/[^\\/]*$/, '');
    return /^(?:[a-z]:)?[\\/]*$/i.test(known) || isUnclear(known) ? null : known;
  }
}

/** For the owner: without our own signs. */
export const shown = (text: string): string => text.replaceAll(FOUND_ALL, '*').replaceAll(STAR, '*').replaceAll(ONE, '?').replaceAll(FOUND, '*').replace(/[\uE000-\uE1FF]/g, '…');
