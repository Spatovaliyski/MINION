import { describe, expect, it } from 'vitest';
import { PATH_COMMAND, pathIn, shellPath } from './shellPath.ts';

describe('pathIn', () => {
  it('finds the PATH between whatever the shell prints', () => {
    expect(pathIn('welcome!\n__MINION_PATH__/usr/bin:/opt/homebrew/bin__MINION_PATH__\nbye')).toBe('/usr/bin:/opt/homebrew/bin');
  });

  it.each(['', 'no marks', '__MINION_PATH____MINION_PATH__'])('is null for %j', output => {
    expect(pathIn(output)).toBeNull();
  });
});

describe('shellPath', () => {
  it('keeps the variable apart from the marks', () => {
    expect(PATH_COMMAND).toContain(`'"$PATH"'`);
  });

  // Windows has no such shell, and the app only asks one on a Mac.
  it.skipIf(process.platform === 'win32')('reads the PATH of a real shell', async () => {
    expect(await shellPath('/bin/sh')).toContain('/bin');
  });
});
