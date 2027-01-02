import type { IBufferCell, IBufferLine, IUnicodeVersionProvider } from '@xterm/headless';

/** A part of a row with one look. Everything in it is hostile text and only ever becomes a text node. */
export interface Piece {
  text: string;
  /** Names of classes: `ink-0` to `ink-15`, `back-0` to `back-15`, `bold`, `cursor` and others. */
  looks: string[];
  /** Colours beyond the 16 that the page has its own for. */
  ink: string | null;
  back: string | null;
}

export type RowReader = { line: IBufferLine; cell: IBufferCell; /** Its column in this row. */ cursor: number | null; /** It goes on in the next row, so its last spaces count. */ goesOn: boolean };

const LEVELS = [0, 95, 135, 175, 215, 255] as const;

/** The 240 colours after the first 16: a cube and a row of greys. */
const fixedColor = (index: number): number => {
  if (index >= 232) return (8 + (index - 232) * 10) * 0x010101;
  const at = index - 16;
  return (LEVELS[Math.floor(at / 36)]! << 16) | (LEVELS[Math.floor(at / 6) % 6]! << 8) | LEVELS[at % 6]!;
};
const hex = (color: number): string => `#${color.toString(16).padStart(6, '0')}`;
/** Black or white, whichever can be read on it. */
const readableOn = (color: number): string => (((color >> 16) & 255) * 0.299 + ((color >> 8) & 255) * 0.587 + (color & 255) * 0.114 > 140 ? '#000000' : '#ffffff');

type Color = { kind: 'none' } | { kind: 'named'; index: number } | { kind: 'fixed'; color: number };
const colorOf = (isPalette: boolean, isRgb: boolean, value: number): Color => {
  if (isRgb) return { kind: 'fixed', color: value };
  if (!isPalette) return { kind: 'none' };
  return value < 16 ? { kind: 'named', index: value } : { kind: 'fixed', color: fixedColor(value) };
};

const look = (cell: IBufferCell): Omit<Piece, 'text'> => {
  let ink = colorOf(cell.isFgPalette(), cell.isFgRGB(), cell.getFgColor());
  let back = colorOf(cell.isBgPalette(), cell.isBgRGB(), cell.getBgColor());
  const looks: string[] = [];
  if (cell.isInverse()) {
    if (ink.kind === 'none') looks.push('inverse');
    [ink, back] = ink.kind === 'none' ? [{ kind: 'none' }, { kind: 'none' }] : [back.kind === 'named' ? { kind: 'none' } : back, ink];
  }
  if (ink.kind === 'named') looks.push(`ink-${ink.index}`);
  if (back.kind === 'named') looks.push(`back-${back.index}`);
  if (cell.isBold()) looks.push('bold');
  if (cell.isDim()) looks.push('dim');
  if (cell.isItalic()) looks.push('italic');
  if (cell.isUnderline()) looks.push('underline');
  if (cell.isStrikethrough()) looks.push('struck');
  return {
    looks,
    ink: ink.kind === 'fixed' ? hex(ink.color) : ink.kind === 'none' && back.kind === 'fixed' ? readableOn(back.color) : null,
    back: back.kind === 'fixed' ? hex(back.color) : null,
  };
};

/** They would turn the order of what follows, so that a line reads as something else than it is. */
const TURNING = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** The page's font has these, each as wide as every other. What it lacks comes from another font and gets its width set. */
const IS_PLAIN = /^[\u0020-\u024f]$/;

const isBlank = (cell: IBufferCell): boolean => (cell.getChars() === '' || cell.getChars() === ' ') && cell.isBgDefault() && !cell.isInverse() && !cell.isUnderline() && !cell.isStrikethrough() && cell.getWidth() !== 0;

/** One row of the engine as what has to be drawn, without the empty cells at its end. */
export const readRow = ({ line, cell, cursor, goesOn }: RowReader): Piece[] => {
  let end = line.length;
  if (!goesOn) while (end > 0 && isBlank(line.getCell(end - 1, cell)!)) end--;
  if (cursor !== null) end = Math.max(end, Math.min(cursor, line.length - 1) + 1);

  const pieces: Piece[] = [];
  let lastKey = '';
  for (let column = 0; column < end; column++) {
    line.getCell(column, cell);
    const width = cell.getWidth();
    // The second half of a wide character.
    if (width === 0) continue;
    const characters = cell.getChars().replace(TURNING, '');
    // Hidden text stays hidden when it is copied too.
    const text = characters === '' || cell.isInvisible() ? ' '.repeat(width) : characters;
    const { looks, ink, back } = look(cell);
    const isOdd = !IS_PLAIN.test(text) && text.trim() !== '';
    if (isOdd) looks.push(width === 2 ? 'wide' : 'cell');
    const isCursor = cursor !== null && (column === cursor || (width === 2 && column + 1 === cursor));
    if (isCursor) looks.push('cursor');
    const key = `${looks.join(' ')}|${ink}|${back}`;
    if (key === lastKey && !isOdd && !isCursor) pieces.at(-1)!.text += text;
    else pieces.push({ text, looks, ink, back });
    lastKey = key;
  }
  return pieces;
};

/** Everything that changes how a row is drawn. */
export const keyOf = (pieces: Piece[], isWrapped: boolean): string => `${isWrapped}\n${pieces.map(({ text, looks, ink, back }) => `${looks.join(' ')}|${ink}|${back}|${text}`).join('\n')}`;

/** East Asian characters that take two cells. Pictures are told by their own property. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3041, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x20000, 0x3fffd],
];
const NO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const PICTURE = /^\p{Emoji_Presentation}$/u;

const measure = (code: number): 0 | 1 | 2 => {
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
  // The soft hyphen is shown in a terminal.
  if (code < 0x300) return 1;
  const character = String.fromCodePoint(code);
  if (NO_WIDTH.test(character)) return 0;
  return PICTURE.test(character) || WIDE.some(([from, to]) => code >= from && code <= to) ? 2 : 1;
};

/**
 * How many cells a character takes. The engine's own table is older than most pictures and gives them one cell where
 * the programs count two, and the cursor would then stand in the wrong place.
 */
export const createWidths = (): IUnicodeVersionProvider => {
  const known = new Map<number, 0 | 1 | 2>();
  const wcwidth = (code: number): 0 | 1 | 2 => {
    let width = known.get(code);
    if (width === undefined) known.set(code, (width = measure(code)));
    return width;
  };
  return {
    version: 'minion',
    wcwidth,
    // The engine's own packing: bit 0 joins it to the character before, and the two bits after that are the width.
    charProperties: (code, preceding) => {
      const width = wcwidth(code);
      const before = (preceding >> 1) & 3;
      return width === 0 && before > 0 ? (before << 1) | 1 : width << 1;
    },
  };
};
