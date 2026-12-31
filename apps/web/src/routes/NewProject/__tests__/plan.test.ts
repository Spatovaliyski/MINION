import { TEAM_TEMPLATE } from '@orc/contracts';
import { account, role, setup } from '../../../testing/fixtures';
import { draftRole, missingNeed, planAccounts } from '../plan';

const claude = account({ id: 'a2', alias: 'Claude', provider: 'claude' });
const team = TEAM_TEMPLATE.map(draftRole);

describe('planAccounts', () => {
  it('should give every role the only account', () => {
    const picks = planAccounts(team, [account()]);

    expect(team.map(({ name }) => picks[name]?.accountId)).toEqual(['a1', 'a1', 'a1', 'a1']);
  });

  it('should let the two providers share the work where both are there', () => {
    const picks = planAccounts(team, [account(), claude]);

    expect(team.map(({ name }) => picks[name]?.accountId)).toEqual(['a2', 'a2', 'a1', 'a1']);
  });

  it('should keep the account a copied role has, when there is nothing to share out', () => {
    const picks = planAccounts([role({ bindings: [{ accountId: 'a1', rank: 0, model: 'small' }] })], [account()]);

    expect(picks).toEqual({ lead: { accountId: 'a1', model: 'small' } });
  });

  it('should leave roles without a choice while there is no account', () => {
    expect(planAccounts(team, [account({ enabled: false })])).toEqual({});
  });
});

describe('draftRole', () => {
  it('should answer to the Manager and have no account yet', () => {
    expect(draftRole({ name: 'bee', title: 'Bee Keeper', access: 'write', instructions: '' })).toMatchObject({ reportsTo: 'lead', contacts: [], bindings: [] });
  });
});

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
