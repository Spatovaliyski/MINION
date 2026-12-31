import type { DiffFile } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { approval, task } from '../../../testing/fixtures';
import { ApprovalCard } from '..';

const decide = vi.fn(async () => true);
const remember = vi.fn(async () => true);
vi.mock('hooks/useDecisions', () => ({ useDecisions: () => ({ busy: false, decide, remember }) }));
let isLocal: boolean | null = true;
vi.mock('hooks/useEnvironment', () => ({ useEnvironment: () => ({ isLocal, isDemo: false }) }));

let diff: { headSha: string; files: DiffFile[] } | null = null;
vi.mock('hooks/useTaskDiff', () => ({ useTaskDiff: () => ({ diff }) }));
let gateRuns: { taskId: string; sha: string; gate: string; status: string }[] = [];
vi.mock('hooks/useLive', () => ({ useProject: () => ({ project: { tasks: [task({ title: 'Fix the cart badge' })], gateRuns }, error: null }) }));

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
    gateRuns = [run('types', 'passed'), run('tests', 'passed'), run('tests', 'passed'), run('lint', 'failed'), run('build', 'passed', 'older')];
    const { container } = showMerge();

    expect(screen.getByText('needs.files_changed')).toBeTruthy();
    expect(container.textContent).toContain('+18-6');
    expect(screen.getByText('needs.checks_passed')).toBeTruthy();
  });

  it('should not give the numbers of a newer commit to this one', () => {
    diff = { headSha: 'newer', files: [file('a.ts', 1, 1)] };
    showMerge();

    expect(screen.queryByText('needs.files_changed')).toBeNull();
    expect(screen.queryByText('needs.checks_passed')).toBeNull();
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
