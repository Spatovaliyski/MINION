import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerKey, DIRECT_ROLE, MAX_PICTURE_BYTES, MAX_PICTURES, type AgentAddress, type Id, type MessageView } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { taskAnswer } from './team/answers.ts';
import { newKey } from './testing/bench.ts';
import { idle, say, startTeam, type TeamBench } from './testing/team-bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const agent = (role: 'lead' | 'adviser' | 'direct' | 'worker', ...steps: FakeStep[]): FakeScript => ({ name: role, match: { role }, steps });
/** Works until it is stopped in its first turn, and answers in every other one. */
const busyOnce = (role: Parameters<typeof agent>[0]): FakeScript => {
  let isFirst = true;
  return agent(role, { type: 'next', steps: () => (isFirst ? ((isFirst = false), idle) : [say('Read it')]) });
};
/** The header of a PNG of this width, which is all that is read of it. */
const png = (width = 10, bytes = 40): string => {
  const file = Buffer.alloc(bytes);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(file);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(10, 20);
  return file.toString('base64');
};
const files = (): string[] => readdirSync(path.join(bench.dataDir, 'pictures')).toSorted();
const post = (to: AgentAddress, body: string, more: { pictures?: string[]; mode?: 'queue' | 'interrupt'; idempotencyKey?: string } = {}) =>
  bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to, body, mode: 'queue', ...more } });
const edit = (messageId: Id, body: string, more: { keepPictures?: Id[]; pictures?: string[] } = {}, id = bench.projectId) =>
  bench.browser.ask('editMessage', { params: { id, messageId }, body: { body, keepPictures: [], ...more } });
const requests = () => [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].map(({ request }) => request);
const working = () => bench.until('a turn at work', () => bench.events('turn.text').length > 0);
const queued = async (): Promise<MessageView[]> => (await bench.browser.call('snapshot', { params: { id: bench.projectId } })).queuedMessages.filter(({ sender }) => sender === 'owner');
const times = (text: string, part: string) => text.split(part).length - 1;

describe('editing a message that waits', () => {
  it.each(['lead', 'adviser', 'direct', 'worker'] as const)('gives the %s only the changed one, once and in its place', async kind => {
    bench = await startTeam([busyOnce(kind)]);
    if (kind === 'direct') await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mode: 'direct' } });
    const to: AgentAddress = kind === 'lead' ? 'lead' : kind === 'worker' ? `task:${await bench.addTask()}` : `role:${kind === 'direct' ? DIRECT_ROLE : 'backend'}`;
    if (kind !== 'worker') await post(to, 'Begin');
    await working();

    const idempotencyKey = newKey();
    const sent = await post(to, 'The old text', { pictures: [png(11), png(12)], idempotencyKey });
    await post(to, 'What comes after it');
    expect(sent.isEditable).toBe(true);
    // Nor does an agent that looks at the task see what may still change.
    if (sent.taskId !== null) expect(JSON.stringify(taskAnswer(bench.app.store.read, sent.taskId, Date.now()))).not.toContain('The old text');
    const [first, second] = sent.pictures!;
    const page = await bench.browser.open(0, (await bench.browser.call('overview')).epoch);

    const answer = await edit(sent.id, 'The new text', { keepPictures: [second!.id], pictures: [png(13)] });
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ id: sent.id, createdAt: sent.createdAt, body: 'The new text', isEditable: true, pictures: [second, { type: 'image/png' }] });
    expect(files()).toEqual(answer.json.pictures.map(({ id }: { id: Id }) => id).toSorted());
    expect(files()).not.toContain(first!.id);
    // Every open page hears of it.
    await bench.until('the event', () => page.events().some(event => event.type === 'message.updated' && event.payload.message.body === 'The new text'));
    page.close();
    // Sent again, as after a lost connection: still the one message, as it is now.
    expect(await post(to, 'The old text', { pictures: [png(11), png(12)], idempotencyKey })).toMatchObject({ id: sent.id, body: 'The new text' });
    expect((await queued()).map(({ body }) => body)).toEqual(['The new text', 'What comes after it']);

    await post(to, 'Now', { mode: 'interrupt' });
    await bench.until('the next turn', () => requests().length > 1);
    const { prompt, images } = requests()[1]!;
    expect(prompt).toMatch(/The new text[^]*What comes after it[^]*Now/);
    expect(times(prompt, 'The new text')).toBe(1);
    expect(images?.map(({ data }) => data)).toEqual([png(12), png(13)]);
    expect(requests().map(request => request.prompt).join()).not.toContain('The old text');

    const late = await edit(sent.id, 'Too late');
    expect([late.status, late.json.error.code]).toEqual([409, 'expired']);
    expect(bench.app.store.read.message(sent.id)?.body).toBe('The new text');
  });

  it('is refused or read, whichever comes first, and never both', async () => {
    bench = await startTeam([agent('lead', say('Read it'))]);
    for (let round = 0; round < 8; round++) {
      const { id } = await post('lead', `old-${round}-text`);
      const { status } = await edit(id, `new-${round}-text`);
      await bench.until('it to be read', () => bench.app.store.read.message(id)?.deliveredTurn);
      const told = requests().map(({ prompt }) => prompt).join();
      expect([times(told, `old-${round}-text`), times(told, `new-${round}-text`)]).toEqual(status === 200 ? [0, 1] : [1, 0]);
    }
  });

  it('is refused when a turn that did not finish had it, but not for the ones behind it', async () => {
    bench = await startTeam([busyOnce('lead')]);
    const first = await post('lead', 'First');
    await working();
    const { id } = await post('lead', 'Second');
    await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } });
    await bench.until('the end', () => bench.events('turn.ended').length > 0);

    expect((await queued()).map(({ body, isEditable = false }) => [body, isEditable])).toEqual([['First', false], ['Second', true]]);
    expect((await edit(first.id, 'Changed')).json.error.code).toBe('expired');
    expect((await edit(id, 'Changed')).status).toBe(200);
  });

  it('leaves nothing of the old text in what a new chat starts from', async () => {
    bench = await startTeam([busyOnce('lead')]);
    await post('lead', 'Begin');
    await working();
    const waiting = await post('lead', 'The old text');
    await bench.browser.call('interruptSession', { params: { id: bench.sessionId() } });
    await bench.until('the end', () => bench.app.store.read.runningTurn(bench.sessionId()) === null);
    await bench.browser.call('newLeadSession', { params: { id: bench.projectId } });

    expect((await edit(waiting.id, 'The new text')).status).toBe(200);
    await post('lead', 'Go on');
    await bench.until('the next turn', () => bench.prompts(/Go on/).length > 0);
    const [prompt = ''] = bench.prompts(/Go on/);
    expect(prompt).not.toContain('The old text');
    expect(times(prompt, 'The new text')).toBe(1);
  });

  it('is refused for what the owner did not write, for an empty one and for too much', async () => {
    bench = await startTeam([agent('lead', ...idle)]);
    await post('lead', 'Begin');
    await working();
    const { id, pictures = [] } = await post('lead', 'Look', { pictures: [png(11)] });
    const other = await bench.addProject('other');
    const from = (sender: 'system' | 'owner', idempotencyKey: string) =>
      bench.app.store.tx(w => w.createMessage({ id: crypto.randomUUID(), idempotencyKey, projectId: bench.projectId, taskId: null, sessionId: null, sender, recipient: 'lead', body: 'Mine', badge: null, source: null, wakes: false, createdAt: Date.now() }).message.id);
    const keepPictures = pictures.map(picture => picture.id);
    const large = png(10, MAX_PICTURE_BYTES);
    const before = files();

    const refusals: [string, Awaited<ReturnType<typeof edit>>, string][] = [
      ['from the app', await edit(from('system', newKey()), 'Changed'), 'rule_broken'],
      ['an answer', await edit(from('owner', answerKey('q1')), 'Changed'), 'rule_broken'],
      ['another project', await edit(id, 'Changed', {}, other.projectId), 'not_found'],
      ['unknown', await edit('nothing', 'Changed'), 'not_found'],
      ['empty', await edit(id, ' \n'), 'invalid'],
      ['too many', await edit(id, 'Changed', { keepPictures, pictures: Array.from({ length: MAX_PICTURES }, () => png()) }), 'invalid'],
      ['too large together', await edit(id, 'Changed', { keepPictures, pictures: [large, large] }), 'invalid'],
      ['no picture', await edit(id, 'Changed', { pictures: [Buffer.from('<svg>').toString('base64')] }), 'invalid'],
      ['a picture of something else', await edit(id, 'Changed', { keepPictures: ['another'] }), 'conflict'],
    ];
    for (const [what, answer, code] of refusals) expect(answer.json.error.code, what).toBe(code);
    expect(bench.app.store.read.message(id)).toMatchObject({ body: 'Look', pictures });
    expect(files()).toEqual(before);

    // Pictures alone are enough.
    expect((await edit(id, ' ', { keepPictures })).json).toMatchObject({ body: '', pictures });
  });
});
