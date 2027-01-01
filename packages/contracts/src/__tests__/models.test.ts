import { describe, expect, it } from 'vitest';
import { AUTO_EFFORT, AUTO_MODEL, effortChoiceSchema, effortFor, effortLevelSchema, effortOfTask, effortSchema, mergeEfforts, modelChoiceSchema, modelFor, modelInfoSchema, modelOfTask, readableEffort, type EffortLevel, type ModelChoice } from '../index.ts';

describe('modelFor', () => {
  const claude = [{ id: 'opus' }, { id: 'sonnet' }];

  it.each([
    ['a chosen model, whatever the task says', 'sonnet', 'opus', 'sonnet'],
    ['a chosen model that the account no longer lists', 'claude-opus-4', null, 'claude-opus-4'],
    ["the provider's own choice, whatever the task says", null, 'opus', null],
    ["the task's model for Auto", AUTO_MODEL, 'opus', 'opus'],
    ["the provider's own choice for Auto without a model of the task", AUTO_MODEL, null, null],
    ["the provider's own choice for Auto when the account doesn't have the task's model", AUTO_MODEL, 'gpt-5-codex', null],
    ['never Auto itself', AUTO_MODEL, AUTO_MODEL, null],
  ])('gives %s', (_, choice, taskModel, expected) => expect(modelFor(choice, taskModel, claude)).toBe(expected));

  it("falls back to the provider's own choice while the models are unknown", () => {
    expect(modelFor(AUTO_MODEL, 'opus', [])).toBeNull();
  });
});

describe('modelOfTask', () => {
  const lists: Record<string, { id: string }[]> = { claude: [{ id: 'opus' }], codex: [{ id: 'luna' }] };
  const of = (accountId: string | null, claude: ModelChoice, codex: ModelChoice) =>
    modelOfTask({ accountId, model: 'luna' }, [{ accountId: 'claude', rank: 0, model: claude }, { accountId: 'codex', rank: 1, model: codex }], id => lists[id] ?? []);

  it('is what the account of the task uses', () => {
    expect(of('codex', AUTO_MODEL, AUTO_MODEL)).toBe('luna');
    expect(of('claude', AUTO_MODEL, AUTO_MODEL)).toBeNull();
    expect(of('claude', 'opus', AUTO_MODEL)).toBe('opus');
    expect(of('removed', AUTO_MODEL, AUTO_MODEL)).toBeNull();
  });

  it('is the chosen one before the task has an account, if one on Auto has it', () => {
    expect(of(null, AUTO_MODEL, AUTO_MODEL)).toBe('luna');
    expect(of(null, AUTO_MODEL, 'luna')).toBeNull();
    expect(of(null, 'opus', null)).toBeNull();
  });
});

const level = (id: string, more: Partial<EffortLevel> = {}): EffortLevel => ({ id, name: id.toUpperCase(), ...more });
const LISTS = {
  claude: [{ id: 'opus', isDefault: true, efforts: [level('low'), level('max')] }, { id: 'haiku', isDefault: false, efforts: [] }],
  codex: [{ id: 'sol', isDefault: true, efforts: [level('low')] }, { id: 'old', isDefault: false }],
};

describe('effortFor', () => {
  it.each([
    ['a fixed one, whatever the task says', 'low', 'max', null, 'low'],
    ['none where the role has none, whatever the task says', undefined, 'max', null, undefined],
    ["the task's for Auto", AUTO_EFFORT, 'max', 'opus', 'max'],
    ['the usual one for Auto without one of the task', AUTO_EFFORT, null, 'opus', undefined],
    ['the usual one when the model lacks the level of the task', AUTO_EFFORT, 'max', 'haiku', undefined],
    ['the usual one when the model lacks the fixed level', 'max', null, 'haiku', undefined],
  ])('gives %s', (_, choice, ofTask, model, expected) => expect(effortFor(choice, ofTask, model, LISTS.claude)).toBe(expected));

  it('keeps a fixed one while nothing is known of the model, but not one of a task', () => {
    expect(effortFor('max', null, 'old', LISTS.codex)).toBe('max');
    expect(effortFor(AUTO_EFFORT, 'max', 'old', LISTS.codex)).toBeUndefined();
  });
});

it('gives a task the effort that its account can use', () => {
  const of = (accountId: string | null, codex: string | undefined = AUTO_EFFORT) =>
    effortOfTask({ accountId, model: null, effort: 'max' }, [{ accountId: 'claude', rank: 0, model: null, effort: AUTO_EFFORT }, { accountId: 'codex', rank: 1, model: null, effort: codex }], id => LISTS[id as 'claude'] ?? []);

  expect([of('claude'), of('codex'), of('codex', 'low'), of('removed'), of(null)]).toEqual(['max', null, 'low', null, 'max']);
});

describe('mergeEfforts', () => {
  it('keeps the order of each list, with a level that only one has in its place', () => {
    expect(mergeEfforts([[level('low'), level('max')], [], [level('low'), level('high'), level('max'), level('new')]]).map(({ id }) => id)).toEqual(['low', 'high', 'max', 'new']);
  });

  it('shows both names where two providers differ, and drops what they do not agree on', () => {
    const claude = [level('low', { mark: 'recommended' }), level('xhigh', { name: 'Extra' })];
    const codex = [level('low', { description: 'Fast' }), level('xhigh', { name: 'Extra High' })];

    expect(mergeEfforts([claude, codex])).toEqual([level('low'), level('xhigh', { name: 'Extra / Extra High' })]);
    expect(mergeEfforts([claude])).toEqual(claude);
  });
});

it('makes a level that nobody has named readable', () => {
  expect(['xhigh', 'ultra-deep', '5x_more'].map(readableEffort)).toEqual(['Xhigh', 'Ultra deep', '5x more']);
});

describe('model schemas', () => {
  it('takes an id, Auto or null as a choice, but nothing empty', () => {
    for (const choice of ['opus', AUTO_MODEL, null]) expect(modelChoiceSchema.parse(choice)).toBe(choice);
    expect(modelChoiceSchema.safeParse(' ').success).toBe(false);
    expect(modelChoiceSchema.safeParse(undefined).success).toBe(false);
  });

  it('keeps Auto effort apart from a level of that name', () => {
    expect(effortSchema.safeParse(AUTO_EFFORT).success).toBe(false);
    for (const choice of [AUTO_EFFORT, 'auto', 'ultra-deep']) expect(effortChoiceSchema.parse(choice)).toBe(choice);
    expect(effortFor('auto', 'low', null, [{ id: 'm', isDefault: true, efforts: [level('auto'), level('low')] }])).toBe('auto');
  });

  it('limits what a provider can say about a level', () => {
    for (const wrong of [{ name: '' }, { name: 'x'.repeat(41) }, { description: 'x'.repeat(201) }, { id: 'a b' }]) expect(effortLevelSchema.safeParse(level('low', wrong)).success).toBe(false);
  });

  it('needs an id and a name, while the description may be empty', () => {
    const model = { id: 'opus', name: 'Opus', description: '', isDefault: false };
    expect(modelInfoSchema.parse(model)).toEqual(model);
    expect(modelInfoSchema.safeParse({ ...model, id: '' }).success).toBe(false);
    expect(modelInfoSchema.safeParse({ ...model, name: '' }).success).toBe(false);
  });
});
