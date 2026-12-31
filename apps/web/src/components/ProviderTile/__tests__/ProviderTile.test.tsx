import { render, screen } from '@testing-library/react';
import { ProviderTile } from '..';

describe('ProviderTile', () => {
  it.each([
    ['claude', 'asterisk'],
    ['codex', 'terminal'],
  ] as const)('should mark %s with its own glyph, which screen readers skip', (provider, icon) => {
    const { container } = render(<ProviderTile provider={provider} />);

    expect(container.querySelector('svg')!.getAttribute('class')).toContain(`lucide-${icon}`);
    expect(container.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    expect(container.firstElementChild!.classList).toContain('md');
  });

  it('should have a small size for a line of text', () => {
    const { container } = render(<ProviderTile provider="claude" size="sm" />);

    expect(container.firstElementChild!.classList).toContain('sm');
    expect(container.querySelector('svg')!.getAttribute('width')).toBe('12');
  });

  it('should name the provider to screen readers where asked to', () => {
    render(<ProviderTile provider="codex" label="Codex" />);

    expect(screen.getByRole('img', { name: 'Codex' }).getAttribute('aria-hidden')).toBeNull();
  });
});
