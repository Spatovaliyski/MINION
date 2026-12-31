/**
 * What tests look like in the supported languages. The flags only inform the review, so these are
 * line patterns: a test switched off by an early return or a block comment is not seen.
 */
interface Language {
  extensions: RegExp;
  /** Whether a runner finds tests in a file of this name. Case matters, as it does to most runners. */
  discovers(path: string): boolean;
  /** Tests also live next to the code, so every file of the language is looked at. */
  inline: boolean;
  declaration: RegExp;
  skips: RegExp[];
  comment: RegExp;
}

const C_COMMENT = /^\s*(\/\/(?!go:build| \+build)|\/\*|\*)/;
const HASH_COMMENT = /^\s*#/;

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const inFolder = (path: string, folders: RegExp) => path.split('/').slice(0, -1).some(folder => folders.test(folder));

const LANGUAGES: Language[] = [
  {
    extensions: /\.[cm]?[jt]sx?$/i,
    discovers: path => /[._-](test|spec|e2e|cy)\.[cm]?[jt]sx?$/.test(baseName(path)) || inFolder(path, /^(__tests__|tests?|specs?|e2e)$/),
    inline: false,
    declaration: /^\s*(await\s+)?((t|Deno)\.)?[xf]?(it|test|describe|suite|specify|bench)(\s*\.\s*\w+(\([^()]*\))?)*\s*[(`]/,
    skips: [
      // Bounded, because the search starts again at every `it` and a line can be megabytes long.
      /\b(it|test|describe|suite|context|bench)(\s?\.\s?\w{1,60}){0,10}\s?(\.\s?|\[\s?['"`])(skip|only|todo|fixme|fail|fails|failing|skipIf|runIf|todoIf)\b/,
      /^\s*\.\s*(skip|only|todo|fixme|skipIf|runIf)\s*[(`]/,
      /(^|[^.\w])(xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
      /\b(t|this|ctx|context)\.(skip|todo)\s*\(/,
      /\b(skip|only|todo)\s*:\s*(true|['"`])/,
    ],
    comment: C_COMMENT,
  },
  {
    extensions: /\.py$/i,
    discovers: path => /^(test_.*|.*_test)\.py$/.test(baseName(path)),
    inline: true,
    declaration: /^\s*(async\s+)?def\s+test\w*\s*\(|^\s*class\s+Test\w*/,
    skips: [
      /@(\w+\.)*(skip|skipif|skipIf|skipUnless|xfail|expectedFailure)\b/,
      /\b(pytest\.(skip|xfail|importorskip)|self\.skipTest)\s*\(|\bSkipTest\b/,
      /^\s*pytestmark\s*=.*\b(skip|skipif|xfail)\b|^\s*__test__\s*=\s*False|^\s*collect_ignore/,
    ],
    comment: HASH_COMMENT,
  },
  {
    extensions: /\.cs$/i,
    discovers: path => /Tests?\.cs$/.test(baseName(path)) || inFolder(path, /^([Tt]ests?|.*\.(Unit|Integration)?Tests?)$/),
    inline: true,
    declaration: /^\s*\[\s*(Fact|Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod|UnityTest|SkippableFact)\b/,
    skips: [
      /^\s*\[(.*,)?\s*(\w+\.)*(Ignore|Explicit)\b/,
      /^(?=\s*\[)(?=.*\b(Fact|Theory|Test\w*)\b).*\b(Skip|Ignore|Explicit)\s*=/,
      /\bAssert\.(Ignore|Inconclusive|Skip|SkipWhen|SkipUnless)\s*\(/,
    ],
    comment: C_COMMENT,
  },
  {
    extensions: /\.go$/i,
    discovers: path => /_test\.go$/.test(baseName(path)),
    inline: false,
    declaration: /^\s*func\s+(\([^)]*\)\s*)?(Test|Fuzz|Example)\w*\s*\(|^\s*t\.Run\s*\(/,
    skips: [/\b[tbf]\.(Skip|Skipf|SkipNow)\s*\(|\btesting\.Short\(\)/, /^\/\/(go:build| \+build)\b/],
    comment: C_COMMENT,
  },
  {
    extensions: /\.rs$/i,
    discovers: path => /_test\.rs$/.test(baseName(path)) || inFolder(path, /^tests$/),
    inline: true,
    declaration: /^\s*#\[\s*(\w+::)*(test|rstest|test_case|wasm_bindgen_test)\b/,
    skips: [/#\[\s*ignore\b|#\[cfg\(any\(\)\)\]/, /^(?=.*\bcfg_attr\s*\().*\bignore\b/],
    comment: C_COMMENT,
  },
  {
    extensions: /\.gd$/i,
    discovers: path => /^(test_.*|.*_test|.*Test)\.gd$/.test(baseName(path)),
    inline: false,
    declaration: /^\s*func\s+test\w*\s*\(/,
    skips: [/\b(pending|skip_test)\s*\(|\bshould_skip_script\b|\bdo_skip\s*=\s*true\b|\bskip_reason\b/],
    comment: HASH_COMMENT,
  },
];

const languageOf = (path: string): Language | undefined => LANGUAGES.find(language => language.extensions.test(path));

/** A file whose name or folder makes a runner pick it up. */
export const isTestFile = (path: string): boolean => languageOf(path)?.discovers(path) ?? false;

export const canHoldTests = (path: string): boolean => (languageOf(path)?.inline ?? false) || isTestFile(path);

/** Git ends a line only at \n. For the languages here these end one too, and with it a // comment. */
const LINE_BREAK = /[\r\u0085\u2028\u2029]/;

/** What follows the comments at the start of the line. */
const withoutLeadingComments = (line: string) => {
  const comment = /\s*(\*\/|\/?\*.*?\*\/)/y;
  let from = 0;
  while (comment.test(line)) from = comment.lastIndex;
  return line.slice(from);
};

const count = (lines: string[], { comment }: Language, patterns: RegExp[]) =>
  lines
    .flatMap(line => line.split(LINE_BREAK))
    .map(line => (comment === C_COMMENT ? withoutLeadingComments(line) : line))
    // Shorter gaps, so that a pattern can't spend its time in a long one.
    .map(line => line.replace(/\s+/g, ' '))
    .filter(line => !comment.test(line) && patterns.some(pattern => pattern.test(line))).length;

/** Compares how many tests and how many switches to skip them the change adds and removes. */
export const testChanges = (path: string, added: string[], removed: string[]): { removed: boolean; skipped: boolean } => {
  const language = languageOf(path);
  if (!language || !(language.inline || language.discovers(path))) return { removed: false, skipped: false };
  const { declaration, skips } = language;
  return {
    removed: count(removed, language, [declaration]) > count(added, language, [declaration]),
    skipped: count(added, language, skips) > count(removed, language, skips),
  };
};
