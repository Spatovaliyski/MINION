import type { FirstCommitPreview } from '@orc/contracts';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { failWith, installDaemon } from '../../../../testing/daemon';
import { useFirstCommit } from '../useFirstCommit';

const PREVIEW = 'POST /api/first-commit/preview';
const preview = (fingerprint: string): FirstCommitPreview => ({ folder: 'C:/code/shop', fingerprint, files: { count: 1, bytes: 2, paths: ['a.js'] }, leftOut: [] });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useFirstCommit', () => {
  it('should commit what was shown, and show the new list when the files have changed', async () => {
    const daemon = installDaemon({ [PREVIEW]: preview('one'), 'POST /api/first-commit': failWith('stale', { reason: 'changed', repositories: [] }) });
    const { result } = renderHook(() => useFirstCommit('C:/code/shop'), { wrapper: ToastProvider });
    await waitFor(() => expect(result.current.preview?.fingerprint).toBe('one'));

    daemon.answers[PREVIEW] = preview('two');
    await act(async () => expect(await result.current.make(false)).toBe(false));
    expect(result.current.problem?.reason).toBe('changed');
    await waitFor(() => expect(result.current.preview?.fingerprint).toBe('two'));

    daemon.answers['POST /api/first-commit'] = { ok: true };
    await act(async () => expect(await result.current.make(true)).toBe(true));
    expect(daemon.changes().at(-1)?.body).toEqual({ rootPath: 'C:/code/shop', fingerprint: 'two', includeLarge: true });
  });

  it('should say what Git said, and claim nothing about the folder when no answer says', async () => {
    const daemon = installDaemon({ [PREVIEW]: preview('one'), 'POST /api/first-commit': failWith('internal', { reason: 'commit_failed', repositories: [], detail: 'no room' }) });
    const { result } = renderHook(() => useFirstCommit('C:/code/shop'), { wrapper: ToastProvider });
    await waitFor(() => expect(result.current.preview).not.toBeNull());

    await act(async () => void (await result.current.make(false)));
    expect(result.current.problem).toMatchObject({ reason: 'commit_failed', detail: 'no room' });

    daemon.answers['POST /api/first-commit'] = failWith('busy');
    await act(async () => void (await result.current.make(false)));
    expect(result.current.problem).toEqual({ reason: 'unconfirmed' });
  });

  it('should say why a folder cannot become a repository', async () => {
    installDaemon({ [PREVIEW]: failWith('rule_broken', { reason: 'private_folder', repositories: [] }) });
    const { result } = renderHook(() => useFirstCommit('C:/'), { wrapper: ToastProvider });
    await waitFor(() => expect(result.current.problem?.reason).toBe('private_folder'));
    expect(result.current.preview).toBeNull();
    expect(result.current.loading).toBe(false);
  });
});
