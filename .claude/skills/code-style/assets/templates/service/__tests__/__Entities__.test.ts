import { __Entities__Service } from '../__Entities__';

// Make the base client's call a pass-through so the test sees what the
// service builds and what it returns.
const transport = jest.fn();
jest.mock('{{apiBaseModule}}', () => ({
  ...(jest.requireActual('{{apiBaseModule}}') as object),
  {{apiBase}}: class {
    // adapt to the project's call idiom
    protected call = transport;
  },
}));

const wire = (overrides: object = {}) => ({
  id: 'id-1',
  display_name: 'first',
  status: 'ACTIVE',
  created_at: { seconds: 10 },
  ...overrides,
});

describe('__Entities__Service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should map the wire response to domain __entities__', async () => {
    transport.mockResolvedValue([wire()]);

    const result = await new __Entities__Service().list('scope');

    expect(result).toEqual([
      { id: 'id-1', name: 'first', status: 'active', createdAtEpochSeconds: 10 },
    ]);
  });

  it('should let errors propagate to the caller', async () => {
    transport.mockRejectedValue({ code: 7 });

    await expect(new __Entities__Service().list('scope')).rejects.toEqual({ code: 7 });
  });
});
