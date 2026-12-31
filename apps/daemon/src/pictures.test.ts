import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_PICTURE_BYTES, MAX_PICTURES, MAX_PICTURE_SIDE, pictureUrl } from '@orc/contracts';
import type { FakeScript } from '@orc/provider-fake';
import { taskAnswer } from './team/answers.ts';
import { newKey, send, startBench, waitFor, type Bench } from './testing/bench.ts';
import { startTeam } from './testing/team-bench.ts';

// Each starts a whole daemon, and Git several times, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: Bench;
afterEach(async () => {
  await bench?.stop();
});

/** The header of a PNG of this size, which is all that is read of it. */
const png = (width = 10, height = 10, bytes = 40): string => {
  const file = Buffer.alloc(bytes);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(file);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file.toString('base64');
};
const files = (): string[] => {
  try {
    return readdirSync(path.join(bench.dataDir, 'pictures'));
  } catch {
    return [];
  }
};
const ended = (count = 1) => waitFor(`${count} ended turns`, () => bench.events('turn.ended').length >= count);
const post = (body: string, pictures: string[], key = newKey()) =>
  bench.browser.ask('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: key, to: 'lead', body, pictures, mode: 'queue' } });
const hello: FakeScript = { name: 'hello', steps: [{ type: 'text', text: 'Hello owner' }] };

describe('pictures of a chat message', () => {
  it('are named, not sent again, to the conversation after a new chat', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    await post('', [png()]);
    await ended();
    await bench.browser.call('newLeadSession', { params: { id: bench.projectId } });
    await bench.say('And now?');
    await ended(2);

    const request = bench.fakes.claude.turns[1]?.request;
    expect(request?.images).toBeUndefined();
    expect(request?.prompt).toContain('(sent with pictures that you do not have)');
  });

  it('go to the agent once, and are served to paired devices only', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    const key = newKey();
    const sent = await post('', [png(), png(20, 20)], key);
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ body: '', pictures: [{ type: 'image/png', bytes: 40 }, { type: 'image/png' }] });
    await ended();

    const [first] = bench.fakes.claude.turns;
    expect(first?.request.images).toEqual([{ type: 'image/png', data: png() }, { type: 'image/png', data: png(20, 20) }]);
    expect(first?.request.prompt).toContain('The owner sent pictures 1 and 2 without a text.');

    // Sent again, as after a lost connection: the same message and no file more.
    expect((await post('', [png(), png(20, 20)], key)).json.id).toBe(sent.json.id);
    // A chat that begins with pictures only still has a name of its own.
    expect(bench.app.store.read.openLeadSession(bench.projectId)?.title).toBe('Pictures');
    expect(files()).toHaveLength(2);
    await bench.say('And now?');
    await ended(2);
    expect(bench.fakes.claude.turns[1]?.request.images).toBeUndefined();

    const url = pictureUrl(sent.json.pictures[0].id);
    const { port } = bench.app;
    const shown = await send(port, { path: url, cookie: bench.browser.token });
    expect(shown.status).toBe(200);
    expect(shown.headers).toMatchObject({
      'content-type': 'image/png',
      'content-disposition': 'inline',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'no-store',
    });
    expect((await send(port, { path: url })).status).toBe(401);
    expect((await send(port, { path: pictureUrl('nothing'), cookie: bench.browser.token })).status).toBe(404);
  });

  it('are refused when they are not pictures, too large or too many, and leave no file', async () => {
    bench = await startBench([hello], { delayScale: 0 });
    const refused: [string[], RegExp][] = [
      [[png(), Buffer.from('<svg onload=alert(1)>').toString('base64')], /Only PNG, JPEG, WebP and GIF/],
      [[png(10, 10, MAX_PICTURE_BYTES + 1)], /too large|at most/],
      [[png(MAX_PICTURE_SIDE + 1, 10)], /pixels/],
      [Array.from({ length: MAX_PICTURES + 1 }, () => png()), /request/],
      [['not base64!'], /request/],
    ];
    for (const [pictures, message] of refused) {
      const answer = await post('Look', pictures);
      expect(answer.status).toBe(400);
      expect(answer.json.error.message).toMatch(message);
    }
    // A blank message needs a picture.
    expect((await bench.browser.ask('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: 'lead', body: ' ', mode: 'queue' } })).status).toBe(400);
    expect(files()).toEqual([]);
    expect(bench.events('message.created')).toEqual([]);
  });

  it('are left out after two turns that failed before the agent did anything', async () => {
    const choosy: FakeScript = {
      name: 'choosy',
      steps: [{ type: 'next', steps: ({ request }) => (request.images ? [{ type: 'error', text: 'Could not process image' }] : [{ type: 'text', text: 'Read it' }]) }],
    };
    bench = await startBench([choosy], { delayScale: 0 });
    await post('Look', [png()]);
    await ended(2);
    await bench.say('Still there?');
    await ended(3);

    const { turns } = bench.fakes.claude;
    expect(turns[1]?.request.images).toHaveLength(1);
    expect(turns[2]?.request.images).toBeUndefined();
    expect(turns[2]?.request.prompt).toContain('a picture that could not be passed to you');
    expect(bench.events('message.created')).toContainEqual(
      expect.objectContaining({ payload: { message: expect.objectContaining({ sender: 'system', recipient: 'owner', sessionId: bench.sessionId(), badge: 'failed' }) } }),
    );
  });

  it('are kept when turns fail for a reason that says nothing about them', async () => {
    const offline: FakeScript = { name: 'offline', steps: [{ type: 'error', text: 'API Error: Connection error.' }] };
    bench = await startBench([offline], { delayScale: 0 });
    await post('Look', [png()]);
    await ended(2);
    await bench.say('Still there?');
    await ended(3);

    expect(bench.fakes.claude.turns[2]?.request.images).toHaveLength(1);
  });

  it('count as given from the first sign of an answer, not only when the turn ends', async () => {
    const stuck: FakeScript = { name: 'stuck', steps: [{ type: 'text', text: 'I see it' }, { type: 'hang' }] };
    bench = await startBench([stuck], { delayScale: 0 });
    const sent = await post('Look', [png()]);
    // MINION may be stopped before the end, and the conversation has them all the same.
    const given = () => bench.app.store.read.picture(sent.json.pictures[0].id)?.givenSession;
    expect(await waitFor('the picture to count as given', given)).toBe(bench.sessionId());
    expect(bench.events('turn.ended')).toEqual([]);
  });

  it('are not sent again to a conversation that began to answer, and go with their message', async () => {
    const failing: FakeScript = { name: 'failing', times: 1, steps: [{ type: 'text', text: 'I see it' }, { type: 'error', text: 'Lost the connection' }] };
    bench = await startBench([failing, hello], { delayScale: 0 });
    await post('Look', [png()]);
    await ended(2);
    expect(bench.fakes.claude.turns[1]?.request.images).toBeUndefined();
    expect(bench.fakes.claude.turns[1]?.request.prompt).toContain('with a picture you already have');

    // Deleting a role takes the messages that it never read, and the files follow.
    await bench.browser.call('saveRole', { params: { id: bench.projectId, name: 'writer' }, body: { title: 'Writer', access: 'read', instructions: '', bindings: [] } });
    await bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: 'role:writer', body: 'Look', pictures: [png()], mode: 'queue' } });
    expect(files()).toHaveLength(2);
    await bench.browser.call('deleteRole', { params: { id: bench.projectId, name: 'writer' } });
    await bench.restart();
    expect(files()).toHaveLength(1);
  });
});

describe('pictures of a task', () => {
  it('go to its worker once, and are part of the task', async () => {
    // Ends without a result, so the same conversation gets a second turn.
    const team = await startTeam([{ name: 'idle', steps: [{ type: 'text', text: 'Looked at it' }] }]);
    bench = team;
    const id = await team.addTask({ pictures: [png()] });
    await team.inState(id, 'needs_owner');

    const workers = team.fakes.codex.turns;
    expect(workers).toHaveLength(2);
    expect(workers[0]?.request.images).toEqual([{ type: 'image/png', data: png() }]);
    expect(workers[0]?.request.prompt).toContain('The owner attached picture 1 to this task.');
    expect(workers[1]?.request.images).toBeUndefined();
    expect(workers[1]?.request.resumeRef).toBeDefined();
    expect((await team.browser.call('getTask', { params: { id } })).pictures).toMatchObject([{ type: 'image/png' }]);

    // With a message to the worker, as with any chat.
    await team.browser.call('sendMessage', { params: { id: team.projectId }, body: { idempotencyKey: newKey(), to: `task:${id}`, body: 'Like this', pictures: [png(30, 30)], mode: 'queue' } });
    await team.browser.call('taskAction', { params: { id }, body: { action: 'resolve' } });
    await waitFor('the worker to read it', () => team.fakes.codex.turns.length >= 3);
    expect(team.fakes.codex.turns[2]?.request.images).toEqual([{ type: 'image/png', data: png(30, 30) }]);
    expect(team.fakes.codex.turns[2]?.request.prompt).toContain('The owner wrote, with picture 1:\n> Like this');
    expect(taskAnswer(team.app.store.read, id, Date.now()).messages).toContainEqual({ from: 'owner', to: `task:${id}`, body: 'Like this (with pictures)' });
  });

  it('are said once to be left out', async () => {
    const choosy: FakeScript = {
      name: 'choosy',
      steps: [{ type: 'next', steps: ({ request }) => (request.images ? [{ type: 'error', text: 'Could not process image' }] : [{ type: 'text', text: 'Looked at it' }]) }],
    };
    const team = await startTeam([choosy]);
    bench = team;
    const id = await team.addTask({ pictures: [png()] });
    await team.inState(id, 'needs_owner');
    await team.browser.call('taskAction', { params: { id }, body: { action: 'resolve' } });
    // It ends without a result, so it is asked once more.
    await waitFor('two more turns', () => team.fakes.codex.turns.length >= 4);

    const [, , third, fourth] = team.fakes.codex.turns;
    expect(third?.request.prompt).toContain('could not be passed to you');
    expect(fourth?.request.prompt).not.toContain('could not be passed to you');
  });
});
