import { MANUAL_TASK } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';
import { installDialog } from '../../../testing/dialog';
import { groupUsage, linked, overview, project, push, role, snapshot, task } from '../../../testing/fixtures';

const gate = { name: 'test', run: 'npm test', timeoutSec: 900, exclusive: false, beforeReview: true };
const config = { found: true, config: { baseBranch: 'main', setup: null, setupTimeoutSec: 900, gates: [gate], protectedPaths: [], hash: 'h' }, error: null };

const rule = { id: 'r1', projectId: 'p1', shell: 'bash', folder: '', command: 'pnpm test\npnpm lint <b>', createdAt: 1 };
const nested = { ...rule, id: 'r2', shell: 'codex', folder: 'apps/web', command: 'pnpm build' };
const RULES = 'GET /api/projects/p1/command-rules';

const open = async ({ local = true, view = project(), answers = {} } = {}) =>
  openApp('/projects/p1/settings', {
    'GET /api/auth/me': { device: {}, local },
    'GET /api/overview': overview({ projects: [view] }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view }),
    'GET /api/projects/p1/config': config,
    [RULES]: { rules: [] },
    'GET /api/projects/p1/copy-files/candidates': { files: ['.env'] },
    ...answers,
  });

const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const region = (name: string) => within(screen.getByRole('region', { name }));
const isDisabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;
const part = (name: string) => within(screen.getByRole('group', { name }));
const save = () => screen.getByRole('button', { name: 'projectSettings.save' });
const turns = () => screen.getByLabelText<HTMLInputElement>('projectSettings.general.turns');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProjectSettings', () => {
  it('should have the parts for linked computers, which stay empty while none is linked', async () => {
    await open({ answers: linked([]) });
    const list = within(screen.getByRole('navigation', { name: 'projectSettings.sections' }));

    for (const part of ['main', 'helpers']) expect(list.getByRole('link', { name: `projectSettings.nav.${part}` })).toBeTruthy();
    expect(region('mainComputer.title').queryByRole('button')).toBeNull();
    expect(region('linked.project.title').getByText('linked.project.none')).toBeTruthy();
    expect(region('linked.project.title').queryByRole('switch')).toBeNull();
  });

  it('should show what the project has used, and the latest goals below', async () => {
    const goal = (messageId: string, title: string) => ({ messageId, title, groups: [groupUsage()] });
    const split = { ...goal('m6', 'Add a shop'), groups: [groupUsage(), groupUsage({ group: 'worker' })] };
    const goals = [split, goal('m5', ''), ...['m4', 'm3', 'm2'].map(id => goal(id, id)), goal('m1', 'The oldest')];
    await open({ answers: { 'GET /api/projects/p1/usage': { groups: [groupUsage()], goals } } });
    const tokens = region('tokens.title');

    expect(tokens.getByRole('table')).toBeTruthy();
    expect(tokens.getByRole('rowheader', { name: 'Add a shop' })).toBeTruthy();
    expect(tokens.getByRole('rowheader', { name: 'tokens.pictures_only' })).toBeTruthy();
    expect(tokens.queryByText('The oldest')).toBeNull();
    expect(tokens.queryByRole('button')).toBeNull();
    // Who used a goal's tokens is below it, without opening anything.
    const rows = within(tokens.getByRole('rowheader', { name: 'Add a shop' }).closest('tbody')!);
    expect(rows.getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['Add a shop', 'tokens.group.lead', 'tokens.group.worker']);
  });

  it('should say when the tokens could not be read, and read them again', async () => {
    const { daemon } = await open({ answers: { 'GET /api/projects/p1/usage': failWith('internal') } });
    const tokens = region('tokens.title');
    expect(tokens.getByRole('alert').textContent).toBe('projectSettings.tokens_failed');

    daemon.answers['GET /api/projects/p1/usage'] = { groups: [groupUsage()], goals: [] };
    await click(tokens.getByRole('button', { name: 'projectSettings.tokens_again' }));

    expect(tokens.getByRole('table')).toBeTruthy();
    expect(tokens.queryByRole('alert')).toBeNull();
  });

  it('should describe the turn limit with its hint, and with what is wrong', async () => {
    await open();
    const described = () => turns().getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)!.textContent);
    expect(described()).toEqual(['projectSettings.general.turns_hint']);

    fireEvent.change(turns(), { target: { value: '0' } });

    expect(described()).toEqual(['projectSettings.general.turns_hint', 'projectSettings.general.turns_range']);
  });

  it('should list its parts, and go to the chosen one', async () => {
    const { router } = await open();
    const list = within(screen.getByRole('navigation', { name: 'projectSettings.sections' }));
    expect(list.getByRole('link', { name: 'projectSettings.nav.general' }).getAttribute('aria-current')).toBe('location');

    await click(list.getByRole('link', { name: 'projectSettings.nav.remove' }));

    expect(router.state.location.hash).toBe('#remove');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'projectSettings.remove.title' }));
  });

  it('should save what was changed in one go, and only that', async () => {
    const { daemon } = await open({ answers: { 'PATCH /api/projects/p1': project() } });
    expect(screen.queryByRole('button', { name: 'projectSettings.save' })).toBeNull();

    fireEvent.change(turns(), { target: { value: '12' } });
    fireEvent.click(region('projectSettings.merge.title').getByRole('radio', { name: /merge.auto/ }));
    expect(daemon.changes()).toEqual([]);
    await click(save());

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/projects/p1', body: { maxTurnsPerHour: 12, mergePolicy: 'auto' } }]);
  });

  it('should put everything back when discarded', async () => {
    const { daemon } = await open();
    const name = screen.getByLabelText<HTMLInputElement>('projectSettings.general.name');
    const saved = name.value;

    fireEvent.change(name, { target: { value: 'Other' } });
    await click(screen.getByRole('button', { name: 'projectSettings.unsaved.discard' }));

    expect(name.value).toBe(saved);
    expect(screen.queryByRole('button', { name: 'projectSettings.save' })).toBeNull();
    expect(daemon.changes()).toEqual([]);
  });

  it('should not save a turn limit out of range', async () => {
    await open();

    fireEvent.change(turns(), { target: { value: '0' } });

    expect(screen.getByText('projectSettings.general.turns_range')).toBeTruthy();
    expect(isDisabled(save())).toBe(true);
  });

  it('should say that the merge choice hardly counts while the owner reviews', async () => {
    await open({ view: project({ mergePolicy: 'auto', leadReviews: false }) });
    const merge = region('projectSettings.merge.title');

    expect(merge.getByText('projectSettings.merge.yours')).toBeTruthy();
    fireEvent.click(merge.getByRole('radio', { name: /merge.manual/ }));
    expect(merge.queryByText('projectSettings.merge.yours')).toBeNull();
  });

  it('should say what pushing by itself means, and save it with the rest', async () => {
    const { daemon } = await open({ answers: { 'GET /api/projects/p1/push': push(), 'PATCH /api/projects/p1': project({ pushPolicy: 'auto' }) } });
    const part = region('projectSettings.push.title');
    expect(part.getByRole<HTMLInputElement>('radio', { name: /push.ask/ }).checked).toBe(true);
    expect(part.getByText('projectSettings.push.auto_hint')).toBeTruthy();
    expect(part.getByText('projectSettings.push.target')).toBeTruthy();

    fireEvent.click(part.getByRole('radio', { name: /push.auto/ }));
    expect(daemon.changes()).toEqual([]);
    await click(save());

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/projects/p1', body: { pushPolicy: 'auto' } }]);
  });

  it('should say why there is nothing to push to', async () => {
    await open({ answers: { 'GET /api/projects/p1/push': push({ remote: null, problem: 'no_upstream' }) } });
    expect(region('projectSettings.push.title').getByText('push.problem.no_upstream')).toBeTruthy();
  });

  it('should save at once whether agents write down their steps', async () => {
    const { daemon } = await open({ answers: { 'PATCH /api/projects/p1': project({ agentTodos: false }) } });
    const control = region('projectSettings.general.title').getByRole<HTMLInputElement>('switch', { name: 'projectSettings.general.todos' });
    expect(control.checked).toBe(true);

    await click(control);

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/projects/p1', body: { agentTodos: false } }]);
  });

  it('should save at once whether the Manager reviews first', async () => {
    const { daemon } = await open({ answers: { 'PATCH /api/projects/p1': project({ leadReviews: false }) } });
    const merge = region('projectSettings.merge.title');
    const control = merge.getByRole<HTMLInputElement>('switch', { name: 'task.review.manager' });
    expect(control.checked).toBe(true);

    await click(control);

    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/projects/p1', body: { leadReviews: false } }]);
  });

  it('should switch on the separate review on the PC alone', async () => {
    const { daemon } = await open({ answers: { 'PATCH /api/projects/p1': project({ freshReview: true }) } });
    fireEvent.click(screen.getByRole('switch', { name: 'projectSettings.merge.fresh' }));
    await settle();
    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/projects/p1', body: { freshReview: true } }]);
  });

  it('should mark a check that runs only before the merge', async () => {
    const late = { ...gate, name: 'app', beforeReview: false };
    await open({ answers: { 'GET /api/projects/p1/config': { ...config, config: { ...config.config, gates: [gate, late] } } } });
    const marks = region('projectSettings.checks.title').getAllByText('projectSettings.checks.late');

    expect(marks.map(mark => mark.closest('li')!.textContent)).toEqual([expect.stringContaining('app')]);
  });

  it('should show the checks of the config file', async () => {
    await open();
    expect(region('projectSettings.checks.title').getByText('npm test')).toBeTruthy();
  });

  it.each([
    [{ found: false, config: null, error: null }, 'projectSettings.checks.no_file'],
    [{ found: true, config: null, error: 'gates.0.run is missing' }, /checks.broken/],
  ])('should explain a config without usable checks', async (answer, message) => {
    await open({ answers: { 'GET /api/projects/p1/config': answer } });
    expect(region('projectSettings.checks.title').getByText(message)).toBeTruthy();
  });

  it('should save the chosen files', async () => {
    const { daemon } = await open({ answers: { 'PUT /api/projects/p1/copy-files': project() } });
    expect(screen.queryByRole('checkbox', { name: '.env' })).toBeNull();

    await click(screen.getByRole('button', { name: 'projectSettings.copy.choose' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '.env' }));
    await click(save());

    expect(daemon.changes()).toEqual([{ call: 'PUT /api/projects/p1/copy-files', body: { files: ['.env'] } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should keep the actions of the PC off on a phone, and say why', async () => {
    const { daemon } = await open({ local: false, view: project({ copyFiles: ['.env'] }) });

    expect(isDisabled(screen.getByRole('button', { name: 'projectSettings.copy.choose' }))).toBe(true);
    expect(isDisabled(screen.getByRole('radio', { name: /merge.auto/ }))).toBe(true);
    expect(isDisabled(screen.getByRole('radio', { name: /merge.manual/ }))).toBe(false);
    expect(isDisabled(screen.getByRole('radio', { name: /push.auto/ }))).toBe(true);
    expect(isDisabled(screen.getByRole('radio', { name: /push.ask/ }))).toBe(false);
    expect(part('approvals.title').getByText('projectSettings.only_pc')).toBeTruthy();
    expect(part('projectSettings.copy.title').getByText('projectSettings.only_pc')).toBeTruthy();
    expect(daemon.calls.map(call => call.call)).not.toContain('GET /api/projects/p1/copy-files/candidates');
  });

  it('should remove the project after asking and leave its pages', async () => {
    const { daemon, router } = await open({ answers: { 'DELETE /api/projects/p1': { ok: true } } });

    await click(region('projectSettings.remove.title').getByRole('button', { name: 'projectSettings.remove.action' }));
    expect(screen.getByText('projectSettings.remove.stays')).toBeTruthy();
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'projectSettings.remove.action' }));

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/projects/p1' }]);
    expect(router.state.location.pathname).toBe('/projects/new');
  });

  it('should stay when an agent is still working', async () => {
    const { router } = await open({ answers: { 'DELETE /api/projects/p1': failWith('busy') } });

    await click(screen.getByRole('button', { name: 'projectSettings.remove.action' }));
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'projectSettings.remove.action' }));

    expect(router.state.location.pathname).toBe('/projects/p1/settings');
    expect(screen.getByText('errors.code.busy')).toBeTruthy();
  });

  it('should list the commands that are always allowed, as plain text', async () => {
    await open({ answers: { [RULES]: { rules: [rule, nested] } } });
    const commands = part('projectSettings.commands.title');
    const [first, second] = commands.getAllByRole('listitem');

    expect(first!.querySelector('pre')!.textContent).toBe(rule.command);
    expect(first!.querySelector('b')).toBeNull();
    expect(within(first!).getByText('projectSettings.commands.shell.bash')).toBeTruthy();
    expect(within(first!).getByText('projectSettings.commands.since')).toBeTruthy();
    expect(within(first!).queryByText('projectSettings.commands.folder')).toBeNull();
    expect(within(second!).getByText('projectSettings.commands.shell.codex')).toBeTruthy();
    expect(within(second!).getByText('projectSettings.commands.folder')).toBeTruthy();
    expect(commands.queryByText('projectSettings.commands.none')).toBeNull();
  });

  it('should delete the chosen rule from any device and read the list again', async () => {
    let rules = [rule, nested];
    const { daemon } = await open({
      local: false,
      answers: {
        [RULES]: () => ({ rules }),
        'DELETE /api/command-rules/r2': () => {
          rules = [rule];
          return { ok: true };
        },
      },
    });
    const commands = part('projectSettings.commands.title');

    await click(commands.getByRole('button', { name: /commands\.delete .*pnpm build/ }));

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/command-rules/r2' }]);
    expect(commands.getAllByRole('listitem')).toHaveLength(1);
  });

  it('should read the list again when deleting failed, as the rule may be gone', async () => {
    let rules = [rule];
    await open({
      answers: {
        [RULES]: () => ({ rules }),
        'DELETE /api/command-rules/r1': () => {
          rules = [];
          return failWith('not_found')();
        },
      },
    });
    const commands = part('projectSettings.commands.title');

    await click(commands.getByRole('button', { name: /commands\.delete/ }));

    expect(screen.getByText('errors.code.not_found')).toBeTruthy();
    expect(commands.getByText('projectSettings.commands.none')).toBeTruthy();
  });

  it('should say where rules come from when there is none', async () => {
    await open();
    expect(part('projectSettings.commands.title').getByText('projectSettings.commands.none')).toBeTruthy();
  });

  it('should offer to try again when the rules cannot be read', async () => {
    const { daemon } = await open({ answers: { [RULES]: failWith('internal') } });
    const commands = part('projectSettings.commands.title');
    expect(commands.getByText('projectSettings.commands.failed')).toBeTruthy();
    expect(commands.queryByText('projectSettings.commands.none')).toBeNull();

    daemon.answers[RULES] = { rules: [rule] };
    await click(commands.getByRole('button', { name: 'projectSettings.commands.again' }));

    expect(commands.getAllByRole('listitem')).toHaveLength(1);
    expect(commands.queryByText('projectSettings.commands.failed')).toBeNull();
  });

  describe('while there is no manual', () => {
    beforeAll(installDialog);
    const base = snapshot();
    const withManual = (manual: 'missing' | 'written') => ({
      'GET /api/projects/p1/snapshot': snapshot({ roles: [role(), role({ name: 'developer', title: 'Developer', access: 'write' })], brain: { ...base.brain, manual } }),
    });
    const field = (name: string) => within(screen.getByRole('dialog')).getByLabelText<HTMLTextAreaElement>(name);

    it('should open a task that is filled in, and start nothing before it is sent', async () => {
      const { daemon, router } = await open({ answers: { ...withManual('missing'), 'POST /api/projects/p1/tasks': task({ id: 't2' }) } });
      await click(region('manual.title').getByRole('button', { name: 'manual.write' }));

      expect(router.state.location).toMatchObject({ pathname: '/projects/p1/board', state: null });
      expect(field('board.new.brief').value).toBe(MANUAL_TASK.brief);
      expect(daemon.changes()).toEqual([]);

      fireEvent.change(field('board.new.name'), { target: { value: 'Our manual' } });
      await click(screen.getByRole('button', { name: 'board.new.create' }));
      expect(daemon.changes()).toMatchObject([{ body: { ...MANUAL_TASK, title: 'Our manual', role: 'developer' } }]);
    });

    it("should keep the owner's own draft and what they changed in the filled one", async () => {
      const { router } = await open({ answers: withManual('missing') });
      const reopen = async () => {
        await router.navigate('/projects/p1/settings');
        await settle();
        await click(screen.getByRole('button', { name: 'manual.write' }));
      };
      await click(screen.getByRole('button', { name: 'manual.write' }));
      fireEvent.change(field('board.new.brief'), { target: { value: 'Shorter' } });
      await reopen();
      expect(field('board.new.brief').value).toBe('Shorter');

      await router.navigate('/projects/p1/settings');
      await settle();
      await router.navigate('/projects/p1/board');
      await settle();
      await click(screen.getByRole('button', { name: 'board.new.open' }));
      expect(field('board.new.brief').value).toBe('');
    });

    it('should say nothing about it once there is one', async () => {
      await open({ answers: withManual('written') });

      expect(screen.queryByRole('region', { name: 'manual.title' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'projectSettings.nav.manual' })).toBeNull();
    });
  });
});
