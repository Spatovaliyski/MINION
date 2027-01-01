import { DIRECT_ROLE, type ProjectMode, type Role } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import type { Answers } from '../../../../../testing/daemon';
import { account, event, levels, message, model, overview, project, question, role, session, snapshot } from '../../../../../testing/fixtures';
import { pickModel } from '../../../../../testing/modelMenu';

const work = account({ models: [model('gpt', 'GPT', { isDefault: true, efforts: levels('low', 'high') }), model('mini', 'Mini')] });
const claude = account({ id: 'a2', alias: 'Claude Work', provider: 'claude' });
const bindings: Role['bindings'] = [{ accountId: 'a1', rank: 0, model: null, effort: 'high' }];
const lead = role({ bindings });
const developer = role({ name: 'developer', title: 'Developer', access: 'write', bindings });
const tester = role({ name: 'tester', title: 'Tester', access: 'write', bindings, active: false });
const direct = role({ name: DIRECT_ROLE, title: 'Agent', access: 'write', reportsTo: 'owner', bindings });

const PATCH = 'PATCH /api/projects/p1';
const SEND = 'POST /api/projects/p1/messages';
const setup = (mode: ProjectMode = 'team', address = '/projects/p1', answers: Answers = {}) => {
  const views = { roles: [lead, developer, tester], direct: mode === 'direct' ? direct : null, project: project({ mode }) };
  return openApp(address, {
    'GET /api/projects/p1/snapshot': snapshot(views),
    'GET /api/overview': overview({ projects: [views.project], accounts: [work, claude], sessions: [session()] }),
    [PATCH]: project({ mode: 'direct' }),
    [SEND]: message(),
    ...answers,
  });
};
const mode = (name: 'team' | 'direct') => screen.getByRole<HTMLInputElement>('radio', { name: `chatSetup.${name}` });
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'composer.label' });
const unfoldTeam = () => {
  fireEvent.click(screen.getByRole('button', { name: /chatSetup\.members/ }));
  return within(screen.getByRole('list', { name: 'chatSetup.team' }));
};
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('ChatSetup', () => {
  it('should change from the team to an agent alone, and take unsent text along', async () => {
    const { daemon } = await setup();
    expect(mode('team').checked).toBe(true);
    fireEvent.change(input(), { target: { value: 'Fix the login' } });

    fireEvent.click(mode('direct'));
    await settle();
    expect(daemon.changes()).toMatchObject([{ call: PATCH, body: { mode: 'direct' } }]);
    act(() =>
      daemon.sendEvents(
        event(11, 'roles.updated', { projectId: 'p1', roles: [lead, developer, tester], direct }),
        event(12, 'project.updated', { project: project({ mode: 'direct' }) }),
      ),
    );
    await settle();

    expect(mode('direct').checked).toBe(true);
    expect(heading()).toBe('session.direct');
    expect(input().value).toBe('Fix the login');
    // Without a team there is nobody else to ask.
    expect(screen.queryByRole('button', { name: /^composer\.ask\./ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'composer.send' }));
    await settle();
    expect(daemon.changes().at(-1)).toMatchObject({ call: SEND, body: { to: `role:${DIRECT_ROLE}`, body: 'Fix the login' } });
  });

  it('should have whom to ask in its row, before the switch and the members', async () => {
    await setup();
    const ask = screen.getByRole('button', { name: /^composer\.ask\./ });
    const members = screen.getByRole('button', { name: /chatSetup\.members/ });

    expect(ask.compareDocumentPosition(mode('team'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(mode('team').compareDocumentPosition(members)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(members.parentElement!.contains(ask)).toBe(true);
  });

  it('should keep whom to ask by the message box where a question hides the switch', async () => {
    window.matchMedia = (query: string) => ({ matches: query.includes('max-height'), media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    await setup('team', '/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ roles: [lead, developer], questions: [question()] }) });

    const asks = screen.getAllByRole('button', { name: /^composer\.ask\./ });
    expect(asks).toHaveLength(1);
    expect(asks[0]!.closest('fieldset')).toBeNull();
    expect(asks[0]!.parentElement!.parentElement!.nextElementSibling).toBe(input().closest('form'));
  });

  it('should not let the recipient change while a message is on its way', async () => {
    await setup('team', '/projects/p1', { [SEND]: () => new Promise<Response>(() => {}) });
    const ask = () => screen.getByRole<HTMLButtonElement>('button', { name: /^composer\.ask\./ });
    fireEvent.change(input(), { target: { value: 'Hi' } });
    expect(ask().disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'composer.send' }));
    await settle();
    expect(ask().disabled).toBe(true);
  });

  it('should stay with the team when the choice fails', async () => {
    await setup('team', '/projects/p1', { [PATCH]: () => new Response('', { status: 500 }) });
    fireEvent.click(mode('direct'));
    await settle();

    expect(mode('team').checked).toBe(true);
    expect(heading()).toBe('Manager');
  });

  it('should switch a member off, and say how many work', async () => {
    const { daemon } = await setup('team', '/projects/p1', { 'PUT /api/projects/p1/roles/developer': developer });
    const team = unfoldTeam();
    // In the chat, which stays in use beside it.
    expect(screen.queryByRole('dialog')).toBeNull();

    // The Manager is always on.
    expect(team.getAllByRole<HTMLInputElement>('switch').map(({ checked }) => checked)).toEqual([true, false]);
    fireEvent.click(team.getAllByRole('switch')[0]!);
    await settle();
    expect(daemon.changes()).toMatchObject([{ body: { title: 'Developer', active: false, bindings } }]);
  });

  it('should save another model at once, without an effort that it does not have', async () => {
    const { daemon } = await setup('team', '/projects/p1', { 'PUT /api/projects/p1/roles/developer': developer });
    const member = within(unfoldTeam().getByRole('group', { name: 'Developer' }));

    pickModel(member.getByRole('button', { name: /^team\.editor\.model_of/ }), 'Mini');
    await settle();
    fireEvent.change(member.getByRole('combobox', { name: 'team.editor.effort_of' }), { target: { value: 'low' } });
    await settle();
    expect(daemon.changes().map(({ body }) => (body as Role).bindings)).toEqual([
      [{ accountId: 'a1', rank: 0, model: 'mini' }],
      [{ accountId: 'a1', rank: 0, model: null, effort: 'low' }],
    ]);
    // Whether it works is not part of this choice.
    expect(daemon.changes()[0]?.body).not.toHaveProperty('active');
  });

  it('should choose the account of the agent, and offer it no team', async () => {
    const { daemon } = await setup('direct', '/projects/p1', { [`PUT /api/projects/p1/roles/${DIRECT_ROLE}`]: direct });
    expect(screen.queryByRole('button', { name: /chatSetup\.members/ })).toBeNull();

    // Nothing has to be opened first.
    fireEvent.change(screen.getByRole('combobox', { name: 'chatSetup.account_of' }), { target: { value: 'a2' } });
    await settle();
    expect(daemon.changes()).toMatchObject([{ body: { bindings: [{ accountId: 'a2', rank: 0, model: null }, { accountId: 'a1', rank: 1 }] } }]);
  });
});

it('should still be unfolded on the next visit', async () => {
  const { unmount } = await setup();
  expect(screen.queryByRole('list', { name: 'chatSetup.team' })).toBeNull();
  unfoldTeam();
  unmount();
  await setup();
  expect(screen.getByRole('list', { name: 'chatSetup.team' })).toBeTruthy();
});

describe('the addresses of the two chats', () => {
  it('should keep the Manager in reach while the chat is the agent’s, and the other way round', async () => {
    const { router } = await setup('direct', '/projects/p1/roles/lead');
    expect(heading()).toBe('Manager');
    expect(mode('team').checked).toBe(true);

    // The project is on the agent already, so there is nothing to save.
    fireEvent.click(mode('direct'));
    await settle();
    expect(router.state.location.pathname).toBe('/projects/p1');
    expect(heading()).toBe('session.direct');
  });

  it('should open what a notice is about on the way to the shared address', async () => {
    const { router } = await setup('team', '/projects/p1/roles/lead?needs=lead%3Ap1');
    expect(screen.getByRole('dialog', { name: 'needs.title' })).toBeTruthy();
    expect(router.state.location.pathname + router.state.location.search).toBe('/projects/p1');
  });

  it('should be one per conversation', async () => {
    const { router } = await setup('direct', `/projects/p1/roles/${DIRECT_ROLE}`);
    expect(router.state.location.pathname).toBe('/projects/p1');
    expect(heading()).toBe('session.direct');
  });

  it('should not write to a role that is switched off', async () => {
    await setup('team', '/projects/p1/roles/tester');
    expect(screen.getByText('chatSetup.off')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'composer.label' })).toBeNull();
  });
});
