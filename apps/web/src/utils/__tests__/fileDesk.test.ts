import { EditorState } from '@codemirror/state';
import type { ShownFile } from '@orc/contracts';
import { clearDesks, deskOf } from '../fileDesk';

const file = (text: string): ShownFile => ({ sha: 'a'.repeat(40), text, isCut: false, hidden: null, hash: 'b'.repeat(64), readOnly: null });
const typed = (text: string) => ({ state: EditorState.create({ doc: text }), scroll: null, version: 1 });
const isAsked = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

afterEach(clearDesks);

describe('FileDesk', () => {
  it('should be one for each project and task, for as long as the page', () => {
    expect(deskOf('p1', null)).toBe(deskOf('p1', null));
    expect(deskOf('p1', 't1')).not.toBe(deskOf('p1', null));
  });

  it('should unfold the tree down to a file it shows, and open each file once', () => {
    const desk = deskOf('p1', null);
    desk.show('src/lib/a.ts');
    desk.show('b.ts');
    desk.show('src/lib/a.ts', 7);
    expect(desk.read()).toMatchObject({ shown: 'src/lib/a.ts', cursor: 'src/lib/a.ts', isTreeInFront: false, open: new Set(['src', 'src/lib']) });
    expect(desk.read().files.map(({ path, goTo }) => [path, goTo?.line])).toEqual([['src/lib/a.ts', 7], ['b.ts', undefined]]);
  });

  it('should know what is not saved, and keep the page from being left with it', () => {
    const desk = deskOf('p1', null);
    desk.show('a.ts');
    desk.changeFile('a.ts', { file: file('one') });
    desk.keep('a.ts', typed('two'));
    expect([desk.file('a.ts')!.isDirty, desk.text('a.ts'), isAsked()]).toEqual([true, 'two', true]);
    desk.keep('a.ts', typed('one'));
    expect([desk.file('a.ts')!.isDirty, isAsked()]).toEqual([false, false]);
    // Something was typed while it was being saved.
    desk.keep('a.ts', typed('three'));
    desk.saved('a.ts', 'two', 'c'.repeat(64));
    expect(desk.file('a.ts')).toMatchObject({ isDirty: true, file: { text: 'two', hash: 'c'.repeat(64) } });
  });

  it('should show the neighbour of a file that is closed, and then the tree', () => {
    const desk = deskOf('p1', null);
    for (const path of ['a', 'b', 'c']) desk.show(path);
    desk.show('b');
    desk.drop('b');
    expect(desk.read().shown).toBe('c');
    desk.drop('c');
    expect(desk.read().shown).toBe('a');
    desk.drop('a');
    expect(desk.read()).toMatchObject({ shown: null, isTreeInFront: true });
    // The end of an editor comes after its file was closed.
    desk.keep('a', typed('x'));
    expect(desk.editor('a')).toBeUndefined();
  });
});
