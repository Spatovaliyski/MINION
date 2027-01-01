import { AUTO_EFFORT, AUTO_MODEL } from '@orc/contracts';
import { render, screen } from '@testing-library/react';
import { account, levels, model } from '../../../testing/fixtures';
import { AccountLine } from '..';

// What goes into a sentence matters here, so the words come with it.
vi.mock('react-i18next', () => {
  const t = (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key);
  return { useTranslation: () => ({ t }) };
});

const CLAUDE = account({ alias: 'Claude Max', provider: 'claude', models: [model('claude-opus', 'Opus', { efforts: levels('high') })] });
const words = (key: string, values: object) => `${key} ${JSON.stringify(values)}`;
const detail = (container: HTMLElement) => container.querySelector('.detail')?.textContent;

describe('AccountLine', () => {
  it.each([
    [{ model: null }, 'team.card.model_usual'],
    [{ model: AUTO_MODEL }, 'team.card.model_auto'],
    [{ model: 'claude-opus' }, words('team.card.model_usual_effort', { model: 'Opus' })],
    [{ model: 'gone' }, words('team.card.model_usual_effort', { model: 'gone' })],
    [{ model: null, effort: 'high' }, words('team.card.model_with_effort', { model: 'team.card.model_usual', level: 'high' })],
    [{ model: AUTO_MODEL, effort: AUTO_EFFORT }, words('team.card.model_with_effort', { model: 'team.card.model_auto', level: 'team.card.effort_auto' })],
    [{ model: 'claude-opus', effort: 'Turbo' }, words('team.card.model_with_effort', { model: 'Opus', level: 'turbo' })],
  ])('should say model and effort: %j', (choice, text) => {
    const { container } = render(<AccountLine account={CLAUDE} choice={choice} />);

    expect(screen.getByText('Claude Max')).toBeTruthy();
    expect(detail(container)).toBe(text);
  });

  it('should name the provider to screen readers, beside a small tile', () => {
    const { container } = render(<AccountLine account={CLAUDE} choice={{ model: null }} />);

    expect(screen.getByRole('img', { name: 'Claude Code' }).classList).toContain('sm');
    expect(container.firstElementChild!.classList).toContain('line');
  });

  it('should show its place in the order and what is in its way', () => {
    const { container } = render(<AccountLine account={CLAUDE} choice={{ model: null }} order={2} trouble="Signed out" />);

    expect(container.querySelector('.order')!.textContent).toBe('2');
    expect(container.querySelector('.order')!.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('Signed out').className).toBe('trouble');
  });

  it('should say that an API key is billed', () => {
    render(<AccountLine account={account({ auth: 'api_key' })} choice={{ model: null }} />);

    expect(screen.getByText('team.account.api_key')).toBeTruthy();
  });

  it('should leave out what only differs from nothing on a narrow card', () => {
    const { container, rerender } = render(<AccountLine account={CLAUDE} choice={{ model: null, effort: 'high' }} variant="compact" />);
    expect(detail(container)).toBe(words('team.card.effort', { level: 'HIGH' }));

    rerender(<AccountLine account={CLAUDE} choice={{ model: 'claude-opus', effort: 'high' }} variant="compact" />);

    expect(detail(container)).toBe(words('team.card.model_with_effort', { model: 'Opus', level: 'high' }));
    expect(container.firstElementChild!.classList).toContain('compact');

    rerender(<AccountLine account={CLAUDE} choice={{ model: 'claude-opus' }} variant="compact" />);

    expect(detail(container)).toBe('Opus');
  });

  it('should put the provider under the name where the rest is set beside it', () => {
    const { container } = render(<AccountLine account={CLAUDE} choice={{ model: 'claude-opus' }} variant="stacked" />);

    expect(detail(container)).toBe('Claude Code');
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.querySelector('.tile')!.classList).toContain('md');
  });

  it('should show only the account where no choice is given', () => {
    const { container } = render(<AccountLine account={CLAUDE} />);

    expect(detail(container)).toBeUndefined();
  });

  it.each([
    ['line', 'circle-alert'],
    ['compact', 'user-x'],
  ] as const)('should say that a role without an account cannot work: %s', (variant, icon) => {
    const { container } = render(<AccountLine variant={variant} className="mine" />);

    const line = screen.getByText('team.card.no_account');
    expect(line.classList).toContain('missing');
    expect(line.classList).toContain('mine');
    expect(container.querySelector('svg')!.getAttribute('class')).toContain(`lucide-${icon}`);
  });
});
