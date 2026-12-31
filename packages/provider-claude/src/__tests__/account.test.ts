import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderAccount } from '@orc/contracts';
import { createBench, FAKE_CLI, KEY, until, type Bench } from './setup.ts';

let bench: Bench;
let keyAccount: ProviderAccount;
beforeEach(() => {
  bench = createBench();
  keyAccount = { ...bench.account, auth: 'api_key' };
});
afterEach(async () => {
  await bench.cleanUp();
  expect(bench.left()).toEqual([]);
});

describe('who is signed in', () => {
  it('is nobody in an empty folder', async () => {
    expect(await bench.provider.whoAmI(bench.account)).toBeNull();
  });

  it('comes from the status when that names the email', async () => {
    bench.signedIn({ email: 'me@example.com', orgName: "me@example.com's Organization", subscriptionType: 'max', loginExpiresAt: '2027-01-02T03:04:05Z' });
    expect(await bench.provider.whoAmI(bench.account)).toEqual({ label: 'me@example.com', plan: 'max', expiresAt: Date.parse('2027-01-02T03:04:05Z') });
  });

  it('is asked for when the status leaves it out, without sending a prompt', async () => {
    bench.signedIn({});
    expect(await bench.provider.whoAmI(bench.account)).toEqual({ label: 'asked@example.com (Workshop)', plan: 'max', expiresAt: null });
    expect(bench.seen('prompt')).toEqual([]);
  });

  it.each([{ authMethod: 'oauth_token' }, { apiProvider: 'bedrock' }])('does not accept %o as the plan login', async status => {
    bench.signedIn({ email: 'me@example.com', ...status });
    expect(await bench.provider.whoAmI(bench.account)).toBeNull();
    expect(bench.logs.join()).toContain('unexpected way');
  });

  it('is nobody only when Claude Code says so twice', async () => {
    bench.signedIn();
    bench.fake('blip');
    expect(await bench.provider.whoAmI(bench.account)).toMatchObject({ label: 'me@example.com' });
    expect(bench.seen('args')).toHaveLength(2);
  });

  it('is an error, not signed out, when Claude Code cannot tell', async () => {
    bench.fake('garbage');
    await expect(bench.provider.whoAmI(bench.account)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('one login, one program', () => {
  it('never runs two of them, whatever is asked for at the same time', async () => {
    bench.fake('slow', { FAKE_USAGE: '{"rate_limits":{"five_hour":{"utilization":1}}}' });
    const signIn = bench.provider.startSignIn(bench.account, 'browser');
    expect(await (await signIn).finished).toBe(true);
    await Promise.all([bench.provider.whoAmI(bench.account), bench.provider.readQuota(bench.account), bench.provider.whoAmI(bench.account), bench.provider.signOut(bench.account), bench.run()]);
    expect(bench.seen('prompt')).toHaveLength(1);
    expect(bench.running).toEqual({ now: 0, most: 1 });
  });

  it('checks nothing while a turn runs, and is free as soon as it is done', async () => {
    bench.fake('hang');
    const running = bench.run();
    await until(() => bench.seen('prompt').length > 0);
    for (const ask of ['whoAmI', 'readQuota', 'signOut'] as const) await expect(bench.provider[ask](bench.account)).rejects.toMatchObject({ code: 'busy' });
    await expect(bench.provider.startSignIn(bench.account, 'terminal')).rejects.toMatchObject({ code: 'busy' });
    expect(bench.seen('pid')).toHaveLength(1);
    // Another account has another login.
    expect(await bench.provider.whoAmI({ ...bench.account, id: 'other' })).toBeNull();
    bench.stop.abort();
    await running;
    bench.fake('ok');
    for await (const event of bench.provider.run({ ...bench.request(), signal: new AbortController().signal }, async () => 'deny')) {
      if (event.type === 'done') expect(await bench.provider.whoAmI(bench.account)).toBeNull();
    }
  });

  it('says busy during a sign-in, and is free again after a cancelled or failed one', async () => {
    bench.fake('hang');
    const signIn = await bench.provider.startSignIn(bench.account, 'browser');
    await expect(bench.provider.whoAmI(bench.account)).rejects.toMatchObject({ code: 'busy' });
    signIn.cancel();
    bench.fake('ok');
    expect(await bench.provider.whoAmI(bench.account)).toBeNull();
    bench.program.path = '';
    await expect(bench.provider.startSignIn(bench.account, 'browser')).rejects.toMatchObject({ code: 'unavailable' });
    bench.program.path = FAKE_CLI;
    expect(await bench.provider.whoAmI(bench.account)).toBeNull();
  });

  it('starts no waiting check after a dispose', async () => {
    bench.fake('usage-hang');
    const checks = [bench.provider.readQuota(bench.account), bench.provider.readQuota(bench.account)];
    const results = Promise.allSettled(checks);
    await until(() => bench.seen('get_usage').length > 0);
    await bench.provider.dispose();
    expect((await results).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(bench.seen('pid')).toHaveLength(1);
  });
});

describe('signing in with a plan', () => {
  it('runs the plan login in the folder of the account and keeps its output to itself', async () => {
    const signIn = await bench.provider.startSignIn(bench.account, 'browser');
    expect(await signIn.finished).toBe(true);
    expect(bench.seen('args')[0]).toEqual(['auth', 'login', '--claudeai']);
    expect(bench.started[0]?.owner).toEqual({ kind: 'sign_in', accountId: 'acc' });
    expect(bench.logs.join()).not.toContain('secret-code');
    expect(await bench.provider.whoAmI(bench.account)).toMatchObject({ label: 'new@example.com' });
  });

  it('reports a failure and a cancel as false', async () => {
    bench.fake('refuse');
    expect(await (await bench.provider.startSignIn(bench.account, 'browser')).finished).toBe(false);
    bench.fake('hang');
    const signIn = await bench.provider.startSignIn(bench.account, 'browser');
    signIn.cancel();
    expect(await signIn.finished).toBe(false);
  });

  it('notices when the login in the terminal is done, also when an older one is replaced', async () => {
    bench.signedIn({ email: 'me@example.com', loginExpiresAt: '2026-12-01T00:00:00Z' });
    const signIn = await bench.provider.startSignIn(bench.account, 'terminal');
    let finished = false;
    void signIn.finished.then(() => (finished = true));
    expect(bench.terminals[0]).toMatchObject({ args: ['auth', 'login', '--claudeai'], env: { CLAUDE_CONFIG_DIR: bench.home, CLAUDE_CODE_TMPDIR: join(bench.dir, 'scratch', 't-acc') } });
    expect(existsSync(join(bench.dir, 'scratch', 't-acc'))).toBe(true);
    await until(() => bench.seen('args').length >= 2);
    expect(finished).toBe(false);
    bench.signedIn({ email: 'me@example.com', loginExpiresAt: '2027-02-01T00:00:00Z' });
    expect(await signIn.finished).toBe(true);
  });

  it('ends when it is cancelled, even if the program can not be stopped', async () => {
    const { spawn } = bench.platform;
    let really = async () => {};
    bench.platform.spawn = (...args) => {
      const managed = spawn(...args);
      really = managed.kill;
      return { ...managed, kill: () => Promise.reject(new Error('refused')) };
    };
    bench.fake('hang');
    const signIn = await bench.provider.startSignIn(bench.account, 'browser');
    signIn.cancel();
    expect(await signIn.finished).toBe(false);
    await really();
  });

  it('can be cancelled in the terminal', async () => {
    const signIn = await bench.provider.startSignIn(bench.account, 'terminal');
    signIn.cancel();
    expect(await signIn.finished).toBe(false);
  });

  it('is refused for key accounts and when the build does not allow it', async () => {
    await expect(bench.provider.startSignIn(keyAccount, 'browser')).rejects.toMatchObject({ code: 'invalid' });
    await bench.cleanUp();
    bench = createBench({ allowClaudePlanLogin: false });
    await expect(bench.provider.startSignIn(bench.account, 'browser')).rejects.toMatchObject({ code: 'rule_broken' });
    await expect(bench.provider.signInWithKey({ ...bench.account, auth: 'api_key' }, KEY)).resolves.toBeUndefined();
  });
});

describe('API keys', () => {
  it('are kept in the folder until sign-out', async () => {
    expect(await bench.provider.whoAmI(keyAccount)).toBeNull();
    await bench.provider.signInWithKey(keyAccount, ` ${KEY}\n`);
    expect(await bench.provider.whoAmI(keyAccount)).toEqual({ label: 'API key …1234', plan: null, expiresAt: null });
    expect(await bench.provider.readQuota(keyAccount)).toEqual([]);
    await bench.provider.signOut(keyAccount);
    expect(await bench.provider.whoAmI(keyAccount)).toBeNull();
  });

  it.each(['', 'hello', 'sk-ant-oat01-abcdefgh', 'sk-ant-api03-ab cd efgh'])('refuses %j without repeating it', async key => {
    const error = await bench.provider.signInWithKey(keyAccount, key).catch(e => e);
    expect(error).toMatchObject({ code: 'invalid' });
    if (key) expect(error.message).not.toContain(key);
    expect(existsSync(join(bench.home, 'api-key'))).toBe(false);
  });
});

describe('signing out', () => {
  it('is checked afterwards', async () => {
    bench.signedIn();
    await bench.provider.signOut(bench.account);
    expect(await bench.provider.whoAmI(bench.account)).toBeNull();

    bench.signedIn();
    bench.fake('stuck');
    await expect(bench.provider.signOut(bench.account)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('quota', () => {
  const usage = (reply: unknown) => bench.fake('ok', { FAKE_USAGE: JSON.stringify(reply) });

  it('reads the plan windows without sending a prompt', async () => {
    usage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 12, resets_at: '2026-12-29T20:00:00Z' }, seven_day: { utilization: null, resets_at: null } } });
    expect(await bench.provider.readQuota(bench.account)).toEqual([
      { label: '5h', minutes: 300, usedPct: 12, resetsAt: Date.parse('2026-12-29T20:00:00Z'), model: null },
      { label: 'weekly', minutes: 10080, usedPct: null, resetsAt: null, model: null },
    ]);
    expect(bench.seen('prompt')).toEqual([]);
  });

  it('does not give the reset time of one login to the next', async () => {
    const windows = (resets_at: string | null) => usage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 12, resets_at } } });
    windows('2099-01-01T00:00:00Z');
    await bench.provider.readQuota(bench.account);
    windows(null);
    expect(await bench.provider.readQuota(bench.account)).toMatchObject([{ resetsAt: Date.parse('2099-01-01T00:00:00Z') }]);
    await bench.provider.signOut(bench.account);
    expect(await bench.provider.readQuota(bench.account)).toMatchObject([{ resetsAt: null }]);
  });

  it('is unknown when the format has changed, and an error when it could not be read', async () => {
    usage({ something: 'else' });
    expect(await bench.provider.readQuota(bench.account)).toEqual([
      { label: '5h', minutes: 300, usedPct: null, resetsAt: null, model: null },
      { label: 'weekly', minutes: 10080, usedPct: null, resetsAt: null, model: null },
    ]);
    usage({ rate_limits_available: true, rate_limits: null });
    await expect(bench.provider.readQuota(bench.account)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('does not wait forever', async () => {
    await bench.cleanUp();
    bench = createBench({ timing: { questionMs: 1500 } });
    bench.fake('usage-hang+ignore-eof');
    await expect(bench.provider.readQuota(bench.account)).rejects.toMatchObject({ code: 'unavailable' });
  });
});
