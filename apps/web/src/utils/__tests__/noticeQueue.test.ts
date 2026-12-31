import { NoticeMemory } from '../noticeMemory';
import { GAP_MS, NoticeQueue, SETTLE_MS } from '../noticeQueue';
import type { Notice } from '../notices';

const one = (key: string, recurs = false): Notice => ({ key, kind: recurs ? 'task' : 'question', projectId: 'p1', to: '/', recurs });

const start = (isSeen: (notice: Notice) => boolean = () => false) => {
  const tell = vi.fn<(notices: Notice[]) => void>();
  const queue = new NoticeQueue(new NoticeMemory(), { isSeen, tell });
  const told = () => tell.mock.calls.map(([notices]) => notices.map(({ key }) => key));
  return { queue, told };
};
const later = (ms = SETTLE_MS) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('NoticeQueue', () => {
  it('should not tell of what was there at its first look', () => {
    const { queue, told } = start();

    queue.update([one('a')]);
    later();

    expect(told()).toEqual([]);
  });

  it('should tell of something new once, also after a reload', () => {
    const { queue, told } = start();
    queue.update([]);

    queue.update([one('a')]);
    queue.update([one('a')]);
    later();
    queue.update([one('a')]);
    later(GAP_MS);
    const reloaded = start();
    reloaded.queue.update([one('a')]);
    later(GAP_MS);

    expect(told()).toEqual([['a']]);
    expect(reloaded.told()).toEqual([]);
  });

  it('should tell of what arrives together as one, and hold back what follows closely', () => {
    const { queue, told } = start();
    queue.update([]);

    queue.update([one('a')]);
    queue.update([one('a'), one('b'), one('c')]);
    later();
    queue.update([one('a'), one('b'), one('c'), one('d')]);
    later();
    queue.update([one('a'), one('b'), one('c'), one('d'), one('e')]);

    expect(told()).toEqual([['a', 'b', 'c']]);
    later(GAP_MS);
    expect(told()).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
  });

  it('should never tell of what the owner looks at, nor of what is over before its turn', () => {
    let isLooking = true;
    const { queue, told } = start(() => isLooking);
    queue.update([]);

    queue.update([one('seen')]);
    isLooking = false;
    later();
    queue.update([one('seen'), one('gone')]);
    queue.update([one('seen')]);
    later(GAP_MS);

    expect(told()).toEqual([]);
  });

  it('should tell again of a task that stops a second time', () => {
    const { queue, told } = start();
    queue.update([]);

    queue.update([one('task:t1', true)]);
    later();
    queue.update([]);
    queue.update([one('task:t1', true)]);
    later(GAP_MS);

    expect(told()).toEqual([['task:t1'], ['task:t1']]);
  });

  it('should leave what another tab has told of', () => {
    const first = start();
    const second = start();
    first.queue.update([]);

    first.queue.update([one('a')]);
    second.queue.update([one('a')]);
    later();

    expect(first.told()).toEqual([['a']]);
    expect(second.told()).toEqual([]);
  });

  it('should keep for the next update what was waiting when it stopped', () => {
    const { queue, told } = start();
    queue.update([]);

    queue.update([one('a')]);
    queue.stop();
    later();
    queue.update([one('a')]);
    later();

    expect(told()).toEqual([['a']]);
  });
});
