import { render, screen } from '@testing-library/react';
import { Page } from '..';

describe('Page', () => {
  it('should show its content and keep the attributes it is given', () => {
    render(
      <Page role="status" aria-label="Loading">
        content
      </Page>,
    );

    expect(screen.getByRole('status', { name: 'Loading' }).textContent).toBe('content');
  });
});
