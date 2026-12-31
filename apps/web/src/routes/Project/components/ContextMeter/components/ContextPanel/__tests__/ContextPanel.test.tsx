import type { ContextPart, ContextUse } from '@orc/contracts';
import { render, screen, within } from '@testing-library/react';
import { ContextPanel } from '..';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => [key.replace('session.context.', ''), ...Object.values(values ?? {})].join(' ') }),
}));

const PARTS: ContextPart[] = [
  { id: 'mcp_tools', kind: 'used', name: 'English name', size: 26_900, items: [{ name: 'orc: get_board', size: 900 }], itemCount: 42 },
  { id: 'messages', kind: 'used', name: 'English name', size: 232_200 },
  { id: 'brand_new', kind: 'used', name: 'Brand new', size: 40_900 },
  { id: 'autocompact_buffer', kind: 'buffer', name: 'English name', size: 33_000 },
  { id: 'free_space', kind: 'free', name: 'English name', size: 67_000 },
  { id: 'mcp_tools_deferred', kind: 'deferred', name: 'English name', size: 100_500 },
];
const FULL: ContextUse = { used: 300_000, window: 400_000, parts: PARTS, compactAt: 367_000 };

const show = (context: ContextUse) => render(<ContextPanel context={context} share={75} providerName="Claude" />);
const rows = () => screen.getAllByRole('list').filter(list => !list.closest('details')).map(list => within(list).getAllByRole('listitem').filter(item => !item.closest('details')).map(item => item.textContent));

describe('ContextPanel', () => {
  it('should list what takes room, the largest first, apart from what is left and what is not loaded', () => {
    show(FULL);

    expect(screen.getByText('used 75')).toBeTruthy();
    expect(screen.getByText('room 300k 400k')).toBeTruthy();
    expect(rows()).toEqual([
      ['part.messages232k58.1%', 'Brand new40.9k10.2%', 'part.mcp_tools4226.9k6.7%orc: get_board900more 41'],
      ['part.free67k16.8%', 'part.buffer33k8.3%'],
      ['part.mcp_tools_deferred101k–'],
    ]);
    expect(screen.queryByText(/^uneven/)).toBeNull();
    expect(screen.getByText('left 67k')).toBeTruthy();
  });

  it('should draw the used and the free parts in the order of the list, each with its name', () => {
    const { container } = show(FULL);

    expect([...container.querySelectorAll('title')].map(title => title.textContent)).toEqual(['part.messages', 'Brand new', 'part.mcp_tools', 'part.free', 'part.buffer']);
  });

  it('should say so when the parts do not add up to the total', () => {
    show({ ...FULL, used: 320_000 });

    expect(screen.getByText('uneven Claude 300k')).toBeTruthy();
  });

  it('should show only the total of a provider that reports no more', () => {
    const { container } = show({ used: 300_000, window: 400_000 });

    expect(screen.getByText('only_total Claude')).toBeTruthy();
    expect(screen.getByText('measured')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    expect(container.textContent).not.toMatch(/left|soon|summarized/);
  });

  it('should say when it was measured and last summarized, and when that is about to happen again', () => {
    const now = Date.now();
    show({ ...FULL, used: 370_000, at: now - 5 * 60_000, compactedAt: now - 3 * 3_600_000 });

    expect(screen.getByText('measured_at 5 min. ago')).toBeTruthy();
    expect(screen.getByText('summarized 3 hr. ago')).toBeTruthy();
    expect(screen.getByText('soon')).toBeTruthy();
  });
});
