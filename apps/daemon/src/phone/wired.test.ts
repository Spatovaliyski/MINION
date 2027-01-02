import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { browserOn, cookieIn, send, startBench, testPlatform } from '../testing/bench.ts';
import { HOST, proxied, startFakeTailscale } from './testing/fake-tailscale.ts';

vi.setConfig({ testTimeout: 120_000 });

it('gives phones a door of their own in the whole daemon', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orc-wired-'));
  const tailscale = await startFakeTailscale(dir, testPlatform(dir));
  const bench = await startBench([], { platform: tailscale.platform, overrides: { phone: { outside: { port: tailscale.port, ca: tailscale.authority } } } });
  try {
    expect(await bench.browser.call('turnOnPhoneAccess')).toMatchObject({ state: 'on', host: HOST });
    const target = tailscale.state().config.Web![`${HOST}:443`]!.Handlers['/']!.Proxy!;
    const remotePort = Number(new URL(target).port);
    expect(tailscale.state().config).toMatchObject(proxied(target));

    const { code } = await bench.browser.call('createPairing', { body: { host: HOST } });
    const answer = await send(remotePort, { method: 'POST', path: '/api/auth/exchange', host: HOST, origin: `https://${HOST}`, body: { code, name: 'Phone' } });
    const phone = browserOn(remotePort, cookieIn(answer) ?? '', HOST, 'https');
    expect((await phone.call('listProjects')).projects).toHaveLength(1);
    // The PC's own door takes no phone, not even a paired one that knows the port.
    expect((await browserOn(bench.app.port, phone.token, HOST, 'https').ask('me')).status).toBe(403);
    // Nor does it help to claim the PC's name there: the kind belongs to the device.
    expect(await browserOn(bench.app.port, phone.token).ask('setApprovalMode', { params: { id: bench.projectId }, body: { mode: 'full' } })).toMatchObject({ status: 403 });
    expect(bench.app.store.read.project(bench.projectId)?.approvalMode).toBe('ask');

    // A phone may take rights away from the team, and never give it any.
    for (const level of ['lead', 'own'] as const) expect(await phone.ask('setAutonomy', { params: { id: bench.projectId }, body: { level } })).toMatchObject({ status: 403 });
    expect(await phone.ask('updateProject', { params: { id: bench.projectId }, body: { freshReview: true } })).toMatchObject({ status: 403 });
    expect(await phone.call('setAutonomy', { params: { id: bench.projectId }, body: { level: 'ask' } })).toMatchObject({ approvalMode: 'ask', mergePolicy: 'manual' });

    const page = await phone.open(0, bench.app.store.epoch);
    await bench.app.stop();
    await page.closed;
    expect(tailscale.state().config.Web).toEqual({});
  } finally {
    await bench.stop();
    await tailscale.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
