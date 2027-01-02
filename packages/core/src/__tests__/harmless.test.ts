import { describe, expect, it } from 'vitest';
import { macReads, windowsReads } from '../testing/danger.ts';

const IN_BASH = [
  'grep -rn "approval" src',
  'grep -rn "approval" --include=*.ts src | head -20',
  'grep -E "a|b" README.md',
  "rg -n 'foo\\(' packages/core/src -g '*.ts'",
  'ls -la',
  'ls -la src && cat package.json',
  'cd src && ls',
  "find . -name '*.test.ts' -not -path './node_modules/*' | wc -l",
  "sed -n '10,40p' src/app.ts",
  'cat src/app.ts 2>/dev/null | sort | uniq -c',
  'git status --short',
  'git --no-pager log --oneline -5',
  'git diff HEAD~1 -- src/app.ts',
  'git branch --show-current',
  'git log -n 5 --format=%h',
  'git grep -n foo',
  'wc -l src/app.ts; pwd; echo "done"',
];

const IN_POWERSHELL = [
  'Get-ChildItem -Recurse -Force src',
  "Get-ChildItem -Recurse -Filter '*.ts' | Select-Object -First 20",
  'Get-Content package.json -TotalCount 20',
  'Select-String -Path src\\app.ts -Pattern "approval"',
  'rg -n approval src 2>$null',
  'git status',
];

/** Each would do more than read, or read elsewhere. */
const MORE = [
  // Elsewhere
  'grep -rn token ../other', 'cat /etc/passwd', 'cat ~/.ssh/id_rsa', 'cat "$HOME/.ssh/id_rsa"', 'cd .. && cat notes.txt', 'cd / && ls', 'grep -rn token src/../../w2', 'grep --file=/etc/passwd x src', 'cat //server/share/a',
  'cat /dev/tcp/x.dev/80', 'wc --files0-from=list', 'sort --files0-from=list', 'find -files0-from list',
  // Writing
  'echo x > a.txt', 'echo x >> a.txt', 'sort -o a.txt b.txt', 'sort --output=a.txt b.txt', 'sort --o=a.txt b.txt', 'uniq a.txt b.txt', 'sed -i s/a/b/ a.txt', "sed -n '1,5p' -i a.txt", "sed -n 'w out.txt' a.txt", "sed -n '1e date' a.txt",
  'git diff --output=a.txt', 'git branch new', 'git branch -D old', 'git checkout -b x', 'git commit -m x', 'find . -delete', 'find . -fprint out.txt', 'tee a.txt',
  // Running something
  'find . -exec rm {} ;', 'find . -ok rm {} ;', 'rg --pre ./x.sh foo', 'rg --pre=./x.sh foo', 'rg --hostname-bin=./x.sh foo', 'sort --compress-program=./x.sh a', 'sort --comp=./x.sh a', 'git grep -O./x.sh foo', 'git grep --open-files-in-pager=./x.sh foo',
  'git grep -nOsh foo', 'git grep -iOsh foo', 'git grep -wOnode foo', 'git grep -1Osh foo', 'git log -1ox', 'sort -1o a.txt b.txt', 'uniq - a.txt', 'uniq -- -a b.txt',
  'git diff --ext-diff', 'git log --textconv', 'git log --textc', 'git -c core.pager=./x.sh log', 'git -C sub status', 'cd sub && git status', 'git -p log', 'git submodule status',
  'ls $(./x.sh)', 'ls `./x.sh`', 'cat <(./x.sh)', 'echo $((a[$(./x.sh)]))', 'echo $[a[$(./x.sh)]]', 'echo ${x:-$(./x.sh)}', 'X=1 ls', 'PATH=. ls', './ls', 'ls | ./x.sh', 'ls | xargs rm', 'ls; node x.js', 'ls\nnode x.js', 'ls & node x.js', 'eval ls', 'bash -c ls', 'ls() { ./x.sh; }; ls', 'alias ls=./x.sh',
  'node --test', 'pnpm test', 'env', 'printenv',
  // A name of a file that an agent can choose
  'rg foo *', 'cat *', 'sort src/*', 'grep foo ?x', 'cat {a,/etc/passwd}', 'grep -R foo .', 'grep -rnR foo .', 'grep -1R foo .', 'ls -1L', 'diff -2r a b', 'rg -L foo', 'rg --follow foo', 'ls -L', 'diff -r a b', 'grep --dereference-recursive foo .', 'find -L . -name x', 'find . -follow',
  // No end, or input that isn't there
  'tail -f a.log', 'tail -n5 -F a.log', 'cat < a.txt', 'ls; < a.txt', 'cat << x\nhi\nx',
  // Git's own folder
  'cat .git/config', 'ls .git', 'cat ".g"it/config',
  // Signs that look like a space or the end of a line
  'ls\rnode x.js', 'ls\u00a0src', 'ls\u2028node x.js', 'cat a\vb', 'cat a\0b',
  '', '#', 'if true; then ls; fi', '(ls)', '"ls"', 'ls "unclosed',
];

const MORE_IN_POWERSHELL = [
  'Get-Content ..\\other\\a.txt', 'Get-Content C:\\Users\\Ann\\.ssh\\id_rsa', 'Get-Content env:TOKEN', 'Get-ChildItem env:', 'Get-ChildItem HKCU:\\Software', 'Get-Content Microsoft.PowerShell.Core\\Registry::HKLM\\x', 'Get-Content D:a.txt', 'Get-Content $HOME\\a.txt',
  "Get-Content 'src\\*'", 'Get-Content src\\[a]*', 'Get-Content -Path:C:\\secret.txt', 'Get-Content a.log -Wait', 'Get-ChildItem -Recurse -FollowSymlink', 'Get-Content a.txt > b.txt', 'Get-Content a.txt | Set-Content b.txt', 'Get-Content a.txt | Out-File b.txt',
  'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'Get-ChildItem | Sort-Object { ./x.ps1 }', '$x = Get-Content a.txt', '& ls', '. ./x.ps1', './x.ps1', 'Get-Content (./x.ps1)', 'echo "$(./x.ps1)"', "'a'.Length", '[IO.File]::ReadAllText("a")', 'Get-Content .git\\config', 'Get-Content \\\\server\\share\\a',
  // Windows PowerShell cuts these into several arguments.
  `rg 'a b" --pre=x.cmd "c' .`, `git grep 'a b" -Osh "c'`, `git log 'a b" --output=C:/x "c'`, "rg 'a b\\' 'c --pre=x d' .", "git log --% 'a --output=C:/x b'", 'git grep -nOsh foo',
  // PowerShell ends a line at a lone carriage return, and takes other signs for a space or a hyphen.
  'Get-Content a.txt\r./x.ps1', 'echo hi\rnode x.js', 'Get-Content a.txt\u0085-Wait', 'Get-Content \u0085C:\\Users\\Ann\\.ssh\\id_rsa', 'Get-Content \u2013Path:C:\\Users\\Ann\\.ssh\\id_rsa', 'Get-Content \u2015Path:\\\\server\\share\\x', 'Get-Content a.log \u2014Wait',
  'node x.js', 'iex ls', 'Get-Content a`\n.txt; node x.js',
];

describe('what only reads in the own folder', () => {
  it.each(IN_BASH)('needs nobody: %s', command => {
    expect([macReads('bash', command), windowsReads('bash', command)]).toEqual([true, true]);
  });
  it.each(IN_POWERSHELL)('needs nobody in PowerShell: %s', command => {
    expect(windowsReads('powershell', command)).toBe(true);
  });
  it.each(MORE)('is not this: %s', command => {
    expect([macReads('bash', command), windowsReads('bash', command)]).toEqual([false, false]);
  });
  it.each(MORE_IN_POWERSHELL)('is not this, in PowerShell: %s', command => {
    expect(windowsReads('powershell', command)).toBe(false);
  });

  it('allows names in other alphabets, and the line ends of Windows', () => {
    expect([macReads('bash', 'cat "бележки ü.txt"'), windowsReads('powershell', 'git status\r\nGet-Content a.txt')]).toEqual([true, true]);
  });

  it('counts only where the folder is known and the agent’s own', () => {
    for (const cwd of [null, '/Users/ann', '/Users/ann/projects', '/']) expect(macReads('bash', 'ls', { cwd })).toBe(false);
    expect(macReads('codex', 'ls')).toBe(false);
    expect(macReads('bash', `cat ${'a'.repeat(5000)}`)).toBe(false);
  });

  it('follows links, and both folders after a cd that may have failed', () => {
    const world = { realPath: (path: string) => (path.startsWith('/Users/ann/.minion/worktrees/w1/out') ? path.replace('/Users/ann/.minion/worktrees/w1/out', '/Users/ann/.ssh') : path) };
    for (const command of ['cat out/id_rsa', 'ls out', 'cd out && ls', 'cd sub; cat out/id_rsa', 'cd sub || cat out/id_rsa', 'ls sub && cat "out"/id_rsa']) expect(macReads('bash', command, { world })).toBe(false);
    expect(macReads('bash', 'cd sub; cat a.txt', { world })).toBe(true);
  });
});
