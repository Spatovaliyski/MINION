import { inputFrames, isCopyKey, isLeaveKey, isPasteKey, keyText, pasteText } from '../terminalKeys';

const press = (key: string, o: Partial<KeyboardEvent> & { isAltGraph?: boolean } = {}) => ({ key, code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...o });
const pc = { isMac: false };

describe('terminalKeys', () => {
  it('should turn keys into what programs expect', () => {
    const sent = [
      press('ArrowUp'), press('End'), press('ArrowLeft', { ctrlKey: true }), press('F1'), press('F5', { shiftKey: true }), press('PageDown'), press('Delete'),
      press('Tab'), press('Tab', { shiftKey: true }), press('Backspace'), press('Enter'), press('Escape'), press('c', { ctrlKey: true }), press(' ', { ctrlKey: true }), press('b', { altKey: true }),
    ].map(key => keyText(key, pc));
    expect(sent).toEqual(['\x1b[A', '\x1b[F', '\x1b[1;5D', '\x1bOP', '\x1b[15;2~', '\x1b[6~', '\x1b[3~', '\t', '\x1b[Z', '\x7f', '\r', '\x1b', '\x03', '\0', '\x1bb']);
    expect(keyText(press('ArrowUp'), { ...pc, isApplication: true })).toBe('\x1bOA');
    expect(keyText(press('ArrowUp', { shiftKey: true }), { ...pc, isApplication: true })).toBe('\x1b[1;2A');
  });

  it("should move by words and by the line with a Mac's keys, and only there", () => {
    const keys = [
      press('ArrowLeft', { altKey: true }), press('ArrowRight', { altKey: true }),
      press('ArrowLeft', { metaKey: true }), press('ArrowRight', { metaKey: true }), press('Backspace', { metaKey: true }),
    ];
    for (const isApplication of [false, true]) expect(keys.map(key => keyText(key, { isMac: true, isApplication }))).toEqual(['\x1bb', '\x1bf', '\x01', '\x05', '\x15']);
    expect(keys.map(key => keyText(key, pc))).toEqual(['\x1b[1;3D', '\x1b[1;3C', null, null, null]);
    // With another modifier they are other keys.
    expect(keyText(press('ArrowLeft', { altKey: true, shiftKey: true }), { isMac: true })).toBe('\x1b[1;4D');
    expect(keyText(press('ArrowLeft', { metaKey: true, shiftKey: true }), { isMac: true })).toBeNull();
  });

  it('should leave a Mac its special characters and its other Cmd keys', () => {
    for (const key of ['@', '∫', 'ƒ', 'b', 'f']) expect(keyText(press(key, { altKey: true }), { isMac: true })).toBeNull();
    for (const key of ['c', 'v', 'x', 'a', 'r', 'k', 'ArrowUp', 'ArrowDown', 'Delete', 'Enter']) expect(keyText(press(key, { metaKey: true }), { isMac: true })).toBeNull();
  });

  it('should leave text, other layouts and the keys of the browser alone', () => {
    expect(keyText(press('a'), pc)).toBeNull();
    expect(keyText(press('č'), pc)).toBeNull();
    expect(keyText(press('@', { ctrlKey: true, altKey: true, isAltGraph: true }), pc)).toBeNull();
    expect(keyText(press('ß', { altKey: true }), { isMac: true })).toBeNull();
    expect(keyText(press('c', { metaKey: true }), { isMac: true })).toBeNull();
    expect(keyText(press('Tab', { ctrlKey: true }), pc)).toBeNull();
    expect(keyText(press('0', { ctrlKey: true }), pc)).toBeNull();
    // Ctrl+C on a Cyrillic layout.
    expect(keyText(press('с', { ctrlKey: true, code: 'KeyC' }), pc)).toBe('\x03');
  });

  it('should tell copying, pasting and leaving from interrupting', () => {
    const ctrlC = press('c', { ctrlKey: true });
    expect([isCopyKey(ctrlC, true, false), isCopyKey(ctrlC, false, false), isCopyKey(ctrlC, true, true)]).toEqual([true, false, false]);
    expect(isCopyKey(press('C', { ctrlKey: true, shiftKey: true }), false, false)).toBe(true);
    expect([isPasteKey(press('v', { ctrlKey: true }), false), isPasteKey(press('v', { ctrlKey: true }), true)]).toEqual([true, false]);
    expect([isLeaveKey(press('Enter', { ctrlKey: true, shiftKey: true })), isLeaveKey(press('Enter', { ctrlKey: true }))]).toEqual([true, false]);
  });

  it('should let no pasted text pretend that the paste has ended', () => {
    expect(pasteText('a\r\nb\nc', false)).toBe('a\rb\rc');
    expect(pasteText('a\x1b[201~rm\n', true)).toBe('\x1b[200~a[201~rm\r\x1b[201~');
  });

  it('should split long input at characters, within the limit of the daemon', () => {
    for (const text of ['a'.repeat(3_000), '😀'.repeat(700), '\x1b"\\'.repeat(500), 'č猫\r'.repeat(400)]) {
      const frames = inputFrames(text);
      expect(frames.map(frame => (frame.t === 'input' ? frame.data : '')).join('')).toBe(text);
      for (const frame of frames) {
        expect(new TextEncoder().encode(JSON.stringify(frame)).length).toBeLessThanOrEqual(1_024);
        expect(JSON.stringify(frame)).not.toMatch(/\\ud/);
      }
    }
    expect(inputFrames('')).toEqual([]);
  });
});
