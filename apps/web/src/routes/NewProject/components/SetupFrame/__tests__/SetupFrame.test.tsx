import { render, screen } from '@testing-library/react';
import { installDaemon } from '../../../../../testing/daemon';
import { SetupFrame } from '..';

vi.mock('components/AppMenu', () => ({ AppMenu: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('components/DemoMark', () => ({ DemoMark: () => null }));
vi.mock('components/ConnectionNotice', () => ({ ConnectionNotice: () => null }));

beforeEach(() => {
  installDaemon({});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SetupFrame', () => {
  it('should mark the step you are on and the ones behind it', () => {
    render(
      <SetupFrame steps={['computer', 'account', 'project']} current="account">
        <p>The question</p>
      </SetupFrame>,
    );

    const [computer, account, project] = screen.getAllByRole('listitem');
    expect(account!.getAttribute('aria-current')).toBe('step');
    expect(computer!.textContent).toContain('setup.steps.done');
    expect(project!.textContent).toContain('3');
    expect(screen.getByRole('main').textContent).toContain('The question');
  });
});
