import { describe, expect, it } from 'vitest';
import { namesGitFolder } from '../commands.ts';

describe('namesGitFolder', () => {
  it.each([
    'cat .git/config', 'rm -rf .GIT', 'cat "sub/.git/config"', 'cp x>.git', 'git --git-dir=.git log', 'type GIT~1\\config',
    // Quotes and escapes inside the name, the typographic quotes for PowerShell.
    'rm .g"i"t/config', 'rm .g\\it/config', 'rm .g`it/config', 'rm .g\u2018\u2019it/hooks', 'rm .g\u201c\u201dit/hooks', 'rm .g\u201a\u201b\u201eit/hooks',
    // A name over two lines.
    'touch .gi\\\nt/hooks/x', 'touch ".g\\\nit/hooks/x"', 'ni .gi`\nt/hooks/x', 'ni .gi`\r\nt/hooks/x',
    // Straight after an option.
    'cp x -t.git/hooks', 'tar xf a.tar -C.git/hooks', 'tar -xfC.git', '-C.git', 'cp x -t".git/hooks"', 'gc \u2013Path.git',
  ])('sees it in %j', command => {
    expect(namesGitFolder(command)).toBe(true);
  });

  it.each([
    'git status', 'cat .gitignore', 'ls .github', 'ls .git-hooks', 'git clone https://example.com/a.git', 'git clone git@example.com:a/my-app.git',
    'npm run lint -- \\\n  --fix',
  ])('does not see it in %j', command => {
    expect(namesGitFolder(command)).toBe(false);
  });
});
