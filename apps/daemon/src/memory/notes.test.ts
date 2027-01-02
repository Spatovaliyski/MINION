import { randomUUID } from 'node:crypto';
import { AGENT_NOTE_MAX_CHARS, mcpTools, MAX_AGENT_NOTES, NOTE_RETIRED_MS, NOTE_UNUSED_MS } from '@orc/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import type { Core } from '../core.ts';
import { startBench, waitFor, type Bench } from '../testing/bench.ts';
import { outdatedNotes } from './life.ts';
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
  // What the owner has rewritten is theirs, pinned or not.
  await bench.browser.call('updateNote', { params: { id: better.id }, body: { text: 'Tests need Node 26', pinned: false } });
  expect(store.read.note(better.id)?.author).toEqual({ by: 'owner' });
  expect(() => save({ text: 'x', replaces: better.id })).toThrow('only the owner');
});

it('shows a proposal for all projects to nobody before the owner approves', async () => {
  const { save, notes, store } = await setUp();
  const proposal = save({ text: 'Zebras are striped', everywhere: true });
  const context = () => store.tx(w => notes.contextFor(w, bench.projectId, 'zebras', { model: null, hits: [] }, Date.now()));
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

it('retires what no session uses, and never what the owner wrote or pinned', async () => {
  const { store, notes, save, create } = await setUp();
  const old = Date.now() - NOTE_UNUSED_MS - 1000;
  const [unused, pinned, used] = [save({ text: 'Ports start at 4000' }), save({ text: 'Pinned by the owner' }), save({ text: 'Zebras are striped' })];
  const owners = await create('Never deploy on Fridays');
  await bench.browser.call('updateNote', { params: { id: pinned.id }, body: { pinned: true } });
  store.tx(w => w.markNotes([unused.id, pinned.id, used.id, owners.id], { usedAt: old }));
  const context = (about: string) => store.tx(w => notes.contextFor(w, bench.projectId, about, { model: null, hits: [] }, Date.now()));
  expect(context('zebras')).toContain('Zebras are striped');
  notes.tidy();
  const retired = () => store.read.notes(bench.projectId).filter(note => note.retiredAt !== null).map(({ id }) => id);
  expect(retired()).toEqual([unused.id]);
  expect(context('ports') ?? '').not.toContain('Ports start');
  expect(notes.search(bench.projectId, 'ports').total).toBe(0);

  await bench.browser.call('updateNote', { params: { id: unused.id }, body: { retired: false } });
  notes.tidy();
  expect(retired()).toEqual([]);
  // Written down again, it comes back as well.
  store.tx(w => w.markNotes([unused.id], { retiredAt: Date.now() }));
  expect(save({ text: 'Ports start at 4000' })).toMatchObject({ id: unused.id, retiredAt: null });

  store.tx(w => w.markNotes([unused.id], { retiredAt: Date.now() - NOTE_RETIRED_MS - 1000 }));
  notes.tidy();
  expect(store.read.note(unused.id)).toBeNull();
  expect(store.read.note(owners.id)).not.toBeNull();
});

it('keeps a fixed number of short notes by agents, and lets those go first whose files have changed', async () => {
  const { store, save } = await setUp();
  const first = save({ text: 'The first one' });
  const wrong = save({ text: 'Prices are added up in src/prices.ts' });
  expect(wrong.files).toEqual(['src/prices.ts']);
  const before = Date.now() - 1000;
  const outdated = (changed: string[]) => outdatedNotes(store.read, bench.projectId, { all: ['src/prices.ts', 'src/other.ts'], changed }, before);
  expect(outdated(['src/other.ts'])).toEqual([]);
  expect(outdated(['src/prices.ts'])).toEqual([wrong.id]);
  store.tx(w => w.markNotes([wrong.id], { isOutdated: true }));
  for (let i = 0; i < MAX_AGENT_NOTES - 1; i++) save({ text: `Fact number ${i}` });
  const active = store.read.notes(bench.projectId).filter(note => note.retiredAt === null);
  expect(active).toHaveLength(MAX_AGENT_NOTES);
  expect(active.map(({ id }) => id)).toContain(first.id);
  expect(store.read.note(wrong.id)?.retiredAt).not.toBeNull();
  expect(mcpTools.save_note.input.safeParse({ text: 'x'.repeat(AGENT_NOTE_MAX_CHARS + 1) }).success).toBe(false);
});
