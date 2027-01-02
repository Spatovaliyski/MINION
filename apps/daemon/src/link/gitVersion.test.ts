import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LENDING, MIN_LINK_GIT_VERSION, type Lending } from '@orc/contracts';
import type { Core } from '../core.ts';
import { needLinkGit } from './gitVersion.ts';
import { inState, startCheckers, submit } from './testing/check-bench.ts';
import { begin, handoverIs } from './testing/handover-bench.ts';
import { pair, stopComputers, type Computer } from './testing/link-bench.ts';
import { giveTask, newProject, share, startSharer, startTwo } from './testing/share-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const OLD = '2.39.5';
const TOO_OLD = `Git ${OLD} on this computer is too old to share work with a linked computer. Update Git to ${MIN_LINK_GIT_VERSION} or newer`;
const isTooOld = { code: 'rule_broken', message: expect.stringContaining(TOO_OLD), details: { reason: 'git' } };
const setLending = async (from: Computer, to: Computer, lending: Lending) => (await from.browser.ask('setLending', { params: { id: await to.id() }, body: { lending } })).json.error;

describe('a Git that is too old for work with a linked computer', () => {
  it.each([['macos', true], ['windows', false]] as const)('says on %s where the new one is: %s', async (system, isNamed) => {
    const core = { platform: { system, findProgram: async () => ({ path: 'git', version: OLD, source: 'system' }) }, store: { read: { settings: () => ({ machine: { programs: {} } }) } } } as unknown as Core;
    const error = await needLinkGit(core).then(() => null, (reason: Error) => reason);
    expect(error?.message).toContain(TOO_OLD);
    expect(error?.message.includes('Command Line Tools')).toBe(isNamed);
  });

  it('shares, lends and moves nothing, and takes nothing back that was decided before', async () => {
    const [pc, mac] = await Promise.all([startSharer('PC'), startSharer('Mac')]);
    await pair(pc, mac);
    const { id } = await newProject(pc);
    const macId = await mac.id();
    const body = { helpers: [{ machineId: macId, sendIgnoredFiles: false }], helperGates: null };
    const checks: Lending = { ...DEFAULT_LENDING, mode: 'checks' };
    for (const computer of [pc, mac]) computer.git.version = OLD;
    expect((await pc.browser.ask('setProjectMachines', { params: { id }, body })).json.error).toMatchObject(isTooOld);
    expect((await pc.browser.ask('proposeHandover', { params: { id }, body: { machineId: macId } })).json.error).toMatchObject(isTooOld);
    expect(await setLending(mac, pc, checks)).toMatchObject(isTooOld);
    expect(pc.app.store.read.projectHelpers(id)).toEqual([]);

    for (const computer of [pc, mac]) computer.git.version = MIN_LINK_GIT_VERSION;
    await share(pc, [{ id: macId }], id);
    expect(await setLending(mac, pc, checks)).toBeUndefined();
    for (const computer of [pc, mac]) computer.git.version = OLD;
    expect(await setLending(mac, pc, { ...DEFAULT_LENDING, mode: 'off' })).toBeUndefined();
    await share(pc, [], id);
  });

  it('accepts no project from another one', async () => {
    const [pc, mac] = await Promise.all([startSharer('PC'), startSharer('Mac')]);
    await pair(pc, mac);
    const { id } = await newProject(pc);
    mac.git.version = OLD;
    await expect(begin(pc, mac, id)).rejects.toThrow('too old to share work');
    await handoverIs(mac, id, 'proposed');
  });

  it.each(['here', 'there'] as const)('sends and takes no commits, and says which one is too old (%s)', async where => {
    const { pc, mac, project } = await startTwo();
    const { ref } = await giveTask(pc, mac, project.id);
    (where === 'here' ? pc : mac).git.version = OLD;
    const error = await pc.link().sharing.prepare(ref).then(() => null, (reason: Error) => reason);
    expect(error?.message).toContain(TOO_OLD);
    expect(error?.message.startsWith('The other computer says')).toBe(where === 'there');
  });

  it('still does all the work of a project on this computer alone', async () => {
    const { pc, project, ran } = await startCheckers({ lending: null });
    pc.git.version = OLD;
    await inState(pc, submit(pc, project).id, 'review');
    expect(ran()).toEqual(['typecheck PC', 'boundaries PC', 'test PC']);
  });
});
