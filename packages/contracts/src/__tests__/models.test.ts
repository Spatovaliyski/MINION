import { describe, expect, it } from 'vitest';
import { AUTO_MODEL, modelChoiceSchema, modelFor, modelInfoSchema, modelOfTask, type ModelChoice } from '../index.ts';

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

describe('model schemas', () => {
  it('takes an id, Auto or null as a choice, but nothing empty', () => {
    for (const choice of ['opus', AUTO_MODEL, null]) expect(modelChoiceSchema.parse(choice)).toBe(choice);
    expect(modelChoiceSchema.safeParse(' ').success).toBe(false);
    expect(modelChoiceSchema.safeParse(undefined).success).toBe(false);
  });

  it('needs an id and a name, while the description may be empty', () => {
    const model = { id: 'opus', name: 'Opus', description: '', isDefault: false };
    expect(modelInfoSchema.parse(model)).toEqual(model);
    expect(modelInfoSchema.safeParse({ ...model, id: '' }).success).toBe(false);
    expect(modelInfoSchema.safeParse({ ...model, name: '' }).success).toBe(false);
  });
});
