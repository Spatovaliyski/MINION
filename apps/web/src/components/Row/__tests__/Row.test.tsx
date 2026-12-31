import { render, screen } from '@testing-library/react';
import { Row } from '..';

describe('Row', () => {
  it('should show the label and hint beside the control', () => {
    render(
      <Row label="Full access" hint="Off. Agents ask you first." hintId="access-hint" className="mine">
        <button type="button">Turn on</button>
      </Row>,
    );

    expect(screen.getByText('Full access').tagName).toBe('SPAN');
    expect(screen.getByText('Off. Agents ask you first.').id).toBe('access-hint');
    expect(screen.getByRole('button', { name: 'Turn on' }).parentElement?.className).toContain('control');
  });

  it('should name its field with the label', () => {
    render(
      <Row label="Agent turns per hour" htmlFor="turns">
        <input id="turns" defaultValue="30" />
      </Row>,
    );

    expect(screen.getByLabelText('Agent turns per hour')).toBeTruthy();
  });

  it('should leave out the hint and the control where there are none', () => {
    const { container } = render(<Row label="Name" />);

    expect(container.querySelector('.hint')).toBeNull();
    expect(container.querySelector('.control')).toBeNull();
  });
});
