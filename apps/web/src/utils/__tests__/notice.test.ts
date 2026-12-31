import { toNotice } from '../notice';

const none = new Map<string, string>();

describe('toNotice', () => {
  it('should put the title in the place of the id and keep the rest for later', () => {
    const body = 'Task 81a05b69-a200 is finished and waits for your review. Its title:\n> Design: $& "Opening"\nNothing was checked automatically.\nIts worker says:\n> Done';

    expect(toNotice(body, none)).toEqual({
      text: '"Design: $& "Opening"" is finished and waits for your review.',
      details: 'Nothing was checked automatically.\nIts worker says:\n> Done',
    });
  });

  it('should name a task in the middle of a sentence', () => {
    expect(toNotice('The owner declined the merge of task t1. Its title:\n> Search\n', none).text).toBe('The owner declined the merge of "Search".');
    expect(toNotice('The owner approved the merge of task t1. Done.', new Map([['t1', 'Search']])).text).toBe('The owner approved the merge of "Search". Done.');
  });

  it('should leave everything else as it is', () => {
    const body = 'Your task has changed.\nOne task is left.\n> Its title:';

    expect(toNotice(body, new Map([['t1', 'Search']]))).toEqual({ text: body, details: '' });
  });
});
