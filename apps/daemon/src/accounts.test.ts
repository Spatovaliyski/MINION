import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_CHECK_MS, OrcError, QUOTA_REFRESH_MS, type AuthKind, type Id, type ProviderId } from '@orc/contracts';
import { sampleModels, type FakeScript } from '@orc/provider-fake';
import { startBench, waitFor, type Bench } from './testing/bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
let offset = 0;
/** Everything the daemon logged. */
let logged: string[] = [];
afterEach(async () => {
  await bench?.stop();
  offset = 0;
  logged = [];
});

const hello: FakeScript = { name: 'hello', steps: [{ type: 'text', text: 'Hello' }] };
const start = async (scripts: FakeScript[] = [hello], fake = {}) => {
  bench = await startBench(scripts, {
    fake: { signedInByDefault: false, signInDelayMs: 30, ...fake },
    overrides: { clock: () => Date.now() + offset, lookEveryMs: 20, log: (level, message, data) => void logged.push(JSON.stringify([level, message, data])) },
  });
};
const add = async (alias: string, provider: ProviderId = 'claude', auth: AuthKind = 'subscription'): Promise<Id> =>
  (await bench.browser.call('addAccount', { body: { provider, auth, alias } })).id;
const account = (id: Id) => bench.app.store.read.account(id);
const view = (id: Id) => bench.app.store.read.accountView(id);
const homes = () => readdirSync(path.join(bench.dir, 'data', 'accounts'));
const phases = (id: Id) => bench.events().flatMap(event => (event.type === 'account.sign_in' && event.payload.accountId === id ? [event.payload.phase] : []));
const phase = (id: Id, wanted: string) => waitFor(`the phase ${wanted}`, () => phases(id).includes(wanted as never));
const signIn = async (id: Id) => {
  await bench.browser.call('startSignIn', { params: { id }, body: {} });
  await phase(id, 'finished');
};
const code = async (answer: Promise<{ json: any }>) => (await answer).json.error?.code;

/** Counts what the daemon asks a provider, by account. */
const spy = (provider: ProviderId) => {
  const asked: string[] = [];
  const fake = bench.fakes[provider];
  for (const name of ['whoAmI', 'sandbox', 'readQuota', 'listModels'] as const) {
    const real = fake[name].bind(fake) as (one: never) => Promise<never>;
    fake[name] = ((one: { id: Id }) => {
      asked.push(`${name} ${one.id}`);
      return real(one as never);
    }) as never;
  }
  return { asked, count: (name: string, id: Id) => asked.filter(one => one === `${name} ${id}`).length };
};

describe('adding and signing in', () => {
  it('gives each account a folder, signs in, and then knows login, sandbox and quota', async () => {
    await start();
    const id = await add('Work', 'codex');
    expect(view(id)).toMatchObject({ alias: 'Work', status: 'signed_out', sandbox: 'needs_setup', sandboxNote: expect.any(String), readings: [] });
    expect(homes()).toEqual([id]);

    await signIn(id);
    expect(phases(id)).toEqual(['started', 'finished']);
    await waitFor('the quota', () => view(id)?.readings.length === 2);
    expect(view(id)).toMatchObject({ status: 'ready', identity: `demo-${id}@example.com`, plan: 'Demo', sandbox: 'ready', sandboxNote: null });
  });

  it('refuses a name that is taken and leaves no folder behind', async () => {
    await start();
    const id = await add('Work');
    expect(await code(bench.browser.ask('addAccount', { body: { provider: 'codex', auth: 'subscription', alias: 'Work' } }))).toBe('conflict');
    expect(homes()).toEqual([id]);
  });

  it('allows one sign-in at a time per provider, and cancelling makes room', async () => {
    await start([hello], { signInDelayMs: 60_000 });
    const [one, two, other] = [await add('One'), await add('Two'), await add('Other', 'codex')];
    await bench.browser.call('startSignIn', { params: { id: one }, body: {} });
    expect(await code(bench.browser.ask('startSignIn', { params: { id: two }, body: {} }))).toBe('conflict');
    expect(await code(bench.browser.ask('startSignIn', { params: { id: one }, body: {} }))).toBe('conflict');
    expect(await code(bench.browser.ask('refreshAccount', { params: { id: one } }))).toBe('busy');
    await bench.browser.call('startSignIn', { params: { id: other }, body: {} });

    await bench.browser.call('cancelSignIn', { params: { id: one } });
    expect(phases(one)).toEqual(['started', 'cancelled']);
    expect(account(one)?.status).toBe('signed_out');
    await bench.browser.call('startSignIn', { params: { id: two }, body: {} });
    // Nothing to cancel is fine too.
    await bench.browser.call('cancelSignIn', { params: { id: one } });
    // An orderly stop ends the open ones, so that none is left half way.
    await bench.restart();
    expect([account(two)?.status, account(other)?.status]).toEqual(['signed_out', 'signed_out']);
    expect(phases(two)).toEqual(['started', 'cancelled']);
  });

  it('keeps an earlier login when a new sign-in is cancelled', async () => {
    await start();
    const id = await add('Work');
    await signIn(id);
    bench.fakes.claude.startSignIn = async () => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      return { url: 'https://example.com/secret-link', finished: promise, cancel: () => resolve(false) };
    };
    const { url } = await bench.browser.call('startSignIn', { params: { id }, body: {} });
    expect(url).toBe('https://example.com/secret-link');
    expect(account(id)?.status).toBe('signing_in');
    await bench.browser.call('cancelSignIn', { params: { id } });
    expect(account(id)?.status).toBe('ready');
    expect(JSON.stringify(bench.events()) + logged.join()).not.toContain('secret-link');
  });

  it('reports a sign-in that failed or could not start', async () => {
    await start([hello], { signInSucceeds: false });
    const id = await add('Work');
    await bench.browser.call('startSignIn', { params: { id }, body: {} });
    await phase(id, 'failed');
    expect(account(id)?.status).toBe('signed_out');

    bench.fakes.claude.startSignIn = async () => {
      throw new OrcError('unavailable', 'No such program');
    };
    expect(await code(bench.browser.ask('startSignIn', { params: { id }, body: {} }))).toBe('unavailable');
    expect(phases(id)).toEqual(['started', 'failed', 'started', 'failed']);
    expect(account(id)?.status).toBe('signed_out');
  });

  it('removes a new account whose login another one already has, and says which', async () => {
    await start();
    const first = await add('First');
    await signIn(first);
    const second = await add('Second');
    const signedOut: Id[] = [];
    const { signOut } = bench.fakes.claude;
    bench.fakes.claude.signOut = async one => (signedOut.push(one.id), signOut(one));
    bench.fakes.claude.setIdentity(second, { label: `demo-${first}@example.com`, plan: null, expiresAt: null });
    await bench.browser.call('startSignIn', { params: { id: second }, body: {} });
    await waitFor('the removal', () => bench.events('account.removed').length > 0);

    expect(bench.events('account.sign_in').at(-1)?.payload).toEqual({ accountId: second, phase: 'duplicate', duplicateOf: first });
    expect(signedOut).toEqual([second]);
    expect(homes()).toEqual([first]);
    expect((await bench.browser.call('listAccounts')).accounts.map(({ id }) => id)).not.toContain(second);
    expect(account(first)?.status).toBe('ready');
    // The place for a sign-in is free again.
    await signIn(await add('Second'));
  });

  it('keeps an account with a history when somebody signs in to the wrong login there', async () => {
    await start();
    const [first, second] = [await add('First'), await add('Second')];
    await signIn(first);
    await signIn(second);
    bench.fakes.claude.setIdentity(second, { label: `demo-${first}@example.com`, plan: null, expiresAt: null });
    await bench.browser.call('startSignIn', { params: { id: second }, body: {} });
    await phase(second, 'duplicate');
    expect(view(second)).toMatchObject({ status: 'signed_out', identity: `demo-${second}@example.com` });
    expect(homes().sort()).toEqual([first, second].sort());
  });

  it('forgets limits of the login before when another one takes its place', async () => {
    await start();
    const id = await add('Work');
    await signIn(id);
    await waitFor('the quota', () => view(id)?.readings.length === 2);
    bench.app.store.tx(w => {
      w.updateAccount(id, { limitedUntil: Date.now() + 3_600_000 });
      w.saveQuota(id, [{ label: 'limit-opus', minutes: null, usedPct: 100, resetsAt: Date.now() + 3_600_000, model: 'opus', observedAt: Date.now(), source: 'limit' }]);
    });
    bench.fakes.claude.setIdentity(id, { label: 'new@example.com', plan: 'Max', expiresAt: null });
    await bench.browser.call('refreshAccount', { params: { id } });
    expect(view(id)).toMatchObject({ identity: 'new@example.com', plan: 'Max', limitedUntil: null });
    expect(view(id)?.readings.find(({ label }) => label === 'limit-opus')?.resetsAt).toBeLessThanOrEqual(Date.now());
  });
});

describe('API keys', () => {
  const KEY = 'unusual-key-without-a-known-prefix-12345';

  it('hands the key to the provider and nobody else', async () => {
    await start();
    const id = await add('Key', 'claude', 'api_key');
    const given: string[] = [];
    const { signInWithKey } = bench.fakes.claude;
    bench.fakes.claude.signInWithKey = async (one, key) => (given.push(key), signInWithKey(one, key));
    const answer = await bench.browser.ask('setApiKey', { params: { id }, body: { apiKey: KEY } });
    expect(answer).toMatchObject({ status: 200, json: { status: 'ready', identity: `API key (${id})` } });
    expect(given).toEqual([KEY]);

    // Neither an expected nor an unexpected failure may repeat it.
    for (const error of [new OrcError('invalid', `Bad key ${KEY}`, { key: KEY }), new Error(`Crashed with ${KEY}`)]) {
      bench.fakes.claude.signInWithKey = async () => {
        throw error;
      };
      const refused = await bench.browser.ask('setApiKey', { params: { id }, body: { apiKey: KEY } });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.text).not.toContain(KEY);
    }
    expect(await code(bench.browser.ask('startSignIn', { params: { id }, body: {} }))).toBe('invalid');
    expect(await code(bench.browser.ask('setApiKey', { params: { id }, body: { apiKey: 'short' } }))).toBe('invalid');
    expect(JSON.stringify(bench.events()) + logged.join()).not.toContain(KEY);
    expect(JSON.stringify(bench.app.store.read.accounts())).not.toContain(KEY);
    expect(readFileSync(path.join(bench.dir, 'data', 'minion.db')).includes(KEY)).toBe(false);
  });

  it('refuses a key that another account uses, and one for a subscription', async () => {
    await start();
    const [first, second, plan] = [await add('A', 'claude', 'api_key'), await add('B', 'claude', 'api_key'), await add('C')];
    await bench.browser.call('setApiKey', { params: { id: first }, body: { apiKey: KEY } });
    bench.fakes.claude.setIdentity(second, { label: `API key (${first})`, plan: null, expiresAt: null });
    const answer = await bench.browser.ask('setApiKey', { params: { id: second }, body: { apiKey: KEY } });
    expect(answer).toMatchObject({ status: 409, json: { error: { code: 'conflict', message: expect.stringContaining('"A"') } } });
    expect(account(second)).toMatchObject({ status: 'signed_out', identity: null });
    expect(await code(bench.browser.ask('setApiKey', { params: { id: plan }, body: { apiKey: KEY } }))).toBe('invalid');
  });
});

describe('changing and removing', () => {
  it('renames, pauses and limits an account, and gives only keys a budget', async () => {
    await start();
    const [plan, key] = [await add('Plan'), await add('Key', 'claude', 'api_key')];
    expect(await bench.browser.call('updateAccount', { params: { id: plan }, body: { alias: 'New', enabled: false, maxParallel: 3 } })).toMatchObject({ alias: 'New', enabled: false, maxParallel: 3 });
    expect(await bench.browser.call('updateAccount', { params: { id: key }, body: { monthlyBudgetUsd: 5 } })).toMatchObject({ monthlyBudgetUsd: 5 });
    expect(await code(bench.browser.ask('updateAccount', { params: { id: plan }, body: { monthlyBudgetUsd: 5 } }))).toBe('rule_broken');
    expect(await code(bench.browser.ask('updateAccount', { params: { id: plan }, body: { alias: 'Key' } }))).toBe('conflict');
    expect(await code(bench.browser.ask('updateAccount', { params: { id: 'nobody' }, body: { alias: 'X' } }))).toBe('not_found');
  });

  it('signs out, deletes the folder and drops the roles, but not while an agent works', async () => {
    await start([{ name: 'hang', steps: [{ type: 'text', text: 'Hm' }, { type: 'hang' }] }]);
    const id = await add('Work');
    await signIn(id);
    await bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: 'lead' },
      body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId: id, rank: 0, model: null }] },
    });
    await waitFor('the check', () => view(id)?.readings.length === 2);
    await bench.say('Go');
    await waitFor('the turn', () => bench.events('turn.text').length > 0);
    for (const name of ['removeAccount', 'refreshAccount'] as const) expect(await code(bench.browser.ask(name, { params: { id } }))).toBe('busy');
    expect(await code(bench.browser.ask('startSignIn', { params: { id }, body: {} }))).toBe('busy');
    expect(account(id)?.status).toBe('ready');

    await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } });
    await waitFor('its end', () => bench.events('turn.ended').length > 0);
    await bench.browser.call('removeAccount', { params: { id } });
    expect(homes()).toEqual([]);
    expect(bench.events('account.removed')).toMatchObject([{ payload: { accountId: id } }]);
    const last = bench.events('roles.updated').at(-1);
    expect(last?.type === 'roles.updated' && last.payload.roles.find(role => role.name === 'lead')?.bindings).toEqual([]);
    expect(await code(bench.browser.ask('refreshAccount', { params: { id } }))).toBe('not_found');
  });

  it('removes an account even when the provider cannot sign it out, and one that is signing in', async () => {
    await start([hello], { signInDelayMs: 60_000 });
    const id = await add('Work');
    bench.fakes.claude.signOut = async () => {
      throw new OrcError('unavailable', 'The program is gone');
    };
    await bench.browser.call('startSignIn', { params: { id }, body: {} });
    await bench.browser.call('removeAccount', { params: { id } });
    expect(phases(id)).toEqual(['started', 'cancelled']);
    expect(homes()).toEqual([]);
  });

  it('says so when the folder cannot be deleted, and lets the owner try again', async () => {
    await start();
    const id = await add('Work');
    await signIn(id);
    const { dispose } = bench.fakes.claude;
    bench.fakes.claude.dispose = async () => {
      throw new Error('Held open');
    };
    expect(await code(bench.browser.ask('removeAccount', { params: { id } }))).toBe('unavailable');
    expect(account(id)).toMatchObject({ status: 'signed_out', removedAt: null });
    bench.fakes.claude.dispose = dispose;
    await bench.browser.call('removeAccount', { params: { id } });
    expect(existsSync(account(id)?.homeDir ?? '')).toBe(false);
  });

  it('asks for administrator rights only when the owner chose that', async () => {
    await start([hello], { sandbox: 'needs_setup' });
    const id = await add('Work', 'codex');
    const modes: string[] = [];
    const { setUpSandbox } = bench.fakes.codex;
    bench.fakes.codex.setUpSandbox = async (one, mode) => (modes.push(mode), setUpSandbox(one, mode));
    await signIn(id);
    await waitFor('the sandbox check', () => view(id)?.sandboxNote?.includes('simulated'));
    expect(modes).toEqual([]);
    expect(await bench.browser.call('setUpSandbox', { params: { id }, body: { mode: 'unelevated' } })).toMatchObject({ sandbox: 'ready', sandboxNote: null });
    expect(modes).toEqual(['unelevated']);
  });
});

describe('checks', () => {
  it('checks every known login at the start and once a day, and tells when it has expired', async () => {
    await start();
    const [id, never] = [await add('Work'), await add('Never')];
    await signIn(id);
    await waitFor('the quota', () => view(id)?.readings.length === 2);
    await bench.restart();
    const { asked, count } = spy('claude');
    await sleep(150);
    // The one of the start may have been before the spy.
    expect(count('whoAmI', id)).toBeLessThanOrEqual(1);
    asked.length = 0;

    offset = ACCOUNT_CHECK_MS + 1000;
    await waitFor('the daily check', () => count('listModels', id) === 1);
    expect(asked.filter(one => one.endsWith(id))).toEqual([`whoAmI ${id}`, `sandbox ${id}`, `readQuota ${id}`, `listModels ${id}`]);
    expect(count('whoAmI', never)).toBe(0);

    bench.fakes.claude.setIdentity(id, null);
    offset *= 2;
    await waitFor('the lost login', () => account(id)?.status === 'expired');
    // Without a login, a provider would list what anybody could choose.
    await sleep(60);
    expect(count('listModels', id)).toBe(1);
    // Its name stays, so that the owner knows where to sign in again.
    expect(account(id)?.identity).toBe(`demo-${id}@example.com`);
    expect(bench.events('account.updated').at(-1)).toMatchObject({ payload: { account: { status: 'expired' } } });
  });

  it('takes a login that says itself that it ran out for expired', async () => {
    await start();
    const id = await add('Work');
    bench.fakes.claude.setIdentity(id, { label: 'me@example.com', plan: null, expiresAt: Date.now() + 60_000 });
    await signIn(id);
    expect(account(id)?.status).toBe('ready');
    await waitFor('the quota', () => view(id)?.readings.length === 2);
    offset = 61_000;
    await waitFor('the expiry', () => account(id)?.status === 'expired');
  });

  it('asks for the quota every few minutes only while an account is in use, and never during a turn', async () => {
    const slow: FakeScript = { name: 'slow', times: 1, steps: [{ type: 'text', text: 'Hm' }, { type: 'delay', ms: 400 }] };
    await start([slow]);
    const id = await add('Work');
    await signIn(id);
    await waitFor('the quota', () => view(id)?.readings.length === 2);
    const { asked, count } = spy('claude');
    offset += QUOTA_REFRESH_MS + 1000;
    await sleep(100);
    expect(asked.filter(one => one.endsWith(id))).toEqual([]);

    await bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: 'lead' },
      body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId: id, rank: 0, model: null }] },
    });
    await bench.say('Go');
    await waitFor('the turn', () => bench.events('turn.text').length > 0);
    asked.length = 0;
    offset += ACCOUNT_CHECK_MS;
    await sleep(100);
    expect(bench.events('turn.ended')).toHaveLength(0);
    expect(asked.filter(one => one.endsWith(id))).toEqual([]);

    await waitFor('the check after it', () => count('readQuota', id) === 1);
    offset += QUOTA_REFRESH_MS + 1000;
    await waitFor('the next one', () => count('readQuota', id) === 2);
    expect(count('whoAmI', id)).toBe(1);
    offset += 2 * 3_600_000;
    await sleep(100);
    expect(count('readQuota', id)).toBe(2);
  });

  it('changes nothing when a check throws, waits longer each time, and lets the owner ask at once', async () => {
    await start();
    const id = await add('Work');
    await signIn(id);
    await waitFor('the quota', () => view(id)?.readings.length === 2);
    const before = view(id);
    const { whoAmI } = bench.fakes.claude;
    let asked = 0;
    bench.fakes.claude.whoAmI = async one => {
      if (one.id !== id) return whoAmI(one);
      asked++;
      throw new OrcError('unavailable', 'Try later');
    };
    offset = ACCOUNT_CHECK_MS + 1000;
    await waitFor('the check', () => asked === 1);
    await sleep(100);
    expect(asked).toBe(1);
    expect(view(id)).toEqual(before);
    offset += QUOTA_REFRESH_MS + 1000;
    await waitFor('the second try', () => asked === 2);
    offset += QUOTA_REFRESH_MS + 1000;
    await sleep(100);
    expect(asked).toBe(2);

    expect(await code(bench.browser.ask('refreshAccount', { params: { id } }))).toBe('unavailable');
    expect(view(id)).toEqual(before);
    bench.fakes.claude.whoAmI = whoAmI;
    expect((await bench.browser.call('refreshAccount', { params: { id } })).checkedAt).toBeGreaterThan(before?.checkedAt ?? 0);
  });

  it('never asks one account two things at once', async () => {
    await start();
    const id = await add('Work');
    let open = 0;
    let most = 0;
    for (const name of ['whoAmI', 'sandbox', 'readQuota', 'listModels', 'signInWithKey', 'signOut'] as const) {
      const real = bench.fakes.claude[name] as (...args: unknown[]) => Promise<never>;
      bench.fakes.claude[name] = (async (...args: unknown[]) => {
        most = Math.max(most, ++open);
        await sleep(15);
        try {
          return await real(...args);
        } finally {
          open--;
        }
      }) as never;
    }
    await signIn(id);
    await Promise.all([1, 2, 3].map(() => bench.browser.call('refreshAccount', { params: { id } })));
    await bench.browser.call('removeAccount', { params: { id } });
    expect(most).toBe(1);
  });

  it('believes a provider that only notices a lost login when asked for the quota', async () => {
    await start();
    const id = await add('Work', 'codex');
    await signIn(id);
    bench.fakes.codex.readQuota = async () => {
      throw new OrcError('unauthorized', 'Signed out');
    };
    await bench.browser.call('refreshAccount', { params: { id } });
    expect(account(id)?.status).toBe('expired');
  });
});

describe('models', () => {
  const ids = (id: Id) => account(id)?.models.map(model => model.id);
  const hang: FakeScript = { name: 'hang', steps: [{ type: 'text', text: 'Hm' }, { type: 'hang' }] };
  const lead = (accountId: Id) =>
    bench.browser.call('saveRole', {
      params: { id: bench.projectId, name: 'lead' },
      body: { title: 'Manager', access: 'read', instructions: '', bindings: [{ accountId, rank: 0, model: null }] },
    });

  it('are known after a sign-in and after a key, and pages are told', async () => {
    await start();
    const [plan, key] = [await add('Plan', 'codex'), await add('Key', 'claude', 'api_key')];
    expect(view(plan)?.models).toEqual([]);
    await signIn(plan);
    await bench.browser.call('setApiKey', { params: { id: key }, body: { apiKey: 'a-key-that-is-long-enough' } });
    await waitFor('both lists', () => ids(plan)?.length && ids(key)?.length);
    expect(view(plan)?.models).toEqual(sampleModels.codex);
    expect(view(key)?.models).toEqual(sampleModels.claude);
    for (const id of [plan, key]) {
      expect(bench.events('account.updated').some(({ payload }) => 'account' in payload && payload.account.id === id && payload.account.models.length > 0)).toBe(true);
    }

    // Another login can have other models.
    bench.fakes.codex.setModels(plan, sampleModels.codex.slice(0, 1));
    await bench.browser.call('startSignIn', { params: { id: plan }, body: {} });
    await waitFor('the new list', () => ids(plan)?.length === 1);
  });

  it('are asked for right after the start, for an account from before there was a list', async () => {
    await start();
    const id = await add('Work');
    await signIn(id);
    await waitFor('the list', () => ids(id)?.length);
    bench.app.store.tx(w => w.updateAccount(id, { models: [] }));
    await bench.restart();
    await waitFor('the list', () => ids(id)?.length === sampleModels.claude.length, 5000);
  });

  it('are stored only when they changed, and stay when the provider does not say', async () => {
    await start();
    const id = await add('Work');
    await signIn(id);
    await waitFor('the list', () => ids(id)?.length);
    const { count } = spy('claude');
    const refresh = () => bench.browser.call('refreshAccount', { params: { id } });
    const told = async () => {
      const before = bench.events('account.updated').length;
      await refresh();
      return bench.events('account.updated').length - before;
    };
    expect(await told()).toBe(1);
    bench.fakes.claude.setModels(id, sampleModels.claude.slice(0, 2));
    expect(await told()).toBe(2);

    bench.fakes.claude.setModels(id, null);
    const readings = view(id)?.readings[0]?.observedAt ?? 0;
    offset = 1000;
    // Neither an error for the owner nor a failed check.
    expect((await refresh()).models).toHaveLength(2);
    expect(view(id)?.readings[0]?.observedAt).toBeGreaterThan(readings);
    expect(logged.some(line => line.includes('"warn"') && line.includes('models of an account'))).toBe(true);
    expect(count('listModels', id)).toBe(3);
  });

  it('are asked for again later when the first try failed, and nothing else is', async () => {
    await start();
    const id = await add('Work');
    bench.fakes.claude.setModels(id, null);
    await signIn(id);
    await waitFor('the failure', () => logged.some(line => line.includes('models of an account')));
    const { asked, count } = spy('claude');
    await sleep(100);
    expect(asked.filter(one => one.endsWith(id))).toEqual([]);
    offset = QUOTA_REFRESH_MS + 1000;
    await waitFor('the second try', () => count('listModels', id) === 1);
    offset += QUOTA_REFRESH_MS + 1000;
    await sleep(100);
    expect(count('listModels', id)).toBe(1);
    bench.fakes.claude.setModels(id, sampleModels.claude);
    offset += QUOTA_REFRESH_MS;
    await waitFor('the list', () => ids(id)?.length);
    expect(count('readQuota', id)).toBe(0);
  });

  it('come without a check of the login, whose own failure still counts', async () => {
    await start();
    const id = await add('Work');
    bench.fakes.claude.setModels(id, null);
    await signIn(id);
    await waitFor('the failure', () => logged.some(line => line.includes('models of an account')));
    let asked = 0;
    bench.fakes.claude.whoAmI = async () => {
      asked++;
      throw new OrcError('unavailable', 'Try later');
    };
    bench.fakes.claude.setModels(id, sampleModels.claude);
    offset = ACCOUNT_CHECK_MS + 1000;
    await waitFor('the list', () => ids(id)?.length);
    await sleep(100);
    // One each for the two accounts of the bench.
    expect(asked).toBe(2);
  });

  it('come during a turn when the provider can answer then', async () => {
    await start([hang]);
    const id = await add('Work', 'codex');
    bench.fakes.codex.setModels(id, null);
    await signIn(id);
    await waitFor('the failure', () => logged.some(line => line.includes('models of an account')));
    await lead(id);
    await bench.say('Go');
    await waitFor('the turn', () => bench.events('turn.text').length > 0);
    bench.fakes.codex.setModels(id, sampleModels.codex);
    const { asked } = spy('codex');
    offset = ACCOUNT_CHECK_MS;
    await waitFor('the list', () => ids(id)?.length);
    expect(bench.events('turn.ended')).toHaveLength(0);
    expect(asked).toEqual([`listModels ${id}`]);
  });

  it('come between two turns when the provider cannot, also if the next one starts at once', async () => {
    const quick: FakeScript = { name: 'quick', times: 1, steps: [{ type: 'text', text: 'Hm' }, { type: 'delay', ms: 200 }] };
    // No regular look helps within this test.
    bench = await startBench([quick, hang], { overrides: { lookEveryMs: 600_000 } });
    const { accountId } = bench;
    const { listModels } = bench.fakes.claude;
    bench.fakes.claude.listModels = async one => {
      if (bench.app.store.read.runningTurns({ accountId: one.id }).length > 0) throw new OrcError('busy', 'In use');
      return listModels(one);
    };
    await bench.say('One');
    await waitFor('the first turn', () => bench.events('turn.text').length > 0);
    await bench.say('Two');
    expect(ids(accountId)).toEqual([]);
    await waitFor('the second turn', () => bench.events('turn.started').length === 2);
    await waitFor('the list', () => ids(accountId)?.length === sampleModels.claude.length, 5000);
    expect(bench.events('turn.ended')).toHaveLength(1);
  });
});
