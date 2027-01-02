import { describe, expect, it } from 'vitest';
import { picturesIn } from './shown.ts';

describe('picturesIn', () => {
  it.each([
    ['Done:\n\n![The new page](shots/page.png)', [{ what: 'The new page', file: 'shots/page.png' }]],
    ['![a](<my shots/page 1.png>) and ![b](my%20shots/2.png "Title")', [{ what: 'a', file: 'my shots/page 1.png' }, { what: 'b', file: 'my shots/2.png' }]],
    ['![a](C:\\work\\a.png)', [{ what: 'a', file: 'C:\\work\\a.png' }]],
    ['![a](x.png) ![again](x.png)', [{ what: 'a', file: 'x.png' }]],
  ])('finds the files in %j', (text, files) => expect(picturesIn(text)).toEqual(files));

  it.each(['![a](https://example.com/a.png)', '![a](data:image/png;base64,AAAA)', '![a](file:///etc/a.png)', 'Write `![a](x.png)` there', '```md\n![a](x.png)\n```', '~~~\n![a](x.png)', '[a](x.png)'])(
    'finds none in %j',
    text => expect(picturesIn(text)).toEqual([]),
  );

  it('takes only as many as a message can have', () => {
    expect(picturesIn(Array.from({ length: 9 }, (_, i) => `![${i}](${i}.png)`).join(' '))).toHaveLength(5);
  });
});
