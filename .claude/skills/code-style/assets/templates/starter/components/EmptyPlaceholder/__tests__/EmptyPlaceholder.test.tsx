import { fireEvent, render, screen } from '{{testRenderer}}';
import * as React from 'react';
import { EmptyPlaceholder } from '..';

describe('EmptyPlaceholder', () => {
  it('should render the message', () => {
    render(<EmptyPlaceholder message="nothing here" />);

    expect(screen.getByText('nothing here')).toBeTruthy();
  });

  it('should call the cta action', () => {
    const action = jest.fn();
    render(<EmptyPlaceholder message="m" cta={{ message: 'create', action }} />);

    fireEvent.click(screen.getByText('create'));

    expect(action).toHaveBeenCalledTimes(1);
  });
});
