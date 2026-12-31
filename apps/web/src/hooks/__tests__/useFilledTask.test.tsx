import { act, renderHook } from '@testing-library/react';
import { DraftsProvider, useDraftStore } from 'hooks/useDraft';
import { filledDraftOf, wantsNewTask } from 'utils/paths';
import { useFilledTask } from '../useFilledTask';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router', () => ({ useNavigate: () => navigate }));

const fill = { title: 'Manual', brief: 'Write it', acceptance: 'It is short' };
const setup = () => renderHook(() => ({ openTask: useFilledTask('p1'), drafts: useDraftStore() }), { wrapper: DraftsProvider }).result;

describe('useFilledTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should open the board's form with a draft of its own", () => {
    const result = setup();
    act(() => result.current.openTask(fill));

    const [address, { state }] = navigate.mock.calls[0]!;
    const key = filledDraftOf(state);
    expect(address).toBe('/projects/p1/board');
    expect(wantsNewTask(state)).toBe(true);
    expect(['title', 'brief', 'acceptance'].map(name => result.current.drafts.text(`${key}:${name}`))).toEqual(['Manual', 'Write it', 'It is short']);
    expect(result.current.drafts.text('new-task:p1:brief')).toBe('');
  });

  it('should not write over what was changed in it', () => {
    const result = setup();
    act(() => result.current.openTask(fill));
    const key = filledDraftOf(navigate.mock.calls[0]![1].state);
    act(() => result.current.drafts.setText(`${key}:brief`, 'Mine'));
    act(() => result.current.openTask(fill));

    expect(result.current.drafts.text(`${key}:brief`)).toBe('Mine');
  });
});
