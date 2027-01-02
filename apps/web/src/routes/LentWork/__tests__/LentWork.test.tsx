import type { LentWorkPage, TimelineItem } from '@orc/contracts';
import { act, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { installLayout } from '../../../testing/layout';
import { lentPage, lentWork, linked, machine, T0 } from '../../../testing/fixtures';

const LIST = 'GET /api/lent-work';
const PAGE = 'GET /api/lent-work/m1/j1';
const helper = linked([machine({ lending: { ...machine().lending, mode: 'custom' }, running: { there: 0, here: 1 } })]);

beforeEach(() => {
  installLayout();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const later = async (ms: number) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
};
const main = () => within(screen.getByRole('main'));
const text = (seq: number, said: string): TimelineItem => ({ kind: 'text', seq, at: T0 + seq, turnId: 'turn1', block: `b${seq}`, text: said, final: true });

describe('the list', () => {
  const open = (answers: Answers) => openApp('/work', { ...helper, ...answers });

  it('should show what runs and what ended, each with its main and as a link, and follow it', async () => {
    const check = lentWork({ jobId: 'j2', kind: 'check', title: null, role: null, account: null, state: 'checking', checks: [{ name: 'typecheck', status: 'running' }] });
    const { daemon } = await open({ [LIST]: { running: [lentWork(), check], ended: [lentWork({ jobId: 'j3', title: 'Old work', state: 'ended', end: 'failed', endedAt: T0 })] } });
    const [task, second, old] = main().getAllByRole('link');
    expect(task!.getAttribute('href')).toBe('/work/m1/j1');
    for (const said of ['Build the login form', 'lentWork.given_by', 'Shop · Full-Stack Developer · Claude Work', 'lentWork.state.working']) expect(task!.textContent).toContain(said);
    for (const said of ['lentWork.a_check', 'typecheck', 'lentWork.state.checking_one']) expect(second!.textContent).toContain(said);
    expect(old!.textContent).toContain('lentWork.end.failed');
    expect(main().getByRole('link', { name: 'lentWork.lending_link' }).getAttribute('href')).toBe('/settings/linked-computers');

    daemon.answers[LIST] = { running: [], ended: [] };
    await later(3000);
    expect(screen.getByText('lentWork.none')).toBeTruthy();
    expect(screen.queryByText('lentWork.ended')).toBeNull();
  });

  it('should show a title with markup as the text that it is', async () => {
    const title = '<img src=x onerror="alert(1)"><b>Hi</b>';
    await open({ [LIST]: { running: [lentWork({ title })], ended: [] } });
    expect(screen.getByText(title)).toBeTruthy();
    expect(main().queryByRole('img')).toBeNull();
  });

  it('should say when it can not be read', async () => {
    await open({ [LIST]: failWith('internal') });
    expect(screen.getByText('lentWork.load_failed')).toBeTruthy();
  });
});

describe('the page of one', () => {
  const open = (page: unknown) => openApp('/work/m1/j1', { ...helper, [PAGE]: page });

  it('should follow what the agent does, and ask only for what is new', async () => {
    const asked: (string | null)[] = [];
    const answers: LentWorkPage[] = [
      lentPage({ steps: [text(2, 'I look around')], todo: { turnId: 'turn1', steps: [{ text: 'Read the files', state: 'doing' }, { text: 'Write', state: 'open' }] }, revision: 5 }),
      lentPage({ steps: [text(3, 'I have written it')], revision: 7 }),
    ];
    await open(({ url }: { url: URL }) => (asked.push(url.searchParams.get('after')), answers[Math.min(asked.length, answers.length) - 1]));
    expect(screen.getByText('I look around')).toBeTruthy();
    expect(screen.getByText('lentWork.page.notice')).toBeTruthy();
    expect(screen.getByText('Read the files')).toBeTruthy();
    expect(screen.queryByText('lentWork.page.cut')).toBeNull();
    await later(1000);
    expect(screen.getByText('I have written it')).toBeTruthy();
    expect(screen.getByText('I look around')).toBeTruthy();
    expect(asked.slice(0, 2)).toEqual(['0', '5']);
  });

  it('should have nothing to write, approve, stop or change with', async () => {
    const { daemon } = await open(lentPage({ work: lentWork({ state: 'waiting', waitsFor: 'Run npm install' }), steps: [text(2, 'May I?')] }));
    expect(screen.getByText('lentWork.state.waiting')).toBeTruthy();
    expect(screen.getByText('lentWork.page.asks')).toBeTruthy();
    expect(main().queryAllByRole('textbox')).toEqual([]);
    // Copying is all that a message offers.
    for (const button of main().queryAllByRole('button')) expect(button.getAttribute('aria-label') ?? button.textContent).toMatch(/copy/i);
    expect(daemon.changes()).toEqual([]);
  });

  it('should say that the beginning is missing', async () => {
    await open(lentPage({ steps: [text(40, 'Late')], firstSeq: 40, isCut: true }));
    expect(screen.getByText('lentWork.page.cut')).toBeTruthy();
  });

  it('should show the checks by name and how each went', async () => {
    const checks = [{ name: 'lint', status: 'passed' as const }, { name: 'test', status: null }];
    await open(lentPage({ work: lentWork({ kind: 'check', title: null, state: 'checking', checks }), turn: null }));
    for (const said of ['lint', 'taskPanel.checks.status.passed', 'test', 'lentWork.page.check_waiting', 'lentWork.page.notice_check']) expect(screen.getByText(said)).toBeTruthy();
  });

  it('should say when nothing is kept any more, and lead back', async () => {
    const { daemon } = await open(lentPage());
    daemon.answers[PAGE] = failWith('not_found');
    await later(1000);
    expect(screen.getByText('lentWork.page.gone')).toBeTruthy();
    expect(main().getByRole('link', { name: 'lentWork.page.all' }).getAttribute('href')).toBe('/work');
  });
});
