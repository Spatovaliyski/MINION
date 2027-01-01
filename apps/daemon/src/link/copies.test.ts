import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEEP_PROJECT_COPY_MS } from '@orc/contracts';
import { shortName } from './copies.ts';
import { PIECES_ON_THE_WAY } from './jobs.ts';
import { connected, eventually, stopComputers } from './testing/link-bench.ts';
import { acceptJob, copyOf, endJob, gitIn, giveTask, newJob, newProject, placeIn, quarantined, share, textIn, write, startTwo } from './testing/share-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

describe('ignored files', () => {
  it('go along only when the owner allows it, and are gone with the job', async () => {
    const { pc, mac, project, place, macId } = await startTwo();
    write(project.root, { '.env': 'TOKEN=secret' });
    await pc.browser.call('setCopyFiles', { params: { id: project.id }, body: { files: ['.env'] } });
    const { taskId, ref, there } = await giveTask(pc, mac, project.id);
    const env = path.join(place.folder(taskId), '.env');
    await pc.link().sharing.prepare(ref);
    expect(existsSync(env)).toBe(false);
    endJob(pc, ref);
    endJob(mac, there);

    await share(pc, [{ id: macId, ignored: true }], project.id);
    const next = newJob(pc, macId, taskId);
    const nextThere = await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    expect(textIn(place.folder(taskId), '.env')).toBe('TOKEN=secret');
    write(place.folder(taskId), { 'made.txt': 'x' });
    const { headSha } = await pc.link().sharing.collect(next, 'x');
    expect(gitIn(project.root, ['ls-tree', '--name-only', headSha]).split('\n')).not.toContain('.env');
    expect(readdirSync(place.repo)).toEqual(['.git']);
    expect(readdirSync(path.join(pc.dataDir, 'link', macId)).filter(name => name.startsWith('files-'))).toEqual([]);
    endJob(mac, nextThere);
    await eventually('the file to be gone', async () => !existsSync(env));
    expect(existsSync(path.join(place.folder(taskId), 'made.txt'))).toBe(true);
  });

  it('do not stay after a crash, wherever they were on their way', async () => {
    const { pc, mac, project, place, macId, pcId } = await startTwo();
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
    // On the helper: as they arrived, in the top folder of the copy, and in the folder of the task.
    write(place.root, { 'incoming/a/.env': 'SECRET' });
    write(place.repo, { '.gitignore': '*\n', '.env': 'SECRET', 'apps/web/.env.local': 'SECRET' });
    write(place.folder(taskId), { '.env': 'SECRET' });
    write(path.join(place.root, 'notes'), { [`${path.basename(place.folder(taskId))}.files.json`]: '[".env"]' });
    await mac.restart();
    expect(readdirSync(place.repo)).toEqual(['.git']);
    expect([path.join(place.root, 'incoming'), path.join(place.folder(taskId), '.env')].filter(existsSync)).toEqual([]);
    expect(gitIn(place.folder(taskId), ['rev-parse', 'HEAD'])).toBe(project.base);
    expect(mac.app.store.read.projectCopies(pcId)).toHaveLength(1);

    // On the main: for a helper of this project, and for one that no longer is, also of a project that is gone.
    const of = (id: string) => path.join(pc.dataDir, 'link', macId, `files-${shortName(id)}`);
    for (const helpers of [[{ id: macId }], []]) {
      await share(pc, helpers, project.id);
      mkdirSync(path.join(pc.dataDir, 'link', macId), { recursive: true });
      gitIn(project.root, ['worktree', 'add', '-q', '--detach', '--lock', '--reason', 'minion: check', of(project.id)]);
      for (const id of [project.id, 'gone']) write(of(id), { '.env': 'SECRET' });
      await pc.restart();
      expect([project.id, 'gone'].map(of).filter(existsSync)).toEqual([]);
      expect(gitIn(project.root, ['worktree', 'list']).split('\n')).toHaveLength(1);
    }
  });

  it('all arrive when several tasks of one project are prepared at once', async () => {
    const { pc, mac, project, place } = await startTwo(undefined, true);
    const names = ['.env', ...Array.from({ length: 40 }, (_, i) => `secrets/${i}/.env`)];
    write(project.root, Object.fromEntries(names.map(name => [name, `of ${name}`])));
    await pc.browser.call('setCopyFiles', { params: { id: project.id }, body: { files: names } });
    const tasks = [];
    for (let i = 0; i < 3; i++) tasks.push(await giveTask(pc, mac, project.id));
    // Each waits before its last files until all have come that far, so that the folders are made at the same moment.
    const { jobs } = pc.link();
    const during = jobs.during.bind(jobs);
    let arrived = 0;
    let open = (): void => {};
    const all = new Promise<void>(resolve => (open = resolve));
    jobs.during = (job, hears, signal, work) =>
      during(job, hears, signal, talk => {
        let waits = 0;
        const acked: typeof talk.acked = async (seq, timeoutMs) => {
          await talk.acked(seq, timeoutMs);
          if (!hears.includes('prepare.done') || ++waits !== names.length - PIECES_ON_THE_WAY) return;
          if (++arrived === tasks.length) open();
          await all;
        };
        return work({ ...talk, acked });
      });
    await Promise.all(tasks.map(({ ref }) => pc.link().sharing.prepare(ref)));
    for (const { taskId } of tasks) for (const name of names) expect(textIn(place.folder(taskId), name)).toBe(`of ${name}`);
    expect(arrived).toBe(3);
    expect(readdirSync(place.repo)).toEqual(['.git']);
    expect(mac.log.join('\n')).not.toContain('ignored files');
  });

  it('and commits are refused, in words, once a main has used up its share of the disk', async () => {
    const { pc, mac, project, place } = await startTwo(undefined, true);
    let free = 1_000_000;
    mac.options.transfer!.freeDisk = () => free;
    await mac.restart();
    await connected(pc, mac);
    const big = await newProject(pc, { 'big.bin': randomBytes(3_000_000) }, 'big');
    await share(pc, [{ id: await mac.id() }], big.id);
    const pcId = await pc.id();
    await eventually('the helper to know', async () => copyOf(mac, pcId, big.id));
    const fails = (work: Promise<unknown>) => work.then(() => 'nothing', (error: Error) => error.message);
    const REFUSED = /^The other computer says: Your projects may take up at most half of the disk space/;
    const commits = await giveTask(pc, mac, big.id);
    expect(await fails(pc.link().sharing.prepare(commits.ref))).toMatch(REFUSED);
    expect(quarantined(mac)).toEqual([]);

    write(project.root, { '.env': randomBytes(3_000_000) });
    await pc.browser.call('setCopyFiles', { params: { id: project.id }, body: { files: ['.env'] } });
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    expect(await fails(pc.link().sharing.prepare(ref))).toMatch(REFUSED);
    expect(existsSync(path.join(place.folder(taskId), '.env'))).toBe(false);
    free = 0;
    expect(await fails(pc.link().sharing.prepare(ref))).toMatch(/^The other computer says: There is too little free space on the disk/);
    // With room again the same job goes through.
    free = 100_000_000;
    await pc.link().sharing.prepare(ref);
    expect(existsSync(path.join(place.folder(taskId), '.env'))).toBe(true);
  });
});

describe('a copy', () => {
  it('goes when the project is no longer shared, also while the helper was away, and nothing else does', async () => {
    const { pc, mac, project, place, macId, pcId } = await startTwo();
    const other = await newProject(pc, {}, 'other');
    await share(pc, [{ id: macId }], other.id);
    for (const { id } of [project, other]) {
      const { ref } = await giveTask(pc, mac, id);
      await pc.link().sharing.prepare(ref);
    }
    expect((await mac.state()).local!.copies).toMatchObject([{ projectId: project.id, name: 'repo', bytes: expect.any(Number) }, { projectId: other.id }]);
    expect((await mac.state()).local!.copies[0]!.bytes).toBeGreaterThan(0);

    await mac.browser.call('turnOffLink');
    await share(pc, [], project.id);
    expect(pc.app.store.read.forgets(macId)).toHaveLength(1);
    expect(pc.app.store.read.openRemoteJobs({ projectId: project.id })).toEqual([]);
    await mac.browser.call('turnOnLink');
    await eventually('the copy to be gone', async () => copyOf(mac, pcId, project.id) === null && pc.app.store.read.forgets(macId).length === 0);
    expect(existsSync(place.root)).toBe(false);
    expect(existsSync(placeIn(mac, pcId, other.id).repo)).toBe(true);

    await pc.browser.call('unlinkMachine', { params: { id: macId } });
    await eventually('all of it to be gone', async () => !existsSync(path.join(mac.dataDir, 'link', pcId)) && mac.app.store.read.projectCopies().length === 0);
    expect(gitIn(project.root, ['rev-parse', 'main'])).toBe(project.base);
  });

  it('can be deleted by its owner when nothing uses it, goes by itself when it is old, and comes again when it is needed', async () => {
    const { pc, mac, project, place, pcId, macId } = await startTwo();
    const { taskId, ref, there } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
    const discard = () => mac.browser.ask('deleteProjectCopy', { params: { id: pcId, projectId: project.id } });
    expect((await discard()).json.error.code).toBe('busy');
    endJob(pc, ref);
    endJob(mac, there);
    await eventually('it to be free', async () => (await discard()).status === 200);
    expect(existsSync(place.root)).toBe(false);
    expect((await mac.state()).local!.copies).toEqual([]);

    const next = newJob(pc, macId, taskId);
    const nextThere = await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    expect(existsSync(place.repo)).toBe(true);
    endJob(pc, next);
    endJob(mac, nextThere);
    await pc.app.stop();
    writeFileSync(path.join(mac.dataDir, 'link', pcId, 'left-behind'), 'x');
    await mac.restart();
    expect(existsSync(place.repo)).toBe(true);
    expect(existsSync(path.join(mac.dataDir, 'link', pcId, 'left-behind'))).toBe(false);
    mac.clock.offset += KEEP_PROJECT_COPY_MS + 60_000;
    await mac.restart();
    await eventually('it to be too old', async () => !existsSync(place.root));
  });
});

describe('what the owner reads', () => {
  it('names a full disk, a faulty history, Git LFS and a folder with open work', async () => {
    const { pc, mac, project } = await startTwo();
    const fails = async (work: Promise<unknown>): Promise<string> => work.then(() => 'nothing', (error: Error) => error.message);
    const lfs = await newProject(pc, { '.gitattributes': '*.psd filter=lfs diff=lfs merge=lfs -text\n' }, 'lfs');
    expect((await pc.browser.ask('setProjectMachines', { params: { id: lfs.id }, body: { helpers: [{ machineId: await mac.id(), sendIgnoredFiles: false }], helperGates: null } })).json.error).toMatchObject({
      code: 'rule_broken',
      message: expect.stringContaining('Git LFS'),
    });

    const broken = await newProject(pc, {}, 'broken');
    const fault = gitIn(broken.root, ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'], `tree ${gitIn(broken.root, ['rev-parse', 'HEAD^{tree}'])}\nparent ${broken.base}\nauthor X <x@example.com 1700000000 +0000\ncommitter X <x@example.com> 1700000000 +0000\n\nold\n`);
    gitIn(broken.root, ['update-ref', 'refs/heads/main', fault]);
    await share(pc, [{ id: await mac.id() }], broken.id);
    const pcId = await pc.id();
    await eventually('the helper to know', async () => copyOf(mac, pcId, broken.id));
    const old = await giveTask(pc, mac, broken.id);
    expect(await fails(pc.link().sharing.prepare(old.ref))).toMatch(/^The other computer says: Git does not accept the history of this project/);
    expect(quarantined(mac)).toEqual([]);

    mac.options.transfer!.keepFree = 1024 ** 5;
    await mac.restart();
    await connected(pc, mac);
    const full = await giveTask(pc, mac, project.id);
    expect(await fails(pc.link().sharing.prepare(full.ref))).toMatch(/^The other computer says: There is too little free space on the disk/);

    const busy = await giveTask(pc, mac, project.id);
    const folder = path.join(path.dirname(pc.dataDir), 'task');
    gitIn(project.root, ['worktree', 'add', '-q', '-b', 'minion/open', folder]);
    write(folder, { 'open.txt': 'x' });
    pc.app.store.tx(w => w.updateTask(busy.taskId, { worktree: folder }, Date.now()));
    expect(await fails(pc.link().sharing.prepare(busy.ref))).toMatch(/not committed yet/);
  });
});
