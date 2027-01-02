import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { previewAddresses } from './previewAddresses.ts';
import { isMinionAddress, mayLook, mayNavigate, mayRequest, parsePreviewAddress, shownAddress } from './previewRules.ts';

const folder = mkdtempSync(path.join(os.tmpdir(), 'preview-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const MINION = 'http://orchestrator.localhost:4317';

describe('mayLook', () => {
  it.each(['http://localhost:5173/', 'https://127.0.0.1/', 'ws://app.localhost:5173/hmr', 'http://[::1]:3000/', 'data:image/png;base64,AA', 'blob:http://localhost:1/x'])('lets %s through', address => {
    expect(mayLook(address, [4317])).toBe(true);
  });

  it.each([
    'https://example.com/?secret=1',
    'http://localhost.example.com/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://[fe80::1]/',
    'wss://example.com/',
    'ftp://localhost/',
    'file:///C:/secret.txt',
    'chrome://settings',
    'http://localhost:4317/',
    'http://127.0.0.1:4317/api',
    'http://[::ffff:7f00:1]:4317/',
    'ws://minion.localhost:4317/',
    'http://0.0.0.0:4317/',
  ])('stops %s', address => {
    expect(mayLook(address, [4317])).toBe(false);
  });

  it('knows the port that an address leaves out', () => {
    expect(mayLook('https://localhost/', [443])).toBe(false);
    expect(mayLook('http://localhost/', [80])).toBe(false);
  });
});

describe('parsePreviewAddress', () => {
  it.each([
    ['localhost:5173', 'http://localhost:5173/'],
    ['  http://127.0.0.1:3000/settings?tab=1 ', 'http://127.0.0.1:3000/settings?tab=1'],
    ['https://staging.example.com', 'https://staging.example.com/'],
    ['192.168.1.20:8080/a', 'http://192.168.1.20:8080/a'],
  ])('reads %s', (text, address) => {
    expect(parsePreviewAddress(text)).toBe(address);
  });

  it.each(['', 'my app', 'file:///C:/secret', 'ftp://host', 'javascript:alert(1)', 'data:text/html,hi', 'mailto:a@b.c', 'chrome://settings', 'http://user:pass@localhost:3000'])(
    'refuses %j',
    text => {
      expect(parsePreviewAddress(text)).toBeNull();
    },
  );
});

describe('what the previewed page may reach', () => {
  it.each([
    'http://orchestrator.localhost:4317/api/snapshot',
    'http://127.0.0.1:4317/',
    'ws://localhost:4317/api/stream',
    'http://[::1]:4317/',
    'http://0.0.0.0:4317/',
    'http://127.1:4317/',
    'http://LOCALHOST.:4317/',
  ])('never reaches MINION by %s', address => {
    expect(isMinionAddress(address, MINION)).toBe(true);
    expect(mayRequest(address, MINION)).toBe(false);
    expect(mayNavigate(address, false, MINION)).toBe(false);
  });

  it.each(['http://localhost:5173/', 'https://example.com/', 'ws://localhost:5173/hmr', 'data:image/png;base64,AA==', 'blob:http://localhost:5173/x'])('loads %s', address => {
    expect(mayRequest(address, MINION)).toBe(true);
  });

  it('keeps off another computer’s MINION, and only off that', () => {
    expect(mayRequest('https://pc.local:4337/api/x', 'https://pc.local:4337')).toBe(false);
    expect(mayRequest('http://pc.local:5173/', 'https://pc.local:4337')).toBe(true);
    expect(mayRequest('http://localhost:4337/', 'https://pc.local:4337')).toBe(true);
  });

  it.each(['file:///C:/x', 'ftp://host/x', 'chrome://gpu'])('asks for nothing under %s', address => {
    expect(mayRequest(address, MINION)).toBe(false);
  });

  it('lets the page itself go only to web pages', () => {
    expect(mayNavigate('http://localhost:5173/next', true, MINION)).toBe(true);
    for (const address of ['file:///C:/x', 'data:text/html,hi', 'about:blank', 'mailto:a@b.c', 'ms-settings:', 'not an address']) {
      expect(mayNavigate(address, true, MINION), address).toBe(false);
    }
    for (const address of ['about:blank', 'about:srcdoc', 'data:text/html,hi']) expect(mayNavigate(address, false, MINION), address).toBe(true);
    expect(mayNavigate('mailto:a@b.c', false, MINION)).toBe(false);
  });

  it('puts the address into a message without what can hold a token, and cut short', () => {
    expect(shownAddress('http://localhost:5173/a/b?token=secret#more')).toBe('http://localhost:5173/a/b');
    expect(shownAddress(`http://localhost/${'x'.repeat(500)}`)).toHaveLength(201);
    expect(shownAddress('')).toBe('');
  });
});

describe('previewAddresses', () => {
  it('keeps one address for each project, and forgets a broken file', () => {
    const file = path.join(folder, 'previews.json');
    const addresses = previewAddresses(file);
    expect(addresses.get('a/p1')).toBeNull();
    addresses.set('a/p1', 'http://localhost:5173/');
    addresses.set('a/p2', 'http://localhost:3000/');
    expect(previewAddresses(file).get('a/p1')).toBe('http://localhost:5173/');
    expect(addresses.get('a/p2')).toBe('http://localhost:3000/');

    writeFileSync(file, '{"a/p1":"file:///C:/x"}');
    expect(addresses.get('a/p1')).toBeNull();
    writeFileSync(file, 'null');
    expect(addresses.get('a/p1')).toBeNull();
    previewAddresses(path.join(folder, 'no', 'such', 'folder.json')).set('a/p1', 'http://localhost:1/');
  });
});
