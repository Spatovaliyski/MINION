import { existsSync, readdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceCookie, MAX_SEEN_MOMENTS, MAX_TURN_SHEETS, MAX_VIDEO_BYTES, UNSENT_VIDEO_KEEP_MS, VIDEO_CONTENT_TYPE, videoUploadUrl, type Id, type NewVideo, type VideoSeen } from '@orc/contracts';
import type { FakeScript } from '@orc/provider-fake';
import { newKey } from '../testing/bench.ts';
import { idle, manager, startTeam, worker, type TeamBench, type TeamOptions } from '../testing/team-bench.ts';
import type { Watching } from '../watching.ts';

// Each starts a whole daemon.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const jpeg = (name = ''): string => Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108000a000a03012200021101031101', 'hex'), Buffer.from(name)]).toString('base64');
const clip = (bytes = 200): Buffer => {
  const file = Buffer.alloc(bytes, 7);
  file.write('\0\0\0\x18ftypisom', 'latin1');
  return file;
};
const files = (): string[] => {
  const folder = path.join(bench.dataDir, 'videos');
  return existsSync(folder) ? readdirSync(folder) : [];
};

interface Sent {
  projectId?: string;
  /** What it says about its size. Null: nothing. */
  says?: number | null;
  headers?: Record<string, string | undefined>;
  /** What to do after the bytes instead of ending the request. */
  then?: (request: http.ClientRequest) => void;
}
const upload = (body: Buffer, { projectId = bench.projectId, says = body.length, headers = {}, then }: Sent = {}): Promise<{ status: number; json: any }> =>
  new Promise((resolve, reject) => {
    const { port } = bench.app;
    const all = { host: `minion.localhost:${port}`, origin: `http://minion.localhost:${port}`, cookie: `${deviceCookie(port)}=${bench.browser.token}`, 'content-type': VIDEO_CONTENT_TYPE, ...(says !== null && { 'content-length': String(says) }), ...headers };
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: videoUploadUrl(projectId), agent: false, headers: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)) as http.OutgoingHttpHeaders }, response => {
      let text = '';
      response.on('data', chunk => (text += String(chunk)));
      response.on('end', () => {
        resolve({ status: response.statusCode!, json: JSON.parse(text) });
        request.destroy();
      });
    });
    request.on('error', reject);
    request.write(body);
    if (then) then(request);
    else request.end();
  });
const keep = async (): Promise<Id> => (await upload(clip())).json.id;

/** The overview as the page makes it: two sheets. */
const videoOf = (id: Id): NewVideo => ({ id, durationMs: 300_000, width: 1280, height: 720, everyMs: 1000, sheets: [{ picture: jpeg('one'), moments: [0, 60_000] }, { picture: jpeg('two'), moments: [120_000, 240_000] }] });
const send = (body: Record<string, unknown>) => bench.browser.ask('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: 'lead', body: 'Look', mode: 'queue', ...body } as never });
const seen = (sheets = 1): VideoSeen => ({ sheets: Array.from({ length: sheets }, (_, i) => ({ picture: jpeg(`${i}`), moments: [221_070 + i] })), isLabelled: true, everyMs: 40, untilMs: 300_000 });
const runningOf = (role: 'lead' | 'worker') => bench.until(`the ${role}`, () => bench.app.store.read.runningTurns({ projectId: bench.projectId }).find(({ sessionId }) => bench.app.store.read.session(sessionId)?.role === (role === 'lead' ? 'lead' : 'backend'))?.sessionId);
const start = async (watch: Watching['watch'] | null, scripts: FakeScript[] = [worker(...idle), manager(...idle)], options: TeamOptions = {}) => {
  bench = await startTeam(scripts, { ...(watch && { watching: { watch } }), ...options });
};

describe('the upload of a video', () => {
  it('keeps the file, and nothing of one that is refused or cancelled', async () => {
    await start(null, [], { videos: { silenceMs: 300 } });
    const first = await upload(clip(3_000_000));
    expect(first.status).toBe(200);
    expect(files()).toEqual([first.json.id]);

    const big = { 'content-length': String(MAX_VIDEO_BYTES + 1) };
    const refused = {
      'a picture': await upload(Buffer.from(jpeg('x'.repeat(200)), 'base64')),
      'another website': await upload(clip(), { headers: { origin: 'https://example.com' } }),
      'no origin': await upload(clip(), { headers: { origin: undefined } }),
      'nobody': await upload(clip(), { headers: { cookie: undefined } }),
      'a form': await upload(clip(), { headers: { 'content-type': 'text/plain' } }),
      'JSON': await upload(Buffer.from('{}'), { headers: { 'content-type': 'application/json' } }),
      'no size': await upload(clip(), { says: null }),
      'too large': await upload(clip(), { headers: big, then: () => {} }),
      'a few bytes': await upload(clip(20)),
      'no project': await upload(clip(), { projectId: 'nope' }),
      'a path': await upload(clip(), { projectId: '../../etc' }),
    };
    expect(Object.fromEntries(Object.entries(refused).map(([name, { json }]) => [name, json.error.code]))).toEqual({
      'a picture': 'invalid', 'another website': 'forbidden', 'no origin': 'forbidden', nobody: 'unauthorized', 'a form': 'invalid', JSON: 'invalid', 'no size': 'invalid', 'too large': 'invalid', 'a few bytes': 'invalid', 'no project': 'not_found', 'a path': 'not_found',
    });
    expect(files()).toEqual([first.json.id]);

    // Cancelled in the middle, and one that says no more.
    await expect(upload(clip(), { says: 5_000, then: request => setTimeout(() => request.destroy(), 50) })).rejects.toThrow();
    await expect(upload(clip(), { says: 5_000, then: () => {} })).rejects.toThrow();
    await bench.until('the rest to be gone', () => files().length === 1);
    expect(bench.app.store.read.videoIds()).toEqual([first.json.id]);
  });

  it('takes two at once, and none that leaves no room on the disk', async () => {
    let free = 1e12;
    await start(null, [], { videos: { freeBytes: async () => free } });
    const open: http.ClientRequest[] = [];
    const waiting = [0, 1].map(() => upload(clip(), { says: 5_000, then: request => void open.push(request) }).catch(() => null));
    await bench.until('both to begin', () => files().length === 2);
    expect((await upload(clip())).json.error.code).toBe('busy');
    for (const request of open) request.destroy();
    await Promise.all(waiting);
    await bench.until('room', () => files().length === 0);
    free = 1000;
    expect((await upload(clip())).json.error.message).toContain('not enough room');
    free = 1e12;
    expect((await upload(clip())).status).toBe(200);
  });

  it('forgets one that was never sent, at once or after a day, and keeps one that was', async () => {
    await start(null);
    const [sent, taken, left] = [await keep(), await keep(), await keep()];
    expect((await send({ video: videoOf(sent) })).status).toBe(200);
    const discard = (videoId: string, id = bench.projectId) => bench.browser.ask('discardVideo', { params: { id, videoId } });
    const other = await bench.addProject('other');
    await discard(taken, other.projectId);
    await discard('../orc.db');
    await discard(sent);
    expect(files().toSorted()).toEqual([sent, taken, left].toSorted());
    await discard(taken);
    expect(files().toSorted()).toEqual([sent, left].toSorted());
    bench.pass(UNSENT_VIDEO_KEEP_MS + 1000);
    // The next start looks through them too.
    await bench.restart();
    await bench.until('the sweep', () => files().length <= 1);
    expect(files()).toEqual([sent]);
  });
});

describe('a message with a video', () => {
  it('gives the agent the overview, and refuses a video that is not here', async () => {
    await start(async () => seen());
    const id = await keep();
    const other = await bench.addProject('other');
    const foreign = (await upload(clip(), { projectId: other.projectId })).json.id;
    for (const [wrong, code] of [['nope', 'not_found'], ['../videos/x', 'invalid'], [foreign, 'not_found']] as const) expect([wrong, (await send({ video: videoOf(wrong) })).json.error.code]).toEqual([wrong, code]);
    expect((await send({ video: { ...videoOf(id), sheets: [] } })).json.error.code).toBe('invalid');
    expect((await send({ video: { ...videoOf(id), durationMs: 1e9 } })).json.error.code).toBe('invalid');
    expect(existsSync(path.join(bench.dataDir, 'pictures'))).toBe(false);

    const sent = await send({ video: videoOf(id), pictures: [jpeg('still')] });
    expect(sent.json.pictures).toEqual([expect.not.objectContaining({ video: expect.anything() }), ...[[0, 60_000], [120_000, 240_000]].map(moments => expect.objectContaining({ video: { id, durationMs: 300_000, moments } }))]);
    await runningOf('lead');
    const { request } = bench.fakes.claude.turns[0]!;
    expect(request.images).toHaveLength(3);
    expect(request.prompt).toMatch(/5:00/);
    expect(request.prompt).toContain('see_video');
    expect(request.prompt).toContain(id);
  });

  it('says nothing of a closer look where nothing can read it', async () => {
    await start(null);
    const id = await keep();
    await send({ video: videoOf(id) });
    await runningOf('lead');
    const { request } = bench.fakes.claude.turns[0]!;
    // Only where there is no ffmpeg on this computer either.
    if (!(await import('./ffmpeg.ts')).findFfmpeg(process.env as Record<string, string>)) expect(request.prompt).not.toContain('see_video');
  });
});

describe('see_video', () => {
  it('shows a worker what it asks for of its own video, and nothing else', async () => {
    const watch = vi.fn<Watching['watch']>(async () => seen());
    await start(watch);
    const id = await keep();
    const notMine = await keep();
    await bench.addTask({ video: videoOf(id) });
    await send({ video: videoOf(notMine) });
    const session = await runningOf('worker');
    const see = (input: Record<string, unknown>) => bench.call(session, 'see_video', { video: id, ...input });

    const whole = await see({});
    expect(whole.ok).toBe(true);
    expect(whole.value).toMatchObject({ video: id, length: '5:00.00', sheets: [['3:41.07']] });
    expect(whole.value).not.toHaveProperty('pictures');
    expect(watch).toHaveBeenLastCalledWith({ file: path.join(bench.dataDir, 'videos', id), type: 'video/mp4', fromMs: 0, toMs: 300_000, moments: 9 });
    await see({ from: '3:40', to: '9:59', moments: 18 });
    expect(watch).toHaveBeenLastCalledWith(expect.objectContaining({ fromMs: 220_000, toMs: 300_000, moments: 18 }));
    const one = await see({ from: '221.07' });
    expect(watch).toHaveBeenLastCalledWith(expect.objectContaining({ fromMs: 221_070, toMs: null }));
    expect(one.value).not.toHaveProperty('lookedAt');

    watch.mockClear();
    const wrong = [
      { video: notMine }, { video: `../videos/${id}` }, { video: '' }, { video: 'C:\\Windows\\win.ini' },
      { from: '-1' }, { from: 'now' }, { from: '1e3' }, { from: '5:00.5' }, { from: '9999999' }, { from: '0:61' }, { from: '2:00', to: '1:00' }, { from: '1', to: '1' }, { from: 5 },
      { moments: 0 }, { moments: MAX_SEEN_MOMENTS + 1 }, { moments: 1e12 }, { moments: 2.5 }, { file: 'x' },
    ];
    for (const input of wrong) expect([input, (await see(input)).ok]).toEqual([input, false]);
    expect(watch).not.toHaveBeenCalled();
    // The Manager has the other one, and only that.
    const lead = await runningOf('lead');
    expect((await bench.call(lead, 'see_video', { video: id })).value).toContain(notMine);
  });

  it('ends after so many sheets in a turn', async () => {
    const watch = vi.fn<Watching['watch']>(async () => seen(4));
    await start(watch);
    const id = await keep();
    await bench.addTask({ video: videoOf(id) });
    const session = await runningOf('worker');
    const see = (moments: number) => bench.call(session, 'see_video', { video: id, moments });
    for (let sheets = 4; sheets < MAX_TURN_SHEETS; sheets += 4) expect((await see(36)).ok).toBe(true);
    await see(27);
    expect((await see(36)).value).toContain('1 more');
    expect((await see(9)).ok).toBe(true);
    expect((await see(1)).value).toContain('all the sheets');
  });

  it('falls back to the overview when the file cannot be read, and tells the next one that waits too long', async () => {
    let free = () => {};
    const acts: Watching['watch'][] = [async () => Promise.reject(new Error('took too long')), () => new Promise(done => (free = () => done(seen())))];
    await start(wanted => acts.shift()!(wanted), undefined, { videos: { waitMs: 100 } });
    const id = await keep();
    await bench.addTask({ video: videoOf(id) });
    const session = await runningOf('worker');
    const see = () => bench.call(session, 'see_video', { video: id, from: '2:00', to: '2:30' });

    const old = await see();
    expect(old.ok).toBe(true);
    expect(old.value.note).toContain('could not read');
    expect(old.value.sheets).toEqual([['2:00.00', '4:00.00']]);
    const hanging = see();
    await bench.until('it to hang', () => acts.length === 0);
    const late = await see();
    expect([late.ok, late.value]).toEqual([false, expect.stringContaining('Try again')]);
    free();
    expect((await hanging).value.sheets).toEqual([['3:41.07']]);
  });

  it('goes with a task that the Manager makes', async () => {
    const watch = vi.fn<Watching['watch']>(async () => seen());
    await start(watch);
    const id = await keep();
    await send({ video: videoOf(id) });
    const lead = await runningOf('lead');
    const made = await bench.call(lead, 'create_task', { title: 'Fix it', brief: 'See the video', acceptance: 'Gone', role: 'backend', pictures: [id] });
    expect(made.ok).toBe(true);
    const session = await runningOf('worker');
    const turn = bench.fakes.codex.turns[0]!.request;
    expect(turn.images).toHaveLength(2);
    expect(turn.prompt).toContain(id);
    expect((await bench.call(session, 'see_video', { video: id, from: '3:41' })).ok).toBe(true);
    expect((await bench.call(lead, 'create_task', { title: 'B', brief: 'b', acceptance: 'c', role: 'backend', pictures: ['nope'] })).ok).toBe(false);
  });
});
