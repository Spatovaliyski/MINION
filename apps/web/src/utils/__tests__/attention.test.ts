import { approval, handover, hold, note, overview, project, question, T0, task } from '../../testing/fixtures';
import { attentionList } from '../attention';

const keys = (o: Parameters<typeof overview>[0], block: Parameters<typeof attentionList>[1] = null) => attentionList(overview(o), block).map(item => item.key);

const dangerous = approval({ id: 'bad', detail: { kind: 'command', command: 'rm -rf /', cwd: null, danger: { isCertain: true, why: 'system', target: '/' } } });

describe('attentionList', () => {
  it('should put a dangerous command before all else, and one that nobody can judge with the approvals', () => {
    const unclear = approval({ detail: { kind: 'command', command: 'rm -rf $X', cwd: null, danger: { isCertain: false, why: 'unknown_target', target: '$X' } } });

    expect(keys({ approvals: [unclear, dangerous], questions: [question()] }, { code: 'resources', text: 'Disk below 10 GB', until: null })).toEqual(['approval:bad', 'machine', 'question:q1', 'approval:ap1']);
    expect(attentionList(overview({ approvals: [unclear, dangerous] }), null).map(({ kind }) => kind)).toEqual(['danger', 'approval']);
  });

  it('should leave out a command while the Manager decides about it, and have it once that is over', () => {
    const asked = (did: 'asked' | 'passed_on' | 'no_answer') => approval({ lead: { did, reason: null } });

    expect(keys({ approvals: [asked('asked')] })).toEqual([]);
    for (const did of ['passed_on', 'no_answer'] as const) expect(keys({ approvals: [asked(did)] })).toEqual(['approval:ap1']);
  });

  it('should be empty when nothing waits for the owner', () => {
    expect(keys({ tasks: [task(), task({ id: 't2', state: 'running' })] })).toEqual([]);
  });

  it('should put what stops the most work first', () => {
    expect(
      keys(
        {
          projects: [project({ leadPausedReason: 'Three turns in a row' })],
          holds: [hold()],
          approvals: [approval()],
          tasks: [task({ state: 'needs_owner' })],
          questions: [question()],
        },
        { code: 'resources', text: 'Disk below 10 GB', until: null },
      ),
    ).toEqual(['machine', 'question:q1', 'approval:ap1', 'task:t1', 'lead:p1', 'hold:h1']);
  });

  it('should say when a conversation with a role stopped', () => {
    const roleChats = [
      { role: 'tests', title: 'Test Lead', pausedReason: 'Failed 2 times', wait: [] },
      { role: 'docs', title: 'Docs', pausedReason: null, wait: [{ code: 'slots' as const, text: 'Waits', until: null }] },
    ];
    expect(attentionList(overview({ projects: [project({ roleChats })] }), null)).toMatchObject([{ key: 'role:p1/tests', kind: 'role', role: 'tests', title: 'Test Lead', reason: 'Failed 2 times' }]);
  });

  it('should add the notes that agents propose, with the project they come from', () => {
    const author = { by: 'agent' as const, role: 'tester', projectId: 'p1', taskId: 't1' };
    const notes = [note({ projectId: null, approved: false, author }), note({ id: 'n2', projectId: null })];
    expect(attentionList(overview(), null, notes)).toEqual([{ key: 'note:n1', projectId: 'p1', kind: 'note', note: notes[0] }]);
  });

  it('should keep only the merges that wait for the owner, not those the app tries again', () => {
    const blocked = hold({ kind: 'base_blocked', taskId: 't1' });
    expect(attentionList(overview({ holds: [blocked, { ...blocked, id: 'h2', expiresAt: T0 }] }), null).map(item => item.kind)).toEqual(['merge']);
  });

  it('should ask to read what a role that reports to the owner finished without a change', () => {
    const tasks = [task({ state: 'review', reportsToOwner: true }), task({ id: 't2', state: 'review' })];
    expect(keys({ tasks })).toEqual(['close:t1']);
  });

  it('should keep a merge of such a role after it was declined, until something is done about it', () => {
    const declined = task({ state: 'review', headSha: 'abc1234', lastError: 'The merge was declined', reportsToOwner: true });
    expect(keys({ tasks: [declined, { ...declined, id: 't2', reportsToOwner: false }] })).toEqual(['declined:t1']);
    expect(keys({ tasks: [declined], approvals: [approval({ taskId: 't1' })] })).toEqual(['approval:ap1']);
  });

  it('should say when such a role waits for a task that was cancelled', () => {
    const wait = [{ code: 'dependency_cancelled' as const, text: 'Depends on "Login", which was cancelled', until: null }];
    expect(keys({ tasks: [task({ wait, reportsToOwner: true }), task({ id: 't2', wait })] })).toEqual(['stuck:t1']);
  });

  it('should leave out holds that end with an answer', () => {
    expect(keys({ holds: [hold({ kind: 'owner_question', questionId: 'q1' }), hold({ id: 'h2', kind: 'owner_testing', expiresAt: T0 })] })).toEqual(['hold:h2']);
  });

  it('should have work that a helper left behind, and what is to decide about the main computer, also of a project that is not here yet', () => {
    const left = task({ wait: [{ code: 'machine_lost', text: 'Gone', until: null, machineId: 'm1' }], makers: ['m1'], headSha: 'abc1234' });
    const list = attentionList(overview({ tasks: [left] }), null, [], [handover({ direction: 'in', projectId: 'p9' }), handover({ id: 'h2' })]);
    expect(list.map(({ key, projectId }) => [key, projectId])).toEqual(expect.arrayContaining([['left:t1', 'p1'], ['proposal:h1', null]]));
    expect(list).toHaveLength(2);
  });

  it('should ask for nothing in a project that another computer decides about', () => {
    const projects = [project({ main: { state: 'elsewhere', machineId: 'm1', epoch: 2 } })];
    expect(keys({ projects, approvals: [approval({ taskId: 't1' })], questions: [question()], tasks: [task({ state: 'needs_owner' })] })).toEqual([]);
  });
});
