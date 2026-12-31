import { loadPositions, MAX_NODES, MAX_PROJECTS, savePositions } from '../positions';

const at = (x: number, count = 1) => ({ version: 1 as const, nodes: Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${i}`, [x, i] as const])) });
const KEY = 'minion.brain-positions';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saved positions', () => {
  it('should come back per project, in whole numbers', () => {
    savePositions('p1', at(1.4));
    savePositions('p2', at(20.6));

    expect(loadPositions('p1')).toEqual({ version: 1, nodes: { n0: [1, 0] } });
    expect(loadPositions('p2')).toEqual({ version: 1, nodes: { n0: [21, 0] } });
    expect(loadPositions('p3')).toBeNull();
  });

  it('should replace what a project had', () => {
    savePositions('p1', at(1));
    savePositions('p1', at(2));

    expect(loadPositions('p1')?.nodes).toEqual({ n0: [2, 0] });
  });

  it('should stay bounded, forgetting the project not seen for the longest', () => {
    for (let i = 0; i <= MAX_PROJECTS; i++) savePositions(`p${i}`, at(i, i === 1 ? MAX_NODES + 5 : 1));

    expect(loadPositions('p0')).toBeNull();
    expect(Object.keys(loadPositions('p1')!.nodes)).toHaveLength(MAX_NODES);
    expect(loadPositions(`p${MAX_PROJECTS}`)).not.toBeNull();
  });

  it.each(['{', '{"a":1}', 'null', '[1,null,{"projectId":"p1"},{"projectId":"p1","nodes":[3]}]'])('should ignore damaged storage: %s', saved => {
    window.localStorage.setItem(KEY, saved);

    expect(loadPositions('p1')).toBeNull();
    savePositions('p1', at(3));
    expect(loadPositions('p1')).not.toBeNull();
  });

  it('should drop older maps when the storage is full', () => {
    savePositions('p1', at(1, 200));
    savePositions('p2', at(1));
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (value.length > 500) throw new DOMException('full', 'QuotaExceededError');
      write.call(this, key, value);
    });

    savePositions('p3', at(3));

    expect(loadPositions('p3')).not.toBeNull();
    expect(loadPositions('p2')).not.toBeNull();
    expect(loadPositions('p1')).toBeNull();
  });
});
