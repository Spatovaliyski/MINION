import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { makeCertificate, readCertificate } from './certificate.ts';

const NOW = Date.UTC(2026, 11, 30, 12);
const DAY_MS = 24 * 3600 * 1000;

describe('the certificate for the home network', () => {
  const made = makeCertificate(['my-pc.local', '192.168.1.20'], NOW);
  const whole = new X509Certificate(made.cert);

  it('vouches for its names only, and for nothing else as an authority', () => {
    expect(readCertificate(made.cert).names).toEqual(['my-pc.local', '192.168.1.20']);
    expect(whole.checkHost('my-pc.local')).toBe('my-pc.local');
    expect(whole.checkHost('bank.example')).toBeUndefined();
    expect(whole.checkIP('192.168.1.21')).toBeUndefined();
    expect(whole.ca).toBe(false);
    expect(whole.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
    expect(whole.verify(whole.publicKey)).toBe(true);
  });

  it('is valid now, but no longer than Apple allows', () => {
    const from = Date.parse(whole.validFrom);
    const { expiresAt } = readCertificate(made.cert);
    expect(from).toBeLessThan(NOW);
    expect((expiresAt - from) / DAY_MS).toBe(820);
  });

  it('is different every time', () => {
    const again = makeCertificate(['my-pc.local'], NOW);
    expect(again.key).not.toBe(made.key);
    expect(new X509Certificate(again.cert).serialNumber).not.toBe(whole.serialNumber);
  });

  it('is accepted by a client that trusts it, under its own names only', async () => {
    const { key, cert } = makeCertificate(['my-pc.local', '127.0.0.1'], Date.now());
    const server = https.createServer({ key, cert }, (_, response) => response.end('ok'));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const ask = (servername: string, ca?: string) =>
      new Promise<string>(resolve => {
        const request = https.get({ host: '127.0.0.1', port, servername, agent: false, ...(ca && { ca }) }, response => {
          response.resume();
          resolve('ok');
        });
        request.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
      });
    try {
      expect(await ask('my-pc.local', cert)).toBe('ok');
      expect(await ask('other.local', cert)).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
      expect(await ask('my-pc.local')).toBe('DEPTH_ZERO_SELF_SIGNED_CERT');
    } finally {
      server.close();
    }
  });
});
