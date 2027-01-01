import type { Danger, DiffFile, PushView, SessionView } from '@orc/contracts';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { installDialog } from '../../../testing/dialog';
import { approval, project, push, pushed, role, session, task } from '../../../testing/fixtures';
import { ApprovalCard } from '..';

const decide = vi.fn(async () => true);
const remember = vi.fn(async () => true);
vi.mock('hooks/useDecisions', () => ({ useDecisions: () => ({ busy: false, decide, remember }) }));
let isLocal: boolean | null = true;
const interrupt = vi.fn(async () => true);
vi.mock('hooks/useSessionControls', () => ({ useSessionControls: () => ({ busy: false, interrupt }) }));
vi.mock('hooks/useEnvironment', () => ({ useEnvironment: () => ({ isLocal, isDemo: false }) }));

let diff: { headSha: string; files: DiffFile[] } | null = null;
vi.mock('hooks/useTaskDiff', () => ({ useTaskDiff: () => ({ diff }) }));
let waiting: PushView | null = null;
let pushPolicy: 'ask' | 'auto' = 'ask';
vi.mock('hooks/usePush', () => ({ usePush: () => ({ push: waiting }) }));
let gateRuns: { taskId: string; sha: string; gate: string; status: string }[] = [];
let gates = ['test'];
let sessions: SessionView[] = [];
vi.mock('hooks/useLive', () => ({ useProject: () => ({ project: { project: project({ pushPolicy, config: { found: true, gates, hash: 'h', error: null } }), tasks: [task({ title: 'Fix the cart badge' })], gateRuns, sessions, roles: [role({ name: 'coder', title: 'Developer' })], direct: null }, error: null }) }));

const ALWAYS = 'needs.always_allow';
const SHA = 'abcdef1'.padEnd(40, '0');
const merge = (recommendation = '') => approval({ title: 'Merge "Fix the cart badge"', turnId: null, taskId: 't1', detail: { kind: 'merge', headSha: SHA, recommendation } });
const file = (path: string, added: number, removed: number): DiffFile => ({ path, status: 'M', oldPath: null, added, removed });
const showMerge = () =>
  render(
    <MemoryRouter>
      <ApprovalCard approval={merge()} />
    </MemoryRouter>,
  );
const rememberable = () => approval({ detail: { kind: 'command', command: 'pnpm test', cwd: null, shell: 'bash', canRemember: true } });

beforeEach(() => {
  vi.clearAllMocks();
  isLocal = true;
  diff = null;
  gateRuns = [];
  sessions = [session({ id: 's2', runningTurn: null }), session({ id: 's9', role: 'coder', taskId: 't1', runningTurn: { id: 'turn1', startedAt: 0 } })];
  waiting = null;
  pushPolicy = 'ask';
});

describe('ApprovalCard', () => {
  it('should show what an agent wrote as plain text', () => {
    const { container } = render(<ApprovalCard approval={approval({ title: '<b>x</b>', detail: { kind: 'command', command: 'echo <i>hi</i>', cwd: null } })} />);

    expect(screen.getByText('echo <i>hi</i>')).toBeTruthy();
    expect(container.querySelector('b, i')).toBeNull();
  });

  it.each([
    ['needs.allow', 'allow'],
    ['needs.deny', 'deny'],
  ])('should decide with %s', (name, decision) => {
    const pending = approval();
    render(<ApprovalCard approval={pending} />);

    fireEvent.click(screen.getByRole('button', { name }));

    expect(decide).toHaveBeenCalledWith(pending, decision);
  });

  it.each([
    [{ did: 'asked', reason: null }, 'needs.manager.asked'],
    [{ did: 'passed_on', reason: 'I can not tell' }, 'needs.manager.passed_on I can not tell'],
    [{ did: 'no_answer', reason: null }, 'needs.manager.no_answer'],
  ] as const)('should say what the Manager did with it, and let the owner answer: %j', (lead, text) => {
    render(<ApprovalCard approval={approval({ lead })} />);

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'needs.allow' })).toBeTruthy();
  });

  it.each([true, false])('should say until when the owner can answer, if it does not wait for ever (dangerous: %s)', isCertain => {
    const detail = { kind: 'command' as const, command: 'rm -rf $X', cwd: null, danger: { isCertain, why: 'unknown_target' as const, target: null } };
    const { rerender } = render(<ApprovalCard approval={approval({ detail, ownerUntil: 5 })} />);
    expect(screen.getByText(/^needs.answer_until/)).toBeTruthy();

    rerender(<ApprovalCard approval={approval({ detail })} />);
    expect(screen.queryByText(/^needs.answer_until/)).toBeNull();
    rerender(<ApprovalCard approval={approval({ detail, status: 'denied', unanswered: true, ownerUntil: 5 })} />);
    expect(screen.getByText('needs.decided_by.nobody')).toBeTruthy();
  });

  it('should say who decided, and why', () => {
    const { rerender } = render(<ApprovalCard approval={approval({ status: 'denied', lead: { did: 'denied', reason: 'Not needed' } })} />);
    expect(screen.getByText('needs.decided_by.manager: Not needed')).toBeTruthy();

    rerender(<ApprovalCard approval={approval({ status: 'allowed', lead: { did: 'asked', reason: null } })} />);
    expect(screen.getByText('needs.decided_by.owner')).toBeTruthy();
  });

  it('should offer to always allow a command after Allow and Deny, and say what that means', () => {
    const pending = rememberable();
    render(<ApprovalCard approval={pending} />);

    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['needs.allow', 'needs.deny', ALWAYS]);
    const button = screen.getByRole('button', { name: ALWAYS });
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('projectSettings.commands.shell.bashneeds.always_hint');
    fireEvent.click(button);

    expect(remember).toHaveBeenCalledWith(pending);
    expect(decide).not.toHaveBeenCalled();
  });

  it('should offer to always allow a command above the message box only below the whole command, which scrolls there', () => {
    render(<ApprovalCard approval={rememberable()} tools={<button>Next</button>} />);

    const always = screen.getByRole('button', { name: ALWAYS });
    expect(screen.getByText('pnpm test').compareDocumentPosition(always) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(always.closest('.content')).toBe(screen.getByText('pnpm test').closest('.content'));
    expect(screen.getByRole('button', { name: 'needs.allow' }).closest('.content')).toBeNull();
  });

  it('should say before allowing a command of Codex for good that it runs outside its sandbox', () => {
    render(<ApprovalCard approval={approval({ detail: { kind: 'command', command: 'pnpm test', cwd: null, shell: 'codex', canRemember: true } })} />);

    expect(screen.getByText('projectSettings.commands.shell.codex')).toBeTruthy();
  });

  it('should show the whole command, without a limit on its height, where it can be allowed for good', () => {
    const { rerender } = render(<ApprovalCard approval={rememberable()} />);
    expect(screen.getByText('pnpm test').className).toContain('whole');

    isLocal = false;
    rerender(<ApprovalCard approval={rememberable()} />);
    expect(screen.getByText('pnpm test').className).not.toContain('whole');
  });

  it.each([
    ['from another device', false, rememberable()],
    ['while it is unknown where the page runs', null, rememberable()],
    ['for a command that always asks', true, approval({ detail: { kind: 'command', command: 'ls .git', cwd: null, canRemember: false } })],
    ['for a command without a say on it', true, approval()],
  ])('should show nothing about always allowing %s', (_, local, pending) => {
    isLocal = local;
    render(<ApprovalCard approval={pending} />);

    expect(screen.queryByRole('button', { name: ALWAYS })).toBeNull();
    expect(screen.queryByText('needs.always_hint')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  describe('of a dangerous command', () => {
    const danger: Danger = { isCertain: true, why: 'outside', target: 'C:/shop <b>old</b>' };
    const stopped = (more: Partial<Danger> = {}) => approval({ taskId: 't1', detail: { kind: 'command', command: 'rm -rf C:/shop', cwd: 'C:/w', shell: 'bash', canRemember: true, danger: { ...danger, ...more } } });

    it('should say who asks, what it would do and hit, and look like no other request', () => {
      const { container } = render(<ApprovalCard approval={stopped()} />);

      expect(screen.getByRole('group', { name: 'needs.danger.label' }).className).toContain('danger');
      expect(screen.getByText('needs.danger.title')).toBeTruthy();
      expect(screen.getByText('needs.danger.what.outside')).toBeTruthy();
      expect(screen.getByText('needs.asked_by')).toBeTruthy();
      expect(screen.getByText('rm -rf C:/shop').className).toContain('whole');
      expect(screen.getByText('C:/shop <b>old</b>')).toBeTruthy();
      expect(container.querySelector('b')).toBeNull();
    });

    it('should offer to leave it, to allow it once and to stop its agent, but never to always allow it', () => {
      const pending = stopped();
      render(<ApprovalCard approval={pending} />);

      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['needs.danger.deny', 'needs.allow', 'needs.danger.stop_agent']);
      fireEvent.click(screen.getByRole('button', { name: 'needs.danger.deny' }));
      expect(decide).toHaveBeenLastCalledWith(pending, 'deny');
      fireEvent.click(screen.getByRole('button', { name: 'needs.allow' }));
      expect(decide).toHaveBeenLastCalledWith(pending, 'allow');
      fireEvent.click(screen.getByRole('button', { name: 'needs.danger.stop_agent' }));
      expect(interrupt).toHaveBeenCalledWith('s9');
    });

    it('should keep the answers in view above the message box, and work without a known session', () => {
      sessions = [];
      render(<ApprovalCard approval={stopped({ target: null })} tools={<button>Next</button>} />);

      expect(screen.getByRole('button', { name: 'needs.danger.deny' }).closest('.content')).toBeNull();
      expect(screen.queryByRole('button', { name: 'needs.danger.stop_agent' })).toBeNull();
      expect(screen.queryByText('needs.danger.target')).toBeNull();
    });

    it('should be a usual request with a reason when nobody can tell what it does', () => {
      render(<ApprovalCard approval={approval({ detail: { kind: 'command', command: 'rm -rf "$X"', cwd: null, canRemember: false, danger: { isCertain: false, why: 'unknown_target', target: '$X' } } })} />);

      expect(screen.queryByText('needs.danger.title')).toBeNull();
      expect(screen.getByText('needs.danger.what.unknown_target')).toBeTruthy();
      expect(screen.getByText('$X')).toBeTruthy();
      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['needs.allow', 'needs.deny']);
    });
  });

  it('should name the task and the commit of a merge, and lead to its changes', () => {
    showMerge();

    expect(screen.getByRole('group', { name: 'Merge "Fix the cart badge"' })).toBeTruthy();
    expect(screen.getByText('Fix the cart badge')).toBeTruthy();
    expect(screen.getByText('needs.commit')).toBeTruthy();
    expect(screen.getByText('needs.recommended')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'needs.approve_merge' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'needs.open_changes' }).getAttribute('href')).toBe('/?task=t1');
  });

  it('should count the changed files, their lines and the checks that passed on this commit', () => {
    diff = { headSha: SHA, files: [file('a.ts', 12, 4), file('b.ts', 6, 2)] };
    const run = (gate: string, status: string, sha = SHA) => ({ taskId: 't1', sha, gate, status });
    gates = ['types', 'tests', 'lint', 'app'];
    gateRuns = [run('types', 'passed'), run('tests', 'passed'), run('tests', 'passed'), run('lint', 'failed'), run('build', 'passed', 'older')];
    const { container } = showMerge();

    expect(screen.getByText('needs.files_changed')).toBeTruthy();
    expect(container.textContent).toContain('+18-6');
    expect(screen.getByText('needs.checks_passed')).toBeTruthy();
    expect(screen.getByText('taskPanel.checks.failed')).toBeTruthy();
    expect(screen.getByText('taskPanel.checks.missing')).toBeTruthy();
  });

  it('should not give the numbers of a newer commit to this one', () => {
    diff = { headSha: 'newer', files: [file('a.ts', 1, 1)] };
    showMerge();

    expect(screen.queryByText('needs.files_changed')).toBeNull();
    expect(screen.queryByText('needs.checks_passed')).toBeNull();
  });

  it('should approve a merge with a push at once where nothing else waits', async () => {
    waiting = pushed();
    showMerge();

    fireEvent.click(screen.getByRole('button', { name: 'push.approve' }));
    await act(async () => {});

    expect(decide).toHaveBeenCalledWith(merge(), 'allow', { headSha: waiting.headSha, fromSha: waiting.headSha, remote: waiting.remote });
  });

  it('should first show what else goes online, and approve nothing when that is closed', async () => {
    installDialog();
    waiting = push();
    showMerge();

    fireEvent.click(screen.getByRole('button', { name: 'push.approve' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('push.approve_note')).toBeTruthy();
    expect(dialog.getByText('Fix <b>it</b> myself').closest('li')!.textContent).toContain('push.not_made');
    expect(dialog.getByText('push.others')).toBeTruthy();
    expect(decide).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'push.cancel' }));
    expect(decide).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'push.approve' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'push.approve' }));
    await act(async () => {});
    expect(decide).toHaveBeenCalledWith(merge(), 'allow', { headSha: waiting.headSha, fromSha: waiting.list.fromSha, remote: waiting.remote });
  });

  it('should offer no push with a merge where there is no remote or it happens by itself', () => {
    waiting = push({ remote: null, problem: 'no_remote' });
    const { unmount } = showMerge();
    expect(screen.queryByRole('button', { name: 'push.approve' })).toBeNull();
    unmount();

    waiting = push();
    pushPolicy = 'auto';
    showMerge();
    expect(screen.queryByRole('button', { name: 'push.approve' })).toBeNull();
  });

  it.each([
    ['push.confirm', 'allow'],
    ['push.not_now', 'deny'],
  ])('should show what the Manager wants to push, and decide with %s', (name, decision) => {
    const { list, headSha, remote } = push();
    const pending = approval({ turnId: null, title: 'Push main to GitHub', detail: { kind: 'push', headSha: headSha!, remote: remote!, why: 'mixed', reason: '<i>You asked</i>', ...list } });
    const { container } = render(<ApprovalCard approval={pending} />);

    expect(screen.getByText('push.why.mixed')).toBeTruthy();
    expect(screen.getByText('push.reason')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual(['Fix <b>it</b> myselfpush.not_madeddddddd', 'Build the login formeeeeeee']);
    expect(container.querySelector('b, i')).toBeNull();
    // There is no way to allow it for good.
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name }));

    expect(decide).toHaveBeenCalledWith(pending, decision);
  });

  it('should not say the same thing twice', () => {
    const { rerender } = render(<ApprovalCard approval={approval({ title: 'needs.approval.command' })} />);
    expect(screen.getAllByText('needs.approval.command')).toHaveLength(1);

    rerender(<ApprovalCard approval={approval({ title: 'Claude wants to use Bash' })} />);
    expect(screen.getByText('needs.approval.command')).toBeTruthy();
  });

  it('should be one line without buttons once decided', () => {
    render(<ApprovalCard approval={approval({ status: 'expired' })} />);

    expect(screen.getByText('needs.decided.expired')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
