import { render, screen, within } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { settle } from '../../../../../testing/app';
import { installDaemon } from '../../../../../testing/daemon';
import { project } from '../../../../../testing/fixtures';
import { Access } from '..';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Access', () => {
  it('should hold the approvals, the allowed commands and the copied files under one title', async () => {
    installDaemon({ 'GET /api/projects/p1/command-rules': { rules: [] } });
    render(
      <ToastProvider>
        <Access titleId="access" project={project()} isLocal busy={false} onCopyFiles={vi.fn()} />
      </ToastProvider>,
    );
    await settle();

    const access = within(screen.getByRole('region', { name: 'projectSettings.access.title' }));
    for (const name of ['approvals.title', 'projectSettings.commands.title', 'projectSettings.copy.title']) {
      expect(access.getByRole('group', { name })).toBeTruthy();
    }
    expect(access.getByText('projectSettings.commands.none')).toBeTruthy();
  });
});
