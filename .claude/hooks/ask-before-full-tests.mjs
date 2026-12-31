// Claude Code runs this before every Bash and PowerShell command. A command that would run the
// whole test suite goes to the user for a yes first; everything else passes untouched.

/** Options whose value is the next word, so that word is not a test file. */
const TAKES_VALUE = new Set(['--maxWorkers', '--minWorkers', '--reporter', '--outputFile', '--testTimeout', '--hookTimeout', '--retry', '--bail', '--pool', '--config', '-c', '--root', '-r', '--dir', '--environment']);
/** Options that narrow a run to part of the suite. */
const NARROWS = /^(--project|--changed|--shard|--testNamePattern|-t)(=|$)/;

const narrowed = args => {
  for (let index = 0; index < args.length; index++) {
    const word = args[index];
    if (word === '--') continue;
    if (NARROWS.test(word)) return true;
    if (TAKES_VALUE.has(word)) index++;
    else if (!word.startsWith('-')) return true;
  }
  return false;
};

const runsEverything = segment => {
  const words = segment.trim().replace(/^[({&\s]+|[)}\s]+$/g, '').split(/\s+/);
  while (/^(\w+=.*|time|nohup|timeout|\d+[smh]?)$/.test(words[0] ?? '')) words.shift();
  let program = words.shift()?.split(/[\\/]/).pop().replace(/\.(cmd|exe|ps1)$/i, '');
  if (program === 'node' && /vitest\.mjs$/.test(words[0] ?? '')) {
    words.shift();
    program = 'vitest';
  }
  if (['pnpm', 'npm', 'yarn', 'npx', 'pnpx'].includes(program)) {
    while (words[0]?.startsWith('-')) if (['-C', '--dir'].includes(words.shift())) words.shift();
    if (['run', 'exec'].includes(words[0])) words.shift();
    program = words.shift();
    if (['test', 't'].includes(program)) return !narrowed(words);
  }
  if (program !== 'vitest') return false;
  if (['related', 'list', 'init', 'bench'].includes(words[0]) || words.some(word => /^(--version|--help|-v|-h)$/.test(word))) return false;
  if (['run', 'watch'].includes(words[0])) words.shift();
  return !narrowed(words);
};

/** Text that is data, not commands, and redirections, which change nothing about what runs. */
const bare = command =>
  command
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, 'TEXT')
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\r?\n|$)/g, '$3')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'TEXT')
    .replace(/(\d|\*)?>&\d|&?(\d|\*)?>>?\s*[^\s;|&]+/g, ' ');

let input = '';
for await (const chunk of process.stdin) input += chunk;
const command = JSON.parse(input).tool_input?.command ?? '';

if (bare(command).split(/&&|\|\||[;|&\n]/).some(runsEverything)) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: 'This runs the whole test suite. For one change, use `pnpm check` or `pnpm vitest run <path>`.',
      },
    }),
  );
}
