import { afterEach, describe, expect, it } from 'vitest';
import { modelInfoSchema } from '@orc/contracts';
import { readModels } from '../models.ts';
import { createBench, type Bench } from '../testing/bench.ts';

const benches: Bench[] = [];
const bench = (...flags: string[]): Bench => {
  const made = createBench({ flags });
  benches.push(made);
  return made;
};
afterEach(async () => {
  await Promise.all(benches.splice(0).map(made => made.close()));
});

const entry = (model: string, more: object = {}) => ({ id: model, model, displayName: model.toUpperCase(), description: `About ${model}`, hidden: false, isDefault: false, ...more });
const idsOf = (entries: unknown[]) => readModels(entries)?.map(({ id }) => id);

describe('the answer of Codex', () => {
  it('names each model once, in its order, without hidden ones, by the name a turn takes', () => {
    expect(readModels([entry('sol', { isDefault: true }), entry('review', { hidden: true }), entry('luna', { id: 'luna-high' }), entry('luna', { displayName: 'Again' })])).toEqual([
      { id: 'sol', name: 'SOL', description: 'About sol', isDefault: true },
      { id: 'luna', name: 'LUNA', description: 'About luna', isDefault: false },
    ]);
  });

  it('keeps the levels of effort that Codex names, in its order and with its words', () => {
    const levels = [{ reasoningEffort: 'low', description: 'Fast' }, { reasoningEffort: 'Not A Level' }, null, { reasoningEffort: 'xhigh' }, { reasoningEffort: 'very-new', description: 'x'.repeat(500) }];
    expect(readModels([entry('sol', { supportedReasoningEfforts: levels, defaultReasoningEffort: 'low' }), entry('luna', { supportedReasoningEfforts: [] }), entry('old')])!.map(({ efforts }) => efforts)).toEqual([
      [
        { id: 'low', name: 'Low', description: 'Fast', mark: 'default' },
        { id: 'xhigh', name: 'Extra High' },
        { id: 'very-new', name: 'Very new', description: 'x'.repeat(200) },
      ],
      [],
      undefined,
    ]);
  });

  it('marks what a newer listed model replaced, but never the default', () => {
    const old = (entries: unknown[]) => readModels(entries)!.filter(({ isOlder }) => isOlder).map(({ id }) => id);
    const list = [entry('gpt-6-astra'), entry('gpt-6.1-sol', { isDefault: true }), entry('gpt-6-sol'), entry('gpt-5.6-terra', { upgrade: 'gpt-6-sol' }), entry('gpt-5.5', { upgrade: 'gpt-6-sol' })];

    expect(old(list)).toEqual(['gpt-6-sol', 'gpt-5.6-terra', 'gpt-5.5']);
    // This account lacks what should replace it.
    expect(old([entry('gpt-5.5', { upgrade: 'gpt-6-sol' }), entry('gpt-6-luna')])).toEqual([]);
    expect(old([entry('gpt-6.1-sol'), entry('gpt-6-sol', { isDefault: true })])).toEqual([]);
  });

  it('has at most one default', () => {
    const defaults = readModels([entry('a', { isDefault: 'yes' }), entry('b', { isDefault: true }), entry('c', { isDefault: true })])!.filter(({ isDefault }) => isDefault);
    expect(defaults.map(({ id }) => id)).toEqual(['b']);
  });

  it('loses only the entries that can not be used', () => {
    const odd = [null, 7, {}, { model: 12 }, entry(''), entry('x'.repeat(101)), entry('so\u0000l'), entry('auto')];
    expect(idsOf([...odd, entry('sol')])).toEqual(['sol']);
    expect(readModels([{ id: 'bare', displayName: 5 }])).toEqual([{ id: 'bare', name: 'bare', description: '', isDefault: false }]);
  });

  it('cleans and cuts the texts instead of losing the model', () => {
    const [model] = readModels([entry('sol', { displayName: 'S\u001b[31m\u202Eol', description: `Good\r\n\tfor ${'long '.repeat(200)}` })])!;
    expect(model).toMatchObject({ name: 'S [31m ol', description: expect.stringMatching(/^Good for long/) });
    expect(modelInfoSchema.safeParse(model).success).toBe(true);
  });

  it('is limited, may be empty, and is unknown when nothing in it can be read', () => {
    expect(readModels(Array.from({ length: 60 }, (_, i) => entry(`m${i}`)))).toHaveLength(50);
    expect(readModels([])).toEqual([]);
    expect(readModels([entry('review', { hidden: true })])).toEqual([]);
    expect(readModels([{ slug: 'sol' }])).toBeNull();
  });
});

describe('asking for the models', () => {
  it('reads every page, also signed out and for a key', async () => {
    const b = bench();
    expect(await b.codex.listModels(b.account)).toEqual([
      { id: 'gpt-6.1-sol', name: 'GPT-6.1-SOL', description: 'About gpt-6.1-sol.', isDefault: true },
      { id: 'gpt-6-luna', name: 'GPT-6-LUNA', description: 'About gpt-6-luna.', isDefault: false },
    ]);
    expect(b.received('model/list').map(({ params }) => params.cursor)).toEqual([null, '1', '2', '3']);
    const key = createBench({ auth: 'api_key' });
    benches.push(key);
    expect(await key.codex.listModels(key.account)).toHaveLength(2);
  });

  it('stops when the pages never end', async () => {
    const b = bench('endless-models');
    expect(await b.codex.listModels(b.account)).toHaveLength(5);
    expect(b.received('model/list')).toHaveLength(5);
  });

  it('fails when the answer makes no sense', async () => {
    const b = bench('strange-models');
    await expect(b.codex.listModels(b.account)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('works while a turn runs, in the same process', async () => {
    const b = bench();
    const stop = new AbortController();
    const listed = Promise.withResolvers<unknown>();
    await b.run('wait', { signal: stop.signal }, {
      onEvent: event => {
        if (event.type !== 'text_delta') return;
        listed.resolve(b.codex.listModels(b.account).finally(() => stop.abort()));
      },
    });
    expect(await listed.promise).toHaveLength(2);
    expect(b.starts()).toBe(1);
  });
});
