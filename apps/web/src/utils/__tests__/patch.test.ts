import { parsePatch } from '../patch';

const kinds = (patch: string) => parsePatch(patch).map(line => line.kind);
const places = (patch: string) => parsePatch(patch).flatMap(({ place }) => (place ? [`${place.path} ${place.side} ${place.line}`] : []));

describe('parsePatch', () => {
  it('should tell headers, hunks and changed lines apart', () => {
    const patch = 'diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n';
    expect(kinds(patch)).toEqual(['file', 'meta', 'meta', 'meta', 'hunk', 'same', 'del', 'add']);
  });

  it('should not take a changed line for a header', () => {
    const patch = '@@ -1,2 +1,2 @@\n--- a comment\n+++ b\n-@@ -1 +1 @@\n+diff --git a b\ndiff --git a/y b/y\n';
    expect(kinds(patch)).toEqual(['hunk', 'del', 'add', 'del', 'add', 'file']);
  });

  it('should understand hunks without a count and files without a last line break', () => {
    expect(kinds('@@ -1 +1 @@ function a() {\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file')).toEqual([
      'hunk',
      'del',
      'meta',
      'add',
      'meta',
    ]);
  });

  it('should write out characters that change the order of the text', () => {
    expect(parsePatch('@@ -0,0 +1 @@\n+if (a\u202Eb) {')[1]).toMatchObject({ kind: 'add', text: '+if (a<U+202E>b) {' });
  });

  it('should count the lines of every hunk, removed ones in the old file', () => {
    const patch = '--- a/x\n+++ b/x\n@@ -4,3 +4,3 @@\n same\n-old\n+new\n same\n@@ -20 +20,2 @@\n same\n+more\n';
    expect(places(patch)).toEqual(['x new 4', 'x old 5', 'x new 5', 'x new 6', 'x new 20', 'x new 21']);
  });

  it.each([
    ['a new file', '--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1 @@\n+a', 'src/new.ts new 1'],
    ['a deleted file', '--- a/src/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-a', 'src/old.ts old 1'],
    ['a renamed file', '--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b', 'new.ts old 1'],
    ['a name with a space', '--- a/my file.ts\t\n+++ b/my file.ts\t\n@@ -0,0 +1 @@\n+a', 'my file.ts new 1'],
    ['a quoted name', '--- /dev/null\n+++ "b/a\\"b.ts"\n@@ -0,0 +1 @@\n+a', 'a\\"b.ts new 1'],
  ])('should name the file of %s', (_, patch, expected) => {
    expect(places(patch)[0]).toBe(expected);
  });

  it('should start again after a change that was too large to show', () => {
    const patch =
      'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1,900 @@\n+a\n\\ The rest of this change is too large to show\ndiff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -7 +7 @@\n-b\n+c\n';
    expect(places(patch)).toEqual(['x new 1', 'y old 7', 'y new 7']);
  });
});
