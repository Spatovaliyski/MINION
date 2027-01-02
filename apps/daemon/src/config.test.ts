import path from 'node:path';
import { expect, it } from 'vitest';
import { dataFolder, readConfig } from './config.ts';

it('has defaults, reads the environment, and lets a flag win over it', () => {
  expect(readConfig([], {})).toMatchObject({ port: 4317, webPort: null, dataDir: undefined, demo: false, open: 'browser' });
  const env = { ORC_PORT: '5000', ORC_DEMO: '1', ORC_DATA_DIR: 'x', ORC_PRINT: '1' };
  expect(readConfig([], env)).toMatchObject({ port: 5000, dataDir: 'x', demo: true, open: 'print' });
  expect(readConfig(['--port', '6000', '--data-dir', 'y'], env)).toMatchObject({ port: 6000, dataDir: 'y' });
  expect(readConfig([], { ORC_DEMO: '0' })).toMatchObject({ demo: false });
  expect([readConfig([], {})!.askShell, readConfig([], { ORC_ASK_SHELL: '1' })!.askShell]).toEqual([undefined, true]);
  expect(readConfig(['--help'], {})).toBeNull();
});

it.each([['--port', 'abc'], ['--port', '70000'], ['--unknown'], ['stray']])('refuses %s %s', (...args) => {
  expect(() => readConfig(args, {})).toThrow(expect.objectContaining({ code: 'invalid' }));
});

it('keeps the demo in a folder of its own', () => {
  expect(dataFolder('/data', false)).toBe('/data');
  expect(dataFolder('/data', true)).toBe(path.join('/data', 'demo'));
});
