import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { Group } from '..';

describe('Group', () => {
  it('should be a section named by its title', () => {
    render(
      <Group title="Merging" description="Protected files always need you." actions={<button type="button">Turn on</button>}>
        <div>a row</div>
      </Group>,
    );

    const section = screen.getByRole('region', { name: 'Merging' });
    expect(screen.getByRole('heading', { level: 2, name: 'Merging' }).getAttribute('tabindex')).toBeNull();
    expect(section.textContent).toContain('Protected files always need you.');
    expect(section.querySelector('.card')?.textContent).toBe('a row');
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy();
  });

  it('should be only a card without a title, description or actions', () => {
    const { container } = render(
      <Group className="mine">
        <div>a row</div>
      </Group>,
    );

    expect(screen.queryByRole('heading')).toBeNull();
    expect(container.querySelector('.header')).toBeNull();
    expect(container.querySelector('section')?.getAttribute('aria-labelledby')).toBeNull();
    expect(container.querySelector('section')?.className).toContain('mine');
  });

  it('should keep its actions without a title', () => {
    render(<Group actions={<button type="button">Add</button>} />);

    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('should let its title be pointed at and take the focus', () => {
    const titleRef = React.createRef<HTMLHeadingElement>();
    render(<Group title="Project rules" titleId="rules" titleRef={titleRef} />);

    titleRef.current!.focus();

    expect(document.activeElement).toBe(document.getElementById('rules'));
    expect(screen.getByRole('region', { name: 'Project rules' })).toBeTruthy();
  });
});
