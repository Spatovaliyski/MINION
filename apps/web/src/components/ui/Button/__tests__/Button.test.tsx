import { fireEvent, render, screen } from '@testing-library/react';
import { Button } from '..';

describe('Button', () => {
  it('should not submit a form unless asked to', () => {
    render(<Button>go</Button>);

    expect(screen.getByRole('button').getAttribute('type')).toBe('button');
  });

  it('should ignore clicks and say it is busy while loading', () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        go
      </Button>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'go' }));

    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('true');
  });

  it('should set the decision a task waits for apart', () => {
    render(<Button kind="decision">go</Button>);

    expect(screen.getByRole('button').className).toContain('decision');
  });
});
