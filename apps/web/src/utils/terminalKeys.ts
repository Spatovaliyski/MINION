import type { TerminalInput } from '@orc/contracts';
import { isMacLike } from 'utils/shortcuts';

const ESC = '\x1b';

/** What a frame may have as JSON, see the daemon's socket. */
const MAX_FRAME_BYTES = 1_024;
const encoder = new TextEncoder();
const bytesIn = (text: string): number => encoder.encode(text).length;
const ENVELOPE_BYTES = bytesIn(JSON.stringify({ t: 'input', data: '' } satisfies TerminalInput));

/** With a letter at the end, which Home and End share with the arrows. */
const CURSOR_KEYS: Record<string, string> = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
const LETTER_KEYS: Record<string, string> = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
const NUMBER_KEYS: Record<string, number> = {
  Insert: 2, Delete: 3, PageUp: 5, PageDown: 6,
  F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24,
};
/** What Ctrl makes of a key that is no letter. The digits, plus and minus stay with the browser, which zooms and changes tabs. */
const CONTROL_KEYS: Record<string, string> = { ' ': '\0', '@': '\0', '[': ESC, '\\': '\x1c', ']': '\x1d', '^': '\x1e', _: '\x1f', '/': '\x1f' };

/** What the Mac's own terminals do with these, each with that one modifier alone: by words with Option, by the line with Cmd. */
const MAC_OPTION_KEYS: Record<string, string> = { ArrowLeft: `${ESC}b`, ArrowRight: `${ESC}f` };
const MAC_COMMAND_KEYS: Record<string, string> = { ArrowLeft: '\x01', ArrowRight: '\x05', Backspace: '\x15' };

type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>;

/** With a layout without Latin letters, such as a Cyrillic one, the key is told by where it is. */
const letterOf = ({ key, code }: KeyPress): string | null => {
  if (/^[a-z]$/i.test(key)) return key.toUpperCase();
  return key.length === 1 && key > '\x7f' ? (/^Key([A-Z])$/.exec(code)?.[1] ?? null) : null;
};

/** Leaves the terminal for the rest of the page, because every other key belongs to what runs in it. */
export const isLeaveKey = ({ key, ctrlKey, shiftKey, altKey, metaKey }: KeyPress): boolean => key === 'Enter' && ctrlKey && shiftKey && !altKey && !metaKey;

/** Ctrl+C, where there is something to copy, and always Ctrl+Shift+C. On a Mac that is Cmd+C, which the browser does itself. */
export const isCopyKey = (press: KeyPress, hasSelection: boolean, isMac: boolean = isMacLike()): boolean =>
  !isMac && press.ctrlKey && !press.altKey && !press.metaKey && letterOf(press) === 'C' && (press.shiftKey || hasSelection);

/** The browser then pastes by itself, and only that way without asking. */
export const isPasteKey = (press: KeyPress, isMac: boolean = isMacLike()): boolean =>
  !isMac && ((press.ctrlKey && !press.altKey && !press.metaKey && letterOf(press) === 'V') || (press.key === 'Insert' && press.shiftKey && !press.ctrlKey));

/**
 * What a program gets for a key. Null for one that writes text, which comes from the field it is typed into, and for
 * one that belongs to the browser. `isApplication`: the program asked for the other kind of arrow keys.
 */
export const keyText = (press: KeyPress & { isAltGraph?: boolean }, { isApplication = false, isMac = isMacLike() }: { isApplication?: boolean; isMac?: boolean } = {}): string | null => {
  const { key, shiftKey, altKey, ctrlKey, metaKey } = press;
  if (metaKey) return isMac && !shiftKey && !altKey && !ctrlKey ? (MAC_COMMAND_KEYS[key] ?? null) : null;
  const byWord = isMac && altKey && !shiftKey && !ctrlKey ? MAC_OPTION_KEYS[key] : undefined;
  if (byWord) return byWord;
  const modifiers = 1 + (shiftKey ? 1 : 0) + (altKey ? 2 : 0) + (ctrlKey ? 4 : 0);
  const alt = altKey ? ESC : '';

  const cursor = CURSOR_KEYS[key];
  if (cursor) return modifiers > 1 ? `${ESC}[1;${modifiers}${cursor}` : `${ESC}${isApplication ? 'O' : '['}${cursor}`;
  const letterKey = LETTER_KEYS[key];
  if (letterKey) return modifiers > 1 ? `${ESC}[1;${modifiers}${letterKey}` : `${ESC}O${letterKey}`;
  const number = NUMBER_KEYS[key];
  if (number) return `${ESC}[${number}${modifiers > 1 ? `;${modifiers}` : ''}~`;

  if (key === 'Enter') return `${alt}\r`;
  if (key === 'Backspace') return `${alt}${ctrlKey ? '\b' : '\x7f'}`;
  if (key === 'Escape') return `${alt}${ESC}`;
  if (key === 'Tab') return ctrlKey ? null : shiftKey ? `${ESC}[Z` : `${alt}\t`;

  // With AltGr, which Windows reports as Ctrl and Alt, and with Option on a Mac a key writes another character.
  if (press.isAltGraph || (altKey && isMac && !ctrlKey)) return null;
  if (ctrlKey) {
    const letter = letterOf(press);
    const control = letter ? String.fromCharCode(letter.charCodeAt(0) & 0x1f) : CONTROL_KEYS[key];
    return control === undefined ? null : `${alt}${control}`;
  }
  return altKey && key.length === 1 ? `${ESC}${key}` : null;
};

/** Text that was pasted. The program can ask to have it marked, and then no part of it may look like the end of the mark. */
export const pasteText = (text: string, isBracketed: boolean): string => {
  const lines = text.replace(/\r?\n/g, '\r');
  return isBracketed ? `${ESC}[200~${lines.replaceAll(ESC, '')}${ESC}[201~` : lines;
};

/** As many frames as the daemon's limit needs, without cutting a character. */
export const inputFrames = (text: string): TerminalInput[] => {
  const frames: TerminalInput[] = [];
  let data = '';
  let bytes = ENVELOPE_BYTES;
  for (const character of text) {
    // A control character takes six bytes as JSON.
    const size = bytesIn(JSON.stringify(character)) - 2;
    if (bytes + size > MAX_FRAME_BYTES) {
      frames.push({ t: 'input', data });
      data = '';
      bytes = ENVELOPE_BYTES;
    }
    data += character;
    bytes += size;
  }
  if (data !== '') frames.push({ t: 'input', data });
  return frames;
};
