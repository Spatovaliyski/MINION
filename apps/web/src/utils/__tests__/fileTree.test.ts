import { findFiles, foldersAbove, foldersOf, kindOf, rowsOf } from '../fileTree';

const PATHS = ['b10.ts', 'b9.ts', 'src/app.ts', 'src/lib/app.test.ts', 'Zoo/a.md', 'src/lib/deep/x.ts'];

describe('the tree', () => {
  it('should put folders first and sort as people do', () => {
    expect(foldersOf(PATHS).in('').map(({ name }) => name)).toEqual(['src', 'Zoo', 'b9.ts', 'b10.ts']);
    expect(foldersOf(PATHS).in('src').map(({ path }) => path)).toEqual(['src/lib', 'src/app.ts']);
    expect(foldersOf(PATHS).in('gone')).toEqual([]);
  });

  it('should show what is unfolded, each row with its level and place', () => {
    const rows = rowsOf(foldersOf(PATHS), new Set(['src', 'src/lib/deep']));
    expect(rows.map(({ path, level }) => [path, level])).toEqual([['src', 1], ['src/lib', 2], ['src/app.ts', 2], ['Zoo', 1], ['b9.ts', 1], ['b10.ts', 1]]);
    expect(rows[1]).toMatchObject({ isOpen: false, position: 1, of: 2 });
  });

  it('should name the folders on the way', () => {
    expect(foldersAbove('a/b/c.ts')).toEqual(['a', 'a/b']);
    expect(foldersAbove('c.ts')).toEqual([]);
  });

  it('should tell the kind of a file by its end', () => {
    expect(['x/a.tsx', 'a.JSON', '.gitignore', 'LICENSE', 'a.b'].map(kindOf)).toEqual(['code', 'data', 'settings', 'text', 'other']);
  });
});

describe('findFiles', () => {
  it('should put the best name first, and also find letters with others between them', () => {
    expect(findFiles(PATHS, 'app', 9).paths).toEqual(['src/app.ts', 'src/lib/app.test.ts']);
    expect(findFiles(PATHS, 'lib\\deep', 9).paths).toEqual(['src/lib/deep/x.ts']);
    expect(findFiles(PATHS, 'slx', 9).paths).toEqual(['src/lib/deep/x.ts']);
    expect(findFiles(['src/p.ts', 'setup.ts', 'x/stp.ts'], 'stp', 9).paths).toEqual(['x/stp.ts', 'setup.ts']);
    expect(findFiles(PATHS, 'b', 1).paths).toEqual(['b9.ts']);
    expect(findFiles(PATHS, ' ', 9).paths).toEqual([]);
  });

  it('should understand a line', () => {
    expect(findFiles(PATHS, 'b9.ts:20', 9)).toEqual({ paths: ['b9.ts'], line: 20 });
    expect(findFiles(PATHS, 'b9.ts:', 9).line).toBeNull();
  });
});
