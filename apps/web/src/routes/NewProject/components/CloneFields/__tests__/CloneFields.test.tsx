import type { CloneView } from '@orc/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith, type Answers } from '../../../../../testing/daemon';

const view = (o: Partial<CloneView> = {}): CloneView => ({ id: 'c1', folder: 'C:/code/shop', address: 'https://example.com/shop.git', parent: 'C:/code', name: 'shop', state: 'cloning', phase: 'receiving', percent: 40, problem: null, ...o });

const open = async (answers: Answers = {}) => {
  const app = await openApp('/projects/new', { 'GET /api/clone': { clone: null }, 'DELETE /api/clone/c1': { ok: true }, ...answers });
  return app;
};
const chooseClone = async () => {
  fireEvent.click(screen.getByRole('radio', { name: 'setup.source_clone' }));
  await settle();
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const start = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'setup.clone.start' }));
  await settle();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cloning a project', () => {
  it('should name the folder after the address until the owner names it', async () => {
    const { daemon } = await open({ 'POST /api/clone': view() });
    await chooseClone();
    type('setup.clone.address', ' https://example.com/me/tea-shop.git ');
    type('setup.clone.parent', '"C:\\code"');
    expect((screen.getByLabelText('setup.clone.name') as HTMLInputElement).value).toBe('tea-shop');

    await start();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'setup.clone.stop' }));
    expect(daemon.changes()[0]).toEqual({ call: 'POST /api/clone', body: { address: 'https://example.com/me/tea-shop.git', parent: 'C:\\code', name: 'tea-shop' } });
    expect(screen.getByRole('progressbar', { name: 'setup.clone.progress' }).getAttribute('value')).toBe('40');
    expect((screen.getByLabelText('setup.clone.address') as HTMLInputElement).disabled).toBe(true);
  });

  it('should show the running clone when the page is opened, and stop it on request', async () => {
    const { daemon } = await open({ 'GET /api/clone': { clone: view() } });
    expect((screen.getByLabelText('setup.clone.address') as HTMLInputElement).value).toBe('https://example.com/shop.git');
    fireEvent.click(screen.getByRole('button', { name: 'setup.clone.stop' }));
    await settle();

    expect(daemon.changes()).toEqual([{ call: 'DELETE /api/clone/c1', body: undefined }]);
    expect(screen.queryByRole('progressbar', { name: 'setup.clone.progress' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'setup.clone.start' }));
  });

  it('should show a clone that failed while the page was closed, with what was asked for', async () => {
    await open({ 'GET /api/clone': { clone: view({ state: 'failed', percent: null, problem: { reason: 'sign_in', detail: null } }) } });

    expect(screen.getByRole('alert').textContent).toContain('setup.clone.problem.sign_in');
    expect((screen.getByLabelText('setup.clone.parent') as HTMLInputElement).value).toBe('C:/code');
    expect((screen.getByLabelText('setup.clone.name') as HTMLInputElement).value).toBe('shop');

    fireEvent.click(screen.getByRole('radio', { name: 'setup.source_folder' }));
    expect(screen.getByLabelText('setup.folder')).toBeTruthy();
  });

  it('should put a cloned project in the folder field, ready to be added', async () => {
    await open({ 'GET /api/clone': { clone: view({ state: 'done', percent: null }) } });

    expect((screen.getByLabelText('setup.folder') as HTMLInputElement).value).toBe('C:/code/shop');
    expect(screen.getByText('setup.clone.done')).toBeTruthy();
  });

  it('should say beside the field what is wrong with the request, and below it what went wrong later', async () => {
    const { daemon } = await open({ 'POST /api/clone': failWith('invalid', { reason: 'address', detail: null }) });
    await chooseClone();
    type('setup.clone.address', 'ext::calc');
    type('setup.clone.parent', 'C:/code');
    type('setup.clone.name', 'x');
    await start();
    expect(screen.getByText('setup.clone.problem.address')).toBeTruthy();

    daemon.answers['POST /api/clone'] = view({ state: 'failed', percent: null, problem: { reason: 'unreachable', detail: 'no route' } });
    type('setup.clone.address', 'https://example.com/a.git');
    expect(screen.queryByText('setup.clone.problem.address')).toBeNull();
    await start();
    expect(screen.getByRole('alert').textContent).toContain('setup.clone.problem.unreachable');
    expect(screen.getByText('setup.clone.detail')).toBeTruthy();
  });
});
