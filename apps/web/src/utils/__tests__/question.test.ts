import { hasShortOptions, splitQuestion } from '../question';

describe('splitQuestion', () => {
  it.each([
    ['Which port? The usual one is taken. Another app has it.', 'Which port?', 'The usual one is taken. Another app has it.'],
    ['Which port?\n\nThe usual one is taken.', 'Which port?', 'The usual one is taken.'],
    // What stands before or between belongs to it, so no question is ever muted.
    ['It works. Merge it? Or wait? Nothing is urgent.', 'It works. Merge it? Or wait?', 'Nothing is urgent.'],
    ['Pick a colour.', 'Pick a colour.', ''],
  ])('should find what is asked in "%s"', (body, question, background) => {
    expect(splitQuestion(body)).toEqual({ question, background, isClear: true });
  });

  it.each(['Some background.\n\nWhich port?', 'See http://a.b/?c=d for it', `${'Long '.repeat(80)}?`, 'First.\n\nSecond.'])('should leave all of it alike where that is not clear: %s', body => {
    expect(splitQuestion(body)).toEqual({ question: body, background: '', isClear: false });
  });
});

describe('hasShortOptions', () => {
  const options = [{ label: 'Yes' }, { label: 'No' }];

  it('should be for a few short ones without explanations', () => {
    expect(hasShortOptions({ options, multiple: false })).toBe(true);
    expect(hasShortOptions({ options, multiple: true })).toBe(false);
    expect(hasShortOptions({ options: [...options, ...options], multiple: false })).toBe(false);
    expect(hasShortOptions({ options: [{ label: 'Yes', explanation: 'Now' }], multiple: false })).toBe(false);
    expect(hasShortOptions({ options: [{ label: 'x'.repeat(40) }], multiple: false })).toBe(false);
  });
});
