import { NoticeMemory } from '../noticeMemory';
import type { Notice } from '../notices';

const ASKED: Notice = { key: 'question:q1', kind: 'question', projectId: 'p1', to: '/', recurs: false };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NoticeMemory', () => {
  it('should be empty until something is claimed, and share what is with every reader', () => {
    const memory = new NoticeMemory();
    expect(memory.isEmpty()).toBe(true);

    memory.claim([ASKED], [ASKED]);

    expect(new NoticeMemory().isEmpty()).toBe(false);
    expect(new NoticeMemory().fresh([ASKED])).toEqual([]);
  });

  it('should forget the oldest of what is over, and nothing that is still there', () => {
    const memory = new NoticeMemory();
    const goal: Notice = { ...ASKED, key: 'goal:m1', kind: 'goal' };
    const later = Array.from({ length: 600 }, (_, index): Notice => ({ ...ASKED, key: `question:${index}` }));
    memory.claim([goal, ASKED], [goal, ASKED]);

    later.forEach(one => memory.claim([one], [goal, one]));

    expect(memory.fresh([goal, ASKED, later.at(-1)!])).toEqual([ASKED]);
  });

  it('should last as long as the page where storage fails', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    const memory = new NoticeMemory();

    memory.claim([ASKED], [ASKED]);

    expect([memory.isEmpty(), memory.fresh([ASKED])]).toEqual([false, []]);
  });
});
