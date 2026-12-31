import { MANUAL_TASK, type BrainStatus } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { snapshot } from '../../../testing/fixtures';
import { ManualRow } from '..';

const openTask = vi.hoisted(() => vi.fn());
vi.mock('hooks/useFilledTask', () => ({ useFilledTask: () => openTask }));

const show = (manual: BrainStatus['manual']) => {
  const data = snapshot();
  return render(<ManualRow data={{ project: data.project, brain: { ...data.brain, manual } }} />);
};

describe('ManualRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['missing', 'manual.write', 'manual.missing_hint'],
    ['written', 'manual.renew', 'manual.written_hint'],
  ] as const)('should open the task when the manual is %s', (manual, name, description) => {
    show(manual);
    fireEvent.click(screen.getByRole('button', { name, description }));

    expect(openTask).toHaveBeenCalledWith(MANUAL_TASK);
  });

  it.each([['no_code'], [undefined]] as const)('should offer nothing when it is %s', manual => {
    expect(show(manual).container.innerHTML).toBe('');
  });
});
