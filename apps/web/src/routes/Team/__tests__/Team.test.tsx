import { AUTO_EFFORT, type Role } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { modelsIn, pickModel } from '../../../testing/modelMenu';
import { setViewport } from '../../../testing/viewport';
import { account, event, levels, model, overview, snapshot, task } from '../../../testing/fixtures';
import { everyonePlan, nameFor, sortRoles, splitPlan, withFirstAccount } from '../team';

const role = (o: Partial<Role> = {}): Role => ({
  projectId: 'p1',
  name: 'developer',
  title: 'Developer',
  access: 'write',
  instructions: 'Build it.',
  bindings: [],
  reportsTo: 'lead',
  contacts: [],
  active: true,
  ...o,
});
/** The button that chooses a model says which one is chosen after its name. */
const MODEL = /^team\.editor\.model_of/;
const lead = role({ name: 'lead', title: 'Manager', access: 'read' });
const claude = account({ id: 'c1', alias: 'Claude Work', provider: 'claude' });
const codex = account({ id: 'a1', alias: 'Codex Work' });
const codexHome = account({ id: 'a2', alias: 'Codex Home' });
const opus = model('opus', 'Opus 5', { isDefault: true, description: 'For hard work.' });
const haiku = model('haiku', 'Haiku 5');
const withModels = { ...claude, models: [opus, haiku] };

const open = async (roles: Role[], accounts = [withModels, codex, codexHome], answers = {}) =>
  openApp('/projects/p1/team', {
    'GET /api/overview': overview({ accounts }),
    'GET /api/projects/p1/snapshot': snapshot({ roles }),
    ...answers,
  });

const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const card = (title: string) => screen.getByRole('group', { name: title });
/** Opens the menu of a role's row and returns it. The mocked words carry no name, so it is found inside the row. */
const menuOf = async (title: string) => {
  await click(within(card(title)).getByRole('button', { name: 'team.card.more' }));
  return within(screen.getByRole('menu'));
};
const rulesField = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'team.rules.title' });
const addAccount = async (editor: ReturnType<typeof within>, name: string) => {
  await click(editor.getByRole('button', { name: 'team.editor.add_account' }));
  await click(editor.getByRole('menuitem', { name }));
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('team plans', () => {
  it('should list the ready-made roles in their order, then the owner’s own', () => {
    const roles = [role({ name: 'docs' }), role({ name: 'tester' }), role({ name: 'developer' }), lead];
    expect(sortRoles(roles).map(r => r.name)).toEqual(['lead', 'developer', 'tester', 'docs']);
  });

  it.each([
    ['Docs writer', [], 'docs-writer'],
    ['2nd Tester', [], 'nd-tester'],
    ['Писател', [], 'role'],
    ['Developer', ['developer', 'developer-2'], 'developer-3'],
  ])('should name the role %s', (title, taken, name) => {
    expect(nameFor(title, taken)).toBe(name);
  });

  it('should only fill roles without an account', () => {
    const roles = [lead, role({ bindings: [{ accountId: 'a2', rank: 0, model: null }] })];
    expect(everyonePlan(roles, [claude, codexHome], 'c1').map(c => c.name)).toEqual(['lead']);
  });

  it('should put an account first in the place of one of its kind, and keep the others', () => {
    const chosen = role({ bindings: [{ accountId: 'a1', rank: 0, model: 'gpt', effort: 'high' }, { accountId: 'c1', rank: 1, model: 'opus' }] });
    const all = [claude, codex, codexHome];
    expect(withFirstAccount(chosen, all, 'c1').bindings).toEqual([{ accountId: 'c1', rank: 0, model: 'opus' }, { accountId: 'a1', rank: 1, model: 'gpt', effort: 'high' }]);
    expect(withFirstAccount(chosen, all, 'a2').bindings).toEqual([{ accountId: 'a2', rank: 0, model: 'auto' }, { accountId: 'c1', rank: 1, model: 'opus' }]);
  });

  it('should start workers on Auto and the Manager on its usual model', () => {
    const plan = everyonePlan([lead, role()], [codex], 'a1');
    expect(plan.map(c => c.role.bindings[0]!.model)).toEqual([null, 'auto']);
    expect(splitPlan([lead, role()], [claude, codex]).map(c => c.role.bindings[0]!.model)).toEqual([null, 'auto']);
  });

  it('should give every role to Claude or Codex, also those of the library and the owner’s own', () => {
    const names = ['developer', 'designer', 'tester', 'backend-developer', 'game-designer', 'docs'];
    const roles = [lead, ...names.map(name => role({ name })), role({ name: 'business-analyst', access: 'read' })];
    const plan = splitPlan(roles, [claude, codex]);
    const givenTo = (accountId: string) => plan.filter(c => c.role.bindings[0]!.accountId === accountId).map(c => c.name);
    expect(givenTo('c1')).toEqual(['lead', 'designer', 'game-designer', 'business-analyst']);
    expect(givenTo('a1')).toEqual(['developer', 'tester', 'backend-developer', 'docs']);
  });

  it('should offer no split with one provider', () => {
    expect(splitPlan([lead], [codex])).toEqual([]);
  });
});

describe('Team', () => {
  it('should show who does each role and which one can’t work', async () => {
    await open([role({ bindings: [{ accountId: 'a2', rank: 1, model: null }, { accountId: 'c1', rank: 0, model: null }] }), lead]);

    const developer = within(card('Developer'));
    expect(developer.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      '1Claude Workteam.card.model_usual',
      '2Codex Hometeam.card.model_usual',
    ]);
    expect(within(card('Manager')).getByText('team.card.no_account')).toBeTruthy();
    expect(within(card('Manager')).getByRole('button', { name: 'team.card.choose' })).toBeTruthy();
    expect((await menuOf('Manager')).queryByRole('menuitem', { name: 'team.card.delete' })).toBeNull();
  });

  it('should keep what a role is told closed until it is asked for', async () => {
    await open([lead, role()]);
    expect(within(card('Developer')).queryByText('Build it.')).toBeNull();

    await click((await menuOf('Developer')).getByRole('menuitem', { name: 'team.card.show_rules' }));
    expect(within(card('Developer')).getByText('Build it.')).toBeTruthy();
    expect(within(card('Manager')).queryByText('Build it.')).toBeNull();

    await click((await menuOf('Developer')).getByRole('menuitem', { name: 'team.card.hide_rules' }));
    expect(within(card('Developer')).queryByText('Build it.')).toBeNull();
  });

  it('should offer the shortcut for the whole team only while several roles can’t work', async () => {
    await open([lead, role({ bindings: [{ accountId: 'c1', rank: 0, model: null }] })]);

    expect(screen.queryByRole('button', { name: 'team.quick.everyone' })).toBeNull();
    expect(screen.getByRole('button', { name: 'team.card.choose' })).toBeTruthy();
  });

  it('should give every role without an account the chosen one', async () => {
    const { daemon } = await open([lead, role()], [codex], {
      'PUT /api/projects/p1/roles/lead': lead,
      'PUT /api/projects/p1/roles/developer': role(),
    });

    await click(screen.getByRole('button', { name: 'team.quick.everyone' }));

    expect(daemon.changes()).toMatchObject([
      { call: 'PUT /api/projects/p1/roles/lead', body: { access: 'read', bindings: [{ accountId: 'a1', rank: 0, model: null }] } },
      { call: 'PUT /api/projects/p1/roles/developer', body: { bindings: [{ accountId: 'a1', rank: 0, model: 'auto' }] } },
    ]);
  });

  it('should say who reports to you and whom a role may ask', async () => {
    const tester = role({ name: 'tester', title: 'Tester' });
    // One of them is no longer in the team.
    await open([lead, role({ reportsTo: 'owner', contacts: ['tester', 'gone'] }), tester]);
    expect(within(card('Developer')).getByText('team.card.reports_to_you')).toBeTruthy();
    expect(within(card('Developer')).getByText('team.card.contacts')).toBeTruthy();
    expect(within(card('Manager')).getByText('team.card.leads')).toBeTruthy();
    expect(within(card('Tester')).getByText('team.card.reports_to_lead')).toBeTruthy();
    for (const title of ['Manager', 'Tester']) {
      expect(within(card(title)).queryByText('team.card.reports_to_you')).toBeNull();
      expect(within(card(title)).queryByText('team.card.contacts')).toBeNull();
    }
  });

  it('should save who a role reports to and whom it may ask', async () => {
    const { daemon } = await open([lead, role(), role({ name: 'tester', title: 'Tester' })], undefined, { 'PUT /api/projects/p1/roles/developer': role() });
    await click(within(card('Developer')).getByRole('button', { name: /edit|choose|assign/ }));
    const editor = within(screen.getByRole('dialog'));

    // The name of the switch, once for the eyes and once for screen readers.
    expect(editor.getAllByText('team.editor.reports_to')).toHaveLength(2);
    expect(editor.getByText('team.editor.reports_lead_hint_write')).toBeTruthy();
    fireEvent.click(editor.getByRole('radio', { name: 'team.editor.reports_owner' }));
    expect(editor.getByText('team.editor.reports_owner_hint_write')).toBeTruthy();
    fireEvent.click(editor.getByRole('radio', { name: 'team.access.read' }));
    expect(editor.getByText('team.editor.reports_owner_hint_read')).toBeTruthy();
    // Itself and the Manager are not on the list.
    expect(editor.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(editor.getByRole('checkbox', { name: 'Tester' }));
    await click(editor.getByRole('button', { name: 'team.editor.save' }));

    expect(daemon.changes()).toMatchObject([{ body: { reportsTo: 'owner', contacts: ['tester'] } }]);
  });

  it('should never give a role back to the Manager from an editor that was opened earlier', async () => {
    const tester = role({ name: 'tester', title: 'Tester' });
    const { daemon } = await open([lead, role({ contacts: ['tester'] }), tester], undefined, { 'PUT /api/projects/p1/roles/developer': role() });
    await click(within(card('Developer')).getByRole('button', { name: /edit|choose/ }));
    const editor = within(screen.getByRole('dialog'));
    act(() => daemon.sendEvents(event(11, 'roles.updated', { projectId: 'p1', roles: [lead, role({ reportsTo: 'owner' }), tester], direct: null })));
    await settle();
    expect((editor.getByRole('radio', { name: 'team.editor.reports_owner' }) as HTMLInputElement).checked).toBe(true);
    expect((editor.getByRole('checkbox', { name: 'Tester' }) as HTMLInputElement).checked).toBe(false);

    fireEvent.change(editor.getByLabelText('team.editor.rules'), { target: { value: 'Build it well.' } });
    await click(editor.getByRole('button', { name: 'team.editor.save' }));
    const body = daemon.changes()[0]?.body as object;
    expect(body).toMatchObject({ instructions: 'Build it well.' });
    expect(Object.keys(body)).not.toContain('reportsTo');
    expect(Object.keys(body)).not.toContain('contacts');
  });

  it('should let the Manager only ask, and any other role also choose who it reports to', async () => {
    await open([lead, role({ access: 'read' })]);
    await click(within(card('Manager')).getByRole('button', { name: /edit|choose|assign/ }));
    expect(within(screen.getByRole('dialog')).queryByText('team.editor.reports_to')).toBeNull();
    expect(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Developer' })).toBeTruthy();
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'team.cancel' }));
    await click(within(card('Developer')).getByRole('button', { name: /edit|choose|assign/ }));
    expect(within(screen.getByRole('dialog')).getByText('team.editor.reports_lead_hint_read')).toBeTruthy();
  });

  it('should point to Settings when there is no account', async () => {
    await open([lead, role()], []);
    expect(screen.getByRole('link', { name: 'team.open_settings' }).getAttribute('href')).toBe('/settings');
    expect(screen.queryByRole('button', { name: 'team.quick.everyone' })).toBeNull();
  });

  it('should explain two subscriptions of one provider before saving', async () => {
    await open([role({ bindings: [{ accountId: 'a1', rank: 0, model: null }] })]);
    await click(screen.getByRole('button', { name: 'team.card.edit' }));
    const editor = within(screen.getByRole('dialog'));

    await addAccount(editor, 'Codex Home (Codex)');

    expect(editor.getByRole('alert').textContent).toBe('team.editor.clash_subscription');
    expect((editor.getByRole('button', { name: 'team.editor.save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('should save the order of accounts, the model and the rules', async () => {
    const { daemon } = await open([role({ bindings: [{ accountId: 'a1', rank: 0, model: null }] })], undefined, {
      'PUT /api/projects/p1/roles/developer': role(),
    });
    await click(screen.getByRole('button', { name: 'team.card.edit' }));
    const editor = within(screen.getByRole('dialog'));

    await addAccount(editor, 'Claude Work (Claude Code)');
    fireEvent.click(editor.getAllByRole('button', { name: 'team.editor.up' })[1]!);
    // The moved account keeps its model: the new one is first now.
    pickModel(editor.getAllByRole('button', { name: MODEL })[1]!, 'team.editor.model_usual');
    pickModel(editor.getAllByRole('button', { name: MODEL })[0]!, 'Opus 5');
    await click(editor.getByRole('button', { name: 'team.editor.save' }));

    expect(daemon.changes()).toEqual([
      {
        call: 'PUT /api/projects/p1/roles/developer',
        body: {
          title: 'Developer',
          access: 'write',
          instructions: 'Build it.',
          bindings: [
            { accountId: 'c1', rank: 0, model: 'opus' },
            { accountId: 'a1', rank: 1, model: null },
          ],
        },
      },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const editorOf = async (roles: Role[], accounts = [withModels, codex]) => {
    const app = await open(roles, accounts, { 'PUT /api/projects/p1/roles/developer': role(), 'PUT /api/projects/p1/roles/lead': lead });
    await click(screen.getByRole('button', { name: 'team.card.edit' }));
    return { ...app, editor: within(screen.getByRole('dialog')) };
  };
  const bound = (accountId: string, chosen: string | null) => ({ accountId, rank: 0, model: chosen });
  const chooser = () => screen.getByRole('button', { name: MODEL });

  it('should offer Auto, the usual model and the account’s own, with a hint for the choice', async () => {
    await editorOf([role({ bindings: [bound('c1', 'auto')] })]);

    expect(modelsIn(chooser())).toEqual(['team.editor.model_auto', 'team.editor.model_usual_named', 'Opus 5', 'Haiku 5']);
    expect(screen.getByText('team.editor.model_auto_hint')).toBeTruthy();
    // The Manager gives such a role no tasks, so it can't choose either.
    fireEvent.click(screen.getByRole('radio', { name: 'team.editor.reports_owner' }));
    expect(modelsIn(chooser())[0]).toBe('team.editor.model_auto_yours');
    expect(screen.getByText('team.editor.model_auto_yours_hint')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'team.editor.reports_lead' }));
    pickModel(chooser(), 'Opus 5');
    expect(screen.getByText('For hard work.')).toBeTruthy();
  });

  it('should give the model and what the provider says about it places of their own', async () => {
    await editorOf([role({ bindings: [bound('c1', 'opus')] })]);

    // The two share a grid, where a description in the picker's place takes its clicks.
    const areaOf = (element: Element) => getComputedStyle(element).getPropertyValue('grid-area');
    expect(areaOf(chooser().parentElement!)).toBe('model');
    expect(areaOf(screen.getByText('For hard work.'))).toBe('note');
  });

  it('should say once what holds for every account', async () => {
    const thinking = { ...withModels, models: [model('opus', 'Opus 5', { isDefault: true, efforts: levels('low', 'high') })] };
    const { editor } = await editorOf(
      [role({ bindings: [bound('c1', 'auto'), { accountId: 'a1', rank: 1, model: 'auto' }] })],
      [thinking, { ...codex, models: [model('gpt-x', 'GPT X', { efforts: levels('high') })] }],
    );

    expect(editor.getAllByLabelText('team.editor.effort_of')).toHaveLength(2);
    expect(editor.getAllByText('team.editor.effort_hint')).toHaveLength(1);
    expect(editor.getAllByText('team.editor.model_auto_hint')).toHaveLength(1);
  });

  it('should save Auto as the effort, and say what that means only then', async () => {
    const { daemon, editor } = await editorOf([role({ bindings: [bound('c1', 'opus')] })], [{ ...withModels, models: [model('opus', 'Opus 5', { efforts: levels('low') })] }]);
    expect(screen.queryByText('team.editor.effort_auto_hint')).toBeNull();

    fireEvent.change(editor.getByLabelText('team.editor.effort_of'), { target: { value: AUTO_EFFORT } });
    expect(screen.getByText('team.editor.effort_auto_hint')).toBeTruthy();
    await click(editor.getByRole('button', { name: 'team.editor.save' }));
    expect(daemon.changes()).toMatchObject([{ body: { bindings: [{ ...bound('c1', 'opus'), effort: AUTO_EFFORT }] } }]);
  });

  it('should not offer Auto to the Manager, and start it on the usual model', async () => {
    await open([lead]);
    await click(screen.getByRole('button', { name: 'team.card.choose' }));
    await addAccount(within(screen.getByRole('dialog')), 'Claude Work (Claude Code)');

    expect(chooser().textContent).toBe('team.editor.model_usual');
    expect(modelsIn(chooser())).toEqual(['team.editor.model_usual_named', 'Opus 5', 'Haiku 5']);
  });

  it('should start a new account of a worker on Auto', async () => {
    await open([role()]);
    await click(screen.getByRole('button', { name: 'team.card.choose' }));
    await addAccount(within(screen.getByRole('dialog')), 'Claude Work (Claude Code)');

    expect(chooser().textContent).toBe('team.editor.model_auto_short');
  });

  it('should keep a model that is not in the list until the owner changes it', async () => {
    const { daemon, editor } = await editorOf([role({ bindings: [bound('c1', 'opus-4')] })]);

    expect(chooser().textContent).toBe('team.editor.model_unlisted');
    await click(editor.getByRole('button', { name: 'team.editor.save' }));
    expect(daemon.changes()).toMatchObject([{ body: { bindings: [bound('c1', 'opus-4')] } }]);
  });

  it.each([
    ['ready', 'team.editor.model_unknown'],
    ['signed_out', 'team.editor.model_signed_out'],
  ] as const)('should say why a %s account has no models yet', async (status, hint) => {
    await editorOf([role({ bindings: [bound('a1', 'gpt-x')] })], [{ ...codex, status }]);

    expect(screen.getByText(hint)).toBeTruthy();
    expect(modelsIn(chooser())).toEqual(['team.editor.model_auto', 'team.editor.model_usual', 'gpt-x']);
  });

  it('should show the models as soon as the account reports them', async () => {
    const { daemon } = await editorOf([role({ bindings: [bound('a1', null)] })]);

    act(() => daemon.sendEvents(event(11, 'account.updated', { account: { ...codex, models: [model('gpt-x', 'GPT X')] } })));
    await settle();

    expect(modelsIn(chooser())).toContain('GPT X');
    expect(screen.queryByText('team.editor.model_unknown')).toBeNull();
  });

  it('should show each account’s model in its row', async () => {
    await open([role({ bindings: [bound('c1', 'haiku'), { accountId: 'a1', rank: 1, model: 'auto' }] })]);

    const items = within(card('Developer')).getAllByRole('listitem').map(item => item.textContent);
    // A named model: which one it is goes into the sentence, which the words here leave out.
    expect(items[0]).toContain('team.card.model_usual_effort');
    expect(items[1]).toContain('team.card.model_auto');
  });

  it('should add an empty role under a name made from its title', async () => {
    const { daemon } = await open([lead], undefined, { 'PUT /api/projects/p1/roles/docs': role({ name: 'docs' }) });

    await click(screen.getByRole('button', { name: 'team.add.label' }));
    await click(screen.getByRole('button', { name: 'team.add.empty' }));
    expect((screen.getByRole('button', { name: 'team.editor.save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('team.editor.name'), { target: { value: 'Docs' } });
    await click(screen.getByRole('button', { name: 'team.editor.save' }));

    expect(daemon.changes()).toMatchObject([{ call: 'PUT /api/projects/p1/roles/docs', body: { title: 'Docs', bindings: [] } }]);
  });

  it('should add a role from the library, once it was looked at and saved', async () => {
    const { daemon } = await open([lead, role()], undefined, { 'PUT /api/projects/p1/roles/code-reviewer': role({ name: 'code-reviewer' }) });

    await click(screen.getByRole('button', { name: 'team.add.label' }));
    await click(screen.getByRole('button', { name: 'team.add.library' }));
    expect((screen.getByRole('button', { name: /^Developer/ }) as HTMLButtonElement).disabled).toBe(true);
    await click(screen.getByRole('button', { name: /^Code Reviewer/ }));
    expect(daemon.changes()).toEqual([]);
    await click(screen.getByRole('button', { name: 'team.editor.save' }));

    expect(daemon.changes()).toMatchObject([{ call: 'PUT /api/projects/p1/roles/code-reviewer', body: { title: 'Code Reviewer', access: 'read', bindings: [] } }]);
  });

  it('should not delete a role that tasks use, and say why', async () => {
    await open([role({ bindings: [bound('c1', null)] })], undefined, {
      'GET /api/projects/p1/snapshot': snapshot({ roles: [role({ bindings: [bound('c1', null)] })], tasks: [task({ role: 'developer', state: 'merged' })] }),
    });
    expect((await menuOf('Developer')).getByRole<HTMLButtonElement>('menuitem', { name: 'team.card.delete_used' }).disabled).toBe(true);

    await click(screen.getByRole('button', { name: 'team.card.edit' }));
    const remove = within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', { name: 'team.delete.confirm' });
    expect(remove.disabled).toBe(true);
    expect(document.getElementById(remove.getAttribute('aria-describedby')!)!.textContent).toBe('team.editor.delete_used');
  });

  it('should leave out a menu that would offer nothing, and say why in the editor', async () => {
    const silent = role({ instructions: '' });
    await open([silent], undefined, {
      'GET /api/projects/p1/snapshot': snapshot({ roles: [silent], tasks: [task({ role: 'developer', state: 'merged' })] }),
    });
    expect(within(card('Developer')).queryByRole('button', { name: 'team.card.more' })).toBeNull();

    await click(within(card('Developer')).getByRole('button', { name: 'team.card.choose' }));
    expect(within(screen.getByRole('dialog')).getByText('team.editor.delete_used')).toBeTruthy();
  });

  it('should delete an unused role after asking', async () => {
    const { daemon } = await open([role()], undefined, { 'DELETE /api/projects/p1/roles/developer': { ok: true } });

    await click((await menuOf('Developer')).getByRole('menuitem', { name: 'team.card.delete' }));
    expect(daemon.changes()).toEqual([]);
    await click(screen.getByRole('button', { name: 'team.delete.confirm' }));

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/projects/p1/roles/developer' }]);
  });

  it('should delete from the editor after asking, and close it', async () => {
    const { daemon, editor } = await editorOf([role({ bindings: [bound('c1', null)] })]);
    daemon.answers['DELETE /api/projects/p1/roles/developer'] = { ok: true };

    await click(editor.getByRole('button', { name: 'team.delete.confirm' }));
    expect(daemon.changes()).toEqual([]);
    const question = within(screen.getByRole('dialog', { name: 'team.delete.title' }));
    await click(question.getByRole('button', { name: 'team.delete.confirm' }));

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/projects/p1/roles/developer' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should offer no deleting for the Manager or a role that is not saved yet', async () => {
    await open([lead]);
    await click(screen.getByRole('button', { name: 'team.card.choose' }));
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'team.delete.confirm' })).toBeNull();
    await click(screen.getByRole('button', { name: 'team.cancel' }));

    await click(screen.getByRole('button', { name: 'team.add.label' }));
    await click(screen.getByRole('button', { name: 'Developer' }));
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'team.delete.confirm' })).toBeNull();
  });

  it('should put the focus on the rules when a link asks for them', async () => {
    await openApp('/projects/p1/team#rules', { 'GET /api/projects/p1/snapshot': snapshot({ roles: [lead] }) });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'team.rules.title' }));
  });

  it('should save the project rules, follow later changes and offer a new Manager session', async () => {
    const { daemon } = await open([lead], undefined, {
      'PUT /api/projects/p1/rules': { rules: 'Be brief.' },
      'POST /api/projects/p1/lead/new-session': { ok: true },
    });
    expect(screen.queryByRole('textbox')).toBeNull();
    await click(screen.getByRole('button', { name: 'team.rules.write' }));
    fireEvent.change(rulesField(), { target: { value: 'Be brief.' } });
    await click(screen.getByRole('button', { name: 'team.rules.save' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => daemon.sendEvents(event(11, 'rules.updated', { projectId: 'p1', rules: 'Be brief.' })));
    await settle();
    act(() => daemon.sendEvents(event(12, 'rules.updated', { projectId: 'p1', rules: 'Changed on the phone.' })));
    await settle();
    expect(screen.getByText('Changed on the phone.')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'team.rules.edit' }));
    expect(rulesField().value).toBe('Changed on the phone.');
    await click(screen.getByRole('button', { name: 'team.cancel' }));

    // The button's own words don't say what starts again.
    const restart = screen.getByRole('button', { name: 'team.rules.start_new' });
    const described = restart.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)!.textContent);
    expect(described).toEqual(['team.rules.new_session', 'team.rules.new_session_hint']);
    await click(restart);
    expect(daemon.changes()).toMatchObject([
      { call: 'PUT /api/projects/p1/rules', body: { rules: 'Be brief.' } },
      { call: 'POST /api/projects/p1/lead/new-session' },
    ]);
  });

  it('should offer to bring the manual up to date beside the rules', async () => {
    const { brain } = snapshot();
    await openApp('/projects/p1/team', { 'GET /api/projects/p1/snapshot': snapshot({ roles: [lead], brain: { ...brain, manual: 'written' } }) });

    expect(within(screen.getByRole('region', { name: 'team.rules.title' })).getByRole('button', { name: 'manual.renew' })).toBeTruthy();
  });

  it('should jump from the top of the page to the rules', async () => {
    await open([lead]);

    await click(screen.getByRole('button', { name: 'team.rules.title' }));

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'team.rules.title' }));
  });

  it('should keep unsaved rules when their dialog is closed by a stray click, until they are discarded', async () => {
    const { daemon } = await open([lead], undefined, { 'GET /api/projects/p1/snapshot': snapshot({ roles: [lead], rules: 'Be brief.' }) });
    const edit = () => click(screen.getByRole('button', { name: 'team.rules.edit' }));
    await edit();
    fireEvent.change(rulesField(), { target: { value: 'Be brief. Ask first.' } });

    await click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('team.rules.unsaved')).toBeTruthy();
    // What applies is still shown, not what was written.
    expect(screen.getByText('Be brief.')).toBeTruthy();

    await edit();
    expect(rulesField().value).toBe('Be brief. Ask first.');
    // An empty field stays empty while it is open.
    fireEvent.change(rulesField(), { target: { value: '' } });
    expect(rulesField().value).toBe('');
    fireEvent.change(rulesField(), { target: { value: 'Ask first.' } });
    await click(screen.getByRole('dialog'));
    await click(screen.getByRole('button', { name: 'team.rules.discard' }));

    expect(screen.queryByText('team.rules.unsaved')).toBeNull();
    await edit();
    expect(rulesField().value).toBe('Be brief.');
    expect(daemon.changes()).toEqual([]);
  });

  it('should drop unsaved rules on Cancel', async () => {
    await open([lead]);
    await click(screen.getByRole('button', { name: 'team.rules.write' }));
    fireEvent.change(rulesField(), { target: { value: 'Be brief.' } });

    await click(screen.getByRole('button', { name: 'team.cancel' }));

    expect(screen.queryByText('team.rules.unsaved')).toBeNull();
  });

  it('should fold long rules and unfold them', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200);
    await open([lead], undefined, { 'GET /api/projects/p1/snapshot': snapshot({ roles: [lead], rules: 'A long text.' }) });
    const text = screen.getByText('A long text.');
    expect(text.classList).toContain('folded');

    await click(screen.getByRole('button', { name: 'team.rules.show_all' }));
    expect(text.classList).not.toContain('folded');

    await click(screen.getByRole('button', { name: 'team.rules.show_less' }));
    expect(text.classList).toContain('folded');
    vi.restoreAllMocks();
  });

  it('should open the editor from the whole row of a narrow window', async () => {
    setViewport(375);
    await open([lead, role({ bindings: [bound('c1', 'haiku'), { accountId: 'a1', rank: 1, model: null }] })]);

    expect(screen.getByText('team.roles.tap')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'team.card.more' })).toBeNull();
    const row = screen.getByRole('button', { name: /^Developer/ });
    // Only the account that is used.
    expect(row.textContent).toContain('Haiku 5');
    expect(row.textContent).not.toContain('Codex Work');
    await click(row);
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'team.delete.confirm' })).toBeTruthy();
  });

  it('should add a role and edit the rules of a narrow window in dialogs', async () => {
    setViewport(375);
    const { daemon } = await open([lead], undefined, { 'PUT /api/projects/p1/rules': { rules: 'Be brief.' } });
    expect(screen.queryByRole('textbox')).toBeNull();

    // Named by what it is, not by the whole text of the rules.
    const summary = screen.getByRole('button', { name: 'team.rules.title' });
    expect(document.getElementById(summary.getAttribute('aria-describedby')!)!.textContent).toBe('team.rules.empty');
    await click(summary);
    fireEvent.change(screen.getByRole('textbox', { name: 'team.rules.title' }), { target: { value: 'Be brief.' } });
    await click(screen.getByRole('button', { name: 'team.rules.save' }));
    expect(daemon.changes()).toMatchObject([{ call: 'PUT /api/projects/p1/rules', body: { rules: 'Be brief.' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();

    await click(screen.getByRole('button', { name: 'team.add.label' }));
    expect(screen.getByRole('button', { name: 'team.add.library' })).toBeTruthy();
  });
});
