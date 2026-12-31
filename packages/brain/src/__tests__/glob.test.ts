import { describe, expect, it } from 'vitest';
import { compileGlob } from '../glob.ts';

const matches = (glob: string, path: string): boolean => compileGlob(glob)!.matches(path);

describe('compileGlob', () => {
  it.each([
    ['src/**', 'src/a/b.ts', true], ['src/**', 'src', false], ['src/**', 'srcs/a.ts', false],
    ['src/auth', 'src/auth/a/b.ts', true], ['src/auth/', 'src/auth/a.ts', true], ['src/auth', 'src/authority.ts', false],
    ['src/*', 'src/a.ts', true], ['src/*', 'src/a/b.ts', false], ['./src/*.ts', 'src/a.ts', true], ['/src/*.ts', 'src/a.ts', true],
    ['**/*.test.ts', 'a.test.ts', true], ['**/*.test.ts', 'a/b/c.test.ts', true], ['**/*.test.ts', 'a/b/c.ts', false],
    ['**/auth/**', 'x/auth/y/z.ts', true], ['**/auth', 'x/auth/y.ts', true], ['a/**/z/*.ts', 'a/z/q.ts', true], ['a/**/z/*.ts', 'a/b/z/c/z/q.ts', true],
    ['src/{a,b}/**', 'src/b/x.ts', true], ['src/{a,b}/**', 'src/c/x.ts', false], ['{a,b{c,d}}/x', 'bd/x', true],
    ['a?c.ts', 'abc.ts', true], ['a?c.ts', 'ac.ts', false], ['*a*b', 'xaxbxb', true], ['*a*b', 'xaxbx', false],
    ['a(b+)+', 'a(b+)+', true], ['[ab].ts', 'a.ts', false], ['SRC/**', 'src/a.ts', false],
  ])('%s on %s: %s', (glob, path, expected) => {
    expect(matches(glob, path)).toBe(expected);
  });

  it('refuses what it cannot use', () => {
    for (const glob of ['', '  ', '../x', 'a/../b', 'a\\b', 'a\nb', 'x'.repeat(300), '{a,b}'.repeat(8)]) expect(compileGlob(glob)).toBeNull();
  });

  it('knows how every match starts', () => {
    expect(compileGlob('src/auth/**')!.prefix).toBe('src/auth');
    expect(compileGlob('src/{api,app}/*.ts')!.prefix).toBe('src/ap');
    expect(compileGlob('**/x')!.prefix).toBe('');
  });

  it('stays fast on globs made to be slow', () => {
    const started = performance.now();
    expect(matches(`${'*a'.repeat(90)}b`, 'a'.repeat(1000))).toBe(false);
    expect(matches(`${'**/a/'.repeat(39)}b`, `${'a/'.repeat(39)}c`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
