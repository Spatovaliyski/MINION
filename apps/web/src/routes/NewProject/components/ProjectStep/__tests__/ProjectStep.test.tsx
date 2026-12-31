import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { useProjectForm } from '../../../hooks/useProjectForm';
import { installDaemon } from '../../../../../testing/daemon';
import { ProjectStep } from '..';

vi.mock('hooks/useEnvironment', () => ({ useEnvironment: () => ({ isLocal: true, isDemo: false }) }));

function Harness(props: Partial<ProjectStep.Props>) {
  const form = useProjectForm(() => {});
  return <ProjectStep form={form} foundBranch={null} problem={null} checking={false} onContinue={() => {}} {...props} />;
}
const show = (props: Partial<ProjectStep.Props> = {}) => {
  installDaemon({ 'GET /api/clone': { clone: null } });
  return render(<Harness {...props} />, { wrapper: ToastProvider });
};
const next = () => screen.getByRole('button', { name: 'setup.next' }) as HTMLButtonElement;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProjectStep', () => {
  it('should wait for a folder before it continues', () => {
    const onContinue = vi.fn();
    show({ onContinue });
    expect(next().disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('setup.folder'), { target: { value: 'C:/code/shop' } });
    fireEvent.click(next());

    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('should say that a repository was found, and not while something is wrong with the folder', () => {
    show({ foundBranch: 'main' });
    expect(screen.getByText('setup.repository_found')).toBeTruthy();

    cleanup();
    show({ foundBranch: 'main', problem: { reason: 'folder', repositories: [] } });
    expect(screen.queryByText('setup.repository_found')).toBeNull();
    expect(screen.getByText('setup.problem.folder')).toBeTruthy();
  });

  it('should show a missing branch beside its field', () => {
    show({ foundBranch: 'main', problem: { reason: 'no_branch', repositories: [] } });

    expect(screen.getByLabelText('setup.branch').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('setup.folder').getAttribute('aria-invalid')).not.toBe('true');
  });
});
