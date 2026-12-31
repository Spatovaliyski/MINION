import type { Collector } from './collector.ts';
import type { GrammarName } from './languages.ts';
import type { Reader } from './tree-sitter.ts';
import type { SymbolKind } from './types.ts';

/**
 * What to do with a node type. 'enter' looks at its children. A function records something and
 * returns the container name for the children, null for none, or undefined to stay outside.
 * Unlisted types are skipped with everything in them.
 */
export type Rule = 'enter' | ((node: Reader, out: Collector, container: string | null) => string | null | undefined);
export type Rules = Partial<Record<string, Rule>>;

const leaf =
  (kind: SymbolKind, field = 'name'): Rule =>
  (node, out, container) =>
    void out.symbol(kind, node.name(field), node.line, container);

/** Like leaf, but the children belong to it. */
const scope =
  (kind: SymbolKind, field = 'name'): Rule =>
  (node, out, container) => {
    const name = node.name(field);
    out.symbol(kind, name, node.line, container);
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

const isFunction = (type: string | undefined): boolean => type === 'arrow_function' || type === 'function_expression' || type === 'function';

const script: Rules = {
  ERROR: 'enter',
  import_statement: importFrom('source'),
  export_statement: (node, out, container) => {
    const source = node.field('source');
    if (source) out.import(unquote(source.text()));
    return container;
  },
  ambient_declaration: 'enter',
  // `namespace X {}` is wrapped in an expression in the TypeScript grammar.
  expression_statement: 'enter',
  internal_module: scope('namespace'),
  module: (node, out, container) => {
    const name = unquote(node.name());
    out.symbol('namespace', name, node.line, container);
    return name || container;
  },
  statement_block: 'enter',
  function_declaration: leaf('function'),
  generator_function_declaration: leaf('function'),
  function_signature: leaf('function'),
  class_declaration: scope('class'),
  abstract_class_declaration: scope('class'),
  class_body: 'enter',
  method_definition: leaf('method'),
  abstract_method_signature: leaf('method'),
  public_field_definition: (node, out, container) => {
    if (isFunction(node.field('value')?.type)) out.symbol('method', node.name(), node.line, container);
    return undefined;
  },
  field_definition: (node, out, container) => {
    if (isFunction(node.field('value')?.type)) out.symbol('method', node.name('property'), node.line, container);
    return undefined;
  },
  interface_declaration: leaf('interface'),
  type_alias_declaration: leaf('type'),
  enum_declaration: leaf('enum'),
  lexical_declaration: 'enter',
  variable_declaration: 'enter',
  variable_declarator: (node, out, container) => {
    if (node.field('name')?.type === 'identifier') {
      out.symbol(isFunction(node.field('value')?.type) ? 'function' : 'const', node.name(), node.line, container);
    }
    return undefined;
  },
};

const pythonName = /^[\w.]+$/;

const python: Rules = {
  ERROR: 'enter',
  block: 'enter',
  if_statement: 'enter',
  try_statement: 'enter',
  decorated_definition: 'enter',
  class_definition: scope('class'),
  function_definition: (node, out, container) => void out.symbol(container ? 'method' : 'function', node.name(), node.line, container),
  expression_statement: 'enter',
  assignment: (node, out, container) => {
    const name = node.name('left');
    if (!container && /^[A-Z][A-Z0-9_]*$/.test(name)) out.symbol('const', name, node.line);
    return undefined;
  },
  import_statement: (node, out) => {
    for (const part of node.text(2000).replace(/^import\s/, '').split(',')) {
      const name = part.trim().split(/\s/, 1)[0]!;
      if (pythonName.test(name)) out.import(name);
    }
    return undefined;
  },
  // `from a import b`: b can be a module of its own or a name inside a. The resolver tries both.
  import_from_statement: (node, out) => {
    const from = node.name('module_name');
    const text = node.text(4000);
    const names = text.slice(text.indexOf('import', text.indexOf(from) + from.length) + 6).replace(/[()\\]/g, ' ');
    for (const part of names.split(/[,\n]/)) {
      const name = part.trim().split(/\s/, 1)[0]!;
      if (name === '*') out.import(from);
      else if (pythonName.test(name)) out.import(from.endsWith('.') ? from + name : `${from}.${name}`);
    }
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
  method_declaration: leaf('method'),
  property_declaration: leaf('property'),
  event_declaration: leaf('signal'),
};

const go: Rules = {
  ERROR: 'enter',
  import_declaration: 'enter',
  import_spec_list: 'enter',
  import_spec: importFrom('path'),
  function_declaration: leaf('function'),
  method_declaration: (node, out) => {
    // `(r *Reader[T])` -> Reader
    const receiver = /([\p{L}_][\p{L}\p{N}_]*)\s*(?:\[[^\]]{0,100}\])?\s*\)$/u.exec(node.name('receiver'))?.[1];
    return void out.symbol('method', node.name(), node.line, receiver);
  },
  type_declaration: 'enter',
  type_spec: (node, out) => {
    const type = node.field('type')?.type;
    return void out.symbol(type === 'struct_type' ? 'struct' : type === 'interface_type' ? 'interface' : 'type', node.name(), node.line);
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
  function_item: (node, out, container) => void out.symbol(container ? 'method' : 'function', node.name(), node.line, container),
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
      out.symbol('namespace', name, node.line, container);
      return null;
    }
    out.import(`mod ${name}`);
    return undefined;
  },
  use_declaration: (node, out) => {
    const use = node.field('argument');
    if (use) for (const path of rustPaths(use.text(2000))) out.import(path);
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
  package_declaration: (node, out) => void out.symbol('namespace', node.text().replace(/^package\s+|\s*;$/g, ''), node.line),
  import_declaration: (node, out) => void out.import(node.text().replace(/^import\s+(?:static\s+)?|\s*;$/g, '').replace(/\.\*$/, '')),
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
  return void out.symbol(owner ? 'method' : 'function', at === -1 ? name : name.slice(at + 2), node.line, owner);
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
    out.symbol(kind, name, node.line, container);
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
    if (node.field('body')) out.symbol('enum', node.name(), node.line, container);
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
    out.symbol('type', node.name('declarator'), node.line, container);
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
    for (const [, name] of node.text(2000).matchAll(/[.#]([A-Za-z_][\w-]*)/g)) out.symbolOnce('selector', name!, node.line);
    return undefined;
  },
  declaration: (node, out) => {
    const name = node.child(0)?.text() ?? '';
    if (name.startsWith('--')) out.symbolOnce('const', name, node.line);
    return undefined;
  },
  keyframes_statement: (node, out) => void out.symbolOnce('keyframes', node.child(0)?.text() ?? '', node.line),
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
