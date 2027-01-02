import { createDrawing, selectedText } from '../drawing';

const classes = new Proxy({} as Record<string, string>, { get: (_, name) => String(name) });
const setUp = () => {
  const scroller = document.createElement('div');
  const rows = document.createElement('div');
  const field = document.createElement('textarea');
  scroller.append(rows, field);
  document.body.append(scroller);
  const replies: string[] = [];
  const drawing = createDrawing({ scroller, rows, field, classes, onReply: text => replies.push(text) });
  drawing.resize(20, 4);
  const write = async (data: string, isOld = false) => {
    await new Promise<void>(done => drawing.write(data, { isOld, done }));
    await new Promise(done => setTimeout(done, 40));
  };
  const texts = () => [...rows.children].map(row => row.textContent!.trimEnd());
  return { rows, drawing, write, texts, replies };
};

afterEach(() => document.body.replaceChildren());

describe('drawing', () => {
  it('should show hostile output as text only', async () => {
    const { rows, write, texts, replies } = setUp();
    await write('<b>x</b>\x1b]0;title\x07\x1b]52;c;aGk=\x07\r\n\x1b]8;;http://x.test\x07link\x1b]8;;\x07');
    expect(texts().slice(0, 2)).toEqual(['<b>x</b>', 'link']);
    expect(rows.querySelector('b, a')).toBeNull();
    expect(replies).toEqual([]);
  });

  it('should touch only rows that changed', async () => {
    const { rows, write } = setUp();
    await write('one\r\ntwo');
    const [first, second] = [rows.children[0]!.firstChild, rows.children[1]!.firstChild];
    await write('!');
    expect(rows.children[0]!.firstChild).toBe(first);
    expect(rows.children[1]!.firstChild).not.toBe(second);
  });

  it('should keep about 1,000 lines and move the rows it has', async () => {
    const { rows, write, texts } = setUp();
    await write(Array.from({ length: 1_010 }, (_, i) => `line ${i}`).join('\r\n'));
    expect(rows.children.length).toBe(1_004);
    const kept = rows.children[50];
    await write('\r\nnew\r\nnewer');
    expect(rows.children[48]).toBe(kept);
    expect(texts()[0]).toBe('line 8');
    expect(texts().slice(-3)).toEqual(['line 1009', 'new', 'newer']);
  });

  it('should show a full-screen program and then what was there before', async () => {
    const { write, texts } = setUp();
    await write('before\x1b[?1049h\x1b[Hfull');
    expect(texts()[0]).toBe('full');
    await write('\x1b[?1049l');
    expect(texts()[0]).toBe('before');
  });

  it('should hide the cursor when the program does', async () => {
    const { rows, write } = setUp();
    await write('a');
    expect(rows.querySelectorAll('.cursor')).toHaveLength(1);
    await write('\x1b[?25l');
    expect(rows.querySelectorAll('.cursor')).toHaveLength(0);
  });

  it('should answer a question once, not again when it is shown anew', async () => {
    const { drawing, write, replies } = setUp();
    await write('ab\x1b[6n');
    expect(replies).toEqual(['\x1b[1;3R']);
    drawing.clear();
    await write('ab\x1b[6n', true);
    expect(replies).toHaveLength(1);
    await write('\x1b[6n');
    expect(replies).toHaveLength(2);
  });

  it('should copy a line that was broken to fit as one', async () => {
    const { rows, write } = setUp();
    await write(`${'x'.repeat(25)}\r\nnext`);
    const range = document.createRange();
    range.setStart(rows.children[0]!.firstChild!, 5);
    range.setEnd(rows.children[2]!.firstChild!, 2);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(selectedText(rows, window.getSelection())).toBe(`${'x'.repeat(20)}\nne`);
  });
});
