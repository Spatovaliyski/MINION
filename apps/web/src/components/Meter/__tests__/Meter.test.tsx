import { render, screen } from '@testing-library/react';
import { Meter } from '..';

describe('Meter', () => {
  it('should never show more than all or less than nothing', () => {
    render(
      <>
        <Meter label="CPU" pct={130} />
        <Meter label="Memory" pct={-5} text="all free" />
      </>,
    );
    expect(screen.getByRole('progressbar', { name: 'CPU' })).toHaveProperty('value', 100);
    expect(screen.getByRole('progressbar', { name: 'Memory' })).toHaveProperty('value', 0);
    expect(screen.getByText('all free')).toBeTruthy();
  });
});
