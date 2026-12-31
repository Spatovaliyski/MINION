import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { Core } from '../core.ts';
import { startBench, waitFor, type Bench } from '../testing/bench.ts';
import { createNotes, type AgentAuthor } from './notes.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
afterEach(async () => {
  await bench?.stop();
});
const setUp = async () => {
  bench = await startBench([{ name: 'hello', steps: [{ type: 'text', text: 'Hello' }] }]);
  const { store } = bench.app;
  const notes = createNotes({ store, clock: Date.now, newId: randomUUID } as unknown as Core);
  const author: AgentAuthor = { role: 'Backend', projectId: bench.projectId, taskId: null };
  const save = (note: Parameters<typeof notes.save>[2]) => store.tx(w => notes.save(w, author, note, Date.now()));
  const create = (text: string, projectId: string | null = bench.projectId, pinned = false) => bench.browser.call('createNote', { body: { projectId, text, pinned } });
  return { store, notes, save, create };
};

it('lets the owner write, change, find and delete notes', async () => {
  const { create } = await setUp();
  const plain = await create('Prices are in cents');
  const pinned = await create('Never deploy on Fridays', bench.projectId, true);
  const shared = await create('Answer in English', null);
  const list = async (q?: string) => (await bench.browser.call('listNotes', { query: { projectId: bench.projectId, ...(q !== undefined && { q }) } })).notes.map(note => note.id);
  expect((await list())[0]).toBe(pinned.id);
  expect((await list()).sort()).toEqual([plain.id, pinned.id, shared.id].sort());
  expect(await list('cents PRICES')).toEqual([plain.id]);
  expect((await bench.browser.call('listNotes', { query: {} })).notes.map(note => note.id)).toEqual([shared.id]);

  expect(await bench.browser.call('updateNote', { params: { id: plain.id }, body: { text: 'Prices are in euros' } })).toMatchObject({ text: 'Prices are in euros', author: { by: 'owner' } });
  await bench.browser.call('deleteNote', { params: { id: plain.id } });
  expect((await bench.browser.ask('deleteNote', { params: { id: plain.id } })).status).toBe(404);
  expect(bench.events('note.deleted')).toHaveLength(1);
});

it('protects what belongs to the owner, and keeps no note twice', async () => {
  const { save, create, store } = await setUp();
  const owners = await create('Owner says so');
  const own = save({ text: 'Tests need Node 24' });
  expect(own.author).toEqual({ by: 'agent', role: 'Backend', projectId: bench.projectId, taskId: null });
  expect(save({ text: 'Tests need Node 24' }).id).toBe(own.id);
  expect(() => save({ text: 'Agent says so', replaces: owners.id })).toThrow('only the owner');
  const better = save({ text: 'Tests need Node 24.4', replaces: own.id });
  expect(store.read.note(own.id)).toBeNull();
  await bench.browser.call('updateNote', { params: { id: better.id }, body: { pinned: true } });
  expect(() => save({ text: 'x', replaces: better.id })).toThrow('pinned');
});

it('shows a proposal for all projects to nobody before the owner approves', async () => {
  const { save, notes, store } = await setUp();
  const proposal = save({ text: 'Zebras are striped', everywhere: true });
  const context = () => notes.contextFor(store.read, bench.projectId, 'zebras', { model: null, hits: [] }, Date.now());
  expect(proposal).toMatchObject({ approved: false, projectId: null });
  expect(context()).toBeNull();
  await bench.browser.call('updateNote', { params: { id: proposal.id }, body: { approved: true } });
  expect(context()).toContain('Zebras are striped');
  await bench.say('What about zebras?');
  await waitFor('the turn', () => bench.events('turn.ended').length === 1);
  expect(bench.fakes.claude.turns[0]?.request.prompt).toContain('Zebras are striped');
  await bench.say('And now?');
  await waitFor('the second turn', () => bench.events('turn.ended').length === 2);
  expect(bench.fakes.claude.turns[1]?.request.prompt).not.toContain('Zebras are striped');
});
