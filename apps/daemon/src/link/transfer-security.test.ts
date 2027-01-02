import { createHash } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Sha } from '@orc/contracts';
import type { JobRef } from './jobs.ts';
import { eventually, pairRaw, stopComputers } from './testing/link-bench.ts';
import { commitIn, endJob, everythingIn, gitBytes, gitIn, newJob, newProject, newTask, quarantined, share, startSharer, speaker, errorsOf, count } from './testing/share-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

/** A main whose helper is hostile, with a task of that helper. */
const hostileHelper = async () => {
  const pc = await startSharer('PC');
  const raw = await pairRaw(pc);
  const project = await newProject(pc);
  await share(pc, [{ id: raw.id }], project.id);
  const begin = () => {
    const taskId = newTask(pc, project.id, raw.id);
    const branch = `minion/${taskId}-work`;
    pc.app.store.tx(w => w.updateTask(taskId, { branch, baseSha: project.base }, Date.now()));
    const ref = newJob(pc, raw.id, taskId);
    const { epoch } = pc.app.store.read.remoteJob(raw.id, ref.jobId)!;
    return { taskId, branch, ref, ...speaker(raw, ref.jobId, epoch) };
  };
  /** Somewhere to make hostile commits. */
  const lab = path.join(path.dirname(pc.dataDir), 'lab');
  gitIn(path.dirname(lab), ['clone', '-q', '--no-local', project.root, lab]);
  const packOf = (...revs: string[]) => gitBytes(lab, ['pack-objects', '--revs', '--stdout', '-q'], `${revs.join('\n')}\n`);
  const store = (type: string, data: Buffer | string) => gitIn(lab, ['hash-object', '-t', type, '-w', '--literally', '--stdin'], data);
  const treeOf = (entries: [mode: string, name: string, id: string][]) => store('tree', Buffer.concat(entries.map(([mode, name, id]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')]))));
  const commitOf = (tree: Sha, parent: Sha) => store('commit', `tree ${tree}\nparent ${parent}\nauthor X <x@example.com> 1700000000 +0000\ncommitter X <x@example.com> 1700000000 +0000\n\nhostile\n`);
  /** What the main says to this answer. */
  const collect = async (ref: JobRef, answer: () => void) => {
    const before = count(raw, 'commit');
    const result = pc.link().sharing.collect(ref, 'x').then(({ headSha }) => headSha, (error: Error) => error.message);
    await eventually('the main to ask', async () => count(raw, 'commit') > before);
    answer();
    return result;
  };
  return { pc, raw, project, begin, lab, packOf, store, treeOf, commitOf, collect };
};

describe('commits of a hostile helper', () => {
  it('change nothing when they are damaged, incomplete, misleading or dangerous', async () => {
    const { pc, raw, project, begin, lab, packOf, store, treeOf, commitOf, collect } = await hostileHelper();
    const { ref, branch, say, pack } = begin();
    const good = commitIn(lab, { 'made.txt': 'x' });
    const data = packOf(good, `^${project.base}`);
    const blob = store('blob', 'evil');
    const tree = treeOf([['100644', 'x', blob]]);
    const before = everythingIn(project.root);
    const named = (name: string, mode = '100644') => {
      const head = commitOf(treeOf([[mode, name, mode === '40000' ? tree : blob]]), project.base);
      return () => pack(head, packOf(head, `^${project.base}`));
    };
    gitIn(lab, ['checkout', '-q', '--orphan', 'alone']);
    const orphan = commitIn(lab, { 'made.txt': 'alone' });
    const cases: [string, () => void, RegExp][] = [
      ['another sum', () => pack(good, data, { sha256: 'a'.repeat(64) }), /did not arrive as they were sent/],
      ['another length', () => pack(good, data, { bytes: data.length + 1 }), /did not arrive as they were sent/],
      ['cut off', () => pack(good, data.subarray(0, -30)), /did not pass the check/],
      ['no pack', () => pack(good, Buffer.from('hello, this is no pack at all')), /did not pass the check/],
      ['another head', () => pack('b'.repeat(40), data), /did not pass the check/],
      ['not on the base', () => pack(orphan, packOf(orphan)), /did not pass the check/],
      ['a part missing', () => pack(good, gitBytes(lab, ['pack-objects', '--stdout', '-q'], `${good}\n`)), /did not pass the check/],
      ['too much', () => pack(good, packOf(good, orphan, `^${project.base}`)), /did not pass the check/],
      ['only a name', () => say('commit.done', { head: good }), /did not pass the check/],
      ['another name at the end', () => { say('pack.begin', { head: good }); say('commit.done', { head: good }); }, /did not pass the check/],
      ['.git', named('.git', '40000'), /did not pass the check|name/],
      ['.GIT', named('.GIT', '40000'), /did not pass the check|name/],
      ['git~1', named('git~1', '40000'), /did not pass the check|name/],
      ['..', named('..', '40000'), /did not pass the check|name/],
      ['..\\x', named('..\\x'), /name/],
      ['C:x', named('C:x'), /name/],
      ['nul', named('nul'), /name/],
    ];
    for (const [what, answer, expected] of cases) {
      expect(await collect(ref, answer), what).toMatch(expected);
      expect(everythingIn(project.root), what).toEqual(before);
      expect(quarantined(pc), what).toEqual([]);
    }
    expect(raw.isClosed()).toBe(false);
    // The same helper can still do it right, and only its own branch is there then.
    expect(await collect(ref, () => { pack(good, data); say('commit.done', { head: good }); })).toBe(good);
    expect(gitIn(project.root, ['for-each-ref', '--format=%(refname)'])).toBe(`refs/heads/main\nrefs/heads/${branch}`);
    expect(gitIn(project.root, ['rev-parse', 'main'])).toBe(project.base);
  });

  it('are refused when nobody asked: a second time, in review, for a report, for the job of another helper, and after the job', async () => {
    const { pc, raw, project, begin, lab, packOf, collect } = await hostileHelper();
    const other = await pairRaw(pc, 'Other');
    await share(pc, [{ id: raw.id }, { id: other.id }], project.id);
    const mine = begin();
    const good = commitIn(lab, { 'made.txt': 'x' });
    const data = packOf(good, `^${project.base}`);
    expect(await collect(mine.ref, () => { mine.pack(good, data); mine.say('commit.done', { head: good }); })).toBe(good);
    const after = everythingIn(project.root);

    const more = commitIn(lab, { 'made.txt': 'more' });
    mine.pack(more, packOf(more, `^${project.base}`));
    await eventually('three refusals', async () => errorsOf(raw).filter(code => code === 'forbidden').length === 3);

    // The other one knows everything about this job, but it isn't the other one's.
    const thief = speaker(other, mine.ref.jobId, 1);
    const asked = pc.link().sharing.collect(mine.ref, 'x').then(({ headSha }) => headSha);
    await eventually('the main to ask', async () => count(raw, 'commit') === 2);
    thief.pack(more, packOf(more, `^${project.base}`));
    thief.say('commit.done', { head: more });
    await eventually('the answers', async () => count(other, 'job.gone') === 4);
    expect(everythingIn(project.root)).toEqual(after);
    mine.say('commit.done', { head: null });
    expect(await asked).toBe(good);

    // In review, in the middle of a pack.
    const late = begin();
    const lost = pc.link().sharing.collect(late.ref, 'x').then(() => 'done', (error: { code?: string }) => error.code);
    await eventually('the main to ask', async () => count(raw, 'commit') === 3);
    late.say('pack.begin', { head: good });
    pc.app.store.tx(w => {
      const { correctivePasses, conflicts, errorCount, nudges, interruptions, mergeRecorded } = w.task(late.taskId)!;
      w.applyTransition(late.taskId, 'running', { state: 'review', correctivePasses, conflicts, errorCount, nudges, interruptions, mergeRecorded }, Date.now());
      w.emit({ type: 'task.updated', payload: { task: w.taskView(late.taskId)! }, projectId: project.id, at: Date.now() });
    });
    expect(await lost).toBe('stale');
    late.say('pack.chunk', { bytes: data.length, isLast: true }, data);
    late.say('pack.end', { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    await expect(pc.link().sharing.collect(late.ref, 'x')).rejects.toMatchObject({ code: 'stale' });

    const report = newJob(pc, raw.id, newTask(pc, project.id, raw.id, 'report'), 'report');
    await expect(pc.link().sharing.collect(report, 'x')).rejects.toMatchObject({ code: 'conflict' });
    endJob(pc, mine.ref);
    mine.pack(more, packOf(more, `^${project.base}`));
    await eventually('it to be told', async () => count(raw, 'job.gone') >= 3);
    expect(everythingIn(project.root)).toEqual(after);
    expect(quarantined(pc)).toEqual([]);
  });

  it('never move a branch that has moved here or is open in a folder', async () => {
    const { pc, project, begin, lab, packOf, collect } = await hostileHelper();
    const { ref, branch, pack, say } = begin();
    const good = commitIn(lab, { 'made.txt': 'x' });
    const data = packOf(good, `^${project.base}`);
    expect(
      await collect(ref, () => {
        gitIn(project.root, ['branch', branch, project.base]);
        pack(good, data);
        say('commit.done', { head: good });
      }),
    ).toMatch(/moved in the meantime/);
    const folder = path.join(path.dirname(pc.dataDir), 'open');
    gitIn(project.root, ['worktree', 'add', '-q', folder, branch]);
    expect(await collect(ref, () => { pack(good, data); say('commit.done', { head: good }); })).toMatch(/open in a folder/);
    expect(gitIn(project.root, ['rev-parse', branch])).toBe(project.base);
    expect(gitIn(folder, ['status', '--porcelain'])).toBe('');
  });

  it('cannot be piled up in memory, and a helper learns of no commit that it does not get', async () => {
    const { pc, raw, project, begin, collect } = await hostileHelper();
    const secret = gitIn(project.root, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'secret'], '');
    gitIn(project.root, ['update-ref', 'refs/heads/secret', secret]);
    const { ref, say } = begin();
    const sent = pc.link().sharing.send(ref, { base: project.base, head: null });
    const want = await raw.hears('sync.want');
    expect(JSON.stringify(want)).not.toMatch(/repo|secret|C:|\/Users/);
    say('sync.have', { have: [secret, 'c'.repeat(40)] });
    const end = await raw.hears('pack.end');
    expect(raw.heard.filter(({ t }) => t === 'pack.begin')).toMatchObject([{ head: project.base }]);
    // All of the project: what it says it has is not part of it.
    const whole = gitBytes(project.root, ['pack-objects', '--revs', '--stdout', '-q', '--delta-base-offset'], `${project.base}\n`);
    expect(Math.abs(end.bytes - whole.length)).toBeLessThan(50);
    say('sync.ready');
    await sent;

    // An option in place of a commit never gets to Git.
    say('sync.have', { have: ['--all'] });
    await eventually('the refusal', async () => errorsOf(raw).includes('invalid'));

    // Without waiting for the confirmations.
    const piece = Buffer.alloc(200_000);
    const flooded = await collect(ref, () => {
      say('pack.begin', { head: 'd'.repeat(40) });
      for (let i = 0; i < 60; i++) say('pack.chunk', { bytes: piece.length, isLast: false }, piece);
    });
    expect(flooded).toMatch(/too large|did not pass the check|connection/);
    expect(quarantined(pc)).toEqual([]);
  });
});
