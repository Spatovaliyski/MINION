import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { MemoryRouter } from 'react-router';
import { RemoveProject } from '..';
import { failWith, installDaemon } from '../../../testing/daemon';
import { project } from '../../../testing/fixtures';

const setup = (answer: unknown) => {
  const daemon = installDaemon({ 'DELETE /api/projects/p1': answer });
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <ToastProvider>
        <RemoveProject project={project()} open onClose={onClose} />
      </ToastProvider>
    </MemoryRouter>,
  );
  return { daemon, onClose };
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RemoveProject', () => {
  it('should remove nothing when it is cancelled', () => {
    const { daemon, onClose } = setup({ ok: true });

    press('projectSettings.cancel');

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(daemon.changes()).toEqual([]);
  });

  it('should close once the project is removed', async () => {
    const { daemon, onClose } = setup({ ok: true });

    press('projectSettings.remove.action');

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/projects/p1' }]);
  });

  it('should stay open and say why when an agent is still working', async () => {
    const { onClose } = setup(failWith('busy'));

    press('projectSettings.remove.action');

    expect(await screen.findByText('errors.code.busy')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
