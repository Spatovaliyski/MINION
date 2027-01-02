import { Terminal } from '@xterm/headless/lib-headless/xterm-headless.mjs';
import { createWidths, readRow } from '../terminalRows';

const rowOf = async (text: string, cursor: number | null = null) => {
  const engine = new Terminal({ cols: 40, rows: 4, allowProposedApi: true });
  engine.unicode.register(createWidths());
  engine.unicode.activeVersion = 'minion';
  await new Promise<void>(done => engine.write(text, done));
  const buffer = engine.buffer.active;
  return { pieces: readRow({ line: buffer.getLine(0)!, cell: buffer.getNullCell(), cursor, goesOn: false }), column: buffer.cursorX };
};
const plain = { looks: [], ink: null, back: null };

describe('terminalRows', () => {
  it('should join what looks the same and drop the empty end', async () => {
    const { pieces } = await rowOf('ab \x1b[1;31mred\x1b[0m end   ');
    expect(pieces).toEqual([{ ...plain, text: 'ab ' }, { ...plain, text: 'red', looks: ['ink-1', 'bold'] }, { ...plain, text: ' end' }]);
  });

  it('should set only colours beyond the 16 as values', async () => {
    const { pieces } = await rowOf('\x1b[38;5;208ma\x1b[0m\x1b[48;2;1;2;3mb\x1b[0m\x1b[38;5;12;48;5;244mc\x1b[0m\x1b[7md');
    expect(pieces.map(({ looks, ink, back }) => [looks.join(' '), ink, back])).toEqual([
      ['', '#ff8700', null],
      // Nothing was said about the ink, so it is one that can be read there.
      ['', '#ffffff', '#010203'],
      ['ink-12', null, '#808080'],
      ['inverse', null, null],
    ]);
  });

  it('should give wide characters and pictures two cells', async () => {
    const { pieces, column } = await rowOf('猫😀e\u0301x');
    expect(column).toBe(6);
    expect(pieces).toEqual([
      { ...plain, text: '猫', looks: ['wide'] },
      { ...plain, text: '😀', looks: ['wide'] },
      { ...plain, text: 'e\u0301', looks: ['cell'] },
      { ...plain, text: 'x' },
    ]);
  });

  it('should show the cursor behind the text, and on all of a wide character', async () => {
    expect((await rowOf('ab', 4)).pieces).toEqual([{ ...plain, text: 'ab  ' }, { ...plain, text: ' ', looks: ['cursor'] }]);
    expect((await rowOf('猫', 1)).pieces).toEqual([{ ...plain, text: '猫', looks: ['wide', 'cursor'] }]);
  });

  it('should show no hidden text and none that turns the line around', async () => {
    expect((await rowOf('a\x1b[8msecret\x1b[0mb')).pieces).toEqual([{ ...plain, text: 'a      b' }]);
    expect((await rowOf('a\u202eb')).pieces.map(({ text }) => text).join('')).toBe('ab');
  });
});
