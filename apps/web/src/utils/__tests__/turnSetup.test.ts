import { AUTO_EFFORT, AUTO_MODEL, DIRECT_ROLE, type RoleBinding, type TurnSetup } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { account, levels, model, role, session, task } from 'testing/fixtures';
import { setupOf, setupText } from 'utils/turnSetup';

const t = ((key: string, values?: { model: string; effort: string }) => (values ? `${values.model}, ${values.effort}` : key.replace('composer.facts.', ''))) as unknown as TFunction;
const models = [model('opus', 'Opus 5.6', { isDefault: true, efforts: [...levels('low'), { id: 'xhigh', name: 'Extra' }] }), model('haiku', 'Haiku 5.5', { efforts: [] })];
const accounts = [account({ models }), account({ id: 'a2', models: [] })];

describe('setupText', () => {
  it.each<[string, TurnSetup, string]>([
    ['the names of the provider', { model: 'opus', effort: 'xhigh' }, 'Opus 5.6, Extra'],
    ['a level nobody knows in readable form', { model: 'gone', effort: 'very-deep' }, 'gone, Very deep'],
    ['the usual model by its name, and its effort only as usual', { model: null, effort: null }, 'Opus 5.6, usual_effort'],
    ['no effort for a model without levels', { model: 'haiku', effort: null }, 'Haiku 5.5'],
    ['what really ran, not what was asked for', { model: 'opus', effort: null, reported: { model: 'claude-haiku-5-5', modelName: 'Haiku 5.5', effort: 'low' } }, 'Haiku 5.5, LOW'],
  ])('should say %s', (_, setup, expected) => expect(setupText(setup, models, t)).toBe(expected));

  it('should say usual while no name is known', () => {
    expect(setupText({ model: null, effort: null }, [], t)).toBe('usual_model, usual_effort');
  });
});

describe('setupOf', () => {
  const bind = (o: Partial<RoleBinding> = {}): RoleBinding => ({ accountId: 'a1', rank: 0, model: 'opus', ...o });
  const team = (...bindings: RoleBinding[]) => ({ roles: [role({ name: 'developer', bindings })], direct: null });
  const chat = { role: 'developer', session: undefined, task: undefined, hasEnded: false };
  const ran: TurnSetup = { model: 'haiku', effort: null };

  it('should stay with the last turn when the team is changed, also in an ended chat', () => {
    for (const hasEnded of [false, true]) {
      expect(setupOf(team(bind({ effort: 'low' })), { ...chat, session: session({ setup: ran }), hasEnded }, accounts)?.setup).toEqual(ran);
    }
  });

  it('should say what the first turn will start with, by the choices of the task', () => {
    const own = task({ model: 'opus', effort: 'low' });
    const free = team(bind({ model: AUTO_MODEL, effort: AUTO_EFFORT }));
    expect(setupOf(free, { ...chat, session: session({ setup: null }), task: own }, accounts)?.setup).toEqual({ model: 'opus', effort: 'low' });
    expect(setupOf(team(bind({ model: 'haiku', effort: 'low' })), { ...chat, session: session({ setup: null }), task: own }, accounts)?.setup).toEqual(ran);
    expect(setupOf(free, chat, accounts)?.setup).toEqual({ model: null, effort: null });
  });

  it('should say nothing where that would be a guess', () => {
    const two = team(bind(), bind({ accountId: 'a2', rank: 1 }));
    expect(setupOf(two, chat, accounts)).toBeNull();
    // Its last turn is from before this was kept.
    const { setup: _, ...before } = session();
    expect(setupOf(team(bind()), { ...chat, session: before }, accounts)).toBeNull();
    expect(setupOf(team(bind()), { ...chat, hasEnded: true }, accounts)).toBeNull();
    expect(setupOf(team(), chat, accounts)).toBeNull();
  });

  it('should not repeat what the agent without a team has above its message box, but say what differs from it', () => {
    const alone = { roles: [], direct: role({ name: DIRECT_ROLE, bindings: [bind({ effort: 'low' })] }) };
    const said = (setup: TurnSetup | null) => setupOf(alone, { ...chat, role: DIRECT_ROLE, session: session({ setup }) }, accounts)?.setup ?? null;
    expect(said(null)).toBeNull();
    expect(said({ model: 'opus', effort: 'low', reported: { model: 'claude-opus-5-6', modelName: 'Opus 5.6' } })).toBeNull();
    const other: TurnSetup = { model: 'opus', effort: 'low', reported: { model: 'claude-haiku-5-5', modelName: 'Haiku 5.5' } };
    expect(said(other)).toEqual(other);
    expect(said(ran)).toEqual(ran);
  });
});
