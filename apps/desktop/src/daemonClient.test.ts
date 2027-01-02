import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { startDaemon } from './daemonClient.ts';

const folder = mkdtempSync(path.join(os.tmpdir(), 'daemon-client-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A stand-in for the daemon that speaks the same messages. */
const standIn = (name: string, code: string) => {
  const file = path.join(folder, `${name}.mjs`);
  writeFileSync(file, code);
  return file;
};

const good = standIn(
  'good',
  `process.on('message', message => {
     if (message.type === 'link') process.send({ type: 'link', url: 'http://minion.localhost:1/pair#code=x' });
     if (message.type === 'working') process.send({ type: 'working', now: { own: 3, others: ['PC'] } });
     if (message.type === 'stop') process.exit(0);
     if (message.type !== 'link') return;
   });
   process.send({ type: 'ready', port: 4400 });`,
);

const page = { address: 'http://localhost:1/', title: 'Shop', text: '', errors: [], picture: 'AAAA' };
const onLook = vi.fn(async () => page);
const seen = { sheets: [], isLabelled: true, everyMs: 33, untilMs: 5 };
const onWatch = vi.fn(async () => seen);
const onNewer = vi.fn();
const start = (entry: string, onCrash = vi.fn()) => startDaemon({ node: process.execPath, entry, env: process.env, onCrash, onLook, onWatch, onNewer, stopTimeoutMs: 2_000 });

describe('startDaemon', () => {
  it('asks for links and working agents, and stops it without calling that a crash', async () => {
    const onCrash = vi.fn();
    const daemon = await start(good, onCrash);

    expect(daemon.port).toBe(4400);
    expect(await daemon.newLink()).toBe('http://minion.localhost:1/pair#code=x');
    expect(await daemon.working()).toEqual({ own: 3, others: ['PC'] });
    await daemon.stop();
    await expect(daemon.working()).rejects.toThrow('not running');
    expect(onCrash).not.toHaveBeenCalled();
  });

  it('passes on that a linked computer has a newer version', async () => {
    const entry = standIn('newer', `process.on('message', () => process.exit(0)); process.send({ type: 'newer', version: '9.9.9' }); process.send({ type: 'ready', port: 4400 });`);
    const daemon = await start(entry);
    expect(onNewer).toHaveBeenCalledExactlyOnceWith('9.9.9');
    await daemon.stop();
  });

  it('looks at a page for an agent, and takes that for no sign that it is ready', async () => {
    const entry = standIn(
      'looks',
      `process.send({ type: 'look', id: 7, address: 'http://localhost:1/', isNarrow: true, ownPorts: [4317] });
       process.on('message', message => {
         if (message.type === 'looked') process.send({ type: 'ready', port: message.id === 7 && message.page.title === 'Shop' ? 4401 : 1 });
         if (message.type === 'stop') process.exit(0);
       });`,
    );
    const daemon = await start(entry);
    expect(daemon.port).toBe(4401);
    expect(onLook).toHaveBeenCalledWith({ type: 'look', address: 'http://localhost:1/', isNarrow: true, ownPorts: [4317] });
    await daemon.stop();
  });

  it('looks into a video for an agent', async () => {
    const wanted = { file: 'a', type: 'video/mp4', fromMs: 0, toMs: 5, moments: 9 };
    const entry = standIn(
      'watches',
      `process.send({ type: 'watch', id: 8, wanted: ${JSON.stringify(wanted)} });
       process.on('message', message => {
         if (message.type === 'watched') process.send({ type: 'ready', port: message.id === 8 && message.seen.everyMs === 33 ? 4402 : 1 });
         if (message.type === 'stop') process.exit(0);
       });`,
    );
    const daemon = await start(entry);
    expect(daemon.port).toBe(4402);
    expect(onWatch).toHaveBeenCalledWith(wanted);
    await daemon.stop();
  });

  it('passes on why it could not start', async () => {
    const entry = standIn('running', `process.send({ type: 'failed', reason: 'already_running', message: 'twice' });`);

    await expect(start(entry)).rejects.toMatchObject({ reason: 'already_running', message: 'twice' });
  });

  it('shows what it printed when it ends before it is ready', async () => {
    const entry = standIn('broken', `console.error('no such module'); process.exit(1);`);

    await expect(start(entry)).rejects.toMatchObject({ reason: 'other', message: expect.stringContaining('no such module') });
  });

  it('reports one that ends by itself', async () => {
    const entry = standIn('crash', `process.send({ type: 'ready', port: 1 }); setTimeout(() => process.exit(3), 50);`);
    const onCrash = vi.fn();
    await start(entry, onCrash);

    await vi.waitFor(() => expect(onCrash).toHaveBeenCalledWith(expect.stringContaining('3')), 5_000);
  });

  it('ends one that ignores the request to stop', async () => {
    const entry = standIn('deaf', `process.send({ type: 'ready', port: 1 }); setInterval(() => {}, 1000); process.on('message', () => {});`);
    const daemon = await startDaemon({ node: process.execPath, entry, env: process.env, onCrash: vi.fn(), onLook, onWatch, onNewer, stopTimeoutMs: 100 });

    await daemon.stop();
  });
});
