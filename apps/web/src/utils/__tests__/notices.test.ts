import type { QuotaReading } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { account, approval, hold, note, overview, project, question, task } from '../../testing/fixtures';
import { noticesOf, wordNotices, type Notice } from '../notices';

const HOUR = 3_600_000;
const t = ((key: string, values?: { count?: number }) => (values ? `${key}:${values.count}` : key)) as unknown as TFunction;
const keys = (notices: readonly Notice[]) => notices.map(({ key }) => key);
const reading = (resetsAt: number | null): QuotaReading => ({ label: '5h', minutes: 300, usedPct: 100, resetsAt, model: null, observedAt: 0, source: 'limit' });

const dangerous = approval({ id: 'bad', detail: { kind: 'command', command: 'rm -rf /', cwd: null, danger: { isCertain: true, why: 'system', target: '/' } } });

describe('noticesOf', () => {
  it('should tell of what needs the owner, with the address that shows it', () => {
    const notices = noticesOf(
      overview({
        questions: [question()],
        approvals: [approval()],
        tasks: [task({ state: 'needs_owner' })],
        projects: [project({ leadPausedReason: 'It failed' })],
      }),
      [note({ projectId: null, approved: false })],
      0,
    );

    expect(notices.map(({ key, to }) => [key, to])).toEqual([
      ['question:q1', '/projects/p1?needs=1'],
      ['approval:ap1', '/projects/p1?needs=1'],
      ['task:t1', '/projects/p1/board?task=t1'],
      ['lead:p1', '/projects/p1/roles/lead'],
      ['note:n1', '/settings/notes'],
    ]);
  });

  it('should leave out what the owner did themselves', () => {
    const declined = task({ state: 'review', headSha: 'a'.repeat(40), lastError: 'Declined', reportsToOwner: true });

    expect(noticesOf(overview({ holds: [hold()], tasks: [declined] }), [], 0)).toEqual([]);
  });

  it('should tell of accounts that need the owner, and of work that waits for a limit or for space', () => {
    const quota = { code: 'quota' as const, text: 'At 97%', until: 10 * HOUR, accountId: 'a1' };
    const full = { code: 'resources' as const, text: 'No space', until: null };
    const notices = noticesOf(
      overview({
        accounts: [account({ status: 'expired', readings: [reading(10 * HOUR)] }), account({ id: 'a2', blocked: [{ model: null, reason: 'It does not start' }] }), account({ id: 'a3', status: 'expired', enabled: false })],
        tasks: [task({ wait: [quota] }), task({ id: 't2', wait: [quota, full] })],
        projects: [project({ leadWait: [full] })],
      }),
      [],
      0,
    );

    expect(keys(notices)).toEqual(['account:a1', 'blocked:a2', 'quota:a1:20', 'resources:0']);
  });

  it('should tell of a refused turn and of a used-up budget as of a limit', () => {
    const waitFor = (code: 'limit' | 'budget', until: number, readings: QuotaReading[] = []) =>
      keys(noticesOf(overview({ accounts: [account({ readings })], tasks: [task({ wait: [{ code, text: 'Full', until, accountId: 'a1' }] })] }), [], 0));

    expect(waitFor('limit', 10 * HOUR, [reading(10 * HOUR + 5000)])).toEqual(['quota:a1:20']);
    expect(waitFor('budget', 700 * HOUR)).toEqual(['quota:a1:1400']);
  });

  it('should tell once a day of a limit whose end nobody named, however often it is tried again', () => {
    const waitFor = (code: 'limit' | 'quota', until: number, now: number) =>
      keys(noticesOf(overview({ accounts: [account({ readings: [reading(null)] })], tasks: [task({ wait: [{ code, text: 'Full', until, accountId: 'a1' }] })] }), [], now));

    expect([waitFor('limit', HOUR, 0), waitFor('limit', 2 * HOUR, HOUR), waitFor('quota', 3 * HOUR, 2 * HOUR)]).toEqual([['quota:a1:day-0'], ['quota:a1:day-0'], ['quota:a1:day-0']]);
    expect(waitFor('quota', 30 * HOUR, 25 * HOUR)).toEqual(['quota:a1:day-1']);
  });

  it('should tell of the last goal that is done in each project', () => {
    const notices = noticesOf(overview({ projects: [project({ doneGoalId: 'm7' }), project({ id: 'p2' })] }), [], 0);

    expect(notices).toEqual([{ key: 'goal:m7', kind: 'goal', projectId: 'p1', to: '/projects/p1', recurs: false }]);
  });
});

describe('wordNotices', () => {
  const data = overview({
    questions: [question({ body: 'Where is the password?' })],
    tasks: [task({ state: 'needs_owner', title: 'Secret title', lastError: 'C:/secret' })],
    projects: [project({ name: 'shop', doneGoalId: 'm7' })],
  });
  const [asked, stopped, done] = noticesOf(data, [], 0) as [Notice, Notice, Notice];

  it('should name the kind of thing and the project, and nothing an agent wrote', () => {
    expect(wordNotices([asked], data, t)).toEqual({ title: 'notices.title.question', body: 'shop', tag: 'question:q1', to: '/projects/p1?needs=1' });
    expect(JSON.stringify(wordNotices([stopped], data, t))).not.toMatch(/secret/i);
  });

  it('should say that a command was dangerous, alone and among others, but not which', () => {
    const list = overview({ approvals: [dangerous], questions: [question()], projects: [project({ name: 'Shop' })] });
    const [first, ...rest] = noticesOf(list, [], 0);

    expect(wordNotices([first!], list, t)).toEqual({ title: 'notices.title.danger', body: 'Shop', tag: 'approval:bad', to: '/projects/p1?needs=1' });
    expect(wordNotices([rest[0]!, first!], list, t)).toEqual({ title: 'notices.title.danger', body: 'Shop. notices.also_needs:1', tag: 'approval:bad', to: '/projects/p1?needs=1' });
  });

  it('should put several into one, which opens the list', () => {
    expect(wordNotices([asked, stopped, done], data, t)).toEqual({
      title: 'notices.needs:2',
      body: 'shop. notices.also_goals:1',
      tag: 'several:question:q1',
      to: '/projects/p1?needs=1',
    });
    const proposed = noticesOf(overview(), [note({ projectId: null, approved: false }), note({ id: 'n2', projectId: null, approved: false })], 0) as [Notice, Notice];
    expect(wordNotices(proposed, data, t).to).toBe('/settings/notes');
    expect(wordNotices([done, { ...done, key: 'goal:m9', projectId: 'p2' }], data, t)).toMatchObject({ title: 'notices.goals:2', body: '', to: '/projects/p1' });
  });
});
