# implement: from the spec to a finished branch

For work with the owner. A task from MINION follows the instructions it came with.

1. **Branch** from `main`, named after the thing (`context-meter`, `mac-signing`), in a worktree when another session is at work.
2. **Read** the rules of each area you touch, and `TESTS.md`. For `apps/web` also the `code-style` skill and `.ai/style-profile.md`.
3. **Plan the order.** `packages/contracts` first, then packages, then the daemon, then the page. Two agents at once never change the same package.
4. **Test first** where there is logic or a bug: the test fails for the right reason, then the smallest change that passes. `pnpm vitest run <path>`
5. **See it run** when people will see it: the demo, as `AGENTS.md` says, wide and at phone width. The demo uses simulated agents: note what has to be tried with real ones.
6. **Documents.** `docs/PLAN.md` when behaviour changed, `README.md` when users should know, the boxes in `docs/backlog.md`.
7. **Harness.** `node .claude/skills/harness/scripts/stale-rules.mjs`: read each rule it names against the change. A pattern seen twice, a new word, dependency or check: propose it, see `.claude/skills/harness/references/evolve.md`.
8. **Check.** `node .claude/skills/harness/scripts/check-ai-context.mjs` and `pnpm check`. The full `pnpm test` once at the end, as `TESTS.md` says.
9. **Report** what changed, which tests ran and which didn't, what was not tried, and what you decided yourself.

Commit when the owner asks. Next: `.ai/commands/merge.md`.
