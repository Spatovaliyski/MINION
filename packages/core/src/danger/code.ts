import type { Call, Judge } from './call.ts';
import { UNKNOWN } from './script.ts';

/** Ways to delete something in JavaScript, Python, Ruby, Perl, PHP and AppleScript. */
const DELETES = /\b(?:rmSync|rmdirSync|unlinkSync|renameSync|truncateSync|removeSync|emptyDirSync|rmtree|rimraf|unlink|rmdir|removedirs|rm_rf|rm_r|remove_entry\w*|FileUtils\.rm\w*|(?:os|fs|fsp|fsPromises|promises)\.(?:remove|rename|rm)|shutil\.move|File\.delete|delete\s+(?:file|folder|every|item|disk)|empty\s+(?:the\s+)?trash|shut\s+down|restart)\b/i;
const RUNS = /\b(?:execSync|execFileSync|spawnSync|exec|spawn|system|popen|Popen|check_call|check_output|run|shell_exec|do shell script)\b[\s(]/;
/** `/x/.exec(text)` only searches. Without what stands before it, `a/b/c.exec(…)` would look the same. */
const SEARCH = /(?<=(?:^|[=(,:;!&|?{[\n]|\breturn)\s*)\/(?![*/])(?:[^/\\\n]|\\.)+\/[dgimsuvy]*\.exec\s*\(/g;
/** `spawnSync('rm', ['-rf', x])` in JavaScript and `run(['rm', '-rf', x])` in Python. */
const LISTED = /\b(?:(?:execFile|spawn)(?:Sync)?\s*\(\s*(?:'([^'\n]+)'|"([^"\n]+)")\s*,\s*|(?:run|call|Popen|check_call|check_output)\s*\(\s*)\[([^\][]*)\]/g;
const LITERAL = /^(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")$/;
const ITEMS = /(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|[^,'"])+/g;
const TEXTS = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
/** Names of modules and encodings, which are no paths. */
const NO_PATH = /^(?:node:)?(?:fs(?:\/promises)?|path|os|child_process|util|url|utf-?8|fs-extra|rimraf|shutil|sys|glob)$/i;
const HOME = /\bhomedir\b|\bexpanduser\b|\bPath\.home\b|\b(?:HOME|USERPROFILE|HOMEPATH)\b|\bDir\.home\b/;

/** `os.tmpdir() + '/x'`, up to the quote. Without what comes before it, `/x` would be in the root of the drive. */
const TEMP_START = /(?:(?:(?:require\((['"])(?:node:)?os\1\)|\w+)\.)?(?:tmpdir|gettempdir)\(\)|process\.env\.(?:TEMP|TMP|TMPDIR)|os\.environ\[(['"])(?:TEMP|TMP|TMPDIR)\2\])\s*\+\s*r?(['"`])/g;

/**
 * Code that stands in the command itself. Only its texts are read, so what it puts together stays
 * unknown. Without a word for deleting there is nothing to say against it.
 */
export const judgeCode = (given: string, call: Call, judge: Judge): void => {
  const tempDir = judge.tempDir.replaceAll('\\', '/').replace(/['"`]/g, '\\$&');
  const code = given.replace(TEMP_START, (...[, , , quote]: string[]) => quote! + tempDir);
  const plain = (text: string) => text.replace(/\\(.)/g, (all, sign: string) => (sign === '\\' || /['"`]/.test(sign) ? sign : all));
  const texts = [...code.matchAll(TEXTS)].map(found => plain((found[1] ?? found[2] ?? found[3])!));
  for (const [, single, double, items = ''] of code.matchAll(LISTED)) {
    const args = (items.match(ITEMS) ?? []).map(item => item.trim()).filter(Boolean).map(item => (LITERAL.test(item) ? plain(item.slice(1, -1)) : UNKNOWN));
    const [name, ...rest] = [...[single ?? double].filter(given => given !== undefined), ...args];
    if (name !== undefined && name !== UNKNOWN) judge.call(name, rest, { ...call, input: null, mark: undefined });
  }
  if (RUNS.test(code.replace(SEARCH, '('))) for (const text of texts) if (/\s/.test(text.trim())) judge.script(text, 'bash', call);
  if (!DELETES.test(code)) return;
  const paths = texts.filter(text => text !== '' && !NO_PATH.test(text));
  let isKnown = paths.length > 0 && !HOME.test(code);
  for (const path of paths) {
    const place = judge.isOwn(path, call);
    if (place === 'other') judge.remove(path, call);
    // The folder itself is mostly only where a longer path starts.
    if (place === null || /^\.{1,2}[\\/]?$/.test(path)) isKnown = false;
  }
  if (!isKnown) judge.note(false, 'unknown_target', call.name);
};
