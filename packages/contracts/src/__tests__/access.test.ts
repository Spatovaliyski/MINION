import { describe, expect, it } from 'vitest';
import { allowedHostSchema, classifyHost, expectedOrigin, LOCAL_HOST_NAME, mayUse, type DeviceView } from '../index.ts';

const phoneHost = 'pc.example.ts.net';
const pc: Pick<DeviceView, 'kind' | 'revokedAt'> = { kind: 'local', revokedAt: null };
const phone: Pick<DeviceView, 'kind' | 'revokedAt'> = { kind: 'remote', revokedAt: null };

describe('classifyHost', () => {
  it('recognises the local name on any port', () => {
    expect(classifyHost(`${LOCAL_HOST_NAME}:4317`, [])).toBe('local');
    expect(classifyHost('Minion.Localhost', [])).toBe('local');
  });

  it('accepts only the exact hosts from the settings as remote', () => {
    expect(classifyHost(phoneHost, [phoneHost])).toBe('remote');
    expect(classifyHost(`${phoneHost}:8443`, [phoneHost])).toBeNull();
    expect(classifyHost(`evil.${phoneHost}`, [phoneHost])).toBeNull();
  });

  it.each([undefined, '', 'localhost:4317', '127.0.0.1:4317', '[::1]:4317', `${LOCAL_HOST_NAME}.evil.com`, `x@${LOCAL_HOST_NAME}`])(
    'refuses %s',
    host => expect(classifyHost(host, [phoneHost])).toBeNull(),
  );
});

describe('mayUse', () => {
  it('lets anyone use public routes and only paired devices the rest', () => {
    expect(mayUse('public', null, 'remote')).toBe(true);
    expect(mayUse('device', null, 'local')).toBe(false);
    expect(mayUse('device', phone, 'remote')).toBe(true);
  });

  it('needs both the local device and the local name for local routes', () => {
    expect(mayUse('local', pc, 'local')).toBe(true);
    expect(mayUse('local', pc, 'remote')).toBe(false);
    expect(mayUse('local', phone, 'local')).toBe(false);
  });

  it('refuses a revoked device', () => {
    expect(mayUse('device', { ...phone, revokedAt: 1 }, 'remote')).toBe(false);
    expect(mayUse('local', { ...pc, revokedAt: 1 }, 'local')).toBe(false);
  });
});

describe('expectedOrigin', () => {
  it('uses HTTPS everywhere but on the PC itself', () => {
    expect(expectedOrigin(`${LOCAL_HOST_NAME}:4317`, 'local')).toBe(`http://${LOCAL_HOST_NAME}:4317`);
    expect(expectedOrigin(phoneHost, 'remote')).toBe(`https://${phoneHost}`);
  });
});

describe('allowedHostSchema', () => {
  it('stores hosts the way browsers send them', () => {
    expect(allowedHostSchema.parse('PC.Example.ts.net')).toBe(phoneHost);
    expect(allowedHostSchema.parse(`${phoneHost}:8443`)).toBe(`${phoneHost}:8443`);
  });

  it.each(['localhost', LOCAL_HOST_NAME, '127.0.0.1', '192.168.1.20', '*.ts.net', 'https://pc.ts.net', 'pc.ts.net/x', ''])('refuses %s', host =>
    expect(allowedHostSchema.safeParse(host).success).toBe(false),
  );
});
