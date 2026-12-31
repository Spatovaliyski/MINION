import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { createPlatform } from '@orc/platform';
import { findMissingProgram, programsIn } from './programs.ts';

it.each([
  ['pnpm test', ['pnpm']],
  ['cd web && npm ci && npx vitest run', ['npm', 'npx']],
  ['CI=1 node a.js; cargo test | tee log.txt', ['node', 'cargo', 'tee']],
  ['node -e "a && b; c | d"', ['node']],
  // They belong to the project, so their absence can be the fault of the task.
  ['./gradlew test && scripts/check.sh && .\\tool.exe', []],
  ['"C:\\Program Files\\Tool\\tool.exe" x', []],
])('finds the programs in %s', (line, expected) => {
  expect(programsIn(line)).toEqual(expected);
});

it('names the first program that is not there', async () => {
  const platform = createPlatform();
  expect(await findMissingProgram(platform, 'node --version && git --version', tmpdir())).toBeNull();
  expect(await findMissingProgram(platform, 'node --version && orc-no-such-program', tmpdir())).toBe('orc-no-such-program');
});
