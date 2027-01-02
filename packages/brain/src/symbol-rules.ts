import type { Collector } from './collector.ts';
import type { GrammarName } from './languages.ts';
import type { Reader } from './tree-sitter.ts';
import type { SymbolKind } from './types.ts';

/**
 * What to do with a node type. 'enter' looks at its children. A function records something and
 * returns the container name for the children, null for none, or undefined to stay outside.
 * Unlisted types are skipped with everything in them. Inside a function the collector keeps only
 * functions and classes, so the rules needn't tell its variables from those of the file.
 */
export type Rule = 'enter' | ((node: Reader, out: Collector, container: string | null) => string | null | undefined);
export type Rules = Partial<Record<string, Rule>>;

const leaf =
  (kind: SymbolKind, field = 'name'): Rule =>
  (node, out, container) =>
    void out.symbol(kind, node.name(field), node, container);

/** Like leaf, but the children belong to it. */
const scope =
  (kind: SymbolKind, field = 'name'): Rule =>
  (node, out, container) => {
    const name = node.name(field);
    out.symbol(kind, name, node, container);
    return name || container;
  };

/** A method inside a class, and a plain function at the top or inside another one. */
const functionIn: Rule = (node, out, container) => {
  const name = node.name();
  out.symbol(container && !node.isLocal ? 'method' : 'function', name, node, container);
  return name || container;
};

const unquote = (text: string): string => text.replace(/^["'<`]|["'>`]$/g, '');

const importFrom =
  (field: string): Rule =>
  (node, out) => {
    const source = node.field(field);
    if (source) out.import(unquote(source.text()));
    return undefined;
  };

/** Statements that can have functions in them. At the top of a file they are skipped. */
const inFunction: Rule = (node, _, container) => (node.isLocal ? container : undefined);

const isFunction = (type: string | undefined): boolean => type === 'arrow_function' || type === 'function_expression' || type === 'generator_function';

/** `useCallback(() => {})`, `memo(function () {})`: what they return is the function for everybody who reads the code. */
const isWrapper = (node: Reader): boolean => node.type === 'call_expression' && /^(?:React\.)?(?:use[A-Z]\w*|memo|forwardRef)$/.test(node.name('function'));
const wrapsFunction = (node: Reader): boolean => isWrapper(node) && isFunction(node.field('arguments')?.child(0)?.type);

const OBJECTS = new Set(['object', 'as_expression', 'satisfies_expression', 'parenthesized_expression']);

/** Names a function value, and goes into it or into an object, where more functions can be. */
const member =
  (key: string): Rule =>
  (node, out, container) => {
    const value = node.field('value');
    if (!value) return undefined;
    const name = unquote(node.name(key));
    if (isFunction(value.type) || wrapsFunction(value)) out.symbol('method', name, node, container);
    else if (!OBJECTS.has(value.type)) return undefined;
    return name || container;
  };

const script: Rules = {
  ERROR: 'enter',
  import_statement: (node, out) => readScriptNames(node, out),
  export_statement: (node, out, container) => {
    if (node.field('source')) readScriptNames(node, out);
    return container;
  },
  ambient_declaration: 'enter',
  // `namespace X {}` is wrapped in an expression in the TypeScript grammar.
  expression_statement: 'enter',
  internal_module: scope('namespace'),
  module: (node, out, container) => {
    const name = unquote(node.name());
    out.symbol('namespace', name, node, container);
    return name || container;
  },
  statement_block: 'enter',
  if_statement: inFunction,
  else_clause: inFunction,
  for_statement: inFunction,
  for_in_statement: inFunction,
  while_statement: inFunction,
  try_statement: inFunction,
  catch_clause: inFunction,
  finally_clause: inFunction,
  switch_statement: inFunction,
  switch_body: inFunction,
  switch_case: inFunction,
  switch_default: inFunction,
  return_statement: 'enter',
  arrow_function: 'enter',
  function_expression: 'enter',
  call_expression: (node, _, container) => (isWrapper(node) ? container : undefined),
  arguments: 'enter',
  object: 'enter',
  as_expression: 'enter',
  satisfies_expression: 'enter',
  parenthesized_expression: 'enter',
  pair: member('key'),
  function_declaration: scope('function'),
  generator_function_declaration: scope('function'),
  function_signature: leaf('function'),
  class_declaration: scope('class'),
  abstract_class_declaration: scope('class'),
  class_body: 'enter',
  method_definition: scope('method'),
  abstract_method_signature: leaf('method'),
  public_field_definition: member('name'),
  field_definition: member('property'),
  interface_declaration: leaf('interface'),
  type_alias_declaration: leaf('type'),
  enum_declaration: leaf('enum'),
  lexical_declaration: 'enter',
  variable_declaration: 'enter',
  variable_declarator: (node, out, container) => {
    if (node.field('name')?.type !== 'identifier') return undefined;
    const name = node.name();
    const value = node.field('value');
    const holdsFunction = value !== null && (isFunction(value.type) || wrapsFunction(value));
    out.symbol(holdsFunction ? 'function' : 'const', name, node, container);
    return holdsFunction || (value && OBJECTS.has(value.type)) ? name : undefined;
  },
};

const MAX_CLAUSE = 20_000;

/**
 * `import a, { b as c } from 'x'`, `import * as d from 'x'`, and the same with `export`. A file that
 * only passes names on is followed to where they come from, so what it exports counts as used.
 */
function readScriptNames(node: Reader, out: Collector): undefined {
  const source = node.field('source');
  const from = source ? out.import(unquote(source.text())) : -1;
  if (from === -1) return undefined;
  out.skipUses(node.line, node.end);
  const text = node.text(MAX_CLAUSE);
  const isExport = text.startsWith('export');
  const clause = text
    .slice(6, source!.node.startIndex - node.node.startIndex)
    .replace(/\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^ ?type\b(?! from\b)/, '')
    .replace(/\bfrom ?$/, '');
  const add = (local: string, name: string): void => (isExport ? out.use(name, from) : out.bind(local, name, from));
  const open = clause.indexOf('{');
  for (const part of open === -1 ? [] : clause.slice(open + 1).split(/[,}]/)) {
    const [name, alias] = part.trim().replace(/^type (?!as\b)/, '').split(' as ');
    // Whoever reads `Card` from this file looks for that name and not for `default`.
    if (name) add(alias ?? name, name === 'default' ? (alias ?? name) : name);
  }
  const head = open === -1 ? clause : clause.slice(0, open);
  const whole = /\*(?: ?as ([\w$]+))?/.exec(head);
  if (whole && (isExport || whole[1])) add(whole[1] ?? '', '*');
  const main = isExport ? undefined : /^ ?([\w$]+)/.exec(head)?.[1];
  if (main) add(main, main);
  return undefined;
}

const pythonName = /^[\w.]+$/;

const python: Rules = {
  ERROR: 'enter',
  block: 'enter',
  if_statement: 'enter',
  try_statement: 'enter',
  decorated_definition: 'enter',
  class_definition: scope('class'),
  function_definition: functionIn,
  expression_statement: 'enter',
  assignment: (node, out, container) => {
    const name = node.name('left');
    if (!container && /^[A-Z][A-Z0-9_]*$/.test(name)) out.symbol('const', name, node);
    return undefined;
  },
  import_statement: (node, out) => {
    for (const part of node.text(2000).replace(/^import\s/, '').split(',')) {
      const name = part.trim().split(/\s/, 1)[0]!;
      if (!pythonName.test(name)) continue;
      const alias = /\sas\s+(\w+)$/.exec(part.trim())?.[1];
      out.bind(alias ?? name.slice(name.lastIndexOf('.') + 1), '*', out.import(name));
    }
    out.skipUses(node.line, node.end);
    return undefined;
  },
  // `from a import b`: b can be a module of its own or a name inside a. The resolver tries both.
  import_from_statement: (node, out) => {
    const from = node.name('module_name');
    const text = node.text(4000);
    const names = text.slice(text.indexOf('import', text.indexOf(from) + from.length) + 6).replace(/[()\\]/g, ' ');
    for (const part of names.split(/[,\n]/)) {
      const name = part.trim().split(/\s/, 1)[0]!;
      const whole = name === '*' ? out.import(from) : -1;
      if (whole !== -1) out.use('*', whole);
      else if (pythonName.test(name)) out.bind(/\sas\s+(\w+)$/.exec(part.trim())?.[1] ?? name, name, out.import(from.endsWith('.') ? from + name : `${from}.${name}`));
    }
    out.skipUses(node.line, node.end);
    return undefined;
  },
};

const csharp: Rules = {
  ERROR: 'enter',
  declaration_list: 'enter',
  preproc_if: 'enter',
  preproc_region: 'enter',
  namespace_declaration: scope('namespace'),
  file_scoped_namespace_declaration: scope('namespace'),
  using_directive: (node, out) => {
    const text = node.text().replace(/^(?:global\s+)?using\s+(?:static\s+)?/, '').replace(/;$/, '');
    const name = text.slice(text.indexOf('=') + 1).trim();
    if (/^[\w.]+$/.test(name)) out.import(name);
    return undefined;
  },
  class_declaration: scope('class'),
  struct_declaration: scope('struct'),
  record_declaration: scope('class'),
  interface_declaration: scope('interface'),
  enum_declaration: leaf('enum'),
  delegate_declaration: leaf('type'),
  method_declaration: scope('method'),
  block: 'enter',
  local_function_statement: scope('function'),
  property_declaration: leaf('property'),
  event_declaration: leaf('signal'),
};

const go: Rules = {
  ERROR: 'enter',
  import_declaration: 'enter',
  import_spec_list: 'enter',
  import_spec: (node, out) => {
    const path = unquote(node.name('path'));
    out.bind(node.name() || path.slice(path.lastIndexOf('/') + 1), '*', out.import(path));
    out.skipUses(node.line, node.line);
    return undefined;
  },
  block: 'enter',
  statement_list: 'enter',
  expression_list: 'enter',
  func_literal: 'enter',
  short_var_declaration: (node, out, container) => {
    if (node.field('right')?.child(0)?.type !== 'func_literal') return undefined;
    const name = node.name('left');
    out.symbol('function', name, node, container);
    return name;
  },
  function_declaration: scope('function'),
  method_declaration: (node, out) => {
    // `(r *Reader[T])` -> Reader
    const receiver = /([\p{L}_][\p{L}\p{N}_]*)\s*(?:\[[^\]]{0,100}\])?\s*\)$/u.exec(node.name('receiver'))?.[1];
    const name = node.name();
    out.symbol('method', name, node, receiver);
    return name;
  },
  type_declaration: 'enter',
  type_spec: (node, out) => {
    const type = node.field('type')?.type;
    return void out.symbol(type === 'struct_type' ? 'struct' : type === 'interface_type' ? 'interface' : 'type', node.name(), node);
  },
  type_alias: leaf('type'),
  const_declaration: 'enter',
  const_spec: leaf('const'),
  var_declaration: 'enter',
  var_spec_list: 'enter',
  var_spec: leaf('const'),
};

const rust: Rules = {
  ERROR: 'enter',
  declaration_list: 'enter',
  block: 'enter',
  function_item: functionIn,
  function_signature_item: leaf('method'),
  struct_item: leaf('struct'),
  union_item: leaf('struct'),
  enum_item: leaf('enum'),
  trait_item: scope('trait'),
  type_item: leaf('type'),
  const_item: leaf('const'),
  static_item: leaf('const'),
  macro_definition: leaf('macro'),
  impl_item: node => /^[\w:]+/.exec(node.name('type'))?.[0] ?? null,
  mod_item: (node, out, container) => {
    const name = node.name();
    if (node.field('body')) {
      out.symbol('namespace', name, node, container);
      return null;
    }
    out.import(`mod ${name}`);
    return undefined;
  },
  use_declaration: (node, out) => {
    const use = node.field('argument');
    if (use) for (const path of rustPaths(use.text(2000))) out.bind(path.slice(path.lastIndexOf(':') + 1), path.slice(path.lastIndexOf(':') + 1), out.import(path));
    out.skipUses(node.line, node.end);
    return undefined;
  },
};

/** `crate::a::{b, c::{d, e}}` -> crate::a::b, crate::a::c. One level is enough to find the file. */
function rustPaths(text: string): string[] {
  const open = text.indexOf('{');
  const clean = (path: string): string => path.replace(/\s+as\s+\w+/, '').replace(/::\*?$|\s/g, '');
  if (open === -1) return [clean(text)];
  const prefix = clean(text.slice(0, open));
  const items: string[] = [];
  let depth = 0;
  let item = '';
  for (const c of text.slice(open + 1)) {
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      items.push(item);
      item = '';
    } else if (depth === 0) item += c;
    if (depth < 0) break;
  }
  items.push(item);
  return items.map(clean).filter(path => /^[\w:]+$/.test(path)).map(path => (path === 'self' ? prefix : prefix ? `${prefix}::${path}` : path));
}

const java: Rules = {
  ERROR: 'enter',
  class_body: 'enter',
  interface_body: 'enter',
  enum_body: 'enter',
  enum_body_declarations: 'enter',
  package_declaration: (node, out) => void out.symbol('namespace', node.text().replace(/^package\s+|\s*;$/g, ''), node),
  import_declaration: (node, out) => {
    const path = node.text().replace(/^import\s+(?:static\s+)?|\s*;$/g, '').replace(/\.\*$/, '');
    const name = path.slice(path.lastIndexOf('.') + 1);
    out.bind(name, name, out.import(path));
    out.skipUses(node.line, node.line);
    return undefined;
  },
  class_declaration: scope('class'),
  record_declaration: scope('class'),
  interface_declaration: scope('interface'),
  annotation_type_declaration: scope('interface'),
  enum_declaration: scope('enum'),
  method_declaration: leaf('method'),
};

/** Finds the name inside `*(&name)(int)`. Null when it isn't a function or has no plain name. */
function cppFunctionName(node: Reader): string | null {
  let isCall = false;
  for (let current = node.field('declarator'), depth = 0; current && depth < 8; depth++) {
    if (current.type === 'function_declarator') isCall = true;
    const next = current.field('declarator') ?? (current.type === 'reference_declarator' ? current.child(0) : null);
    if (!next) return isCall ? current.text() : null;
    current = next;
  }
  return null;
}

const cppFunction: Rule = (node, out, container) => {
  const name = cppFunctionName(node);
  if (!name) return undefined;
  // `Player::jump` outside its class
  const at = name.lastIndexOf('::');
  const owner = at === -1 ? container : name.slice(0, at);
  return void out.symbol(owner ? 'method' : 'function', at === -1 ? name : name.slice(at + 2), node, owner);
};

/** With `<>` these come with the compiler, also when the repository has a string.h of its own. */
const C_LIBRARY = new Set(
  ('assert complex ctype errno fenv float inttypes iso646 limits locale math setjmp signal stdalign stdarg stdatomic stdbool stddef stdint stdio ' +
    'stdlib stdnoreturn string tgmath threads time uchar unistd wchar wctype').split(' ').map(name => `<${name}.h>`),
);
const importHeader = importFrom('path') as Exclude<Rule, 'enter'>;

/** Without a body it is only a use or a forward declaration. */
const cppType =
  (kind: SymbolKind): Rule =>
  (node, out, container) => {
    if (!node.field('body')) return undefined;
    const name = node.name();
    out.symbol(kind, name, node, container);
    return name || container;
  };

const cpp: Rules = {
  ERROR: 'enter',
  // Header guards put the whole file inside one of these.
  preproc_if: 'enter',
  preproc_ifdef: 'enter',
  preproc_else: 'enter',
  preproc_elif: 'enter',
  linkage_specification: 'enter',
  declaration_list: 'enter',
  field_declaration_list: 'enter',
  template_declaration: 'enter',
  preproc_include: (node, out, container) => (C_LIBRARY.has(node.name('path')) ? undefined : importHeader(node, out, container)),
  preproc_function_def: leaf('macro'),
  namespace_definition: scope('namespace'),
  class_specifier: cppType('class'),
  struct_specifier: cppType('struct'),
  union_specifier: cppType('struct'),
  enum_specifier: (node, out, container) => {
    if (node.field('body')) out.symbol('enum', node.name(), node, container);
    return undefined;
  },
  function_definition: cppFunction,
  declaration: cppFunction,
  field_declaration: (node, out, container) => {
    cppFunction(node, out, container);
    // A nested class is the type of a field declaration.
    return container;
  },
  type_definition: (node, out, container) => {
    out.symbol('type', node.name('declarator'), node, container);
    return container;
  },
  alias_declaration: leaf('type'),
};

const css: Rules = {
  ERROR: 'enter',
  import_statement: (node, out) => void out.import(/["']([^"']{1,250})["']/.exec(node.text())?.[1] ?? ''),
  media_statement: 'enter',
  supports_statement: 'enter',
  at_rule: 'enter',
  block: 'enter',
  rule_set: 'enter',
  selectors: (node, out) => {
    for (const [, name] of node.text(2000).matchAll(/[.#]([A-Za-z_][\w-]*)/g)) out.symbolOnce('selector', name!, node);
    return undefined;
  },
  declaration: (node, out) => {
    const name = node.child(0)?.text() ?? '';
    if (name.startsWith('--')) out.symbolOnce('const', name, node);
    return undefined;
  },
  keyframes_statement: (node, out) => void out.symbolOnce('keyframes', node.child(0)?.text() ?? '', node),
};

export const grammarRules: Record<GrammarName, Rules> = {
  typescript: script,
  tsx: script,
  javascript: script,
  python,
  'c-sharp': csharp,
  go,
  rust,
  java,
  cpp,
  css,
};
