import { describe, expect, it } from 'vitest';
import { MAX_PICTURE_FAILURES, MAX_TURN_PICTURE_BYTES, MAX_TURN_PICTURES } from '@orc/contracts';
import { buildPrompt, takePictures, type PromptInput } from '../index.ts';

const counts = (attached: number, seen = 0, lost = 0) => ({ attached, seen, lost, ids: Array.from({ length: attached }, (_, i) => `id${i + 1}`) });
const picture = (patch: { id?: string; bytes?: number; givenSession?: string | null; failures?: number } = {}) => ({ id: 'p', bytes: 1, givenSession: null, failures: 0, ...patch });
const some = (count: number, patch: Parameters<typeof picture>[0] = {}) => Array.from({ length: count }, () => picture(patch));

describe('takePictures', () => {
  it('attaches those the conversation does not have yet, those of the task first', () => {
    const [mine, theirs, known, broken] = [picture({ id: 'mine' }), picture({ id: 'theirs', givenSession: 'other' }), picture({ givenSession: 's' }), picture({ failures: MAX_PICTURE_FAILURES })];
    const turn = takePictures('s', [theirs, known], [{ message: { id: 'm' }, pictures: [mine, broken] }]);
    expect(turn.attach).toEqual([theirs, mine]);
    expect(turn.task).toEqual({ attached: 1, seen: 1, lost: 0, ids: ['theirs'] });
    expect(turn.messages).toEqual([{ id: 'm', shown: { attached: 1, seen: 0, lost: 1, ids: ['mine'] } }]);
  });

  it('tells a conversation once that one was left out', () => {
    const [untold, told] = [picture({ failures: MAX_PICTURE_FAILURES }), picture({ failures: MAX_PICTURE_FAILURES, givenSession: 's' })];
    const turn = takePictures('s', [untold, told], []);
    expect(turn.lost).toEqual([untold]);
    expect(turn.task).toEqual(counts(0, 0, 1));
  });

  it('leaves messages for the next turn when their pictures would be too many or too large', () => {
    const waiting = (pictures: ReturnType<typeof some>[]) => pictures.map((of, id) => ({ message: { id }, pictures: of }));
    const many = takePictures('s', some(MAX_TURN_PICTURES / 2), waiting([some(MAX_TURN_PICTURES / 2), some(1), some(0)]));
    expect(many.attach).toHaveLength(MAX_TURN_PICTURES);
    expect(many.messages.map(({ id }) => id)).toEqual([0]);

    const half = some(1, { bytes: MAX_TURN_PICTURE_BYTES / 2 + 1 });
    const large = takePictures('s', [], waiting([half, some(0), half]));
    expect(large.messages.map(({ id }) => id)).toEqual([0, 1]);
  });
});

describe('a video', () => {
  const sheet = (id: string, moments: number[]) => ({ ...picture({ id }), videoId: 'v1', moments });
  const facts = new Map([['v1', { durationMs: 300_000, width: 1280, height: 720, everyMs: 1000 }]]);
  const { messages } = takePictures('s', [], [{ message: { sender: 'owner' as const, body: 'Look', attempts: 0 }, pictures: [picture(), sheet('a', [0, 500]), sheet('b', [900])] }]);
  const prompt = (patch: Partial<PromptInput> = {}): string => buildPrompt({ role: 'lead', start: null, recovery: null, messages, videos: facts, ...patch });

  it('is told as what it is, with what it takes to see more', () => {
    const text = prompt({ canSeeVideos: true });
    expect(text).toContain('with pictures 1 to 3');
    expect(text).toContain("Pictures 2 and 3 are the overview of a video, 5:00.00 long, 1280 x 720: 3 moments, in reading order, with the time above each. You don't get its sound.");
    expect(text).toContain('about every 1.0 s');
    expect(text).toContain('see_video with the video v1 shows any stretch of it closely.');
  });

  it('promises no closer look where there is none', () => {
    expect(prompt()).not.toContain('see_video');
    expect(prompt()).toContain("You can't look closer at it here.");
  });
});

describe('buildPrompt with pictures', () => {
  const prompt = (patch: Partial<PromptInput>): string => buildPrompt({ role: 'worker', start: null, recovery: null, messages: [], ...patch });
  const owner = (body: string, attached: number, seen = 0, lost = 0) => ({ sender: 'owner' as const, body, attempts: 0, shown: counts(attached, seen, lost) });

  it('numbers them in the order in which they are attached', () => {
    const text = prompt({ taskPictures: counts(2), messages: [owner('Like this', 1), owner('And these', 3)] });
    expect(text).toContain('The owner attached pictures 1 and 2 to this task.');
    expect(text).toContain('The owner wrote, with picture 3:\n> Like this');
    expect(text).toContain('The owner wrote, with pictures 4 to 6:\n> And these');
  });

  it('says so when one was there before, was left out, or came without a text', () => {
    expect(prompt({ messages: [owner('Again', 0, 1)] })).toContain('The owner wrote, with a picture you already have:\n> Again');
    expect(prompt({ messages: [owner('', 1)] })).toBe('The owner sent picture 1 without a text.');
    expect(prompt({ messages: [owner('', 0, 0, 2)] })).toBe('The owner sent pictures that could not be passed to you without a text.');
    expect(prompt({ taskPictures: counts(0, 0, 1) })).toContain('could not be passed to you');
  });

  it('tells only the Manager, and only with new pictures, how a worker gets to see them', () => {
    const told = 'A worker sees a picture only when';
    expect(prompt({ role: 'lead', messages: [owner('Fix this', 2)] })).toContain('in `pictures`: picture 1 is id1, picture 2 is id2.');
    expect(prompt({ role: 'lead', messages: [owner('Again', 0, 1)] })).not.toContain(told);
    expect(prompt({ role: 'adviser', messages: [owner('Look', 1)] })).not.toContain(told);
  });

  it('adds nothing without pictures', () => {
    expect(prompt({ messages: [owner('Hello', 0)], taskPictures: counts(0, 3) })).toBe('The owner wrote:\n> Hello');
  });
});
