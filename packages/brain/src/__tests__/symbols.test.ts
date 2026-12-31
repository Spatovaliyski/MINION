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
      'class Store', 'method Store.open', 'method Store.close', 'function main', 'interface Row', 'type Id', 'enum Color',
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
    expect(symbols).toEqual(['const LIMIT', 'class A', 'method A.go', 'function top', 'function cond']);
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
