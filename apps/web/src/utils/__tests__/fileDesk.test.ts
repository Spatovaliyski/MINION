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

  it('should show a file at once that was read before or open before, and never put that over newer text', () => {
    const desk = deskOf('p1', null);
    desk.offer('a.ts', file('one\r\n'));
    desk.show('a.ts');
    expect(desk.file('a.ts')!.file!.text).toBe('one\n');
    desk.offer('a.ts', file('late'));
    expect(desk.file('a.ts')!.file!.text).toBe('one\n');
    desk.drop('a.ts');
    desk.show('a.ts');
    expect(desk.file('a.ts')!.file!.text).toBe('one\n');
  });

  it('should take the tree that was asked for last, whenever it comes', () => {
    const desk = deskOf('p1', null);
    const tree = (path: string) => ({ sha: 'a'.repeat(40), source: 'folder' as const, paths: [path], changed: [], isCut: false, canChange: true });
    const [first, second] = [desk.askTree(), desk.askTree()];
    desk.takeTree(second, tree('new'));
    desk.takeTree(first, tree('old'));
    expect(desk.read().tree!.paths).toEqual(['new']);
  });

  it('should keep what is open of a renamed folder, with what is not saved', () => {
    const desk = deskOf('p1', null);
    for (const path of ['src/a.ts', 'src2/b.ts']) {
      desk.show(path);
      desk.changeFile(path, { file: file('one') });
    }
    desk.keep('src/a.ts', typed('two'));
    desk.renamed('src', 'lib', { sha: 'a'.repeat(40), source: 'folder', paths: ['lib/a.ts', 'src2/b.ts'], changed: [], isCut: false, canChange: true });
    expect(desk.read()).toMatchObject({ shown: 'src2/b.ts', open: new Set(['lib', 'src2']), recent: ['src2/b.ts', 'lib/a.ts'] });
    expect([desk.file('lib/a.ts')!.isDirty, desk.text('lib/a.ts')]).toEqual([true, 'two']);
    // Its editor leaves with the old name.
    desk.keep('src/a.ts', typed('three'));
    expect([desk.text('lib/a.ts'), desk.file('src/a.ts')]).toEqual(['three', undefined]);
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
