import { setup } from '../../../testing/fixtures';
import { missingNeed } from '../plan';

describe('missingNeed', () => {
  const program = (name: 'git' | 'claude' | 'codex', status: 'ok' | 'missing' = 'ok') => ({ name, path: null, version: null, source: null, minVersion: null, status, installUrl: '', offer: null });

  it.each([
    [{ ready: false, programs: [program('git', 'missing'), program('codex')] }, 'setup.need_git'],
    [{ programs: [program('git'), program('claude', 'missing'), program('codex', 'missing')] }, 'setup.need_agent'],
    [{ programs: [program('git'), program('claude', 'missing'), program('codex')] }, null],
    [{ demo: true, programs: [program('git'), program('codex', 'missing')] }, null],
  ])('should name what lacks', (view, key) => {
    expect(missingNeed(setup(view))).toBe(key);
  });
});
