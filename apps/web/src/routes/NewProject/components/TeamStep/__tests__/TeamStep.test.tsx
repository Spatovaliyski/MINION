import { fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { account } from '../../../../../testing/fixtures';
import { TeamStep } from '..';

const suggestion: TeamStep.Suggestion = {
  team: null,
  isChanged: false,
  isPossible: true,
  hasAnswer: false,
  isLooking: false,
  branch: 'main',
  alias: null,
  onOpen: vi.fn(),
  onDiscard: vi.fn(),
};

const show = (props: Partial<TeamStep.Props> = {}) => {
  const onSubmit = vi.fn();
  render(
    <TeamStep
      projects={[]}
      accounts={[account()]}
      selected="standard"
      copyId={null}
      suggestion={suggestion}
      picks={{}}
      isTooSlow={false}
      isSelfRun={false}
      busy={false}
      onSelect={vi.fn()}
      onCopy={vi.fn()}
      onPick={vi.fn()}
      onBack={vi.fn()}
      onSubmit={onSubmit}
      {...props}
    />,
    { wrapper: ToastProvider },
  );
  return { onSubmit, add: screen.getByRole('button', { name: 'setup.add' }) as HTMLButtonElement };
};

describe('TeamStep', () => {
  it('should hand over an account for each role of the standard team', () => {
    const { add, onSubmit } = show();
    fireEvent.click(add);

    const [wanted] = onSubmit.mock.calls[0]!;
    expect(wanted).toHaveLength(4);
    expect(wanted[0]).toEqual({ name: 'lead', choice: { accountId: 'a1', model: null }, isChosen: false });
    expect(screen.getByText('setup.team_step.one_account')).toBeTruthy();
  });

  it('should not add a suggested team that was never confirmed', () => {
    expect(show({ selected: 'suggest' }).add.disabled).toBe(true);
    expect(screen.getByText('setup.team_step.confirm_first')).toBeTruthy();
  });

  it('should open the suggestion on a press, and not when an arrow key passes by', () => {
    const onOpen = vi.fn();
    show({ suggestion: { ...suggestion, onOpen } });
    const radio = screen.getByRole('radio', { name: /^proposal\.suggest/ });

    fireEvent.click(radio);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: /^setup\.team_step\.standard/ }));
    fireEvent.click(radio, { detail: 1 });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
