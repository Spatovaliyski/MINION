import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PushChoice, Sha } from '@orc/contracts';
import { placeOf, pushProblemIn } from '../push.ts';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let bare: string;
let server: http.Server | null = null;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise(done => (server ? server.close(done) : done(null)));
  server = null;
  f?.clean();
});

/** A bare repository beside the project, which its main branch follows. */
const setUp = (globalConfig?: string) => {
  f = createFixture(globalConfig);
  bare = path.join(f.top, 'remote.git');
  f.raw(f.top, 'clone', '-q', '--bare', f.repo, bare);
  f.raw(f.repo, 'remote', 'add', 'origin', bare);
  f.raw(f.repo, 'fetch', '-q', 'origin');
  f.raw(f.repo, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
};
const there = (ref = 'main') => f.raw(bare, 'rev-parse', ref);
const shown = async (headSha?: Sha): Promise<PushChoice> => {
  const place = await f.git().pushPlace(f.repo, 'main');
  if (!place.ok) throw new Error(place.problem);
  return { headSha: headSha ?? (await f.git().head(f.repo, 'main')), fromSha: place.fromSha, remote: place.remote };
};
const push = (choice: PushChoice, options: { signal?: AbortSignal; timeoutMs?: number } = {}) => f.git().push(f.repo, 'main', choice, { signal: new AbortController().signal, ...options });
/** Somebody else's work, straight on the remote. */
const pushElsewhere = () => {
  const other = path.join(f.top, 'other');
  f.raw(f.top, 'clone', '-q', bare, other);
  f.commit(other, { 'theirs.txt': 'x' }, 'theirs');
  f.raw(other, 'push', '-q', 'origin', 'main');
  return f.raw(other, 'rev-parse', 'HEAD');
};
const listen = async (answer: http.RequestListener) => {
  server = http.createServer(answer);
  await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe('a push', () => {
  it('takes the base branch along, and neither tags nor other branches, whatever the settings say', async () => {
    setUp('[core]\n\tautocrlf = false\n[push]\n\tfollowTags = true\n\tdefault = matching\n[remote "origin"]\n\tpush = +refs/heads/*:refs/heads/*\n');
    f.raw(f.repo, 'branch', 'other');
    f.raw(bare, 'branch', 'other');
    f.raw(f.repo, 'config', 'remote.origin.mirror', 'true');
    const sha = f.commit(f.repo, { 'new.txt': 'x' }, 'New page');
    f.raw(f.repo, 'tag', '-a', 'v1', '-m', 'one');
    f.raw(f.repo, 'branch', '-f', 'other', sha);
    f.raw(f.repo, 'branch', 'fresh');

    const choice = await shown();
    expect(choice).toEqual({ headSha: sha, fromSha: f.base, remote: { name: 'origin', address: bare, branch: 'main' } });
    expect(await f.git().unpushed(f.repo, choice.fromSha, sha, 10)).toEqual({ commits: [{ sha, parents: [f.base], subject: 'New page' }], count: 1 });
    expect(await push(choice)).toEqual({ ok: true, already: false });
    expect(f.raw(bare, 'for-each-ref', '--format=%(refname) %(objectname)').split(/\r?\n/)).toEqual([`refs/heads/main ${sha}`, `refs/heads/other ${f.base}`]);
    // The next list is empty, without asking the remote.
    expect((await shown()).fromSha).toBe(sha);
    expect(await push(choice)).toEqual({ ok: true, already: true });
  });

  it('takes only the commit that was shown when the base branch has moved on', async () => {
    setUp();
    const first = f.commit(f.repo, { 'one.txt': '1' });
    const choice = await shown();
    f.commit(f.repo, { 'two.txt': '2' });
    expect(await push(choice)).toEqual({ ok: true, already: false });
    expect(there()).toBe(first);
  });

  it('counts all commits, but names only as many as were asked for', async () => {
    setUp();
    for (const name of ['1', '2', '3']) f.commit(f.repo, { [name]: name }, `Commit ${name}`);
    const { commits, count } = await f.git().unpushed(f.repo, f.base, await f.git().head(f.repo), 2);
    expect([count, commits.map(({ subject }) => subject)]).toEqual([3, ['Commit 3', 'Commit 2']]);
  });

  it('fills the empty repository that a project was cloned from', async () => {
    setUp();
    bare = path.join(f.top, 'empty.git');
    f.raw(f.top, 'init', '-q', '--bare', '-b', 'main', bare);
    f.raw(f.repo, 'remote', 'set-url', 'origin', bare);
    f.raw(f.repo, 'update-ref', '-d', 'refs/remotes/origin/main');
    const choice = await shown();
    expect(choice.fromSha).toBeNull();
    expect(await push(choice)).toEqual({ ok: true, already: false });
    expect(there()).toBe(f.base);
  });
});

describe('nothing goes online', () => {
  it('when the remote has commits that are not here', async () => {
    setUp();
    const theirs = pushElsewhere();
    f.commit(f.repo, { 'mine.txt': 'x' });
    expect(await push(await shown())).toEqual({ ok: false, problem: 'remote_ahead', detail: null });
    expect(there()).toBe(theirs);
    // Also once they were fetched but not merged.
    f.raw(f.repo, 'fetch', '-q', 'origin');
    expect(await push(await shown())).toMatchObject({ problem: 'remote_ahead' });
  });

  it('when more would go than was shown, because the remote was taken back', async () => {
    setUp();
    const second = f.commit(f.repo, { 'one.txt': '1' });
    await push(await shown());
    f.commit(f.repo, { 'two.txt': '2' });
    const choice = await shown();
    expect(choice.fromSha).toBe(second);
    f.raw(bare, 'update-ref', 'refs/heads/main', f.base);
    expect(await push(choice)).toMatchObject({ ok: false, problem: 'changed' });
    expect(there()).toBe(f.base);
    // The next list has all of them.
    expect((await shown()).fromSha).toBe(f.base);
    f.raw(bare, 'update-ref', '-d', 'refs/heads/main');
    expect(await push(await shown())).toMatchObject({ problem: 'changed' });
    expect((await shown()).fromSha).toBeNull();
  });

  it('when the branch follows another place by now, or the commit is no longer on it', async () => {
    setUp();
    const sha = f.commit(f.repo, { 'one.txt': '1' });
    const choice = await shown();
    f.raw(f.repo, 'reset', '-q', '--hard', f.base);
    expect(await push(choice)).toMatchObject({ problem: 'changed' });
    f.raw(f.repo, 'reset', '-q', '--hard', sha);
    f.raw(f.repo, 'remote', 'set-url', 'origin', path.join(f.top, 'elsewhere.git'));
    expect(await push(choice)).toMatchObject({ problem: 'changed' });
  });

  it('when the remote refuses, and says why in its words', async () => {
    setUp();
    writeFileSync(path.join(bare, 'hooks', 'update'), '#!/bin/sh\necho "main is protected, see http://me:secret@host/rules"\nexit 1\n');
    chmodSync(path.join(bare, 'hooks', 'update'), 0o755);
    f.commit(f.repo, { 'one.txt': '1' });
    expect(await push(await shown())).toEqual({ ok: false, problem: 'refused', detail: 'main is protected, see http://host/rules\nerror: hook declined to update refs/heads/main' });
    expect(there()).toBe(f.base);
  });

  it('without a remote, without a branch to follow, or to a place that is not meant for it', async () => {
    f = createFixture();
    const place = () => f.git().pushPlace(f.repo, 'main');
    expect(await place()).toEqual({ ok: false, problem: 'no_remote' });
    f.raw(f.repo, 'remote', 'add', 'origin', 'https://github.com/me/shop.git');
    expect(await place()).toEqual({ ok: false, problem: 'no_upstream' });
    f.raw(f.repo, 'config', 'branch.main.remote', 'origin');
    f.raw(f.repo, 'config', 'branch.main.merge', 'refs/heads/main');
    expect(await place()).toEqual({ ok: true, remote: { name: 'GitHub', address: 'github.com/me/shop', branch: 'main' }, fromSha: null });

    f.raw(f.repo, 'config', '--add', 'remote.origin.pushurl', 'https://github.com/me/shop.git');
    expect(await place()).toMatchObject({ ok: true });
    f.raw(f.repo, 'config', '--add', 'remote.origin.pushurl', 'https://elsewhere.example/shop.git');
    expect(await place()).toEqual({ ok: false, problem: 'address' });
    f.raw(f.repo, 'config', '--unset-all', 'remote.origin.pushurl');
    for (const address of ['ext::sh -c evil', 'ftp://host/x', '.', './inner.git', f.repo]) {
      f.raw(f.repo, 'config', 'remote.origin.url', address);
      expect(await place(), address).toEqual({ ok: false, problem: 'address' });
    }
    f.raw(f.repo, 'config', 'branch.main.remote', '.');
    expect(await place()).toEqual({ ok: false, problem: 'no_upstream' });
  });

  it('when it was stopped before', async () => {
    setUp();
    f.commit(f.repo, { 'one.txt': '1' });
    expect(await push(await shown(), { signal: AbortSignal.abort() })).toMatchObject({ ok: false });
    expect(there()).toBe(f.base);
  });
});

describe('a server', () => {
  const follow = (address: string) => {
    f.raw(f.repo, 'remote', 'set-url', 'origin', address);
    f.commit(f.repo, { 'one.txt': '1' });
  };

  it('that wants a sign-in gets no answer, and nobody is asked. No sign-in gets out', async () => {
    setUp();
    const helper = f.trap('window');
    for (const key of ['core.askPass', 'credential.helper']) f.raw(f.repo, 'config', key, helper);
    const host = await listen((_, response) => void response.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end());
    follow(`http://me:topsecret@${host}/shop.git`);
    const choice = await shown();
    expect(choice.remote).toEqual({ name: '127.0.0.1', address: `${host}/shop`, branch: 'main' });
    const result = await push(choice);
    expect(result).toMatchObject({ ok: false, problem: 'sign_in' });
    expect(JSON.stringify([choice, result])).not.toContain('topsecret');
    expect(f.ran()).toEqual([]);
  });

  it('that hangs is given up after the time limit', async () => {
    setUp();
    follow(`http://${await listen(() => {})}/shop.git`);
    expect(await push(await shown(), { timeoutMs: 1_500 })).toEqual({ ok: false, problem: 'timeout', detail: null });
  });

  it('that is not there can be tried again', async () => {
    setUp();
    const host = await listen(() => {});
    server!.closeAllConnections();
    await new Promise(done => server!.close(done));
    server = null;
    follow(`http://me:topsecret@${host}/shop.git`);
    const result = await push(await shown());
    expect(result).toMatchObject({ ok: false, problem: 'unreachable' });
    expect(JSON.stringify(result)).not.toContain('topsecret');
  });
});

it('starts no program of the repository, its hooks included', async () => {
  setUp();
  const { repo, raw, trap } = f;
  const sha = f.commit(repo, { 'one.txt': '1' });
  for (const hook of ['pre-push', 'reference-transaction', 'post-update']) writeFileSync(path.join(repo, '.git/hooks', hook), `#!/bin/sh\n${trap(hook)} </dev/null\n`, { mode: 0o755 });
  for (const [key, name] of [['core.sshCommand', 'ssh'], ['gpg.program', 'gpg'], ['remote.origin.receivepack', 'receive'], ['remote.origin.uploadpack', 'upload'], ['credential.helper', 'helper']] as const) raw(repo, 'config', key, trap(name));
  raw(repo, 'config', 'push.gpgSign', 'true');
  f.ran();
  expect(await push(await shown())).toEqual({ ok: true, already: false });
  expect(there()).toBe(sha);
  expect(f.ran()).toEqual([]);
  raw(repo, 'config', 'remote.origin.vcs', 'evil');
  expect(await f.git().pushPlace(repo, 'main')).toEqual({ ok: false, problem: 'address' });
});

it('does not push into a repository inside the project, which could have hooks', async () => {
  setUp();
  mkdirSync(path.join(f.repo, 'inner'));
  f.raw(f.repo, 'remote', 'set-url', 'origin', 'inner');
  expect(await f.git().pushPlace(f.repo, 'main')).toEqual({ ok: false, problem: 'address' });
  expect(existsSync(path.join(f.repo, 'inner', 'HEAD'))).toBe(false);
});

it.each([
  ['git@github.com:me/shop.git', 'GitHub', 'github.com/me/shop'],
  ['ssh://git@ssh.github.com:443/me/shop.git', 'GitHub', 'ssh.github.com:443/me/shop'],
  ['https://token@GitHub.com/me/shop/', 'GitHub', 'github.com/me/shop'],
  ['https://github.com.evil.example/me/shop', 'github.com.evil.example', 'github.com.evil.example/me/shop'],
  ['https://me:pw@host.example:8443/x?key=1#y', 'host.example', 'host.example:8443/x'],
  ['C:\\code\\shop.git', 'origin', 'C:\\code\\shop.git'],
  ['file:///C:/code/my%20shop', 'origin', 'C:/code/my shop'],
])('names %s without a sign-in', (address, name, shownAs) => {
  expect(placeOf(address, 'origin')).toMatchObject({ name, address: shownAs });
});

it.each([
  ['!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)', '', { problem: 'remote_ahead', detail: null }],
  ['!\tabc:refs/heads/main\t[remote rejected] (protected branch hook declined)', 'remote: error: GH006: Protected branch update failed.\u001b[K\nremote: Review needed\n', { problem: 'refused', detail: 'error: GH006: Protected branch update failed.\nReview needed' }],
  ['', "remote: Permission to me/shop.git denied to you.\nfatal: unable to access 'https://a:b@github.com/': The requested URL returned error: 403", { problem: 'refused', detail: 'Permission to me/shop.git denied to you.' }],
  ['', 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', { problem: 'sign_in', detail: null }],
  ['', "fatal: unable to access 'https://a:b@host/': Could not resolve host: host", { problem: 'unreachable', detail: "unable to access 'https://host/': Could not resolve host: host" }],
])('tells what went wrong (%#)', (stdout, stderr, expected) => {
  expect(pushProblemIn(stdout, stderr)).toEqual(expected);
});
