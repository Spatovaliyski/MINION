import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TurnAccess } from '@orc/contracts';
import { checkToolCall, toolsFor } from '../guard.ts';

let dir: string;
let root: string;
let accountDir: string;
let dataDir: string;
let tempDir: string;
beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orc-guard-')));
  root = join(dir, 'work');
  dataDir = join(dir, 'data');
  accountDir = join(dataDir, 'accounts', 'mine');
  tempDir = join(dataDir, 'scratch', 't-mine');
  for (const path of [join(root, 'src'), join(dir, 'work-other'), join(accountDir, 'projects'), join(dir, 'outside'), join(dataDir, 'accounts', 'other'), join(dataDir, 'worktrees', 'next'), join(tempDir, 'claude'), join(dataDir, 'scratch', 't-other')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(root, '.git'), 'gitdir: elsewhere');
  // A junction needs no special rights on Windows; elsewhere it is an ordinary link.
  symlinkSync(join(dir, 'outside'), join(root, 'link'), 'junction');
  symlinkSync(join(dir, 'missing'), join(root, 'dangling'), 'junction');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const check = async (tool: string, input: unknown, access: TurnAccess = 'write', cwd = root) =>
  (await checkToolCall({ access, root, accountDir, dataDir, tempDir, checkCommand: () => null }, tool, input, cwd))?.decision ?? 'pass';

describe('the to-do list', () => {
  const todos = { todos: [{ content: 'Read', status: 'pending', activeForm: 'Reading' }] };
  const ask = async (tool: string, input: unknown, access: TurnAccess, hasTodo: boolean) =>
    (await checkToolCall({ access, hasTodo, root, accountDir, dataDir, tempDir, checkCommand: () => null }, tool, input, root))?.decision ?? 'pass';

  it('is there only for a turn that has one', async () => {
    for (const access of ['read', 'write', 'full'] as const) {
      expect([access, await ask('TodoWrite', todos, access, true), await ask('TodoWrite', todos, access, false)]).toEqual([access, 'pass', 'deny']);
    }
  });

  it('gives a role that may only read nothing else', async () => {
    expect(toolsFor('read', false, true).filter(tool => !toolsFor('read').includes(tool))).toEqual(['TodoWrite']);
    const more: [string, unknown][] = [['Write', { file_path: join(root, 'a.ts') }], ['Edit', { file_path: join(root, 'a.ts') }], ['Bash', { command: 'ls' }], ['TaskStop', {}], ['TaskCreate', { subject: 'x', description: 'x' }], ['Agent', {}]];
    for (const [tool, input] of more) expect([tool, await ask(tool, input, 'read', true)]).toEqual([tool, 'deny']);
    // Claude Code ignores a path here. Should it ever not, it is checked like any other.
    expect(await ask('TodoWrite', { ...todos, file_path: join(accountDir, '.credentials.json') }, 'read', true)).toBe('deny');
  });
});

describe('writing files', () => {
  it('is free inside the worktree', async () => {
    for (const path of [join(root, 'src/a.ts'), 'src/new/deep/a.ts', join(root, '..data'), './.gitignore', '.github/x.yml']) {
      expect([path, await check('Write', { file_path: path })]).toEqual([path, 'pass']);
    }
  });

  it('is denied everywhere else', async () => {
    const paths = [join(dir, 'x'), '../x', join(dir, 'work-other', 'x'), 'src/../../x', 'link/x', 'dangling', 'dangling/x', '~/x', '~', '', 'a\0b'];
    for (const path of paths) expect([path, await check('Edit', { file_path: path })]).toEqual([path, 'deny']);
    expect(await check('Write', {})).toBe('deny');
    // A name that ends in a space is something else than the same name without it.
    for (const path of [` ${join(dir, 'x')}`, 'src/a.ts ']) expect([path, await check('Write', { file_path: path })]).toEqual([path, 'deny']);
    expect(await check('NotebookEdit', { notebook_path: '../n.ipynb' })).toBe('deny');
  });

  it('checks every path in the call, not only the first one', async () => {
    const inside = join(root, 'a.ipynb');
    expect(await check('NotebookEdit', { file_path: inside, notebook_path: '../n.ipynb' })).toBe('deny');
    expect(await check('Edit', { file_path: inside, path: '../x' })).toBe('deny');
    expect(await check('Edit', { file_path: inside, notebook_path: 7 })).toBe('deny');
  });

  it.runIf(sep === '\\')('trusts no name that Windows may shorten to that of a link', async () => {
    for (const path of ['link./x', 'src./a.ts', 'src/a.ts.']) expect([path, await check('Write', { file_path: path })]).toEqual([path, 'deny']);
    expect(await check('Write', { file_path: 'GIT~1' })).toBe('deny');
  });

  it('follows the folder the agent has moved to', async () => {
    expect(await check('Write', { file_path: '../a.ts' }, 'write', join(root, 'src'))).toBe('pass');
    expect(await check('Write', { file_path: '../../a.ts' }, 'write', join(root, 'src'))).toBe('deny');
  });

  it('never touches .git, in any spelling and with any access', async () => {
    for (const path of ['.git', '.GIT/config', '.git./config', '.git /config', 'src/.git/hooks/x', '.git::$INDEX_ALLOCATION/x']) {
      expect([path, await check('Write', { file_path: path })]).toEqual([path, 'deny']);
      expect(await check('Write', { file_path: path }, 'full')).toBe('deny');
    }
  });

  it('is allowed outside with full access', async () => {
    expect(await check('Write', { file_path: join(dir, 'x') }, 'full')).toBe('pass');
  });

  it('is not possible at all with read access', async () => {
    for (const tool of ['Write', 'Edit', 'Bash', 'PowerShell']) expect(await check(tool, { file_path: 'a', command: 'ls' }, 'read')).toBe('deny');
  });
});

describe('other tools', () => {
  it('lets team tools through and denies what is not listed', async () => {
    expect(await check('mcp__orc__submit_result', {}, 'read')).toBe('pass');
    for (const tool of ['Agent', 'Workflow', 'mcp__other__x', 'CronCreate', 'WebFetch']) expect(await check(tool, {}, 'full')).toBe('deny');
  });

  it('keeps the login private, but not the stored tool output', async () => {
    expect(await check('Read', { file_path: join(accountDir, '.credentials.json') }, 'read')).toBe('deny');
    expect(await check('Read', { file_path: join(accountDir, 'projects', 'out.txt') }, 'read')).toBe('pass');
    expect(await check('Grep', { pattern: 'x', path: dir }, 'read')).toBe('deny');
    expect(await check('Grep', { pattern: 'x' }, 'read')).toBe('pass');
    expect(await check('Read', { file_path: join(root, 'src/a.ts') }, 'read')).toBe('pass');
  });

  it('keeps everything else of MINION private: other accounts, the database, the logs', async () => {
    for (const file of ['accounts/other/.credentials.json', 'accounts/other/projects/x', 'minion.db', 'logs/daemon.log']) {
      expect([file, await check('Read', { file_path: join(dataDir, file) }, 'read')]).toEqual([file, 'deny']);
    }
    expect(await check('Read', { file_path: join(dataDir, 'minion.db') }, 'full')).toBe('deny');
    expect(await check('Grep', { pattern: 'x', path: dataDir }, 'read')).toBe('deny');
    expect(await check('Read', { file_path: join(dataDir, 'worktrees', 'next', 'a.ts') }, 'read')).toBe('pass');
  });

  it('lets an agent read what Claude Code keeps for it in the temporary folder, and nothing by a link there', async () => {
    expect(await check('Read', { file_path: join(tempDir, 'claude', 'long-output.txt') }, 'read')).toBe('pass');
    expect(await check('Read', { file_path: join(dataDir, 'scratch', 't-other', 'x') }, 'read')).toBe('deny');
    expect(await check('Write', { file_path: join(tempDir, 'x') })).toBe('deny');
    rmSync(tempDir, { recursive: true });
    symlinkSync(join(dataDir, 'accounts', 'other'), tempDir, 'junction');
    expect(await check('Read', { file_path: join(tempDir, '.credentials.json') }, 'read')).toBe('deny');
  });

  it('finds the login by every way of writing its path', async () => {
    const login = join(accountDir, '.credentials.json');
    writeFileSync(login, 'x');
    const paths = ['~/.minion/accounts/mine/.credentials.json', ' ' + login];
    if (sep === '\\') {
      const [drive, rest] = [login[0]!, login.slice(3)];
      const slashes = rest.replaceAll('\\', '/');
      paths.push(`\\\\localhost\\${drive}$\\${rest}`, `//127.0.0.1/${drive}$/${slashes}`, `\\\\?\\${login}`, `/${drive}/${slashes}`, `/cygdrive/${drive}/${slashes}`, `${login}::$DATA`, join(dataDir, 'accounts.', 'mine', '.credentials.json'), login.toUpperCase());
    }
    for (const path of paths) expect([path, await check('Read', { file_path: path }, 'read')]).toEqual([path, 'deny']);
    expect(await check('Read', { file_path: join(root, 'a'), path: login }, 'read')).toBe('deny');
    expect(await check('Grep', { pattern: 'x' }, 'read', dataDir)).toBe('deny');
  });

  it('has the owner look at commands that name .git', async () => {
    expect(await check('Bash', { command: 'rm -rf .git' })).toBe('ask');
    expect(await check('Bash', { command: 'cat "sub/.git/config"' })).toBe('ask');
    for (const before of [' ', "'", '"', '`', '=', '/', '\\', '(']) {
      for (const after of ['', ' ', "'", '"', '`', '/', '\\', ';', '&', '|', ')']) {
        const command = `echo x${before}.GIT${after}`;
        expect([command, await check('PowerShell', { command })]).toEqual([command, 'ask']);
      }
    }
    for (const command of ['.git/hooks/x', 'rm .g"i"t/config', 'rm .g\\it/config', 'type GIT~1\\config', 'cp x>.git', 'touch .gi\\\nt/x', 'cp x -t.git/hooks', 'ni .g\u2018\u2019it/x']) expect([command, await check('Bash', { command })]).toEqual([command, 'ask']);
    expect(await check('Bash', { command: 'cat .gitignore && git status' })).toBe('pass');
    expect(await check('Bash', { command: 'rm -rf .git' }, 'full')).toBe('pass');
  });

  it.runIf(existsSync('C:\\'))('reads Git Bash paths as drives', async () => {
    const posix = `/${root[0]!.toLowerCase()}${root.slice(2).replaceAll('\\', '/')}/src/a.ts`;
    expect(await check('Write', { file_path: posix })).toBe('pass');
    expect(await check('Write', { file_path: '/c/Windows/x' })).toBe('deny');
  });
});
