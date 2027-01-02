import { describe, expect, it, vi } from 'vitest';
import { entryOf, outline } from './helpers.ts';

// Every index run starts a worker and compiles grammars, which takes seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

const read = async (path: string, text: string) => {
  const entry = await entryOf(path, text);
  return { entry, symbols: outline(entry), imports: entry.imports };
};

describe('symbols by grammar', () => {
  it('reads TypeScript', async () => {
    const { entry, symbols, imports } = await read(
      'a.ts',
      `import type { A } from './types.ts';
import './side';
export * from "./more.ts";
export abstract class Store extends Base { open(): void { const hidden = 1; function inner() {} } close = () => {}; size = 1; }
export default function main() { return import('./lazy.ts'); }
interface Row {}
type Id = string;
enum Color { Red }
export const run = async () => {}, limit = 5;
const { x } = y;
namespace Deep { export function inside() {} }
declare module 'ext' { export function outside(): void }
describe('x', () => { const no = 1; });`,
    );
    expect(entry.parser).toBe('tree-sitter');
    expect(symbols).toEqual([
      'class Store', 'method Store.open', 'function open.inner', 'method Store.close', 'function main', 'interface Row', 'type Id', 'enum Color',
      'function run', 'const limit', 'namespace Deep', 'function Deep.inside', 'namespace ext', 'function ext.outside',
    ]);
    expect(entry.symbols[1]).toMatchObject({ line: 4 });
    expect(imports).toEqual(['./types.ts', './side', './more.ts', './lazy.ts']);
  });

  it('reads TSX and JavaScript', async () => {
    expect((await read('a.tsx', `export const Card = ({ a }: Props) => <div className="x">{a}</div>;`)).symbols).toEqual(['function Card']);
    const js = await read('a.cjs', `const fs = require('fs'), b = require("./b");\nclass Q { #secret() {} run = () => {} }\nfunction* gen() {}`);
    expect(js.symbols).toEqual(['const fs', 'const b', 'class Q', 'method Q.#secret', 'method Q.run', 'function gen']);
    expect(js.imports).toEqual(['fs', './b']);
  });

  it('reads Python', async () => {
    const { symbols, imports } = await read(
      'a.py',
      `import os, app.db as db\nfrom . import helpers\nfrom .core.jobs import (Job, # why\n  run as go)\nfrom x import *\nLIMIT = 3\nlower = 1\n@dec\nclass A(B):\n  SIZE = 1\n  async def go(self):\n    def no(): pass\ndef top(): pass\nif X:\n  def cond(): pass\n`,
    );
    expect(symbols).toEqual(['const LIMIT', 'class A', 'method A.go', 'function go.no', 'function top', 'function cond']);
    expect(imports).toEqual(['os', 'app.db', '.helpers', '.core.jobs.Job', '.core.jobs.run', 'x']);
  });

  it('reads C#', async () => {
    const { symbols, imports } = await read(
      'A.cs',
      `using System;\nusing static Game.Math;\nusing P = Game.Player;\nnamespace Game.Combat {\n public class Hit : MonoBehaviour { public int Damage { get; set; } void Update() {} struct Info {} }\n interface IHit { void Do(); }\n enum Kind { A } }`,
    );
    expect(symbols).toEqual([
      'namespace Game.Combat', 'class Game.Combat.Hit', 'property Hit.Damage', 'method Hit.Update', 'struct Hit.Info',
      'interface Game.Combat.IHit', 'method IHit.Do', 'enum Game.Combat.Kind',
    ]);
    expect(imports).toEqual(['System', 'Game.Math', 'Game.Player']);
    expect((await read('B.cs', 'namespace Game.UI;\npublic record Row(int A);')).symbols).toContain('namespace Game.UI');
  });

  it('reads Go', async () => {
    const { symbols, imports } = await read(
      'a.go',
      `package a\nimport (\n "fmt"\n x "example.com/app/store"\n)\ntype S struct{}\ntype I interface{ M() }\ntype N int\nfunc (s *S) Run() {}\nfunc Top[T any](a T) {}\nconst (\n A = 1\n B = 2\n)\nvar V = 1\n`,
    );
    expect(symbols).toEqual(['struct S', 'interface I', 'type N', 'method S.Run', 'function Top', 'const A', 'const B', 'const V']);
    expect(imports).toEqual(['fmt', 'example.com/app/store']);
  });

  it('reads Rust', async () => {
    const { symbols, imports } = await read(
      'a.rs',
      `use crate::store::{self, Row, deep::{A, B}};\nuse super::x::*;\nmod child;\nmod inline { pub fn f() {} }\npub struct S;\nenum E {}\ntrait T { fn go(&self); }\nimpl<X> T for S<X> { fn go(&self) {} }\nmacro_rules! mac { () => {} }\npub async fn top() {}`,
    );
    expect(symbols).toEqual([
      'namespace inline', 'function f', 'struct S', 'enum E', 'trait T', 'method T.go', 'method S.go', 'macro mac', 'function top',
    ]);
    expect(imports).toEqual(['crate::store', 'crate::store::Row', 'crate::store::deep', 'super::x', 'mod child']);
  });

  it('reads Java', async () => {
    const { symbols, imports } = await read(
      'A.java',
      `package com.x;\nimport static com.x.util.Text.join;\nimport com.x.db.*;\npublic class A { void go() {} static class In {} }\nenum E { X; void m() {} }\ninterface I { int f(); }`,
    );
    expect(symbols).toEqual(['namespace com.x', 'class A', 'method A.go', 'class A.In', 'enum E', 'method E.m', 'interface I', 'method I.f']);
    expect(imports).toEqual(['com.x.util.Text.join', 'com.x.db']);
  });

  it('reads C and C++', async () => {
    const { symbols, imports } = await read(
      'a.h',
      `#ifndef A_H\n#define A_H\n#include "core/b.h"\n#include <vector>\n#define MAX(a,b) ((a)>(b))\nnamespace game {\nclass Player : public Base { public: void jump(int a); int hp; struct In { int x; }; };\ntemplate <class T> T* make(T a) { return 0; }\nenum class Kind { A };\n}\nvoid game::Player::jump(int a) {}\ntypedef struct { int a; } Row;\nint sum(int a, int b);\nstruct Fwd;\n#endif`,
    );
    expect(symbols).toEqual([
      'macro MAX', 'namespace game', 'class game.Player', 'method Player.jump', 'struct Player.In', 'method game.make', 'enum game.Kind',
      'method game::Player.jump', 'type Row', 'function sum',
    ]);
    expect(imports).toEqual(['core/b.h', 'vector']);
  });

  it('reads CSS', async () => {
    const { symbols, imports } = await read(
      'a.css',
      `@import "./base.css";\n:root { --gap: 4px; }\n.card, .card:hover > #main { color: red }\n@media (width > 1px) { .wide { --gap: 1px } }\n@keyframes spin { from { top: 0 } }`,
    );
    expect(symbols).toEqual(['const --gap', 'selector card', 'selector main', 'selector wide', 'keyframes spin']);
    expect(imports).toEqual(['./base.css']);
  });

  it('keeps what it can read of broken code', async () => {
    const { entry, symbols } = await read('a.ts', 'export function good() {}\nclass { ((( \nexport function later() {}');
    expect(entry.parser).toBe('tree-sitter');
    expect(symbols).toContain('function good');
  });
});

describe('what a symbol says', () => {
  const service = `import { a as first, type Row } from './a.ts';
import * as db from './db.ts';
export { b } from './b.ts';

/** Starts the service. It waits for the folder. */
export const createService = (
  dir: string,
): Service => {
  const size = 1;
  /** Stops it. */
  const stop = async () => { if (size) { function last() {} } };
  const onClick = useCallback(() => {}, []);
  return {
    stop,
    start: (row: Row) => first(row, db.open),
    handlers: { get() { return 'first'; } },
  };
};
export const KEY = 'a-very-secret-value';
`;

  it('finds functions inside functions, in what they return and in the blocks between', async () => {
    const { symbols, entry } = await read('s.ts', service);
    expect(symbols).toEqual([
      'function createService', 'function createService.stop', 'function stop.last', 'function createService.onClick',
      'method createService.start', 'method handlers.get', 'const KEY',
    ]);
    expect(entry.symbols[0]).toEqual({
      name: 'createService', kind: 'function', line: 6, end: 18,
      signature: 'createService = ( dir: string, ): Service', about: 'Starts the service. It waits for the folder.',
    });
    expect(entry.symbols[1]).toMatchObject({ line: 11, about: 'Stops it.', signature: 'stop = async ()' });
  });

  it('keeps the value of a constant out of the index, because it can be a password', async () => {
    const { entry } = await read('s.ts', `${service}const AUTH = { token: "a-very-secret-value", other: \`a-very-secret-value\` };`);
    expect(JSON.stringify(entry)).not.toContain('secret-value');
  });

  it('notes what is used from other files, by the name it has there', async () => {
    const { entry } = await read('s.ts', `${service}// first\nconst x = { first: 1 }, y = x.first, z = 'first';\nfirst(y);`);
    expect(entry.imports).toEqual(['./a.ts', './db.ts', './b.ts']);
    expect(entry.uses).toEqual([['b', 2], ['Row', 0, 15], ['a', 0, 15, 22], ['open', 1, 15]]);
  });

  it('reads functions inside functions of other languages', async () => {
    expect((await read('a.go', 'package a\nfunc Run() {\n stop := func() {}\n x := 1\n}')).symbols).toEqual(['function Run', 'function Run.stop']);
    expect((await read('a.cs', 'class A { void Run() { int x = 1; void Stop() {} } }')).symbols).toEqual(['class A', 'method A.Run', 'function Run.Stop']);
    expect((await read('a.rs', 'fn run() { fn stop() {} const A: i32 = 1; }')).symbols).toEqual(['function run', 'function run.stop']);
  });

  it('gives the end of a block also without a grammar', async () => {
    const { entry } = await read('a.gd', '# Starts it.\nfunc run():\n\tvar x = 1\n\n\treturn x\n\nfunc stop():\n\tpass');
    expect(entry.symbols).toMatchObject([{ name: 'run', line: 2, end: 5, about: 'Starts it.' }, { name: 'stop', line: 7, end: 8 }]);
  });

  it('keeps what a file says about itself', async () => {
    expect((await entryOf('a.ts', "/**\n * Talks to the\n * server.\n */\nimport a from 'a';")).about).toBe('Talks to the server.');
    expect((await entryOf('a.ts', "// Copyright 2026 Somebody\n\nimport a from 'a';")).about).toBeUndefined();
    expect((await entryOf('a.ts', '/** Of the function. */\nfunction a() {}')).about).toBeUndefined();
  });
});

describe('symbols by line', () => {
  it('reads GDScript', async () => {
    const { entry, symbols, imports } = await read(
      'p.gd',
      `class_name Player\nextends "res://actors/base.gd"\nconst Bullet = preload("res://weapons/bullet.tscn")\nsignal died(reason)\nenum State { IDLE }\n@export var speed := 3\nfunc _ready() -> void:\n\tvar x = load("res://ui/hud.gd")\nstatic func make() -> Player:\nclass Inner:\n# func no():\n`,
    );
    expect(entry.parser).toBe('lines');
    expect(symbols).toEqual(['class Player', 'const Bullet', 'signal died', 'enum State', 'function _ready', 'function make', 'class Inner']);
    expect(imports).toEqual(['res://actors/base.gd', 'res://weapons/bullet.tscn', 'res://ui/hud.gd']);
  });

  it('reads SCSS, shell, SQL, Kotlin and Swift', async () => {
    expect((await read('a.scss', `@use './variables' as *;\n$gap: 4px;\n@mixin compact {\n.card {\n  color: #fff;\n`)).symbols).toEqual(['const $gap', 'function compact', 'selector card']);
    expect((await read('a.sh', `build() {\nfunction test_all {\necho function`)).symbols).toEqual(['function build', 'function test_all']);
    expect((await read('a.sql', 'CREATE TABLE IF NOT EXISTS users (\ncreate or replace view v as')).symbols).toEqual(['type users', 'type v']);
    expect((await read('a.kt', 'data class Row(val a: Int)\nprivate suspend fun load(): Int')).symbols).toEqual(['class Row', 'function load']);
    expect((await read('a.swift', 'public final class A: B {\n  func go() {}\nreturn func_x')).symbols).toEqual(['class A', 'function go']);
  });
});

describe('Markdown', () => {
  it('collects headings outside code and front matter', async () => {
    const entry = await entryOf(
      'README.md',
      '---\ntitle: x\n---\n# The **App** #\n\n[![ci](x)](y)\n\nIt sells [painted icons](http://x) to people who like icons.\n\n```sh\n# not a heading\n```\nSetup\n-----\n####### seven\n## Use `it`\n',
    );
    expect(entry.headings).toEqual([
      { text: 'The App', level: 1, line: 4 },
      { text: 'Setup', level: 2, line: 13 },
      { text: 'Use it', level: 2, line: 16 },
    ]);
    expect(entry.intro).toBe('It sells painted icons to people who like icons.');
  });
});
