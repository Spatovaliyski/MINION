import { AUTO_EFFORT, AUTO_MODEL, type RoleBinding } from '@orc/contracts';
import { account, levels, model } from 'testing/fixtures';
import { autoEfforts, effortName, keptEffort } from 'utils/effort';

const claude = account({ id: 'c1', models: [model('opus', 'Opus', { isDefault: true, efforts: [...levels('low'), { id: 'xhigh', name: 'Extra' }] }), model('haiku', 'Haiku', { efforts: [] })] });
const codex = account({ id: 'x1', models: [model('sol', 'Sol', { isDefault: true, efforts: [...levels('low'), { id: 'xhigh', name: 'Extra High' }, ...levels('new')] })] });
const bind = (accountId: string, rank: number, o: Partial<RoleBinding> = {}): RoleBinding => ({ accountId, rank, model: AUTO_MODEL, effort: AUTO_EFFORT, ...o });
const names = (bindings: RoleBinding[], chosen: string | null = null) => autoEfforts(bindings, [claude, codex], chosen).map(({ name }) => name);

it('should name a level as the chosen model does, and one that is gone by its id', () => {
  expect([effortName('xhigh', 'opus', claude.models), effortName('xhigh', 'sol', codex.models), effortName('top-most', 'opus', claude.models)]).toEqual(['Extra', 'Extra High', 'Top most']);
});

it('should keep Auto with another model, but no level that it lacks', () => {
  expect([keptEffort('low', 'haiku', claude.models), keptEffort(AUTO_EFFORT, 'haiku', claude.models), keptEffort(AUTO_EFFORT, 'opus', claude.models)]).toEqual([undefined, undefined, AUTO_EFFORT]);
});

it('should offer a task the levels of every account on Auto effort, each once', () => {
  expect(names([bind('c1', 0), bind('x1', 1)])).toEqual(['LOW', 'Extra / Extra High', 'NEW']);
  expect(names([bind('c1', 0), bind('x1', 1, { effort: 'low' })])).toEqual(['LOW', 'Extra']);
  expect(names([bind('c1', 0, { effort: undefined })])).toEqual([]);
});

it('should offer only the levels of the account that has the chosen model', () => {
  expect(names([bind('c1', 0), bind('x1', 1)], 'sol')).toEqual(['LOW', 'Extra High', 'NEW']);
  expect(names([bind('c1', 0), bind('x1', 1)], 'haiku')).toEqual([]);
});
