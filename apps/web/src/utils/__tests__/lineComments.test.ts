import { feedbackMessage, type LineComment } from '../lineComments';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const comment = (o: Partial<LineComment> = {}): LineComment => ({ sha: A, path: 'src/form.ts', side: 'new', line: 12, code: '+const x = 1;', text: 'Use a constant', ...o });

describe('feedbackMessage', () => {
  it('should be only the words when there are no comments', () => {
    expect(feedbackMessage(' Bigger button ', [])).toBe('Bigger button');
  });

  it('should say which line of which commit every comment is about, in the order of the files', () => {
    const comments = [comment(), comment({ path: 'src/a.ts', text: ' Why? ' }), comment({ side: 'old', line: 3, code: '-old', text: 'Keep this' })];

    expect(feedbackMessage('Nearly there', comments)).toBe(
      [
        'Nearly there',
        'Comments on lines of commit aaaaaaa:',
        'src/a.ts, line 12:\n> +const x = 1;\nWhy?',
        'src/form.ts, removed line 3 of the old file:\n> -old\nKeep this',
        'src/form.ts, line 12:\n> +const x = 1;\nUse a constant',
      ].join('\n\n'),
    );
  });

  it('should keep comments on different commits apart', () => {
    const message = feedbackMessage('', [comment(), comment({ sha: B, text: 'Still wrong' })]);

    expect(message.match(/commit \w+|Use a constant|Still wrong/g)).toEqual(['commit aaaaaaa', 'Use a constant', 'commit bbbbbbb', 'Still wrong']);
  });

  it('should quote only the start of a very long line', () => {
    expect(feedbackMessage('', [comment({ code: `+${'x'.repeat(5000)}` })]).length).toBeLessThan(400);
  });
});
