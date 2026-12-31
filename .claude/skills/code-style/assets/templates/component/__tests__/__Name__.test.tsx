import { fireEvent, render, screen } from '{{testRenderer}}';
import * as React from 'react';
import { __Name__ } from '..';

const setup = (props: Partial<__Name__.Props> = {}) => {
  const primary = { label: 'save', action: jest.fn() };
  render(<__Name__ title="title" primary={primary} {...props} />);
  return { primary };
};

describe('__Name__', () => {
  it('should render the title', () => {
    setup();

    expect(screen.getByText('title')).toBeTruthy();
  });

  it('should call the primary action on click', () => {
    const { primary } = setup();

    fireEvent.click(screen.getByText('save'));

    expect(primary.action).toHaveBeenCalledTimes(1);
  });

  it('should not render the secondary action when absent', () => {
    setup();

    expect(screen.queryByText('cancel')).toBeNull();
  });
});
