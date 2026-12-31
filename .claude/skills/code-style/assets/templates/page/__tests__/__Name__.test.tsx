import { render, screen } from '{{testRenderer}}';
import * as React from 'react';
import { __Name__ } from '..';

let hookState: {
  __entities__: Record<string, { id: string; name: string }>;
  loading: boolean;
  error: boolean;
};

jest.mock('hooks/use__Entities__', () => ({
  use__Entities__: () => hookState,
}));

jest.mock('{{router}}', () => ({
  ...(jest.requireActual('{{router}}') as object),
  useParams: () => ({ scopeId: 'scope' }),
}));

describe('__Name__', () => {
  beforeEach(() => {
    hookState = { __entities__: {}, loading: false, error: false };
  });

  it('should render the empty state when there is nothing', () => {
    render(<__Name__ />);

    expect(screen.getByText('__name-kebab__.empty')).toBeTruthy();
  });

  it('should render the error state when the read failed', () => {
    hookState = { ...hookState, error: true };

    render(<__Name__ />);

    expect(screen.getByText('__name-kebab__.error')).toBeTruthy();
  });

  it('should list items sorted by name', () => {
    hookState = {
      ...hookState,
      __entities__: { b: { id: 'b', name: 'beta' }, a: { id: 'a', name: 'alpha' } },
    };

    render(<__Name__ />);

    const items = screen.getAllByRole('listitem').map(li => li.textContent);
    expect(items).toEqual(['alpha', 'beta']);
  });
});
