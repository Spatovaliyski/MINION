import { checkLines, checksOf, openLines } from '../checkResults';

const run = (gate: string, status: 'passed' | 'failed' | 'aborted' | 'running', startedAt = 1, sha = 'head') => ({ gate, status, startedAt, sha });
const names = ['types', 'unit', 'app'];

describe('checksOf', () => {
  it('should sort the checks by what they said about this work', () => {
    const runs = [run('types', 'passed'), run('unit', 'failed'), run('app', 'passed', 1, 'older'), run('checkout and setup', 'passed')];

    expect(checksOf(names, runs, ['head', null])).toEqual({ passed: ['types'], failed: ['unit'], missing: ['app'] });
  });

  it('should go by the newest run that has ended', () => {
    const runs = [run('types', 'passed', 3), run('types', 'failed', 2), run('unit', 'aborted'), run('app', 'running')];

    expect(checksOf(names, runs, ['head'])).toEqual({ passed: ['types'], failed: [], missing: ['unit', 'app'] });
  });
});

describe('checkLines', () => {
  it('should say that all passed only when all did', () => {
    expect(checkLines({ passed: names, failed: [], missing: [] })).toEqual([{ key: 'taskPanel.checks.all' }]);
    expect(checkLines({ passed: ['types'], failed: [], missing: ['unit', 'app'] })).toEqual([
      { key: 'taskPanel.checks.passed', values: { names: 'types' } },
      { key: 'taskPanel.checks.missing', values: { names: 'unit, app' } },
      { key: 'taskPanel.checks.at_merge' },
    ]);
  });

  it('should have nothing open when everything passed', () => {
    expect(openLines({ passed: names, failed: [], missing: [] })).toEqual([]);
  });
});
