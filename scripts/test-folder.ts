import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * One folder for what several tests share, deleted after the last one. The tests can't do that
 * themselves: Vitest ends its workers without an exit event, and crash tests kill the programs they
 * start. Those get the folder through the environment as well. Each group of tests calls this, with the same result.
 */
export default (): (() => void) => {
  const folder = path.join(tmpdir(), `orc-tests-${process.pid}`);
  mkdirSync(folder, { recursive: true });
  process.env.ORC_TEST_FOLDER = folder;
  return () => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
};
