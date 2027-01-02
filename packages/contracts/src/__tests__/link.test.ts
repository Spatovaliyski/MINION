import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  accountKeyText,
  agentEventSchema,
  canCancelHandover,
  DEFAULT_LENDING,
  eventSchemas,
  findAnswerSchema,
  HANDOVER_NEXT,
  handoverRowSchema,
  handoverStateSchema,
  LINK_FIND_BYTES,
  LINK_MAX_ASK_BYTES,
  LINK_MAX_FRAME_BYTES,
  LINK_MAX_GREETING_BYTES,
  LINK_PROTOCOL,
  linkAddressSchema,
  linkCodeSchema,
  linkFilePathSchema,
  linkMessage,
  linkMessageNames,
  linkSideSchema,
  linkStateSchema,
  machineNameOf,
  machineNameSchema,
  machineViewSchema,
  MAX_SHARED_NAME,
  MAX_SHARED_TASK_TITLE,
  maySend,
  mayCall,
  plainNameOf,
  readLinkMessage,
  routes,
  toolNames,
  type AgentEvent,
  type LinkAgentEvent,
  type LinkSide,
  type MachineLoad,
  type MachineView,
} from '../index.ts';

const sha = 'a'.repeat(40);
const hex = 'b'.repeat(64);
const job = { jobId: 'j1', epoch: 1, seq: 1 };
const bytesOf = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const read = (value: unknown, side: LinkSide, isSameVersion = true) => readLinkMessage(bytesOf(value), { sides: [side], isSameVersion });
const codeOf = (value: unknown, side: LinkSide, isSameVersion = true) => {
  const result = read(value, side, isSameVersion);
  return result.ok ? 'ok' : result.code;
};
const sentBy = (side: LinkSide): string[] => linkMessageNames.filter(name => maySend(side, name)).sort();
const LINKED = ['error', 'hello', 'load', 'mains', 'ping', 'pong', 'unlink'];

describe('who may send what', () => {
  it.each<[LinkSide, string[]]>([
    [
      'main',
      [
        ...LINKED, 'ack', 'check.run', 'check.stop', 'commit', 'job.cancel', 'job.go', 'job.gone', 'job.offer', 'pack.begin', 'pack.chunk', 'pack.end', 'prepare', 'prepare.file',
        'project.forget', 'projects', 'sync.want', 'task.forget', 'turn.answer', 'turn.image', 'turn.start', 'turn.stop', 'turn.toolResult',
      ],
    ],
    [
      'helper',
      [
        ...LINKED, 'ack', 'check.done', 'check.gate', 'check.log', 'commit.done', 'commit.failed', 'job.accepted', 'job.gone', 'job.refused', 'job.released', 'offer', 'pack.begin',
        'pack.chunk', 'pack.end', 'prepare.done', 'prepare.failed', 'project.forgotten', 'resume', 'sync.failed', 'sync.have', 'sync.ready', 'task.forgotten', 'turn.ask',
        'turn.askGone', 'turn.event', 'turn.picture', 'turn.tool',
      ],
    ],
    ['old_main', [...LINKED, 'handover.begin', 'handover.cancel', 'handover.chunk', 'handover.end', 'handover.propose', 'handover.release', 'project.forget']],
    ['new_main', [...LINKED, 'handover.accept', 'handover.cancel', 'handover.done', 'handover.prepared']],
    ['pair_shows', ['error', 'pair.cancel', 'pair.confirm', 'pair.nonce', 'pair.proof']],
    ['pair_types', ['error', 'pair.cancel', 'pair.commit', 'pair.confirm', 'pair.proof', 'pair.reveal']],
  ])('lists all that %s may send', (side, names) => expect(sentBy(side)).toEqual([...names].sort()));

  it.each(linkMessageNames)('refuses %s from every side it is not listed for', name => {
    for (const side of linkSideSchema.options) {
      // An empty body, so from the right side it gets as far as its schema.
      const code = codeOf({ t: name, v: LINK_PROTOCOL }, side);
      if (maySend(side, name)) expect(['ok', 'invalid']).toContain(code);
      else expect(code, side).toBe('forbidden');
    }
  });

  it('has no message that decides, merges, pushes or changes settings', () => {
    expect(linkMessageNames.filter(name => /approve|merge|push|setting|device|review|accounts?$|rekey/i.test(name))).toEqual([]);
  });

  it('carries only the tools of a worker', () => {
    const call = (name: string) => codeOf({ ...job, t: 'turn.tool', v: 1, turnId: 't', requestId: '1', name, args: {} }, 'helper');
    for (const name of toolNames) expect(call(name), name).toBe(mayCall('worker', name) ? 'ok' : 'invalid');
  });
});

describe('reading a message', () => {
  const done = linkMessage('commit.done', { ...job, head: sha });
  const hello = linkMessage('hello', { version: '1.0.0', name: 'Mac', system: 'macos', addresses: ['mac.local:4347'], instance: 'd'.repeat(32) });

  it('gives back what was sent', () => expect(read(done, 'helper')).toEqual({ ok: true, message: done }));

  it('refuses another version but for what it takes to say so', () => {
    expect(codeOf({ ...done, v: LINK_PROTOCOL + 1 }, 'helper')).toBe('version');
    expect(codeOf(done, 'helper', false)).toBe('version');
    expect(codeOf({ ...hello, v: 9, t: 'something.new' }, 'helper')).toBe('version');
    expect(codeOf({ ...hello, v: 9, news: true }, 'helper', false)).toBe('ok');
    expect(codeOf(linkMessage('unlink', {}), 'main', false)).toBe('ok');
  });

  it('refuses unknown kinds, also names that every object has', () => {
    expect(codeOf({ t: 'merge', v: 1 }, 'helper')).toBe('unknown');
    expect(codeOf({ t: 'constructor', v: 1 }, 'helper')).toBe('unknown');
    expect(codeOf({ t: 'rekey', v: 1 }, 'helper')).toBe('unknown');
  });

  it('refuses what is no message, and fields it does not know', () => {
    for (const value of ['', '{', 'null', '[]', '{"t":"ping"}']) expect(codeOf(value, 'main'), value).toBe('invalid');
    expect(readLinkMessage(new Uint8Array([0x22, 0xff, 0x22]), { sides: ['main'], isSameVersion: true })).toEqual({ ok: false, code: 'invalid' });
    expect(codeOf({ ...done, ref: 'refs/heads/main' }, 'helper')).toBe('invalid');
  });

  it('refuses what is too large, and much sooner before the version is known', () => {
    const event = (length: number) => linkMessage('turn.event', { ...job, turnId: 't', event: { type: 'text', block: 'b', text: 'x'.repeat(length) } });
    expect(codeOf(event(LINK_MAX_FRAME_BYTES - 1000), 'helper')).toBe('ok');
    expect(codeOf(event(LINK_MAX_FRAME_BYTES), 'helper')).toBe('too_large');
    const ask = linkMessage('turn.tool', { ...job, turnId: 't', requestId: '1', name: 'save_note', args: { text: 'x'.repeat(LINK_MAX_ASK_BYTES) } });
    expect(codeOf(ask, 'helper')).toBe('too_large');
    expect(codeOf({ ...hello, more: 'x'.repeat(LINK_MAX_GREETING_BYTES) }, 'helper', false)).toBe('too_large');
  });

  it('takes the title of a task as plain text that fits, and also none', () => {
    const offer = (title?: unknown) =>
      codeOf({ ...linkMessage('job.offer', { ...job, projectId: 'p', mainEpoch: 1, work: { kind: 'change', taskId: 't', role: 'developer', accountKey: hex }, foreign: false, full: false }), work: { kind: 'change', taskId: 't', role: 'developer', accountKey: hex, ...(title !== undefined && { title }) } }, 'main');
    expect([offer(), offer('<b>Build</b> it'), offer('x'.repeat(MAX_SHARED_TASK_TITLE))]).toEqual(['ok', 'ok', 'ok']);
    for (const title of ['a\nb', 'a\u202eb', 'a\u0000b', ' ', '', 7, 'x'.repeat(MAX_SHARED_TASK_TITLE + 1)]) {
      expect(offer(title), JSON.stringify(title)).toBe('invalid');
      expect(offer(plainNameOf(String(title), MAX_SHARED_TASK_TITLE, 'Task'))).toBe('ok');
    }
  });

  it('takes only plain text for a version, a project and a role, and the sender can make each name fit', () => {
    const projects = (name: string, title = 'Developer') => codeOf(linkMessage('projects', { projects: [{ projectId: 'p', name, mainEpoch: 1, roles: [{ name: 'developer', title }] }] }), 'main');
    expect(projects('Мой проект \u{1f600}')).toBe('ok');
    for (const name of ['a\nb', 'a\rb', 'a\u2028b', 'a\u202eb', 'a\u2066b', 'a\u0000b', 'a\u001b[31mb', ' ', 'x'.repeat(MAX_SHARED_NAME + 1)]) {
      expect([projects(name), projects('ok', name)], JSON.stringify(name)).toEqual(['invalid', 'invalid']);
      expect(projects(plainNameOf(name, MAX_SHARED_NAME, 'Project')), JSON.stringify(name)).toBe('ok');
    }
    for (const version of ['1.0.0\nwarn Forged', '1 0', '1\u202e0', '', '1'.repeat(51)]) expect(codeOf({ ...hello, version }, 'helper', false), version).toBe('invalid');
    expect(codeOf({ ...hello, version: '1.0.0-beta.1+build' }, 'helper', false)).toBe('ok');
  });

  it('lets somebody who is not linked only pair', () => {
    const commit = linkMessage('pair.commit', { commitment: hex, codeProof: hex, name: 'Mac', version: '1.0.0', system: 'macos' });
    expect(codeOf(commit, 'pair_types', false)).toBe('ok');
    expect(codeOf(commit, 'pair_shows', false)).toBe('forbidden');
    expect(codeOf(hello, 'pair_types', false)).toBe('forbidden');
  });
});

describe('what a helper says', () => {
  const check = { ...job, t: 'check.gate', v: 1, gate: 'typecheck', status: 'passed', exitCode: 0, tail: '' };

  it('is a pass only with exit code 0, and never names a time', () => {
    expect(codeOf(check, 'helper')).toBe('ok');
    expect(codeOf({ ...check, exitCode: 1 }, 'helper')).toBe('invalid');
    expect(codeOf({ ...check, startedAt: 9 }, 'helper')).toBe('invalid');
  });

  it('asks for no merge and no push', () => {
    const ask = (detail: object) => codeOf({ ...job, t: 'turn.ask', v: 1, turnId: 't', askId: 'a', title: 'x', detail }, 'helper');
    expect(ask({ kind: 'command', command: 'ls', cwd: null })).toBe('ok');
    expect(ask({ kind: 'merge', headSha: sha, recommendation: null })).toBe('invalid');
    expect(ask({ kind: 'push' })).toBe('invalid');
  });

  it('is an event of an agent without a path, a reference or an impossible number', () => {
    const valid = (event: object) => agentEventSchema.safeParse(event).success;
    const tool = { type: 'tool', callId: 'c', name: 'Read', summary: '', phase: 'end', ok: true };
    expect(valid({ ...tool, picture: { bytes: 10 } })).toBe(true);
    expect(valid({ ...tool, picture: { path: 'C:/Users/me/secret.png' } })).toBe(false);
    expect(valid({ type: 'session' })).toBe(true);
    expect(valid({ type: 'session', ref: 'x' })).toBe(false);
    const done = { type: 'done', text: 'Done', outcome: 'ok', sessionCostUsd: 0.1, usage: { inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 2 } };
    expect(valid(done)).toBe(true);
    expect(valid({ ...done, sessionCostUsd: -1 })).toBe(false);
    expect(valid({ ...done, usage: { ...done.usage, inputTokens: 1e300 } })).toBe(false);
    expect(valid({ type: 'done', text: '', outcome: 'limit', resetsAt: null, model: null })).toBe(true);
  });

  it('covers every event of an agent but what stays on its computer', () => {
    expectTypeOf<LinkAgentEvent['type']>().toEqualTypeOf<Exclude<AgentEvent['type'], 'output' | 'activity'>>();
    expectTypeOf<Exclude<LinkAgentEvent, { type: 'session' | 'tool' }>>().toExtend<AgentEvent>();
    expectTypeOf<Exclude<AgentEvent, { type: 'session' | 'tool' | 'output' | 'activity' }>>().toExtend<LinkAgentEvent>();
  });
});

describe('how busy a computer is', () => {
  const load: MachineLoad = { processor: 'Apple M2', cores: 8, cpuPct: 12.5, ramTotal: 16e9, ramFree: 4e9, diskTotal: 500e9, diskFree: 100e9, workers: { inUse: 1, total: 3 } };
  const codeOfLoad = (change: object) => codeOf({ ...load, ...change, t: 'load', v: LINK_PROTOCOL }, 'helper');

  it('comes from either side, also without what its system does not say', () => {
    for (const side of ['main', 'helper'] as const) expect(read(linkMessage('load', load), side)).toEqual({ ok: true, message: linkMessage('load', load) });
    expect(codeOfLoad({ processor: null, cores: null, workers: { inUse: 3, total: 1 } })).toBe('ok');
  });

  it.each([
    ['an impossible share', { cpuPct: 101 }],
    ['a number that is none', { cpuPct: '12' }],
    ['a negative size', { ramFree: -1 }],
    ['more free than there is', { diskFree: 501e9 }],
    ['a size past all counting', { diskTotal: 1e300 }],
    ['no cores', { cores: 0 }],
    ['a very long name', { processor: 'x'.repeat(101) }],
    ['a name with hidden characters', { processor: 'Apple\u202eM2' }],
    ['anything beyond the numbers', { user: 'martin' }],
    ['the same in the workers', { workers: { inUse: 1, total: 3, names: ['x'] } }],
    ['a part that is missing', { ramTotal: undefined }],
  ])('is refused with %s', (_, change) => expect(codeOfLoad(change)).toBe('invalid'));
});

describe('files for a helper', () => {
  it.each(['.env', 'apps/web/.env.local', '.github/x'])('takes %s', path => expect(linkFilePathSchema.safeParse(path).success).toBe(true));
  it.each(['', '/etc/passwd', '../x', 'a/../b', './a', 'a//b', 'C:/x', 'a\\b', '.git/config', 'a/.GIT/hooks/x', 'GIT~1/config', '.git./config', 'a:stream', 'a\nb'])('refuses "%s"', path =>
    expect(linkFilePathSchema.safeParse(path).success).toBe(false),
  );
});

describe('any number of computers', () => {
  const machine = (id: string, name = 'Mac'): MachineView => ({
    id, name, system: 'macos', version: '1.0.0', state: 'connected', pairedAt: 1, lastSeenAt: 2, lending: DEFAULT_LENDING, offer: null, accounts: [], roles: [], running: { there: 0, here: 0 },
  });

  it('can be linked, lend here and lend to this one', () => {
    const lending = { ...DEFAULT_LENDING, mode: 'checks' as const };
    const machines = [machine('a'), machine('b'), { ...machine('c'), lending }, { ...machine('d'), lending }];
    expect(linkStateSchema.parse({ link: { state: 'on', note: null }, machines, local: null }).machines).toHaveLength(4);
  });

  it('can help one project, each with its own choice about ignored files', () => {
    const save = (helpers: object[]) => routes.setProjectMachines.body.safeParse({ helpers, helperGates: null }).success;
    expect(save([{ machineId: 'a', sendIgnoredFiles: true }, { machineId: 'b', sendIgnoredFiles: false }])).toBe(true);
    expect(save([{ machineId: 'a' }])).toBe(false);
    expect(save([{ machineId: 'a', sendIgnoredFiles: true }, { machineId: 'a', sendIgnoredFiles: false }])).toBe(false);
  });

  it('lends nothing before the owner chose it', () => expect(DEFAULT_LENDING).toMatchObject({ mode: 'off', full: false, foreign: false, accounts: [] }));

  it('tells other devices neither where a computer is nor what it is recognised by', () => {
    const shown = { ...machine('a'), addresses: ['192.168.1.20'], fingerprint: hex };
    expect(machineViewSchema.parse(shown)).toEqual(machine('a'));
    expect(eventSchemas['link.pairing'].parse({ code: 'x', number: '123456' })).toEqual({});
  });
});

describe('pairing', () => {
  it('takes a code of 80 bits, not the short one for a device', () => {
    expect(linkCodeSchema.safeParse('ABCD-EFGH-JKLM-NPQR').success).toBe(true);
    expect(linkCodeSchema.safeParse('ABCD-EFGH').success).toBe(false);
  });

  it.each(['mac.local', '192.168.1.20', '192.168.1.20:4347', 'mac.example.ts.net', 'Mac.local'])('takes the address %s', address => expect(linkAddressSchema.safeParse(address).success).toBe(true));
  it.each(['', 'https://mac.local', 'mac.local/x', 'mac.local:80', 'mac.local:99999', 'a b', '-x', 'user@mac.local'])('refuses the address "%s"', address =>
    expect(linkAddressSchema.safeParse(address).success).toBe(false),
  );

  it('finds computers with nothing in the answer but a name and a port, in one small packet', () => {
    const answer = { t: 'minion-here', v: 1, nonce: 'c'.repeat(32), name: '\u5b57'.repeat(64), port: 65_535 };
    expect(findAnswerSchema.safeParse(answer).success).toBe(true);
    expect(bytesOf(answer).length).toBeLessThanOrEqual(LINK_FIND_BYTES);
    expect(findAnswerSchema.safeParse({ ...answer, port: 80 }).success).toBe(false);
    expect(findAnswerSchema.safeParse({ ...answer, version: '1.0.0' }).success).toBe(false);
  });

  it('shows names as plain text and makes the own one fit', () => {
    expect(machineNameSchema.safeParse('Mac\u202egnp').success).toBe(false);
    expect(machineNameSchema.safeParse('Mac\n').success).toBe(true);
    for (const name of ['Mac\u202e\u0000 Pro', ' ', '\u{1f600}'.repeat(40), `${'x'.repeat(63)}\u{1f600}`]) expect(machineNameSchema.safeParse(machineNameOf(name)).success).toBe(true);
  });

  it('recognises an account on both computers, and none without an identity', () => {
    const account = { provider: 'claude', auth: 'subscription', identity: 'Me@example.com' } as const;
    expect(accountKeyText(account)).toBe(accountKeyText({ ...account, identity: 'me@example.com ' }));
    expect(accountKeyText(account)).not.toBe(accountKeyText({ ...account, auth: 'api_key' }));
    expect(accountKeyText({ ...account, identity: null })).toBeNull();
  });
});

describe('handover', () => {
  it('can be cancelled at every step until the old main has given it up', () => {
    expect(handoverStateSchema.options.filter(canCancelHandover)).toEqual(['proposed', 'accepted', 'draining', 'copying', 'prepared']);
    expect(HANDOVER_NEXT.released).toEqual(['done']);
  });

  const run = { row: 'gate_run', id: 'g', taskId: 't', phase: 'merge', gate: 'unit', sha, configHash: 'h', status: 'passed', exitCode: 0, startedAt: 1, endedAt: 2, hasLog: true };
  const task = {
    row: 'task', id: 't', role: 'developer', kind: 'change', title: 'x', brief: 'x', acceptance: 'x', state: 'review', priority: 0, model: null, effort: null, dependsOn: [], planAfter: false,
    leadReviews: null, correctivePasses: 0, errorCount: 0, nudges: 0, interruptions: 0, branch: 'b', baseSha: sha, headSha: sha, flags: [], handoff: null, submission: null,
    progressNote: null, lastError: null, goalId: null, createdAt: 1, updatedAt: 1,
  };
  const picture = { row: 'picture', id: 'p', messageId: 'm', taskId: null, seenIn: null, type: 'image/png', bytes: 1, createdAt: null };
  const valid = (row: object) => handoverRowSchema.safeParse(row).success;

  it('moves tasks, runs and pictures', () => expect([task, run, picture].map(valid)).toEqual([true, true, true]));

  it.each<[string, object]>([
    ['a recorded merge', { ...task, mergeRecorded: true }],
    ['a merge commit', { ...task, mergeSha: sha }],
    ['a permission to push', { ...task, mayPush: true }],
    ['a folder', { ...task, worktree: 'C:/x' }],
    ['a task that is being merged', { ...task, state: 'merging' }],
    ['a path of a log', { ...run, logPath: 'C:/Users/me/.ssh/id' }],
    ['a pass without exit code 0', { ...run, exitCode: 1 }],
    ['a picture with a path as its id', { ...picture, id: '../x' }],
    ['an approval', { row: 'approval', id: 'a', status: 'allowed' }],
  ])('refuses %s', (_, row) => expect(valid(row)).toBe(false));
});
