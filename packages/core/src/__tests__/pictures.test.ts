import { describe, expect, it } from 'vitest';
import { MAX_PICTURE_FAILURES, MAX_TURN_PICTURE_BYTES, MAX_TURN_PICTURES } from '@orc/contracts';
import { buildPrompt, takePictures, type PromptInput } from '../index.ts';

const picture = (patch: { bytes?: number; givenSession?: string | null; failures?: number } = {}) => ({ bytes: 1, givenSession: null, failures: 0, ...patch });
const some = (count: number, patch: Parameters<typeof picture>[0] = {}) => Array.from({ length: count }, () => picture(patch));

describe('takePictures', () => {
  it('attaches those the conversation does not have yet, those of the task first', () => {
    const [mine, theirs, known, broken] = [picture(), picture({ givenSession: 'other' }), picture({ givenSession: 's' }), picture({ failures: MAX_PICTURE_FAILURES })];
    const turn = takePictures('s', [theirs, known], [{ message: { id: 'm' }, pictures: [mine, broken] }]);
    expect(turn.attach).toEqual([theirs, mine]);
    expect(turn.task).toEqual({ attached: 1, seen: 1, lost: 0 });
    expect(turn.messages).toEqual([{ id: 'm', shown: { attached: 1, seen: 0, lost: 1 } }]);
  });

  it('tells a conversation once that one was left out', () => {
    const [untold, told] = [picture({ failures: MAX_PICTURE_FAILURES }), picture({ failures: MAX_PICTURE_FAILURES, givenSession: 's' })];
    const turn = takePictures('s', [untold, told], []);
    expect(turn.lost).toEqual([untold]);
    expect(turn.task).toEqual({ attached: 0, seen: 0, lost: 1 });
  });

  it('leaves messages for the next turn when their pictures would be too many or too large', () => {
    const waiting = (pictures: ReturnType<typeof some>[]) => pictures.map((of, id) => ({ message: { id }, pictures: of }));
    const many = takePictures('s', some(5), waiting([some(5), some(1), some(0)]));
    expect(many.attach).toHaveLength(MAX_TURN_PICTURES);
    expect(many.messages.map(({ id }) => id)).toEqual([0]);

    const half = some(1, { bytes: MAX_TURN_PICTURE_BYTES / 2 + 1 });
    const large = takePictures('s', [], waiting([half, some(0), half]));
    expect(large.messages.map(({ id }) => id)).toEqual([0, 1]);
  });
});

describe('buildPrompt with pictures', () => {
  const prompt = (patch: Partial<PromptInput>): string => buildPrompt({ role: 'worker', start: null, recovery: null, messages: [], ...patch });
  const owner = (body: string, attached: number, seen = 0, lost = 0) => ({ sender: 'owner' as const, body, attempts: 0, shown: { attached, seen, lost } });

  it('numbers them in the order in which they are attached', () => {
    const text = prompt({ taskPictures: { attached: 2, seen: 0, lost: 0 }, messages: [owner('Like this', 1), owner('And these', 3)] });
    expect(text).toContain('The owner attached pictures 1 and 2 to this task.');
    expect(text).toContain('The owner wrote, with picture 3:\n> Like this');
    expect(text).toContain('The owner wrote, with pictures 4 to 6:\n> And these');
  });

  it('says so when one was there before, was left out, or came without a text', () => {
    expect(prompt({ messages: [owner('Again', 0, 1)] })).toContain('The owner wrote, with a picture you already have:\n> Again');
    expect(prompt({ messages: [owner('', 1)] })).toBe('The owner sent picture 1 without a text.');
    expect(prompt({ messages: [owner('', 0, 0, 2)] })).toBe('The owner sent pictures that could not be passed to you without a text.');
    expect(prompt({ taskPictures: { attached: 0, seen: 0, lost: 1 } })).toContain('could not be passed to you');
  });

  it('tells only the Manager, and only with pictures, that workers do not get them', () => {
    const told = 'Your workers do not get these pictures.';
    expect(prompt({ role: 'lead', messages: [owner('Fix this', 1)] })).toContain(told);
    expect(prompt({ role: 'lead', messages: [owner('Again', 0, 1)] })).not.toContain(told);
    expect(prompt({ role: 'adviser', messages: [owner('Look', 1)] })).not.toContain(told);
  });

  it('adds nothing without pictures', () => {
    expect(prompt({ messages: [owner('Hello', 0)], taskPictures: { attached: 0, seen: 3, lost: 0 } })).toBe('The owner wrote:\n> Hello');
  });
});
