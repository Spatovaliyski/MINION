// For the `Stop` hook of Claude Code: when a session touched what a rule depends on, asks it once
// to look at that rule. The same findings are never raised twice, and nothing is changed here.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, root } from './harness.mjs';
import { findStale } from './stale-rules.mjs';

let input = '';
for await (const chunk of process.stdin) input += chunk;

const ask = () => {
  if (JSON.parse(input || '{}').stop_hook_active) return;
  const { stale, unmapped } = findStale();
  const found = [...stale.map(({ file }) => file), ...unmapped];
  if (found.length === 0) return;

  // In the Git folder of this worktree, so that it is never committed.
  const stamp = path.resolve(root, git('rev-parse', '--git-dir').trim(), 'harness-stop-hook.last');
  const seen = JSON.stringify(stale.map(({ file, because }) => [file, because]).concat(unmapped));
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === seen) return;
  writeFileSync(stamp, seen);

  console.log(
    JSON.stringify({
      decision: 'block',
      reason: `Your changes touch what these depend on: ${found.join(', ')}. Run node .claude/skills/harness/scripts/stale-rules.mjs to see why, and check each against the change. When all still hold, say so in one line. Otherwise propose the edit to the owner, or add it to .ai/proposals.md. Don't change a rule without a yes.`,
    }),
  );
};

try {
  ask();
} catch (error) {
  // A hook that fails must not keep a session from ending.
  console.error(`harness-stop-hook: ${error.message}`);
}
