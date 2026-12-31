import type { FirstCommitPreview } from '@orc/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { failWith } from '../../../../../testing/daemon';
import { project } from '../../../../../testing/fixtures';

const preview: FirstCommitPreview = {
  folder: 'C:/code/shop',
  fingerprint: 'abc',
  files: { count: 3, bytes: 10, paths: ['app.js'] },
  leftOut: [
    { why: 'secret', count: 1, bytes: 0, paths: ['.env'] },
    { why: 'large', count: 1, bytes: 20_000_000, paths: ['video.bin'] },
  ],
};

const CHECK = 'POST /api/projects/check';
/** Longer than the page waits after the last key. */
const checked = () => settle(600);

const openAt = async ({ shown = preview, reason = 'no_repository' } = {}) => {
  let isRepository = false;
  const app = await openApp('/projects/new', {
    [CHECK]: () => (isRepository ? { rootPath: 'C:/code/shop', branch: 'main' } : failWith('rule_broken', { reason, repositories: [] })()),
    'POST /api/projects': project({ id: 'p2' }),
    'POST /api/first-commit/preview': shown,
    'POST /api/first-commit': () => {
      isRepository = true;
      return { ok: true };
    },
    'GET /api/projects/p2/roles': { roles: [{ name: 'lead', bindings: [] }] },
  });
  const click = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await settle();
  };
  fireEvent.change(screen.getByLabelText('setup.folder'), { target: { value: 'C:/code/shop' } });
  await checked();
  await click(reason === 'no_commit' ? 'setup.make_commit' : 'setup.make_repository');
  return { ...app, click };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FirstCommit', () => {
  it('should show what is committed and left out, and commit only after a yes', async () => {
    const { daemon, click } = await openAt();
    expect(screen.getByText('app.js')).toBeTruthy();
    expect(screen.getByText('.env')).toBeTruthy();
    expect(screen.getByText('video.bin')).toBeTruthy();
    expect(daemon.changes().map(({ call }) => call)).toEqual([CHECK, 'POST /api/first-commit/preview']);

    fireEvent.click(screen.getByRole('switch', { name: 'setup.commit.include_large' }));
    expect(screen.queryByText('setup.commit.left_out.large')).toBeNull();
    await click('setup.commit.confirm');
    await checked();

    expect(daemon.changes()[2]).toEqual({ call: 'POST /api/first-commit', body: { rootPath: 'C:/code/shop', fingerprint: 'abc', includeLarge: true } });
    // The folder is read again, and nothing is added before its button.
    expect(daemon.changes().slice(3).map(({ call }) => call)).toEqual([CHECK]);
    expect(screen.getByRole('button', { name: 'setup.open' })).toBeTruthy();
  });

  it('should change nothing when the owner cancels', async () => {
    const { daemon, click } = await openAt();
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'setup.commit.title' }));
    await click('setup.commit.cancel');

    expect(screen.queryByText('app.js')).toBeNull();
    expect(daemon.changes()).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'setup.make_repository' }));
  });

  it('should offer the first commit for a repository that has none', async () => {
    await openAt({ reason: 'no_commit' });
    expect(screen.getByText('app.js')).toBeTruthy();
  });

  it('should let the owner see every name of a long list', async () => {
    const paths = Array.from({ length: 250 }, (_, index) => `file-${index}.js`);
    const { click } = await openAt({ shown: { ...preview, files: { count: 250, bytes: 1, paths }, leftOut: [] } });
    expect(screen.queryByText('file-249.js')).toBeNull();

    await click('setup.commit.show_all');
    expect(screen.getByText('file-249.js')).toBeTruthy();
    expect(screen.queryByText('setup.commit.more')).toBeNull();
  });

  it('should add nothing when the owner has turned to another folder while the commit was made', async () => {
    const { daemon } = await openAt();
    fireEvent.click(screen.getByRole('button', { name: 'setup.commit.confirm' }));
    fireEvent.change(screen.getByLabelText('setup.folder'), { target: { value: 'C:/code/other' } });
    await settle();

    expect(daemon.changes().map(({ call }) => call)).toEqual([CHECK, 'POST /api/first-commit/preview', 'POST /api/first-commit']);
  });
});
