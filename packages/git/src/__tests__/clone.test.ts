import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFixture, type Fixture } from './fixture.ts';

let f: Fixture;
let server: http.Server;
let url: string;
let asked: () => void;

/** A bare copy of the fixture's repository, served as plain files, which is Git's oldest protocol. */
const serve = async () => {
  const bare = path.join(f.top, 'served', 'project.git');
  f.raw(f.top, 'clone', '-q', '--bare', f.repo, bare);
  f.raw(bare, 'update-server-info');
  server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '', 'http://served');
    // Never answered, as by a server that hangs.
    if (pathname.startsWith('/slow')) return void asked();
    if (pathname.startsWith('/private')) return void response.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end();
    try {
      response.end(readFileSync(path.join(f.top, 'served', pathname)));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const setUp = async (globalConfig?: string) => {
  f = createFixture(globalConfig);
  await serve();
};
beforeEach(() => void (asked = () => {}));
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  f.clean();
});

const into = (name: string) => {
  const folder = path.join(f.top, name);
  mkdirSync(folder);
  return folder;
};
const clone = (address: string, folder: string, signal = new AbortController().signal) => f.git().clone(address, folder, { signal, onProgress: () => {} });

it('clones from a server, and keeps the address as it was given', async () => {
  await setUp();
  const folder = into('new');
  expect(await clone(`${url}/project.git`, folder)).toEqual({ ok: true });
  expect(f.read(folder, 'a.txt')).toBe('one\ntwo\nthree\n');
  expect(f.raw(folder, 'remote', 'get-url', 'origin')).toBe(`${url}/project.git`);
});

it('asks nobody for a password, in no window either', async () => {
  await setUp();
  const askpass = f.trap('askpass');
  writeFileSync(path.join(f.top, 'global.gitconfig'), `[core]\n\taskPass = ${askpass}\n`);
  expect(await clone(`${url}/private.git`, into('new'))).toEqual({ ok: false, reason: 'sign_in', detail: null });
  expect(f.ran()).toEqual([]);
  expect(await clone(`${url}/nothing.git`, into('other'))).toEqual({ ok: false, reason: 'not_found', detail: null });
});

it("starts no helper program, also when the owner's settings rewrite the address into one", async () => {
  await setUp();
  const trap = f.trap('ext').replaceAll('"', '');
  writeFileSync(path.join(f.top, 'global.gitconfig'), `[url "ext::sh ${trap.replaceAll(' ', '% ')}"]\n\tinsteadOf = https://rewritten.invalid/\n`);
  const folder = into('new');
  expect(await clone('https://rewritten.invalid/a.git', folder)).toMatchObject({ ok: false, detail: expect.stringContaining("transport 'ext' not allowed") });
  expect(await clone(f.repo, folder)).toMatchObject({ ok: false, detail: expect.stringContaining("transport 'file' not allowed") });
  expect(f.ran()).toEqual([]);
  expect(readdirSync(folder)).toEqual([]);
});

it("uses the owner's SSH, which must not ask either", async () => {
  await setUp();
  const tools = into('tools');
  const seen = path.join(tools, 'seen').replaceAll('\\', '/');
  const ssh = path.join(tools, 'ssh').replaceAll('\\', '/');
  writeFileSync(ssh, `#!/bin/sh\necho "$@" >> "${seen}"\necho "Permission denied (publickey)." >&2\nexit 255\n`);
  chmodSync(ssh, 0o755);
  writeFileSync(path.join(f.top, 'global.gitconfig'), `[core]\n\tsshCommand = "'${ssh}'"\n`);
  expect(await clone('git@ssh.invalid:owner/a.git', into('new'))).toEqual({ ok: false, reason: 'sign_in', detail: null });
  expect(readFileSync(seen, 'utf8')).toContain('-o BatchMode=yes');
});

it('ends Git when the owner gives up', async () => {
  await setUp();
  const folder = into('new');
  const stopping = new AbortController();
  asked = () => stopping.abort();
  expect(await clone(`${url}/slow.git`, folder, stopping.signal)).toMatchObject({ ok: false });
  await f.platform.removeDir(folder, f.top);
});
