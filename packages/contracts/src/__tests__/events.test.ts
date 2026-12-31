import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  agentAddressSchema,
  applyTurnText,
  approvalViewSchema,
  eventSchemas,
  gateRunViewSchema,
  holdViewSchema,
  idSchema,
  senderSchema,
  serverFrameSchema,
  storedEventSchema,
  taskAddress,
  taskIdOf,
  addressOf,
  agentRoleOf,
  roleAddress,
  roleOf,
  type Effect,
  type EventMap,
  type TaskEventType,
} from '../index.ts';

const sha = 'a'.repeat(40);

describe('ids and addresses', () => {
  it.each(['../x', 'a:b', 'a/b', '', 'a b', 'x'.repeat(65)])('refuses the id "%s"', id => expect(idSchema.safeParse(id).success).toBe(false));

  it('reads back the task from an address', () => {
    expect(agentAddressSchema.parse(taskAddress('t1'))).toBe('task:t1');
    expect(taskIdOf('task:t1')).toBe('t1');
    expect(taskIdOf('lead')).toBeNull();
  });

  it('has an address for the conversation with a role, and one only for the Manager', () => {
    expect(agentAddressSchema.parse(roleAddress('front-end'))).toBe('role:front-end');
    expect(roleOf('role:front-end')).toBe('front-end');
    expect([roleOf('lead'), roleOf('task:t1'), taskIdOf('role:t1')]).toEqual([null, null, null]);
    expect(roleAddress('lead')).toBe('lead');
  });

  it('tells a session without a task from the one of the Manager', () => {
    const kinds = [{ taskId: null, role: 'lead' }, { taskId: null, role: 'tester' }, { taskId: 't1', role: 'tester' }];
    expect(kinds.map(agentRoleOf)).toEqual(['lead', 'adviser', 'worker']);
    expect(kinds.map(addressOf)).toEqual(['lead', 'role:tester', 'task:t1']);
  });

  it.each(['task:', 'task:../x', 'someone', 'xtask:t1', 'role:', 'role:Tester', 'role:a b', 'role:lead'])('refuses the address "%s"', address =>
    expect(senderSchema.safeParse(address).success).toBe(false),
  );

  it('does not let a message for an agent go to the owner', () => {
    expect(agentAddressSchema.safeParse('owner').success).toBe(false);
  });
});

describe('applyTurnText', () => {
  const pieces = [
    { text: 'Hel', final: false },
    { text: 'lo', final: false },
    { text: 'Hello!', final: true },
  ];
  const replay = (list: typeof pieces) => list.reduce<{ text: string; final: boolean } | undefined>(applyTurnText, undefined);

  it('appends pieces and lets the final text replace them', () => {
    expect(replay(pieces.slice(0, 2))).toEqual({ text: 'Hello', final: false });
    expect(replay(pieces)).toEqual({ text: 'Hello!', final: true });
  });

  it('gives the same text when a block is replayed or its pieces were pruned', () => {
    expect(replay([...pieces, ...pieces])).toEqual(replay(pieces));
    expect(replay(pieces.slice(2))).toEqual(replay(pieces));
  });
});

describe('stored events', () => {
  const envelope = { seq: 1, projectId: 'p1', sessionId: 's1', at: 5 };

  it('checks the payload that belongs to the type', () => {
    const event = { ...envelope, type: 'turn.text', payload: { turnId: 't', block: 'b', text: 'x', final: false } };
    expect(storedEventSchema.parse(event)).toEqual(event);
    expect(storedEventSchema.safeParse({ ...event, type: 'turn.tool' }).success).toBe(false);
    expect(storedEventSchema.safeParse({ ...event, type: 'turn.unknown' }).success).toBe(false);
  });

  it('drops a sign-in link that ends up in an event', () => {
    const payload = { accountId: 'a', phase: 'started', url: 'https://example.com/secret' };
    expect(eventSchemas['account.sign_in'].parse(payload)).toEqual({ accountId: 'a', phase: 'started' });
  });

  it('knows every cause a task can change state for', () => {
    // Fails to compile when a TaskEvent is added without adding it to the schema.
    const cause = (type: TaskEventType): EventMap['task.state']['cause'] => type;
    expect(cause('merge_recorded')).toBe('merge_recorded');
  });

  it('leaves holds for questions and pauses to the moment they happen, not to the end of the turn', () => {
    expectTypeOf<Extract<Effect, { e: 'hold' }>['kind']>().toEqualTypeOf<'base_blocked'>();
  });

  it('says why a turn did not end ok', () => {
    const payload = { turnId: 't', sessionId: 's', outcome: 'error', errorKind: 'process', reason: 'Claude Code ended without a result' };
    expect(eventSchemas['turn.ended'].parse(payload)).toEqual(payload);
  });

  it('reads the frames of the socket', () => {
    const frame = { t: 'event', event: { ...envelope, type: 'lead.resumed', payload: { projectId: 'p1' } } };
    expect(serverFrameSchema.parse(frame)).toEqual(frame);
    expect(serverFrameSchema.safeParse({ t: 'resync', why: 'because' }).success).toBe(false);
  });
});

describe('rules on stored rows', () => {
  const hold = { id: 'h', projectId: 'p', taskId: null, questionId: null, kind: 'owner_testing', createdBy: 'owner', reason: '', expiresAt: 9, createdAt: 1 };

  it('lets only the owner say that the owner is testing, and always for a limited time', () => {
    expect(holdViewSchema.safeParse(hold).success).toBe(true);
    expect(holdViewSchema.safeParse({ ...hold, createdBy: 'lead' }).success).toBe(false);
    expect(holdViewSchema.safeParse({ ...hold, expiresAt: null }).success).toBe(false);
  });

  it('ties a question hold to its question', () => {
    const question = { ...hold, kind: 'lead_question', createdBy: 'task:t1', expiresAt: null };
    expect(holdViewSchema.safeParse(question).success).toBe(false);
    expect(holdViewSchema.safeParse({ ...question, questionId: 'q' }).success).toBe(true);
  });

  it('calls a gate passed only with exit code 0', () => {
    const run = { id: 'g', taskId: 't', phase: 'verify', gate: 'unit', sha, configHash: 'h', status: 'passed', exitCode: 0, startedAt: 1, endedAt: 2 };
    expect(gateRunViewSchema.safeParse(run).success).toBe(true);
    expect(gateRunViewSchema.safeParse({ ...run, exitCode: null }).success).toBe(false);
    expect(gateRunViewSchema.safeParse({ ...run, exitCode: 1, status: 'failed' }).success).toBe(true);
  });

  it('binds a merge approval to a task and a commit', () => {
    const base = { id: 'a', projectId: 'p', title: 'Merge', status: 'pending', createdAt: 1, decidedAt: null };
    const merge = { ...base, turnId: null, taskId: 't', detail: { kind: 'merge', headSha: sha, recommendation: null } };
    expect(approvalViewSchema.safeParse(merge).success).toBe(true);
    expect(approvalViewSchema.safeParse({ ...merge, taskId: null }).success).toBe(false);
    expect(approvalViewSchema.safeParse({ ...merge, detail: { kind: 'merge', headSha: 'abc123', recommendation: null } }).success).toBe(false);
    const command = { ...base, turnId: 'u', taskId: 't', detail: { kind: 'command', command: 'ls', cwd: null } };
    expect(approvalViewSchema.safeParse(command).success).toBe(true);
    expect(approvalViewSchema.safeParse({ ...command, turnId: null }).success).toBe(false);
  });
});
