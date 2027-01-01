import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type LinkMessage } from '@orc/contracts';
import { connected, dialRaw, eventually, pair, pairRaw, stopComputers } from './testing/link-bench.ts';
import { acceptJob, commitIn, endJob, everythingIn, gitIn, giveTask, newJob, quarantined, textIn, write, type Sharer, newProject, placeIn, shareWith, startSharer, startTwo } from './testing/share-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

/** The sizes of the packs that it sends. */
const packsOf = (sharer: Sharer): number[] => {
  const sizes: number[] = [];
  const { jobs } = sharer.link();
  const during = jobs.during.bind(jobs);
  jobs.during = (ref, hears, signal, work) =>
    during(ref, hears, signal, talk =>
      work({
        ...talk,
        say: (name, body, bytes) => {
          if (name === 'pack.end') sizes.push((body as unknown as LinkMessage<'pack.end'>).bytes);
          return talk.say(name, body, bytes);
        },
      }),
    );
  return sizes;
};

describe('a project on a helper', () => {
  it('arrives with commits that were never pushed, later only with what is new, and its work comes back to its own branch', async () => {
    const { pc, mac, project, place, macId } = await startTwo();
    commitIn(project.root, { 'big.bin': randomBytes(700_000) }, 'big');
    const unpushed = commitIn(project.root, { 'src/Мой файл.txt': 'not online\n' }, 'unpushed');
    const sizes = packsOf(pc);
    const { taskId, ref, there } = await giveTask(pc, mac, project.id);

    await pc.link().sharing.prepare(ref);
    const folder = place.folder(taskId);
    expect(mac.link().helping.folderOf(there)).toBe(folder);
    expect(gitIn(folder, ['rev-parse', 'HEAD'])).toBe(unpushed);
    expect(textIn(folder, 'src/Мой файл.txt')).toBe('not online\n');
    // It ran the setup itself.
    expect(textIn(folder, 'installed.txt')).toBe('here');
    // Neither an address nor a setting of the other side.
    expect(gitIn(place.repo, ['remote'])).toBe('');

    write(folder, { 'made.txt': 'by the helper\n' });
    const before = everythingIn(project.root);
    const { headSha, problem } = await pc.link().sharing.collect(ref, 'The work');
    expect(problem).toBeNull();
    const { branch } = pc.app.store.read.task(taskId)!;
    expect(gitIn(project.root, ['show', `${headSha}:made.txt`])).toBe('by the helper');
    expect(gitIn(project.root, ['rev-parse', `${headSha}^`])).toBe(unpushed);
    expect(gitIn(folder, ['rev-parse', 'HEAD'])).toBe(headSha);
    // Nothing but the branch of the task is new.
    expect(gitIn(project.root, ['for-each-ref'])).toBe([`${headSha} commit\trefs/heads/${branch}`, ...before.refs.split('\n')].sort((a, b) => (a.split('\t')[1]! < b.split('\t')[1]! ? -1 : 1)).join('\n'));
    expect(gitIn(project.root, ['status', '--porcelain'])).toBe('');
    expect(pc.app.store.read.task(taskId)).toMatchObject({ fromHelper: true, makers: [macId] });
    expect(await pc.link().sharing.collect(ref, 'Nothing new')).toEqual({ headSha, problem: null });

    // The next turn, after the main has gone on.
    endJob(pc, ref);
    endJob(mac, there);
    commitIn(project.root, { 'later.txt': 'later\n' }, 'later');
    const merged = gitIn(project.root, ['commit-tree', `${headSha}^{tree}`, '-p', headSha, '-p', 'main', '-m', 'merge'], '');
    gitIn(project.root, ['update-ref', `refs/heads/${branch}`, merged]);
    const next = newJob(pc, macId, taskId);
    await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    expect(gitIn(folder, ['rev-parse', 'HEAD'])).toBe(merged);
    expect(textIn(folder, 'installed.txt')).toBe('here');
    expect(sizes[0]).toBeGreaterThan(500_000);
    expect(sizes[1]).toBeLessThan(2000);
    for (const computer of [pc, mac]) expect(quarantined(computer)).toEqual([]);
  });

  it('keeps the files as they are in the commit, whatever the system', async () => {
    const files = { '.gitattributes': '*.bin binary\n', 'unix.txt': 'a\nb\n', 'windows.txt': 'a\r\nb\r\n', 'mixed.txt': 'a\r\nb\n', [`${'deep-folder-name/'.repeat(12)}end.txt`]: 'deep\n' };
    const { pc, mac, project, place } = await startTwo(files);
    const tree = gitIn(project.root, ['update-index', '--chmod=+x', 'unix.txt']) + gitIn(project.root, ['write-tree']);
    const head = gitIn(project.root, ['commit-tree', tree, '-p', 'HEAD', '-m', 'executable'], '');
    gitIn(project.root, ['reset', '-q', '--hard', head]);
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
    for (const [name, text] of Object.entries(files)) expect(textIn(place.folder(taskId), name), name).toBe(text);
    write(place.folder(taskId), { 'new.txt': 'x\r\ny\n' });
    const { headSha } = await pc.link().sharing.collect(ref, 'x');
    expect(gitIn(project.root, ['diff', '--name-status', head, headSha])).toBe('A\tnew.txt');
    expect(gitIn(project.root, ['ls-tree', headSha, 'unix.txt'])).toMatch(/^100755/);
    expect(gitIn(project.root, ['cat-file', '-s', `${headSha}:new.txt`])).toBe('5');
  });

  it('is not cut off at full speed, while a computer that sends too many messages is', async () => {
    const timing = { maxMessages: 40, pingMs: 10_000, silenceMs: 60_000 };
    const [pc, mac] = await Promise.all([startSharer('PC', { timing }), startSharer('Mac', { timing })]);
    await pair(pc, mac);
    const raw = await pairRaw(pc);
    const project = await newProject(pc, { 'big.bin': randomBytes(16_000_000) });
    await shareWith(pc, mac, project.id);
    const place = placeIn(mac, await pc.id(), project.id);
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    const prepared = pc.link().sharing.prepare(ref);
    for (let i = 0; i < 100; i++) raw.say({ t: 'ping' });
    await raw.closed;
    expect(raw.heard.at(-1)).toMatchObject({ t: 'error', code: 'busy' });
    // Coming back at once doesn't help it.
    const back = await dialRaw(await pc.address(), raw.key);
    await back.closed;
    expect(back.heard.map(({ t }) => t)).toEqual(['error']);

    await prepared;
    write(place.folder(taskId), { 'made.bin': randomBytes(16_000_000) });
    const { headSha, problem } = await pc.link().sharing.collect(ref, 'x');
    expect(problem).toBeNull();
    expect(gitIn(project.root, ['cat-file', '-s', `${headSha}:made.bin`])).toBe('16000000');
    expect([...pc.log, ...mac.log].filter(line => line.includes('messages in a minute'))).toHaveLength(1);
    expect([...pc.log, ...mac.log].filter(line => line.includes('broke off'))).toEqual([]);
  });

  it('can have any name, and reaches the helper with a plain one', async () => {
    const { pc, mac, project, pcId } = await startTwo();
    pc.app.store.tx(w => {
      w.updateProject(project.id, { name: `One\nTwo\u202e \u{1f600}${'x'.repeat(300)}` });
      const role = w.roles(project.id).find(({ access }) => access === 'write')!;
      w.saveRole(project.id, role.name, { ...role, title: 'Dev\u2066\neloper' });
    });
    pc.link().sharing.tell();
    const copy = await eventually('the new name', async () => mac.app.store.read.projectCopies(pcId).find(({ name }) => name.startsWith('OneTwo \u{1f600}x')));
    expect(copy.name).toHaveLength(200);
    expect(copy.roles.map(({ title }) => title)).toContain('Developer');
    const { ref } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
  });

  it('starts a broken transfer again when the connection is back, and never uses half of one', async () => {
    const { pc, mac, project, place, pcId } = await startTwo();
    commitIn(project.root, { 'big.bin': randomBytes(6_000_000) }, 'big');
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    const { jobs } = pc.link();
    const say = jobs.during.bind(jobs);
    let breaks = 0;
    jobs.during = (job, hears, signal, work) =>
      say(job, hears, signal, talk =>
        work({
          ...talk,
          say: (name, body, bytes) => {
            if (name === 'pack.chunk' && breaks === 0) {
              breaks++;
              // Half of it is there now.
              void mac.browser.call('turnOffLink').then(() => {
                expect(existsSync(place.repo) ? gitIn(place.repo, ['for-each-ref']) : '').toBe('');
                return mac.browser.call('turnOnLink');
              });
            }
            return talk.say(name, body, bytes);
          },
        }),
      );
    // Turning it off ends what the helper does, so it takes the job again, as after an offer.
    const again = eventually('the job to have ended', async () => mac.app.store.read.remoteJob(pcId, ref.jobId)?.endedAt);
    const sent = pc.link().sharing.prepare(ref).then(() => null, (error: Error) => error);
    await again;
    await connected(pc, mac);
    expect(await sent).toMatchObject({ code: 'unavailable', message: 'The other computer no longer has this work' });
    endJob(pc, ref);
    expect(quarantined(pc)).toEqual([]);
    await eventually('no rest', async () => quarantined(mac).length === 0);

    const next = newJob(pc, await mac.id(), taskId);
    await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    expect(existsSync(path.join(place.folder(taskId), 'big.bin'))).toBe(true);
  });

  it('goes on by itself after the connection was cut, in both directions', async () => {
    const { pc, mac, project, place, pcId, macId } = await startTwo();
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    /** As when the Wi-Fi goes for a moment: the first time that this side says it. */
    const cutAt = (sharer: Sharer, word: string) => {
      const { jobs } = sharer.link();
      const during = jobs.during.bind(jobs);
      let isCut = false;
      jobs.during = (job, hears, signal, work) =>
        during(job, hears, signal, talk =>
          work({
            ...talk,
            say: (name, body, bytes) => {
              const seq = talk.say(name, body, bytes);
              if (name === word && !isCut) {
                isCut = true;
                sharer.link().jobs.cut(sharer === pc ? macId : pcId);
                (sharer === pc ? mac : pc).link().jobs.cut(sharer === pc ? pcId : macId);
              }
              return seq;
            },
          }),
        );
      return () => isCut;
    };
    const wasCut = cutAt(pc, 'pack.chunk');
    await pc.link().sharing.prepare(ref);
    expect(wasCut()).toBe(true);
    write(place.folder(taskId), { 'made.txt': 'x' });
    const wasCutToo = cutAt(mac, 'pack.end');
    const { headSha } = await pc.link().sharing.collect(ref, 'x');
    expect(wasCutToo()).toBe(true);
    expect(gitIn(project.root, ['show', `${headSha}:made.txt`])).toBe('x');
    await eventually('no rest', async () => quarantined(mac).length + quarantined(pc).length === 0);
  });

  it('gives a report a folder to read, with the latest state and without running anything of the project', async () => {
    const { pc, mac, project, place, macId } = await startTwo();
    const { taskId, ref, there } = await giveTask(pc, mac, project.id, 'report');
    await pc.link().sharing.prepare(ref);
    const folder = place.folder(taskId);
    expect(gitIn(folder, ['rev-parse', 'HEAD'])).toBe(project.base);
    expect(existsSync(path.join(folder, 'installed.txt'))).toBe(false);
    expect(pc.app.store.read.task(taskId)).toMatchObject({ branch: null, baseSha: null });
    endJob(pc, ref);
    endJob(mac, there);
    const later = commitIn(project.root, { 'later.txt': 'x' });
    const next = newJob(pc, macId, taskId, 'report');
    await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    expect(gitIn(folder, ['rev-parse', 'HEAD'])).toBe(later);
  });

  it('says what its worker has to put right, and keeps work that could not come back', async () => {
    const { pc, mac, project, place, macId } = await startTwo();
    const { taskId, ref, there } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
    const folder = place.folder(taskId);
    gitIn(folder, ['checkout', '-q', '-b', 'elsewhere']);
    write(folder, { 'made.txt': 'x' });
    expect(await pc.link().sharing.collect(ref, 'x')).toMatchObject({ headSha: project.base, problem: expect.stringMatching(/^The other computer says: Nothing was committed/) });
    gitIn(folder, ['checkout', '-q', pc.app.store.read.task(taskId)!.branch!]);
    const own = commitIn(folder, {}, 'of the agent itself');
    endJob(pc, ref);
    endJob(mac, there);
    const next = newJob(pc, macId, taskId);
    await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    expect(await pc.link().sharing.collect(next, 'x')).toEqual({ headSha: own, problem: null });
  });
});
