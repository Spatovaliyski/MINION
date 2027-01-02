import type { Attention } from './attention';
import { addressOf } from './notices';
import { paths } from './paths';

/** A Mac uses Cmd where others use Ctrl, and there Ctrl+K deletes to the end of a line in a field. */
export const isMacLike = (userAgent: string = navigator.userAgent): boolean => /Mac|iPhone|iPad/.test(userAgent);

/** With a layout without Latin letters, such as a Cyrillic one, the key is told by where it is. */
const isLetter = ({ key, code }: KeyboardEvent, letter: string): boolean =>
  /^[a-z]$/i.test(key) ? key.toLowerCase() === letter : code === `Key${letter.toUpperCase()}`;

/** Ctrl+Enter, on a Mac Cmd+Enter: sends the answer to a question. Also while held, so that whoever asks can keep the repeats from doing anything. */
export const isCommandEnter = ({ key, ctrlKey, metaKey, altKey, shiftKey, isComposing }: KeyboardEvent, isMac: boolean = isMacLike()): boolean =>
  key === 'Enter' && !isComposing && !altKey && !shiftKey && (isMac ? metaKey && !ctrlKey : ctrlKey && !metaKey);

/** file: go to a file by its name. find: search in the files. */
export type Shortcut = 'search' | 'file' | 'find' | 'next' | 'help';

/** What a key press asks for, or null. Every other use of a modifier belongs to the browser or the system. */
export const shortcutOf = (event: KeyboardEvent, isMac: boolean = isMacLike()): Shortcut | null => {
  if (event.defaultPrevented || event.isComposing) return null;
  const { ctrlKey, metaKey, altKey, shiftKey } = event;
  const isCommand = isMac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
  // Also while held, so that the repeats can be kept from the browser, whose Ctrl+K leaves the page and whose Ctrl+P prints.
  if (isCommand) {
    if (altKey) return null;
    if (shiftKey) return isLetter(event, 'f') ? 'find' : null;
    return isLetter(event, 'k') ? 'search' : isLetter(event, 'p') ? 'file' : null;
  }
  if (event.repeat || ctrlKey || metaKey || altKey) return null;
  // "?" needs Shift on most keyboards.
  if (event.key === '?') return 'help';
  return !shiftKey && isLetter(event, 'n') ? 'next' : null;
};

/** Where letters are text, or choose something in an open list. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="listbox"], [role="tree"]') !== null;

/** Where the owner deals with an entry of the "Needs you" list. A card of that panel is pointed out in it. */
export const placeOf = (item: Attention): string => {
  // Not told of in a notification, so it has no address there.
  if (item.kind === 'declined') return paths.task(item.task.projectId, item.task.id);
  const address = item.kind === 'machine' ? paths.computerSettings : addressOf(item, item.key);
  // These addresses are pages the owner may be on already, where going to them would show nothing.
  const isPlainPage = item.kind === 'machine' || item.kind === 'lead' || item.kind === 'role' || item.kind === 'note';
  return isPlainPage ? paths.needsYou(address, item.key) : address;
};

/** Which entry was jumped to last, and where it stood: it is gone once it is dealt with. */
export interface Jump {
  key: string;
  index: number;
}

/** The entry after the last one, round and round, so that pressing again goes on. */
export const nextNeed = (items: readonly Attention[], last: Jump | null): Jump | null => {
  if (items.length === 0) return null;
  const found = last ? items.findIndex(item => item.key === last.key) : -1;
  // What took the place of a finished one is the next one.
  const index = (found >= 0 ? found + 1 : (last?.index ?? 0)) % items.length;
  return { key: items[index]!.key, index };
};
