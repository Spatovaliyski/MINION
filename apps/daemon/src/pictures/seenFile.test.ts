import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentTempName, MAX_PICTURE_BYTES } from '@orc/contracts';
import { readSeenFile } from './seenFile.ts';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), 'orc-seen-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const at = (...names: string[]) => path.join(dir, ...names);
const put = (...names: string[]) => {
  mkdirSync(path.dirname(at(...names)), { recursive: true });
  writeFileSync(at(...names), 'content');
  return at(...names);
};
/** As in use: the worktree and the account lie in the app's own folder. */
const read = (file: string) => {
  const account = { id: 'acc-1', provider: 'codex', homeDir: at('data', 'accounts', 'acc-1') } as const;
  const cwd = at('data', 'worktrees', 'one');
  mkdirSync(cwd, { recursive: true });
  return readSeenFile(file, { cwd, account }, at('data'))?.toString() ?? null;
};
/** A link to a folder. On Windows a junction, which needs no rights. */
const link = (target: string, ...names: string[]) => {
  mkdirSync(path.dirname(at(...names)), { recursive: true });
  symlinkSync(target, at(...names), 'junction');
};

describe('a file that an agent looked at', () => {
  it('is read where the agent works, in its temporary folder and outside of MINION', () => {
    put('data', 'worktrees', 'one', 'pics', 'a.png');
    expect(read('pics/a.png')).toBe('content');
    expect(read(put('data', 'scratch', agentTempName({ provider: 'codex', id: 'acc-1' }), 'a.png'))).toBe('content');
    expect(read(put('desktop', 'a.png'))).toBe('content');
  });

  it.each([
    [['data', 'pictures', 'a.png']],
    [['data', 'accounts', 'acc-1', 'a.png']],
    [['data', 'scratch', 'codex-temp-other', 'a.png']],
    [['data', 'worktrees', 'two', 'a.png']],
  ])('is private in %j', names => {
    expect(read(put(...names))).toBeNull();
  });

  it('is not read through a link that leads out of the working folder or into a private one', () => {
    put('desktop', 'a.png');
    put('data', 'pictures', 'a.png');
    link(at('desktop'), 'data', 'worktrees', 'one', 'out');
    link(at('data', 'pictures'), 'elsewhere');
    expect(read('out/a.png')).toBeNull();
    expect(read(at('elsewhere', 'a.png'))).toBeNull();
  });

  it('is nothing for a folder, a network path and a file over the limit', () => {
    expect(read('.')).toBeNull();
    if (process.platform === 'win32') expect(read('\\\\localhost\\C$\\a.png')).toBeNull();
    const large = put('data', 'worktrees', 'one', 'large.png');
    writeFileSync(large, Buffer.alloc(MAX_PICTURE_BYTES + 1));
    expect(read(large)).toBeNull();
  });
});
