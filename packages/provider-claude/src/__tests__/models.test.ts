import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { modelInfoSchema } from '@orc/contracts';
import { createPlatform } from '@orc/platform';
import { readModels } from '../models.ts';
import { createClaudeProvider } from '../provider.ts';
import { createBench, KEY, until, type Bench } from './setup.ts';

const entry = (value: string, resolvedModel: string, more: object = {}) => ({ value, resolvedModel, displayName: value.toUpperCase(), description: `About ${value}`, ...more });
const STANDARD = entry('default', 'claude-opus-5-6');
const OPUS = entry('opus', 'claude-opus-5-6');
const HAIKU = entry('haiku', 'claude-haiku-5-5');
/** Without the older ones, which the last test of these is about. */
const latest = (reply: unknown) => readModels(reply)?.filter(({ isOlder }) => !isOlder);
const defaultOf = (reply: unknown[]) => readModels(reply)?.filter(({ isDefault }) => isDefault).map(({ id }) => id);

describe('the answer of Claude Code', () => {
  it('names each model once, in its order, without the entry for the default', () => {
    expect(latest([STANDARD, OPUS, HAIKU, { ...HAIKU, displayName: 'Again' }])).toEqual([
      { id: 'opus', name: 'Opus 5.6', description: 'About opus', isDefault: true },
      { id: 'haiku', name: 'Haiku 5.5', description: 'About haiku', isDefault: false },
    ]);
  });

  it('keeps the levels of effort, and none for a model that takes none', () => {
    const opus = { ...OPUS, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'xhigh', 'ultra-deep', 'low'] };
    const levels = [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium', mark: 'recommended' },
      { id: 'xhigh', name: 'Extra' },
      // One that Claude Code got after this was written.
      { id: 'ultra-deep', name: 'Ultra deep' },
    ];
    expect(latest([opus, HAIKU])!.map(({ efforts }) => efforts)).toEqual([levels, []]);
    // Nothing is recommended for a model nobody knows.
    expect(latest([{ ...opus, resolvedModel: 'my-model' }])![0]!.efforts!.filter(({ mark }) => mark)).toEqual([]);
    // A Claude Code that says nothing about effort leaves it unknown.
    expect(latest([OPUS, HAIKU])!.map(({ efforts }) => efforts)).toEqual([undefined, undefined]);
  });

  it('adds the older models of the lines it lists, with the levels they take', () => {
    const older = (reply: unknown[]) => readModels(reply)!.filter(({ isOlder }) => isOlder);
    const ids = (reply: unknown[]) => older(reply).map(({ efforts, ...model }) => ({ ...model, efforts: efforts?.map(({ id }) => id) }));
    const sonnet = entry('sonnet', 'claude-sonnet-5-5', { supportsEffort: true, supportedEffortLevels: ['low'] });

    // Not Sonnet 5.6: this Claude Code or this plan doesn't have it yet. And no Fable, which isn't listed at all.
    expect(ids([sonnet, HAIKU])).toEqual([
      { id: 'claude-sonnet-5', name: 'Sonnet 5', description: '', isDefault: false, isOlder: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', description: '', isDefault: false, isOlder: true, efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'claude-haiku-4-5', name: 'Haiku 4.5', description: '', isDefault: false, isOlder: true, efforts: [] },
    ]);
    // The newest of today becomes an older one by itself.
    expect(older([entry('opus', 'claude-opus-6')]).map(({ name }) => name)).toEqual(['Opus 5.6', 'Opus 5.5', 'Opus 5', 'Opus 4.8', 'Opus 4.7', 'Opus 4.6']);
    // One that is listed stays once and in its words, whatever its name there.
    const listed = entry('claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', { displayName: 'Haiku before' });
    expect(older([HAIKU, listed])).toMatchObject([{ id: 'claude-haiku-4-5-20251001', name: 'Haiku before' }]);
    // What nobody can date is never called old.
    expect(older([entry('custom', 'my-model'), { value: 'opus' }])).toEqual([]);
  });

  it('marks no default unless exactly one model is behind it', () => {
    expect(defaultOf([STANDARD, OPUS, HAIKU])).toEqual(['opus']);
    expect(defaultOf([STANDARD, OPUS, entry('claude-opus-5-6', 'claude-opus-5-6')])).toEqual([]);
    expect(defaultOf([entry('default', 'claude-opus-5-6[1m]'), OPUS])).toEqual([]);
    expect(defaultOf([{ value: 'default' }, { value: 'opus' }])).toEqual([]);
    expect(defaultOf([OPUS])).toEqual([]);
  });

  it('loses only the entries that can not be used', () => {
    const odd = [null, 7, {}, { value: 12 }, { value: '' }, { value: 'x'.repeat(101) }, { value: 'op\u0000us' }, { value: 'auto' }];
    expect(latest([...odd, OPUS])?.map(({ id }) => id)).toEqual(['opus']);
    expect(readModels([{ value: 'bare', displayName: 5 }])).toEqual([{ id: 'bare', name: 'bare', description: '', isDefault: false }]);
  });

  it('cleans and cuts the texts instead of losing the model', () => {
    const [model] = readModels([{ value: 'opus', displayName: 'O\u001b[31m\u202Epus', description: `Good\r\n\tfor ${'long '.repeat(200)}` }])!;
    expect(model).toMatchObject({ name: 'O [31m pus', description: expect.stringMatching(/^Good for long/) });
    expect(modelInfoSchema.safeParse(model).success).toBe(true);
    // Not half of a character at the end.
    expect(readModels([{ value: 'a', displayName: `${'x'.repeat(99)}😀` }])).toMatchObject([{ name: 'x'.repeat(99) }]);
  });

  it('is limited, may be empty, and is unknown when nothing in it can be read', () => {
    expect(readModels(Array.from({ length: 60 }, (_, i) => entry(`m${i}`, `m${i}`)))).toHaveLength(50);
    expect(readModels([])).toEqual([]);
    expect(readModels([STANDARD])).toEqual([]);
    expect(readModels([{ id: 'opus' }])).toBeNull();
    expect(readModels({ models: [] })).toBeNull();
  });
});

describe('asking for the models', () => {
  let bench: Bench;
  beforeEach(() => void (bench = createBench()));
  afterEach(async () => {
    await bench.cleanUp();
    expect(bench.left()).toEqual([]);
  });
  const lists = (models: unknown, mode = 'ok') => bench.fake(mode, { FAKE_MODELS: JSON.stringify(models) });

  it('sends no prompt, for a plan and for a key', async () => {
    lists([STANDARD, OPUS]);
    const opus = expect.arrayContaining([expect.objectContaining({ id: 'opus', isDefault: true })]);
    expect(await bench.provider.listModels(bench.account)).toEqual(opus);
    const keyAccount = { ...bench.account, auth: 'api_key' as const };
    await expect(bench.provider.listModels(keyAccount)).rejects.toMatchObject({ code: 'unauthorized' });
    await bench.provider.signInWithKey(keyAccount, KEY);
    expect(await bench.provider.listModels(keyAccount)).toEqual(opus);
    expect(bench.seen('prompt')).toEqual([]);
  });

  it('waits for other checks of the account, and is refused while a turn runs', async () => {
    lists([OPUS]);
    await Promise.all([bench.provider.listModels(bench.account), bench.provider.whoAmI(bench.account), bench.provider.listModels(bench.account)]);
    expect(bench.running).toEqual({ now: 0, most: 1 });
    lists([OPUS], 'hang');
    const turn = bench.run();
    await until(() => bench.seen('prompt').length > 0);
    await expect(bench.provider.listModels(bench.account)).rejects.toMatchObject({ code: 'busy' });
    bench.stop.abort();
    await turn;
  });

  it('fails when the answer is unknown or does not come', async () => {
    lists([{ id: 'opus' }]);
    await expect(bench.provider.listModels(bench.account)).rejects.toMatchObject({ code: 'unavailable' });
    expect(bench.logs.join()).toContain('unknown format');
    await bench.cleanUp();
    bench = createBench({ timing: { questionMs: 1500 } });
    bench.fake('never-start+ignore-eof');
    await expect(bench.provider.listModels(bench.account)).rejects.toMatchObject({ code: 'unavailable' });
  });

  /** With an empty folder for the account, so nobody is signed in. Starts Claude Code, but sends it nothing. */
  it('works with the installed Claude Code', { timeout: 60_000 }, async ({ skip }) => {
    const platform = createPlatform({ dataDir: bench.dir });
    const program = await platform.findProgram('claude');
    if (!program) return skip('Claude Code is not installed');
    const logs: string[] = [];
    const provider = createClaudeProvider({ commandSandbox: false })({ platform, program: async () => program, scratchDir: bench.dir, checkCommand: () => null, isHarmless: () => false, log: (_level, message) => void logs.push(message) });
    const models = await provider.listModels(bench.account);
    expect(models.map(({ id }) => id)).toEqual(expect.arrayContaining(['opus', 'sonnet', 'haiku']));
    expect(models.map(({ id }) => id)).not.toContain('default');
    expect(models.filter(({ isDefault }) => isDefault).length).toBeLessThanOrEqual(1);
    expect(logs).not.toContain('The model list of Claude Code has an unknown format');
  });
});
