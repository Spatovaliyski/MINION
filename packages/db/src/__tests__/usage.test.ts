import { join } from 'node:path';
import Database from 'better-sqlite3';
import { answerKey, askedKey, type AgentAddress, type GroupUsage, type NewMessage, type Store, type TokenUse, type Writer } from '@orc/contracts';
import { describe, expect, it } from 'vitest';
import { migrate, migrations } from '../migrations.ts';
import { core, newMessage, newSession, newTask, NOW, open, seeded, startTurn, tempDir } from './fixture.ts';

const tokens = (count: number): TokenUse => ({ inputTokens: count, cachedTokens: count * 10, cacheWriteTokens: 1, outputTokens: 2 });

/** A turn that reads these messages and ends, reporting `count` tokens or nothing. */
const turn = (w: Writer, sessionId: string, count: number | null, messageIds: string[] = []): string => {
  const id = `turn-${w.events(0, 1000).length}-${sessionId}-${messageIds.join()}-${count}`;
  startTurn(w, id, sessionId, messageIds);
  w.endTurn(id, { outcome: 'ok', at: NOW, ...(count !== null && { usage: tokens(count) }) });
  return id;
};
const message = (w: Writer, id: string, more: Partial<NewMessage> = {}): string => w.createMessage(newMessage(id, more)).message.id;
const review = (w: Writer, id: string, taskId: string): string => message(w, id, { idempotencyKey: `review:${id}`, sender: 'system', taskId });

/** The Manager's session `lead`, `asked` with the role `design` and `arch` with the role of that name. */
const team = (): Store => {
  const store = seeded();
  store.tx(w => {
    for (const role of ['design', 'arch']) w.saveRole('p1', role, { title: role, access: 'read', instructions: '', bindings: [{ accountId: 'a1', rank: 0, model: null }] });
    w.createSession(newSession('lead', null));
    w.createSession(newSession('asked', null, { role: 'design' }));
    w.createSession(newSession('arch', null, { role: 'arch' }));
  });
  return store;
};
type Asker = { turnId: string; sessionId: string; by: AgentAddress };
/** A question of that turn. Returns its id and the message that takes it to `to`. */
const ask = (w: Writer, { turnId, sessionId, by }: Asker, to: AgentAddress | 'owner'): { id: string; message: string } => {
  const id = `q-${turnId}`;
  w.createQuestion({ id, projectId: 'p1', sessionId, turnId, audience: to === 'owner' ? 'owner' : 'lead', askedBy: by, body: 'Which?', options: [], createdAt: NOW });
  return { id, message: to === 'owner' ? '' : message(w, `asked-${id}`, { idempotencyKey: askedKey(id), sender: by, recipient: to }) };
};
const answer = (w: Writer, questionId: string, from: AgentAddress | 'owner', to: AgentAddress): string =>
  message(w, `answer-${questionId}`, { idempotencyKey: answerKey(questionId), sender: from, recipient: to });
/** A task with its worker's session of the same name. `by` the Manager inside its running turn, unless it is the owner's. */
const task = (w: Writer, id: string, createdBy: 'lead' | 'owner' = 'lead'): void => {
  w.createTask(newTask(id, { createdBy }));
  w.createSession(newSession(`s-${id}`, id));
};
/** The owner writes, the Manager plans these tasks in the turn that reads it. */
const plan = (w: Writer, messageId: string, count: number, ids: string[]): void => {
  message(w, messageId);
  startTurn(w, `plan-${messageId}`, 'lead', [messageId]);
  for (const id of ids) task(w, id);
  w.endTurn(`plan-${messageId}`, { outcome: 'ok', at: NOW, usage: tokens(count) });
};
const finish = (w: Writer, id: string): void => w.applyTransition(id, 'ready', core('cancelled'), NOW);

const brief = (groups: readonly GroupUsage[]) => Object.fromEntries(groups.map(({ group, turns, unreported, usage }) => [group, [usage.inputTokens, turns, unreported]]));
const goals = (store: Store) => Object.fromEntries(store.read.projectUsage('p1').goals.map(({ messageId, groups }) => [messageId, brief(groups)]));

describe('the tokens of a project', () => {
  it('adds each number by itself, and counts a turn without numbers as such', () => {
    const store = team();
    store.tx(w => {
      message(w, 'm1');
      turn(w, 'lead', 100, ['m1']);
      turn(w, 'lead', 5);
      turn(w, 'lead', null);
      startTurn(w, 'running', 'lead');
    });
    expect(store.read.projectUsage('p1').groups).toEqual([
      { group: 'lead', turns: 3, unreported: 1, usage: { inputTokens: 105, cachedTokens: 1050, cacheWriteTokens: 2, outputTokens: 4 } },
    ]);
  });

  it('is empty before the first turn has ended, and for another project', () => {
    const store = team();
    store.tx(w => startTurn(w, 'running', 'lead'));
    expect(store.read.projectUsage('p1')).toEqual({ groups: [], goals: [] });
    expect(store.read.projectUsage('p2')).toEqual({ groups: [], goals: [] });
  });

  it('splits a goal into the Manager, its reviews and the workers', () => {
    const store = team();
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      turn(w, 's-t1', 10);
      turn(w, 'lead', 100, [review(w, 'r1', 't1')]);
      // A review together with something else is not one the Manager was woken for alone.
      turn(w, 'lead', 1000, [review(w, 'r2', 't1'), message(w, 'm2')]);
    });
    expect(brief(store.read.projectUsage('p1').groups)).toEqual({ lead: [1001, 2, 0], review: [100, 1, 0], worker: [10, 1, 0] });
    expect(goals(store)).toEqual({ m1: { lead: [1001, 2, 0], review: [100, 1, 0], worker: [10, 1, 0] } });
  });

  it('begins the next goal with a message once the tasks of the one before are done', () => {
    const store = team();
    store.tx(w => {
      // The Manager asks back first: the answer is part of the same goal.
      message(w, 'm1');
      const asking = turn(w, 'lead', 1, ['m1']);
      turn(w, 'lead', 2, [answer(w, ask(w, { turnId: asking, sessionId: 'lead', by: 'lead' }, 'owner').id, 'owner', 'lead')]);
      task(w, 't1');
      turn(w, 'lead', 4, [message(w, 'm3')]);
      finish(w, 't1');
      plan(w, 'm4', 8, ['t2']);
      turn(w, 's-t1', 16);
      turn(w, 's-t2', 32);
    });
    expect(goals(store)).toEqual({ m1: { lead: [7, 3, 0], worker: [16, 1, 0] }, m4: { lead: [8, 1, 0], worker: [32, 1, 0] } });
  });

  it('gives a task the goal of the turn that creates it', () => {
    const store = team();
    store.tx(w => {
      message(w, 'm1');
      startTurn(w, 'planning', 'lead', ['m1']);
      task(w, 't1');
      w.endTurn('planning', { outcome: 'ok', at: NOW, usage: tokens(1) });
      // The owner's own task is none of the Manager's goal, and neither is its review.
      task(w, 'own', 'owner');
      turn(w, 's-own', 10);
      turn(w, 'lead', 100, [review(w, 'r1', 'own')]);
      // What the Manager creates while it looks at that one stays outside as well.
      startTurn(w, 'looking', 'lead', [review(w, 'r2', 'own')]);
      task(w, 'follow');
      w.endTurn('looking', { outcome: 'ok', at: NOW, usage: tokens(1000) });
      turn(w, 's-follow', 10000);
    });
    expect(goals(store)).toEqual({ m1: { lead: [1, 1, 0] } });
    expect(brief(store.read.projectUsage('p1').groups)).toEqual({ lead: [1, 1, 0], review: [1100, 2, 0], worker: [10010, 2, 0] });
  });

  it('counts what a question sets off to the goal of the turn that asked', () => {
    const store = team();
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      const managing = turn(w, 'lead', 2, [message(w, 'm2')]);
      const toDesign = ask(w, { turnId: managing, sessionId: 'lead', by: 'lead' }, 'role:design');
      const designing = turn(w, 'asked', 10, [toDesign.message]);
      const onward = ask(w, { turnId: designing, sessionId: 'asked', by: 'role:design' }, 'role:arch');
      turn(w, 'arch', 100, [onward.message]);
      const working = turn(w, 's-t1', 4);
      turn(w, 'arch', 200, [ask(w, { turnId: working, sessionId: 's-t1', by: 'task:t1' }, 'role:arch').message]);
      // The answers are late: the owner has begun the next goal by then.
      finish(w, 't1');
      message(w, 'm3');
      turn(w, 'asked', 1000, [answer(w, onward.id, 'role:arch', 'role:design')]);
      turn(w, 'lead', 8, [answer(w, toDesign.id, 'role:design', 'lead')]);
    });
    expect(goals(store)).toEqual({ m1: { lead: [11, 3, 0], worker: [4, 1, 0], adviser: [1310, 4, 0] } });
  });

  it('keeps a chat with another role outside, also what that role asks', () => {
    const store = team();
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      const chatting = turn(w, 'asked', 10, [message(w, 'c1', { recipient: 'role:design' })]);
      const onward = ask(w, { turnId: chatting, sessionId: 'asked', by: 'role:design' }, 'role:arch');
      turn(w, 'arch', 100, [onward.message]);
      turn(w, 'asked', 1000, [answer(w, onward.id, 'role:arch', 'role:design')]);
      // Nor does the Manager count its answer to it.
      const again = turn(w, 'asked', 10000, [message(w, 'c2', { recipient: 'role:design' })]);
      turn(w, 'lead', 2, [ask(w, { turnId: again, sessionId: 'asked', by: 'role:design' }, 'lead').message]);
      // What the Manager asks while it looks at a task of the owner is part of no goal either.
      task(w, 'own', 'owner');
      const reviewing = turn(w, 'lead', 4, [review(w, 'r1', 'own')]);
      turn(w, 'arch', 200, [ask(w, { turnId: reviewing, sessionId: 'lead', by: 'lead' }, 'role:arch').message]);
    });
    expect(goals(store)).toEqual({ m1: { lead: [1, 1, 0] } });
  });

  it('keeps to the goal when news of a task of the owner comes along with news of its own', () => {
    const store = team();
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      task(w, 'own', 'owner');
      turn(w, 'lead', 100, [review(w, 'r1', 't1'), review(w, 'r2', 'own')]);
    });
    expect(goals(store)).toEqual({ m1: { lead: [1, 1, 0], review: [100, 1, 0] } });
  });

  it('begins the next goal although a task of the owner is open', () => {
    const store = team();
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      finish(w, 't1');
      task(w, 'own', 'owner');
      plan(w, 'm2', 2, ['t2']);
    });
    expect(goals(store)).toEqual({ m1: { lead: [1, 1, 0] }, m2: { lead: [2, 1, 0] } });
  });

  it('names a goal by the last message before the first task, so that a question before it does not', () => {
    const store = team();
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      finish(w, 't1');
      turn(w, 'lead', 2, [message(w, 'what')]);
      // The task is planned in the turn that the answer of another role starts.
      const planning = turn(w, 'lead', 4, [message(w, 'm2')]);
      const question = ask(w, { turnId: planning, sessionId: 'lead', by: 'lead' }, 'role:design');
      turn(w, 'asked', 10, [question.message]);
      startTurn(w, 'creating', 'lead', [answer(w, question.id, 'role:design', 'lead')]);
      task(w, 't2');
      w.endTurn('creating', { outcome: 'ok', at: NOW, usage: tokens(8) });
      turn(w, 's-t2', 32);
      // Once there is a task, a later message changes no name.
      turn(w, 'lead', 16, [message(w, 'm3')]);
      task(w, 't3');
    });
    expect(store.read.projectUsage('p1').goals.map(({ messageId, title, groups }) => [messageId, title, brief(groups)])).toEqual([
      ['m2', 'Body of m2', { lead: [30, 4, 0], worker: [32, 1, 0], adviser: [10, 1, 0] }],
      ['m1', 'Body of m1', { lead: [1, 1, 0] }],
    ]);
  });
});

describe('the update to token goals', () => {
  it('tells the old reviews apart, where the turn still has its message, and knows no goal', () => {
    const path = join(tempDir(), 'old.db');
    const db = new Database(path);
    try {
      migrate(db, migrations.slice(0, migrations.findIndex(({ name }) => name === 'token goals')));
      db.exec(`
        INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{}', 1);
        INSERT INTO accounts (id, alias, provider, auth, home_dir, sandbox, max_parallel, created_at) VALUES ('a1', 'a1', 'claude', 'subscription', 'C:/homes/a1', 'not_applicable', 1, 1);
        INSERT INTO sessions (id, project_id, role, account_id, title, created_at) VALUES ('s1', 'p1', 'lead', 'a1', 'Chat', 1);
      `);
      for (const [id, keys] of [['reviewed', ['review:1']], ['both', ['review:2', 'm']], ['asked', ['n']], ['returned', []]] as const) {
        db.prepare("INSERT INTO turns (id, session_id, prompt, state, input_tokens, cached_tokens, cache_write_tokens, output_tokens, started_at, ended_at) VALUES (?, 's1', 'Go', 'ok', 1, 0, 0, 0, 1, 2)").run(id);
        for (const key of keys) {
          db.prepare("INSERT INTO messages (id, idempotency_key, project_id, sender, recipient, body, wakes, delivered_turn, created_at) VALUES (@key, @key, 'p1', 'system', 'lead', 'B', 1, @id, 1)").run({ key, id });
        }
      }
    } finally {
      db.close();
    }
    const usage = open(path).read.projectUsage('p1');
    expect(brief(usage.groups)).toEqual({ lead: [3, 3, 0], review: [1, 1, 0] });
    expect(usage.goals).toEqual([]);
  });
});

describe('a goal that is done', () => {
  const end = (w: Writer, id: string, state: 'merged' | 'cancelled' = 'merged'): void => w.applyTransition(id, 'ready', core(state), NOW);
  const found = (store: Store) => store.tx(w => w.finishGoals());

  it('is noted once, when its last task is over and the Manager has nothing left to do', () => {
    const store = team();
    store.tx(w => plan(w, 'm1', 1, ['t1', 't2']));
    store.tx(w => end(w, 't1'));
    expect(found(store)).toEqual([]);

    // What the Manager still has to read can lead to more work.
    store.tx(w => {
      end(w, 't2');
      message(w, 'news', { idempotencyKey: 'merged:t2', sender: 'system', taskId: 't2' });
    });
    expect(found(store)).toEqual([]);
    store.tx(w => startTurn(w, 'summing', 'lead', ['news']));
    expect(found(store)).toEqual([]);
    store.tx(w => w.endTurn('summing', { outcome: 'ok', at: NOW }));

    expect(found(store)).toEqual(['p1']);
    expect(store.read.projectView('p1')!.doneGoalId).toBe('m1');
    expect(found(store)).toEqual([]);
  });

  it('waits for the answer to a question of one of its turns', () => {
    const store = team();
    const question = store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      const asking = turn(w, 'lead', 1);
      end(w, 't1');
      return ask(w, { turnId: asking, sessionId: 'lead', by: 'lead' }, 'owner');
    });
    expect(found(store)).toEqual([]);

    store.tx(w => turn(w, 'lead', 1, [answer(w, question.id, 'owner', 'lead')]));
    store.tx(w => w.answerQuestion(question.id, 'This one', NOW));

    expect(found(store)).toEqual(['p1']);
  });

  it('brought a result: not one whose tasks were all cancelled, and none without a task', () => {
    const store = team();
    store.tx(w => turn(w, 'lead', 1, [message(w, 'm0')]));
    expect(found(store)).toEqual([]);
    store.tx(w => {
      plan(w, 'm1', 1, ['t1']);
      end(w, 't1', 'cancelled');
    });
    expect(found(store)).toEqual([]);
    expect(store.read.projectView('p1')!.doneGoalId).toBeNull();
  });

  it('is not news when it was over before the app was updated', () => {
    const path = join(tempDir(), 'old.db');
    const db = new Database(path);
    try {
      migrate(db, migrations.slice(0, migrations.findIndex(({ name }) => name === 'done goals')));
      db.exec(`
        INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at, goal_id) VALUES ('p1', 'Shop', 'C:/code/shop', 30, '{}', 1, 'm1');
        INSERT INTO projects (id, name, root_path, max_turns_per_hour, config, created_at, goal_id) VALUES ('p2', 'Blog', 'C:/code/blog', 30, '{}', 1, 'm2');
        INSERT INTO tasks (id, project_id, role, title, brief, acceptance, state, goal_id, created_at, updated_at) VALUES ('t1', 'p1', 'coder', 'T', 'B', 'A', 'merged', 'm1', 1, 1);
        INSERT INTO tasks (id, project_id, role, title, brief, acceptance, state, goal_id, created_at, updated_at) VALUES ('t2', 'p2', 'coder', 'T', 'B', 'A', 'ready', 'm2', 1, 1);
      `);
    } finally {
      db.close();
    }
    const store = open(path);

    expect(store.read.projectView('p1')!.doneGoalId).toBe('m1');
    expect(store.read.projectView('p2')!.doneGoalId).toBeNull();
    expect(found(store)).toEqual([]);
  });
});
