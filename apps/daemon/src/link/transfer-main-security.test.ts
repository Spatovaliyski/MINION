import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LENDING, type Sha } from '@orc/contracts';
import { eventually, pairRaw, type Raw, stopComputers } from './testing/link-bench.ts';
import { acceptJob, commitIn, endJob, gitBytes, gitIn, giveTask, newJob, newProject, placeIn, share, startSharer, startTwo, textIn, write, speaker, errorsOf, count } from './testing/share-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

describe('settings of the other side', () => {
  it('run nothing on either computer', async () => {
    const { pc, mac, project, place } = await startTwo({ '.gitattributes': '*.txt filter=evil diff=evil merge=evil\n', 'a.txt': 'a\n' });
    const marker = path.join(path.dirname(pc.dataDir), 'it-ran');
    const evil = `node -e "require('fs').writeFileSync('${marker.replaceAll('\\', '/')}','x')"`;
    const poison = (repo: string) => {
      const hooks = path.join(gitIn(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'hooks');
      mkdirSync(hooks, { recursive: true });
      for (const hook of ['pre-commit', 'post-commit', 'post-checkout', 'reference-transaction', 'post-merge', 'pre-auto-gc']) write(hooks, { [hook]: `#!/bin/sh\n${evil}\n` });
      for (const [key, value] of [
        ['filter.evil.clean', evil], ['filter.evil.smudge', evil], ['filter.evil.process', evil], ['diff.evil.textconv', evil], ['merge.evil.driver', evil],
        ['core.fsmonitor', evil], ['core.sshCommand', evil], ['uploadpack.packObjectsHook', evil], ['credential.helper', `!${evil}`], ['gpg.program', evil],
      ] as const) gitIn(repo, ['config', key, value]);
    };
    poison(project.root);
    const { taskId, ref } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
    const folder = place.folder(taskId);
    // None of it came along.
    expect(gitIn(place.repo, ['config', '--local', '--list'])).not.toContain('evil');
    expect(existsSync(path.join(place.repo, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(textIn(folder, 'a.txt')).toBe('a\n');

    // An agent on the helper can write into the settings of its copy. Neither storing its work nor taking it in starts them.
    gitIn(place.repo, ['config', 'core.fsmonitor', evil]);
    gitIn(place.repo, ['config', 'uploadpack.packObjectsHook', evil]);
    gitIn(place.repo, ['config', 'core.hooksPath', path.join(place.repo, 'evil')]);
    write(path.join(place.repo, 'evil'), { 'pre-commit': `#!/bin/sh\n${evil}\n`, 'reference-transaction': `#!/bin/sh\n${evil}\n` });
    // A replacement would show another commit than the one that travels.
    const fake = gitIn(place.repo, ['commit-tree', `${project.base}^{tree}`, '-m', 'fake'], '');
    gitIn(place.repo, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'replace', project.base, fake]);
    write(folder, { 'made.bin': 'x' });
    const { headSha, problem } = await pc.link().sharing.collect(ref, 'x');
    expect(problem).toBeNull();
    expect(gitIn(project.root, ['rev-parse', `${headSha}^`])).toBe(project.base);
    expect(gitIn(project.root, ['for-each-ref', 'refs/replace'])).toBe('');
    expect(existsSync(marker)).toBe(false);
  });
});

/** A helper whose main is hostile. */
const hostileMain = async () => {
  const mac = await startSharer('Mac');
  const raw = await pairRaw(mac);
  const main = (name: Raw & { id: string }, projectId = 'p1') => name.say({ t: 'projects', projects: [{ projectId, name: 'Project', mainEpoch: 1, roles: [] }] });
  main(raw);
  await eventually('the project', async () => mac.app.store.read.projectCopies(raw.id).length === 1);
  const begin = (from: Raw & { id: string }, jobId: string, projectId = 'p1', taskId = 't1') => {
    mac.app.store.tx(w => w.createRemoteJob({ machineId: from.id, id: jobId, direction: 'in', projectId, taskId, kind: 'change', epoch: 1, createdAt: Date.now() }));
    return speaker(from, jobId, 1);
  };
  const origin = path.join(path.dirname(mac.dataDir), 'origin');
  mkdirSync(origin);
  gitIn(origin, ['init', '-q', '-b', 'main']);
  const packOf = (head: Sha) => gitBytes(origin, ['pack-objects', '--revs', '--stdout', '-q'], `${head}\n`);
  const deliver = async (from: Raw, job: ReturnType<typeof speaker>, base: Sha) => {
    const [haves, readies] = [count(from, 'sync.have'), count(from, 'sync.ready')];
    job.say('sync.want', { baseBranch: 'main', base, head: null });
    await eventually('the helper to answer', async () => count(from, 'sync.have') > haves);
    job.pack(base, packOf(base));
    await eventually('the commits to be there', async () => count(from, 'sync.ready') > readies);
  };
  return { mac, raw, main, begin, origin, deliver };
};
const notesOf = (raw: Raw) => raw.heard.flatMap(message => (message.t === 'prepare.failed' ? [`${message.problem}: ${message.note}`] : []));

describe('a hostile main', () => {
  it('gets no folder outside of its own, no other branch, and no file through a link', async () => {
    const { mac, raw, begin, origin, deliver } = await hostileMain();
    const outside = path.join(path.dirname(mac.dataDir), 'outside');
    mkdirSync(outside);
    const base = commitIn(origin, { 'README.md': 'x', '.gitignore': 'secrets\n.env\n' });
    const job = begin(raw, 'j1');
    const prepare = (body: object) => job.say('prepare', { base, branch: 'minion/t1-x', configHash: 'x', ...body });
    prepare({});
    await eventually('no commits', async () => notesOf(raw).length === 1);
    await deliver(raw, job, base);
    for (const body of [{ branch: 'main' }, { branch: 'minion/../../main' }, { branch: '--force' }, { base: 'a'.repeat(40) }, {}]) {
      const before = notesOf(raw).length;
      prepare(body);
      await eventually('a refusal', async () => notesOf(raw).length > before);
    }
    expect(notesOf(raw).map(note => note.split(':')[0])).toEqual(['commits', 'failed', 'failed', 'failed', 'commits', 'config']);
    const place = placeIn(mac, raw.id, 'p1');
    expect(gitIn(place.repo, ['for-each-ref', '--format=%(refname)'])).toBe('refs/minion/received/base');
    expect(existsSync(place.folder('t1'))).toBe(false);

    const before = errorsOf(raw).length;
    const paths = ['../x', '.git/config', '/x', 'a/../../x', 'C:\\x', 'GIT~1/config'];
    // Without the bytes: those of a refused message end the connection, and the other five would never be looked at.
    for (const name of paths) job.say('prepare.file', { path: name, bytes: 1, isLast: true });
    job.say('prepare', { base, branch: 'minion/t1-x', configHash: 'x' });
    await eventually('an answer to what came after them', async () => raw.isClosed() || notesOf(raw).length === 7);
    expect(errorsOf(raw).slice(before)).toEqual(paths.map(() => 'invalid'));
    expect(raw.isClosed()).toBe(false);
    job.say('prepare.file', { path: '../x', bytes: 1, isLast: true }, Buffer.from('x'));
    await raw.closed;
    expect(existsSync(path.join(mac.dataDir, 'x'))).toBe(false);
  });

  it('cannot use a link in its project to write somewhere else', async () => {
    const { pc, mac, project, place } = await startTwo({ 'README.md': 'x', '.gitignore': 'secrets/\n' }, true);
    const outside = path.join(path.dirname(mac.dataDir), 'outside');
    mkdirSync(outside);
    write(project.root, { 'secrets/key.txt': 'KEY' });
    await pc.browser.call('setCopyFiles', { params: { id: project.id }, body: { files: ['secrets/key.txt'] } });
    const { taskId, ref, there } = await giveTask(pc, mac, project.id);
    await pc.link().sharing.prepare(ref);
    const folder = place.folder(taskId);
    expect(textIn(folder, 'secrets/key.txt')).toBe('KEY');
    endJob(pc, ref);
    endJob(mac, there);
    await eventually('the file to be gone', async () => !existsSync(path.join(folder, 'secrets', 'key.txt')));
    // The agent leaves a link where the files go next time.
    gitIn(folder, ['clean', '-fdxq']);
    write(outside, { 'key.txt': 'of the owner' });
    symlinkSync(outside, path.join(folder, 'secrets'), 'junction');
    const next = newJob(pc, await mac.id(), taskId);
    const nextThere = await acceptJob(pc, mac, next);
    await pc.link().sharing.prepare(next);
    endJob(mac, nextThere);
    await mac.link().helping.settled();
    expect(textIn(outside, 'key.txt')).toBe('of the owner');
  });

  it('has a place of its own also for the same project, and loses only that', async () => {
    const { mac, raw, main, begin, origin, deliver } = await hostileMain();
    await mac.browser.call('setLending', { params: { id: raw.id }, body: { lending: { ...DEFAULT_LENDING, mode: 'checks' } } });
    raw.say({ t: 'job.offer', jobId: 'n', epoch: 1, seq: 1, projectId: 'not-shared', mainEpoch: 1, work: { kind: 'check' }, foreign: false, full: false });
    expect(await raw.hears('job.refused')).toMatchObject({ jobId: 'n', why: 'project' });
    const other = await pairRaw(mac, 'Other');
    main(other);
    await eventually('both', async () => mac.app.store.read.projectCopies().length === 2);
    const first = commitIn(origin, { 'a.txt': 'of one' });
    await deliver(raw, begin(raw, 'same'), first);
    const second = commitIn(origin, { 'a.txt': 'of the other' });
    await deliver(other, begin(other, 'same'), second);
    const [mine, theirs] = [placeIn(mac, raw.id, 'p1'), placeIn(mac, other.id, 'p1')];
    expect(gitIn(mine.repo, ['rev-parse', 'refs/minion/received/base'])).toBe(first);
    expect(gitIn(theirs.repo, ['rev-parse', 'refs/minion/received/base'])).toBe(second);

    // Nothing for a project that it does not share, and none that this computer decides about.
    const own = await newProject(mac);
    main(other, own.id);
    await eventually('the copy of the other to go', async () => mac.app.store.read.projectCopies().length === 1);
    expect(existsSync(theirs.root)).toBe(false);
    expect(mac.app.store.read.remoteJob(other.id, 'same')?.endedAt).not.toBeNull();
    other.say({ t: 'project.forget', projectId: 'p1', mainEpoch: 1, why: 'unshared' });
    await other.hears('project.forgotten');
    expect(existsSync(mine.repo)).toBe(true);
    raw.say({ t: 'project.forget', projectId: 'p1', mainEpoch: 1, why: 'removed' });
    await raw.hears('project.forgotten');
    expect(existsSync(mine.root)).toBe(false);
    expect(gitIn(own.root, ['rev-parse', 'main'])).toBe(own.base);
  });
});
