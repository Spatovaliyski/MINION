import { render, screen } from '@testing-library/react';
import { ProviderTile } from '..';

describe('ProviderTile', () => {
  it.each(['claude', 'codex'] as const)('should show the logo of %s, which screen readers skip', provider => {
    const { container } = render(<ProviderTile provider={provider} />);

    expect(container.querySelector('svg path')).toBeTruthy();
    expect(container.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    expect(container.firstElementChild!.classList).toContain('md');
  });

  it('should have a small size for a line of text', () => {
    const { container } = render(<ProviderTile provider="claude" size="sm" />);

    expect(container.firstElementChild!.classList).toContain('sm');
  });

  it('should keep the colors of each logo apart where one is there twice', () => {
    const { container } = render(
      <>
        <ProviderTile provider="codex" />
        <ProviderTile provider="codex" />
      </>,
    );

    const ids = [...container.querySelectorAll('linearGradient')].map(({ id }) => id);
    expect(new Set(ids).size).toBe(2);
    expect([...container.querySelectorAll('path[fill^="url"]')].map(path => path.getAttribute('fill'))).toEqual(ids.map(id => `url(#${id})`));
  });

  it('should name the provider to screen readers where asked to', () => {
    render(<ProviderTile provider="codex" label="Codex" />);

    expect(screen.getByRole('img', { name: 'Codex' }).getAttribute('aria-hidden')).toBeNull();
  });
});
