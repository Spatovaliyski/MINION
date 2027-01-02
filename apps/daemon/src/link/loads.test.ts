import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineLoad } from '@orc/contracts';
import { GB } from '../testing/bench.ts';
import { eventually, everythingStored, pair, pairRaw, startComputer, stopComputers, type Computer } from './testing/link-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const OWN: MachineLoad = { processor: 'Test processor', cores: 8, cpuPct: 5, ramTotal: 32 * GB, ramFree: 16 * GB, diskTotal: 1000 * GB, diskFree: 500 * GB, workers: { inUse: 0, total: 3 } };
const THEIRS: MachineLoad = { ...OWN, processor: 'Apple M2 of nobody', cpuPct: 42.5 };
const only = async (computer: Computer) => (await computer.state()).machines[0]!;

describe('how busy a linked computer is', () => {
  it('reaches both as soon as they are connected, with nothing lent', async () => {
    const [pc, mac] = await Promise.all([startComputer('PC'), startComputer('Mac')]);
    await pair(pc, mac);
    for (const computer of [pc, mac]) expect((await eventually('its numbers', async () => (await only(computer)).load && only(computer))).load).toEqual(OWN);
  });

  it('is told again and again, kept in memory only, and gone with the connection', async () => {
    const pc = await startComputer('PC', { loadMs: 200 });
    const raw = await pairRaw(pc);
    expect(await only(pc)).not.toHaveProperty('load');
    await eventually('the PC to go on telling', async () => raw.heard.filter(({ t }) => t === 'load').length >= 3);
    expect(await raw.hears('load')).toEqual({ t: 'load', v: 1, ...OWN });

    const before = pc.app.store.read.latestSeq();
    raw.say({ t: 'load', ...THEIRS });
    expect((await eventually('its numbers', async () => (await only(pc)).load && only(pc))).load).toEqual(THEIRS);
    expect(pc.app.store.read.latestSeq()).toBe(before);

    // Whoever goes silent has no load any more, though the connection still stands.
    await eventually('them to be too old', async () => !('load' in (await only(pc))));
    expect((await only(pc)).state).toBe('connected');

    raw.say({ t: 'load', ...THEIRS });
    await eventually('them again', async () => (await only(pc)).load);
    raw.end();
    const gone = await eventually('it to be away', async () => (await only(pc)).state === 'offline' && only(pc));
    expect(gone).not.toHaveProperty('load');
    expect(everythingStored(pc)).not.toContain(THEIRS.processor);
  });

  it('is refused when it is not what it should be, and changes nothing', async () => {
    const pc = await startComputer('PC');
    const raw = await pairRaw(pc);
    raw.say({ t: 'load', ...THEIRS, ramFree: THEIRS.ramTotal + 1 });
    expect(await raw.hears('error')).toMatchObject({ code: 'invalid' });
    expect(await only(pc)).not.toHaveProperty('load');
  });
});
