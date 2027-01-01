import { expect, it } from 'vitest';
import { createRowCheck } from '../index.ts';

const id = (number: number): string => `${String(number).padStart(8, '0')}-0000-4000-8000-000000000000`;
const SHA = 'a'.repeat(40);
const project = {
  row: 'project', id: id(1), name: 'P', baseBranch: 'main', mode: 'team', mergePolicy: 'manual', pushPolicy: 'ask', approvalMode: 'ask', copyFiles: [], leadReviews: true, agentTodos: true, maxTurnsPerHour: 60, rules: '',
  helperGates: null, doneGoalId: null, createdAt: 1,
};
const lead = { row: 'role', name: 'lead', title: 'Manager', access: 'read', instructions: '', bindings: [], reportsTo: 'lead', contacts: [], active: true };
const task = (number: number, more: object = {}) => ({
  row: 'task', id: id(number), role: 'developer', kind: 'change', title: 'x', brief: 'x', acceptance: 'x', state: 'ready', priority: 0, model: null, effort: null, dependsOn: [], planAfter: false,
  leadReviews: null, correctivePasses: 0, errorCount: 0, nudges: 0, interruptions: 0, branch: null, baseSha: null, headSha: null, flags: [], handoff: null, submission: null, progressNote: null,
  lastError: null, goalId: null, createdAt: 1, updatedAt: 1, ...more,
});
const session = (turnId: string) => ({
  row: 'session', id: id(5), taskId: null, role: 'lead', accountKey: null, title: 'x', handoff: null, costTotalUsd: 0, context: null, skills: [], todo: { turnId, steps: [{ text: 'x', state: 'open' }] },
  createdAt: 1, endedAt: 1, archivedAt: null,
});
const message = { row: 'message', id: id(8), idempotencyKey: 'k', taskId: null, sessionId: null, sender: 'owner', recipient: 'lead', body: 'x', badge: null, source: null, wakes: false, attempts: 0, deliveredTurn: null, createdAt: 1 };
const question = {
  row: 'question', id: id(7), sessionId: id(5), turnId: id(6), audience: 'owner', askedRole: null, askedBy: 'owner', context: null, body: 'x', options: [], multiple: false, answer: null, createdAt: 1, answeredAt: null,
};

const check = (...rows: object[]) => {
  const rowCheck = createRowCheck({ projectId: id(1), baseBranch: 'main', isBranchOf: (taskId, branch) => branch.toLowerCase().startsWith(`minion/${taskId.slice(0, 8)}`), isTaken: taken => taken === id(99) });
  for (const row of rows) rowCheck.take(JSON.stringify(row));
  return rowCheck.end();
};

it('takes rows that belong together, and says what has to come with them', () => {
  const branch = 'minion/00000002-x';
  expect(check(project, lead, task(2, { branch, baseSha: SHA, headSha: SHA }), task(3, { state: 'merged', dependsOn: [id(2)] })).tasks).toEqual([
    { id: id(2), title: 'x', branch, baseSha: SHA, headSha: SHA, isOpen: true },
    { id: id(3), title: 'x', branch: null, baseSha: null, headSha: null, isOpen: false },
  ]);
});

it.each<[string, object[], string]>([
  ['nothing', [], 'there is no'],
  ['something before the project', [lead], 'out of order'],
  ['two projects', [project, project], 'out of order'],
  ['a role after the tasks', [project, lead, task(2), { ...lead, name: 'other' }], 'out of order'],
  ['an id twice', [project, lead, task(2), task(2)], 'came twice'],
  ['an id of something else here', [project, lead, task(99)], 'something else here has its id'],
  ['an id of its own kind', [project, lead, { ...task(2), id: 'nul' }], 'none of this app'],
  ['a task that waits for itself', [project, lead, task(2, { dependsOn: [id(2)] })], 'waits for itself'],
  ['a task that waits for one that did not come', [project, lead, task(2, { dependsOn: [id(3)] })], 'task that did not come'],
  ['one branch in two spellings', [project, lead, task(2, { branch: 'minion/00000002-a' }), task(3, { branch: 'minion/00000002-A' })], 'not its own'],
  ['commits without a branch', [project, lead, task(2, { baseSha: SHA, headSha: SHA })], 'without a branch'],
  ['commits without a base', [project, lead, task(2, { branch: 'minion/00000002-a', headSha: SHA })], 'build on nothing'],
  ['a message from a task that did not come', [project, lead, { ...message, sender: `task:${id(3)}` }], 'task that did not come'],
  ['a message whose key belongs to something here', [project, lead, { ...message, idempotencyKey: `wait:${id(99)}` }], 'key belongs to something else'],
  ['a list of a turn that did not come', [project, lead, session(id(6))], 'turn that did not come'],
  ['a question of no conversation', [project, lead, question], 'session that did not come'],
])('refuses %s', (_, rows, why) => expect(() => check(...rows)).toThrow(why));
