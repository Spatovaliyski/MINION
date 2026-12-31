import { act, renderHook } from '@testing-library/react';
import { project } from '../../../../testing/fixtures';
import { useProjectDraft } from '../useProjectDraft';

const open = () => renderHook(view => useProjectDraft(view), { initialProps: project({ name: 'demo', maxTurnsPerHour: 30, mergePolicy: 'manual' }) });

describe('useProjectDraft', () => {
  it('should hold only what differs from the project', () => {
    const { result } = open();
    expect(result.current.changed).toEqual([]);

    act(() => result.current.setName('demo '));
    act(() => result.current.setTurns('12'));
    act(() => result.current.setPolicy('manual'));

    expect(result.current.name).toBe('demo ');
    expect(result.current.changed).toEqual(['turns']);
    expect(result.current.change).toEqual({ maxTurnsPerHour: 12 });
  });

  it.each(['', '0', '1001', '2.5'])('should not accept "%s" turns', turns => {
    const { result } = open();

    act(() => result.current.setTurns(turns));

    expect(result.current.changed).toEqual(['turns']);
    expect(result.current.isValid).toBe(false);
  });

  it('should drop a draft once the project has its value, and keep the others', () => {
    const { result, rerender } = open();
    act(() => result.current.setName('shop '));
    act(() => result.current.setTurns('12'));

    rerender(project({ name: 'shop', maxTurnsPerHour: 30 }));

    expect(result.current.name).toBe('shop');
    expect(result.current.changed).toEqual(['turns']);

    act(() => result.current.discard());
    expect(result.current.turns).toBe('30');
    expect(result.current.changed).toEqual([]);
  });
});
