import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FromDaemon, LookedPage, ToDaemon } from '@orc/contracts';
import { lookThrough, type Looking } from './looking.ts';
import type { Bench } from './testing/bench.ts';
import { idle, startTeam } from './testing/team-bench.ts';

// One of them starts a whole daemon.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

const page: LookedPage = { address: 'http://localhost:5173/', title: 'Shop', text: 'Tea', errors: [], picture: 'AAAA' };

describe('lookThrough', () => {
  const line = (timeoutMs?: number) => {
    const sent: Extract<FromDaemon, { type: 'look' }>[] = [];
    let answer: (message: ToDaemon) => void = () => {};
    const looking = lookThrough({ send: message => void sent.push(message), onMessage: listener => (answer = listener) }, timeoutMs);
    return { looking, sent, answer: (id: number, found: LookedPage | { problem: string }) => answer({ type: 'looked', id, page: found }) };
  };
  const options = { isNarrow: false, ownPorts: [4317] };

  it('gives each answer to the one that asked', async () => {
    const { looking, sent, answer } = line();
    const first = looking.look('http://localhost:1/', options);
    const second = looking.look('http://localhost:2/', options);
    answer(sent[1]!.id, { ...page, title: 'Two' });
    answer(99, page);
    answer(sent[0]!.id, { problem: 'Nothing answers there' });

    await expect(first).rejects.toThrow('Nothing answers there');
    expect((await second).title).toBe('Two');
    expect(sent[0]).toMatchObject({ type: 'look', address: 'http://localhost:1/', ownPorts: [4317] });
  });

  it('does not wait for ever', async () => {
    await expect(line(5).looking.look('http://localhost:1/', options)).rejects.toThrow('too long');
  });
});

describe('look_at_page', () => {
  let bench: Bench;
  afterEach(async () => {
    await bench?.stop();
  });

  it('shows a worker pages of this PC and nothing else, and leaves the picture out of the text', async () => {
    const look = vi.fn<Looking['look']>(async () => ({ ...page, text: 'The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' }));
    const team = await startTeam([{ name: 'idle', steps: idle }], { looking: { look } });
    bench = team;
    await team.addTask();
    const session = await team.until('the worker', () => team.fakes.codex.turns.length > 0 && team.app.store.read.runningTurns({ projectId: team.projectId })[0]?.sessionId);

    const seen = await team.call(session, 'look_at_page', { address: 'localhost:5173', phone: true });
    expect(seen.ok).toBe(true);
    expect(seen.value).toMatchObject({ title: 'Shop' });
    expect(seen.value).not.toHaveProperty('picture');
    expect(seen.value.text).not.toContain('abcdefghijklmnop');
    expect(look).toHaveBeenCalledWith('http://localhost:5173/', { isNarrow: true, ownPorts: expect.arrayContaining([team.app.port]) });

    look.mockClear();
    for (const address of ['https://example.com/', 'http://192.168.1.1/', 'http://localhost.example.com/', 'file:///C:/secret.txt', 'http://me:pass@localhost:1/', 'javascript:alert(1)', '']) {
      expect([address, (await team.call(session, 'look_at_page', { address })).ok]).toEqual([address, false]);
    }
    expect(look).not.toHaveBeenCalled();
  });
});
