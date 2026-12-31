import type { MergePolicy } from '@orc/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { project, task } from '../../../testing/fixtures';
import { ReviewSwitch } from '..';

const environment = vi.hoisted(() => ({ isLocal: true as boolean | null, isDemo: false }));
vi.mock('hooks/useEnvironment', () => ({ useEnvironment: () => environment }));

const show = (mergePolicy: MergePolicy, checked: boolean, o: Partial<ReviewSwitch.Props> = {}) => {
  const onChange = vi.fn();
  render(<ReviewSwitch project={project({ mergePolicy })} checked={checked} onChange={onChange} {...o} />);
  return { onChange, control: screen.getByRole<HTMLInputElement>('switch') };
};
const named = (name: string, description?: string) => screen.queryByRole('switch', { name: `task.review.${name}`, ...(description && { description: `task.review.${description}` }) });

describe('ReviewSwitch', () => {
  beforeEach(() => {
    environment.isLocal = true;
  });

  it('should say what the review costs while it is on, and who reviews while it is off', () => {
    const { control, onChange } = show('manual', true);
    expect(named('manager', 'cost')).toBe(control);
    fireEvent.click(control);
    expect(onChange).toHaveBeenCalledWith(false);
    cleanup();
    show('manual', false);
    expect(named('manager', 'yours')).not.toBeNull();
  });

  it('should be a row of a group where asked, with what more there is to say', () => {
    const { control } = show('manual', true, { row: { note: 'Counts at once.' } });

    expect(screen.getByText('task.review.cost. Counts at once.').id).toBe(control.getAttribute('aria-describedby'));
    expect(named('manager')).toBe(control);
  });

  it('should not claim a review by the Manager where work merges by itself', () => {
    show('auto', true);
    expect(named('without', 'unreviewed')).not.toBeNull();
  });

  it('should name the Manager for a report, and where there are no checks to rely on', () => {
    show('auto', true, { kind: 'report' });
    expect(named('manager')).not.toBeNull();
    cleanup();
    show('auto', true, { project: project({ mergePolicy: 'auto', config: { found: true, gates: [], hash: null, error: null } }) });
    expect(named('manager')).not.toBeNull();
  });

  it.each([
    ['without a change', { headSha: null }],
    ['with a change to a protected file', { flags: [{ kind: 'protected' as const, path: '.env' }] }],
    ['that the owner declined', { lastError: 'declined' }],
  ])('should name the Manager for a result %s, which never merges by itself', (_what, change) => {
    const result = { state: 'review' as const, headSha: 'a'.repeat(40) as never, flags: [], lastError: null };
    show('auto', true, { task: task({ ...result, ...change }) });
    expect(named('manager', 'cost')).not.toBeNull();
  });

  it('should let a phone go back to what is saved while the form is not sent', () => {
    environment.isLocal = false;
    expect(show('lead', false, { saved: true }).control.disabled).toBe(false);
  });

  it.each([
    ['manual', false],
    ['lead', true],
    ['auto', true],
  ] as const)('should keep a phone from giving up the own review where work could then merge without it (%s)', (policy, locked) => {
    environment.isLocal = false;
    expect(show(policy, false).control.disabled).toBe(locked);
  });
});
