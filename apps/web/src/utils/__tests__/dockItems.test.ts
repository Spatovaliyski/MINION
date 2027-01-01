import type { ApprovalView } from '@orc/contracts';
import { approval, handover, push, question, T0, task } from '../../testing/fixtures';
import { dockItems, type AgentChat } from '../dockItems';
import { mainNeeds } from '../mainNeed';

const SHA = 'a'.repeat(40);
const merge = (o: Partial<ApprovalView> = {}) => approval({ id: 'merge', turnId: null, taskId: 't2', detail: { kind: 'merge', headSha: SHA, recommendation: null }, ...o });
const pushing = (o: Partial<ApprovalView> = {}) => {
  const { list, headSha, remote } = push();
  return approval({ id: 'push', turnId: null, detail: { kind: 'push', headSha: headSha!, remote: remote!, why: 'manager', reason: null, ...list }, ...o });
};
const views = (o: Partial<Parameters<typeof dockItems>[0]> = {}) => ({ approvals: [], questions: [], tasks: [], holds: [], ...o });
const keys = (o: Parameters<typeof views>[0], chat: AgentChat | null = null) => dockItems(views(o), chat).map(({ key }) => key);

describe('dockItems', () => {
  it('should put what stops an agent first, then questions, merges and pushes, and tasks that stand still, the oldest first', () => {
    expect(
      keys({
        tasks: [task({ id: 't8', state: 'needs_owner', updatedAt: 1 }), task({ id: 't9', state: 'review', kind: 'report', reportsToOwner: true, updatedAt: 0 })],
        approvals: [merge({ createdAt: 3 }), pushing({ createdAt: 2 }), approval({ id: 'late', createdAt: T0 + 9 }), approval({ id: 'early', createdAt: T0 + 8 })],
        questions: [question({ id: 'q2', createdAt: 7, taskIds: [] }), question({ createdAt: 6, taskIds: [] })],
      }),
    ).toEqual(['approval:early', 'approval:late', 'question:q1', 'question:q2', 'approval:push', 'approval:merge', 'task:t9', 'task:t8']);
  });

  it('should have a task only once, and none that goes on without the owner', () => {
    const merging = task({ id: 't2', state: 'merging', headSha: SHA });
    expect(keys({ tasks: [merging, task({ state: 'running' }), task({ id: 't3', state: 'review' })], approvals: [merge()] })).toEqual(['approval:merge']);
  });

  it('should leave out a question that the Manager answers', () => {
    expect(keys({ questions: [question({ audience: 'lead' })] })).toEqual([]);
  });

  it('should leave out a command that the Manager decides about, also in the chat of its worker', () => {
    const approvals = [approval({ taskId: 't1', lead: { did: 'asked', reason: null } })];
    expect(keys({ approvals })).toEqual([]);
    expect(keys({ approvals }, { address: 'task:t1', taskId: 't1', turnId: 'turn1' })).toEqual([]);
    expect(keys({ approvals: [approval({ lead: { did: 'passed_on', reason: 'x' } })] })).toEqual(['approval:ap1']);
  });

  it('should put a dangerous command before older requests', () => {
    const dangerous = approval({ id: 'bad', createdAt: T0 + 9, detail: { kind: 'command', command: 'rm -rf /', cwd: null, danger: { isCertain: true, why: 'system', target: '/' } } });

    expect(keys({ approvals: [approval(), dangerous], questions: [question()] })).toEqual(['approval:bad', 'approval:ap1', 'question:q1']);
  });

  it("should have only a worker's own approvals and questions in its chat", () => {
    const chat: AgentChat = { address: 'task:t1', taskId: 't1', turnId: 'turn1' };
    expect(
      keys(
        {
          approvals: [approval({ taskId: 't1' }), approval({ id: 'other', taskId: 't2' }), approval({ id: 'managers' }), merge({ taskId: 't1' }), pushing()],
          questions: [question({ askedBy: 'task:t1' }), question({ id: 'q2', askedBy: 'task:t2' }), question({ id: 'q3' })],
          tasks: [task({ state: 'needs_owner' })],
        },
        chat,
      ),
    ).toEqual(['approval:ap1', 'question:q1']);
  });

  it('should have only what its own turn asks for in the chat of a role', () => {
    const approvals = [approval({ turnId: 'theirs' }), approval({ id: 'ap2', turnId: 'other' }), approval({ id: 'ap3', turnId: 'theirs', taskId: 't1' })];
    expect(keys({ approvals }, { address: 'role:designer', taskId: null, turnId: 'theirs' })).toEqual(['approval:ap1']);
  });

  it("should have a decision about the main computer only in the Manager's chat, and after what stops an agent", () => {
    const project9 = handover({ direction: 'in', projectId: 'p9' });
    const mains = mainNeeds([], [project9]);
    expect(dockItems(views({ questions: [question()], tasks: [task({ state: 'needs_owner' })] }), null, mains).map(({ key }) => key)).toEqual(['question:q1', 'proposal:h1', 'task:t1']);
    expect(dockItems(views(), { address: 'task:t1', taskId: 't1', turnId: null }, mains)).toEqual([]);
  });
});
