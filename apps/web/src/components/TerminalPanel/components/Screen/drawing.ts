import type { IMarker } from '@xterm/headless';
// The package names a file for bundlers that isn't in it.
import { Terminal } from '@xterm/headless/lib-headless/xterm-headless.mjs';
import { nextFrame } from 'utils/nextFrame';
import { createWidths, keyOf, readRow, type Piece } from 'utils/terminalRows';

const SCROLLBACK = 1_000;

export interface Drawing {
  /** `isOld`: it was printed before, so questions in it have had their answer. `done` comes once it was worked through. */
  write: (data: string, options?: { isOld?: boolean; done?: () => void }) => void;
  /** Before everything is written again. */
  clear: () => void;
  resize: (columns: number, rows: number) => void;
  /** Scrolls to the newest line, and stays there. */
  toEnd: () => void;
  modes: () => { isApplication: boolean; isBracketed: boolean };
  dispose: () => void;
}

const pieceNode = ({ text, looks, ink, back }: Piece, classes: Record<string, string>): Node => {
  if (looks.length === 0 && ink === null && back === null) return document.createTextNode(text);
  const span = document.createElement('span');
  span.className = looks.map(name => classes[name]).join(' ');
  // From script, because the page's policy allows no style in markup. Both are made from numbers.
  if (ink !== null) span.style.color = ink;
  if (back !== null) span.style.backgroundColor = back;
  span.textContent = text;
  return span;
};

/**
 * Keeps the rows of a terminal in the DOM as real text, so that selecting, searching and scrolling are the browser's
 * own. The engine only works out what stands where: its own drawing needs styles that the page's policy forbids.
 * Draws at most once a frame, and touches only rows that changed.
 */
export const createDrawing = ({ scroller, rows, field, classes, onReply }: createDrawing.Options): Drawing => {
  const engine = new Terminal({ scrollback: SCROLLBACK, allowProposedApi: true, logLevel: 'off' });
  const widths = createWidths();
  engine.unicode.register(widths);
  engine.unicode.activeVersion = widths.version;

  /** What each row in the DOM shows. */
  let shown: string[] = [];
  let lastType = engine.buffer.active.type;
  /** Rows above it were out of the program's reach at the last time, so they can't have changed. */
  let lastBase = 0;
  /** Moves with its line when lines go at the top, and tells how many went. */
  let mark: { marker: IMarker; line: number } | null = null;
  let isAll = true;
  let isCursorShown = true;
  let isOld = false;
  let isAtEnd = true;
  let cancel: (() => void) | null = null;

  const takeTrimmed = (): number | null => {
    const gone = mark && !mark.marker.isDisposed && mark.marker.line >= 0 ? mark.line - mark.marker.line : null;
    mark?.marker.dispose();
    mark = null;
    return gone;
  };

  const draw = () => {
    cancel = null;
    const buffer = engine.buffer.active;
    const trimmed = takeTrimmed();
    if (trimmed === null || trimmed < 0 || buffer.type !== lastType) isAll = true;
    let removedHeight = 0;
    if (!isAll && trimmed! > 0) {
      const last = rows.children[trimmed!] as HTMLElement | undefined;
      removedHeight = last ? last.offsetTop - (rows.firstElementChild as HTMLElement).offsetTop : 0;
      for (let i = 0; i < trimmed!; i++) rows.firstElementChild?.remove();
      shown.splice(0, trimmed!);
    }

    const cell = buffer.getNullCell();
    const cursorRow = buffer.baseY + buffer.cursorY;
    for (let i = isAll ? 0 : Math.max(0, lastBase - trimmed!); i < buffer.length; i++) {
      const line = buffer.getLine(i)!;
      const pieces = readRow({ line, cell, cursor: isCursorShown && i === cursorRow ? buffer.cursorX : null, goesOn: buffer.getLine(i + 1)?.isWrapped ?? false });
      const key = keyOf(pieces, line.isWrapped);
      if (shown[i] === key) continue;
      shown[i] = key;
      let row = rows.children[i] as HTMLElement | undefined;
      if (!row) {
        row = document.createElement('div');
        row.className = classes.row!;
        rows.append(row);
      }
      row.toggleAttribute('data-wrapped', line.isWrapped);
      row.replaceChildren(...pieces.map(piece => pieceNode(piece, classes)));
    }
    while (rows.children.length > buffer.length) rows.lastElementChild!.remove();
    shown.length = buffer.length;

    lastType = buffer.type;
    lastBase = buffer.baseY;
    isAll = false;
    const marker = engine.registerMarker(0);
    if (marker) mark = { marker, line: marker.line };

    // Where the system shows the words that are being put together, such as in Japanese.
    const at = rows.children[cursorRow] as HTMLElement | undefined;
    if (at) field.style.top = `${at.offsetTop}px`;
    field.style.left = `${buffer.cursorX}ch`;
    if (isAtEnd) scroller.scrollTop = scroller.scrollHeight;
    else if (removedHeight > 0) scroller.scrollTop -= removedHeight;
  };
  const drawSoon = () => {
    cancel ??= nextFrame(draw);
  };

  const onScroll = () => {
    const row = (rows.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
    isAtEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - row / 2 - 1;
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });

  engine.onWriteParsed(drawSoon);
  engine.onData(reply => {
    if (!isOld) onReply(reply);
  });
  // The engine keeps this to itself. Returning false lets it do the rest.
  for (const [final, isShown] of [['h', true], ['l', false]] as const) {
    engine.parser.registerCsiHandler({ prefix: '?', final }, params => {
      if (params.includes(25)) isCursorShown = isShown;
      return false;
    });
  }

  return {
    write: (data, { isOld: isOldData = false, done } = {}) => {
      // In the same line as the data, because that is worked through later and in pieces.
      engine.write('', () => (isOld = isOldData));
      engine.write(data, done);
    },
    clear: () => {
      engine.write('', () => {
        engine.reset();
        isCursorShown = true;
        isAll = true;
      });
    },
    resize: (columns, lines) => {
      if (columns === engine.cols && lines === engine.rows) return;
      engine.resize(columns, lines);
      // Lines are broken anew.
      isAll = true;
      drawSoon();
    },
    toEnd: () => {
      isAtEnd = true;
      scroller.scrollTop = scroller.scrollHeight;
    },
    modes: () => ({ isApplication: engine.modes.applicationCursorKeysMode, isBracketed: engine.modes.bracketedPasteMode }),
    dispose: () => {
      cancel?.();
      scroller.removeEventListener('scroll', onScroll);
      engine.dispose();
      rows.replaceChildren();
      shown = [];
    },
  };
};

export namespace createDrawing {
  export interface Options {
    /** What scrolls. */
    scroller: HTMLElement;
    /** Gets one child for each row. */
    rows: HTMLElement;
    /** Stands where the cursor is. */
    field: HTMLElement;
    /** By the names of `Piece.looks`, and `row`. */
    classes: Record<string, string>;
    /** The engine answers a question of the program, such as where the cursor is. */
    onReply: (text: string) => void;
  }
}

/** What is selected, with a line that was broken to fit as one line again. */
export const selectedText = (rows: HTMLElement, selection: Selection | null): string => {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return '';
  const range = selection.getRangeAt(0);
  let text = '';
  let isFirst = true;
  for (const row of rows.children) {
    if (!range.intersectsNode(row)) continue;
    const part = document.createRange();
    part.selectNodeContents(row);
    if (part.comparePoint(range.startContainer, range.startOffset) === 0) part.setStart(range.startContainer, range.startOffset);
    if (part.comparePoint(range.endContainer, range.endOffset) === 0) part.setEnd(range.endContainer, range.endOffset);
    if (!isFirst && !row.hasAttribute('data-wrapped')) text += '\n';
    text += part.toString();
    isFirst = false;
  }
  return text;
};
