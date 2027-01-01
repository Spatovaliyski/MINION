import type { GateRunView } from '@orc/contracts';
import type { Line } from './taskLine';

/** Names of the project's checks, by what they have said about one piece of work. */
export interface CheckResults {
  passed: string[];
  /** Such as on the same commit before, when it was about to be merged. */
  failed: string[];
  missing: string[];
}

/** `shas`: the commits that are this work. Of several runs of a check, the newest counts. */
export const checksOf = (names: readonly string[], runs: readonly Pick<GateRunView, 'gate' | 'sha' | 'status' | 'startedAt'>[], shas: readonly (string | null)[]): CheckResults => {
  const ended = runs.filter(run => shas.includes(run.sha) && run.status !== 'running' && run.status !== 'aborted').sort((a, b) => a.startedAt - b.startedAt);
  const results: CheckResults = { passed: [], failed: [], missing: [] };
  for (const name of names) {
    const status = ended.findLast(run => run.gate === name)?.status;
    results[status === undefined ? 'missing' : status === 'passed' ? 'passed' : 'failed'].push(name);
  }
  return results;
};

const named = (key: string, names: readonly string[]): Line[] => (names.length === 0 ? [] : [{ key, values: { names: names.join(', ') } }]);

/** What has not passed, by name. Empty when everything has. */
export const openLines = ({ failed, missing }: CheckResults): Line[] => [...named('taskPanel.checks.failed', failed), ...named('taskPanel.checks.missing', missing)];

/** All of it in words, for work that waits for a review. */
export const checkLines = (results: CheckResults): Line[] => {
  const open = openLines(results);
  if (open.length === 0) return [{ key: 'taskPanel.checks.all' }];
  return [...named('taskPanel.checks.passed', results.passed), ...open, { key: 'taskPanel.checks.at_merge' }];
};
