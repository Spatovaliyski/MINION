import { describe, expect, it } from 'vitest';
import {
  AUTO_MODEL,
  bindingClash,
  CONFIG_FILE,
  DEFAULT_SETTINGS,
  generalSettingsPatchSchema,
  machineSettingsPatchSchema,
  ALWAYS_PROTECTED,
  MANUAL_PATHS,
  needsOwnerApproval,
  configFileSchema,
  roleInputSchema,
  roleSchema,
  settingsSchema,
  TEAM_TEMPLATE,
} from '../index.ts';

describe('minion.json', () => {
  it('fills in what is left out', () => {
    expect(configFileSchema.parse({ gates: [{ name: 'unit', run: 'pnpm test' }] })).toEqual({
      baseBranch: 'main',
      setup: null,
      setupTimeoutSec: 900,
      gates: [{ name: 'unit', run: 'pnpm test', timeoutSec: 900, exclusive: false, beforeReview: true }],
      protectedPaths: [...ALWAYS_PROTECTED],
    });
  });

  it('always protects itself, the manual of the project, its workflows and its sign-ins, without listing anything twice', () => {
    expect(ALWAYS_PROTECTED).toEqual(expect.arrayContaining([CONFIG_FILE, ...MANUAL_PATHS, '.github/**', '**/.env*']));
    expect(configFileSchema.parse({ protectedPaths: ['infra/**'] }).protectedPaths).toEqual([...ALWAYS_PROTECTED, 'infra/**']);
    expect(configFileSchema.parse({ protectedPaths: ['.ai/**', CONFIG_FILE] }).protectedPaths).toEqual([...ALWAYS_PROTECTED]);
  });

  it.each([
    ['a misspelled key', { gate: [] }],
    ['a misspelled gate key', { gates: [{ name: 'a', run: 'b', timeout: 3 }] }],
    ['a word for when a gate runs', { gates: [{ name: 'a', run: 'b', beforeReview: 'no' }] }],
    ['two gates with one name', { gates: [{ name: 'a', run: 'b' }, { name: 'A', run: 'c' }] }],
    ['an empty command', { gates: [{ name: 'a', run: ' ' }] }],
    ['a command of two lines', { gates: [{ name: 'a', run: 'b\nc' }] }],
    ['a setup of two lines', { setup: 'a\r\nb' }],
    ['a gate name that is a path', { gates: [{ name: '../a', run: 'b' }] }],
  ])('refuses %s', (_, file) => expect(configFileSchema.safeParse(file).success).toBe(false));
});

describe('needsOwnerApproval', () => {
  it('is true for protected files and gate scripts only', () => {
    expect(needsOwnerApproval([{ kind: 'gate_script_changed', path: 'package.json' }], true)).toBe(true);
    expect(needsOwnerApproval([{ kind: 'protected', path: '.env' }], true)).toBe(true);
    expect(needsOwnerApproval([{ kind: 'check_settings_changed', path: 'pnpm-lock.yaml' }], false)).toBe(true);
    expect(needsOwnerApproval([{ kind: 'check_settings_changed', path: 'pnpm-lock.yaml' }], true)).toBe(false);
    expect(needsOwnerApproval([{ kind: 'tests_removed', path: 'a.test.ts' }], false)).toBe(false);
    expect(needsOwnerApproval([{ kind: 'rule_maybe_outdated', path: '.ai/rules/tests.md' }], false)).toBe(false);
    expect(needsOwnerApproval([], false)).toBe(false);
  });
});

describe('settings', () => {
  it('has valid defaults', () => {
    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps a patch as small as it was sent', () => {
    expect(generalSettingsPatchSchema.parse({ keepAwake: false })).toEqual({ keepAwake: false });
    expect(machineSettingsPatchSchema.parse({ programs: { codex: null } })).toEqual({ programs: { codex: null } });
  });

  it('refuses unknown settings', () => {
    expect(generalSettingsPatchSchema.safeParse({ allowedHosts: [] }).success).toBe(false);
  });
});

describe('roles', () => {
  const input = { title: 'Reviewer', access: 'read', active: true, instructions: '', bindings: [], reportsTo: 'lead', contacts: [] } as const;

  it('never gives the lead write access', () => {
    const lead = { projectId: 'p1', name: 'lead', ...input };
    expect(roleSchema.safeParse(lead).success).toBe(true);
    expect(roleSchema.safeParse({ ...lead, access: 'write' }).success).toBe(false);
    expect(roleSchema.safeParse({ ...lead, name: 'tests', access: 'write' }).success).toBe(true);
  });

  it('lists whom it may ask only once, and never the lead', () => {
    const allows = (contacts: string[]) => roleSchema.safeParse({ projectId: 'p1', name: 'tests', ...input, contacts }).success;
    expect([allows(['docs']), allows(['docs', 'docs']), allows(['lead'])]).toEqual([true, false, false]);
  });

  it('starts every project with valid roles, the lead first', () => {
    for (const template of TEAM_TEMPLATE) expect(roleSchema.safeParse({ projectId: 'p1', active: true, bindings: [], reportsTo: 'lead', contacts: [], ...template }).error).toBeUndefined();
    expect(TEAM_TEMPLATE.map(role => role.name)).toEqual(['lead', 'designer', 'developer', 'tester']);
  });

  it('needs different accounts and ranks', () => {
    const parse = (bindings: { accountId: string; rank: number }[]) => roleInputSchema.safeParse({ ...input, bindings: bindings.map(binding => ({ ...binding, model: null })) }).success;
    expect(parse([{ accountId: 'a', rank: 0 }, { accountId: 'b', rank: 1 }])).toBe(true);
    expect(parse([{ accountId: 'a', rank: 0 }, { accountId: 'a', rank: 1 }])).toBe(false);
    expect(parse([{ accountId: 'a', rank: 0 }, { accountId: 'b', rank: 0 }])).toBe(false);
  });

  it('has a model per account and none of its own', () => {
    const work = { accountId: 'a', rank: 0, model: 'opus' };
    const spare = { accountId: 'b', rank: 1, model: AUTO_MODEL };
    expect(roleInputSchema.parse({ ...input, bindings: [work, spare] }).bindings).toEqual([work, spare]);
    expect(roleInputSchema.safeParse({ ...input, bindings: [{ accountId: 'a', rank: 0 }] }).success).toBe(false);
    expect(roleInputSchema.safeParse({ ...input, model: 'opus' }).success).toBe(false);
  });

  it('finds a second subscription of the same provider', () => {
    const work = { id: 'work', provider: 'codex', auth: 'subscription' } as const;
    const home = { id: 'home', provider: 'codex', auth: 'subscription' } as const;
    const key = { id: 'key', provider: 'codex', auth: 'api_key' } as const;
    const claude = { id: 'claude', provider: 'claude', auth: 'subscription' } as const;
    expect(bindingClash([work, key, claude])).toBeNull();
    expect(bindingClash([work, claude, home])).toEqual([work, home]);
  });
});
