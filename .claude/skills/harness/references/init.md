# init: add what is missing

The harness was set up on 31 December 2026. This is for an area without rules, or a part that is missing.

## 1. Look at what exists

`AGENTS.md`, `TESTS.md`, `docs/PLAN.md` and the `code-style` skill came before the harness and stay the home of what they say. Take over, don't overwrite.

## 2. Scan, without changing anything

| Look at | To learn |
| --- | --- |
| The CodeGraph index, where there is one | Symbols, callers, who imports whom |
| `packages/contracts/src` | Types and limits, with their reasons in the comments |
| `apps/daemon/src/app.ts` | How the parts are put together |
| `minion.json`, `scripts/check.mjs`, `vitest.config.ts` | Checks and test groups |
| Patterns in two places or more | Candidates for rules |
| Words in types and folders that mean something special | Candidates for the glossary |

Count before you claim: search for exceptions to the pattern too.

## 3. Ask only what the scan can't answer

One round. Typical: two patterns contradict each other, which one counts?

## 4. Write

| File | Write it when |
| --- | --- |
| `.ai/rules/<area>.md` | A pattern is in two places or more, or the owner states it. Start from [the template](../assets/templates/_rule.md), then add the file to the list in `AGENTS.md` |
| `.ai/glossary.md` | A word is used in two files or more and doesn't explain itself |
| `.ai/external.md` | The code depends on something outside the repository |

## 5. Parts that the owner switches on

Ask first, they change how work goes.

| Part | How |
| --- | --- |
| Check with every `pnpm check` | Run `check-ai-context.mjs` in `scripts/check.mjs`, next to the package boundaries |
| `Stop` hook | Merge the block below into `.claude/settings.json`. Every Claude Code session here is then asked once about the rules it touched |

```json
"Stop": [
  {
    "hooks": [
      { "type": "command", "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/skills/harness/scripts/harness-stop-hook.mjs"] }
    ]
  }
]
```

Left out on purpose: templates for pull requests and Copilot, because branches are merged here without pull requests.

## 6. Check and hand over

1. `node .claude/skills/harness/scripts/check-ai-context.mjs` has to pass.
2. `node .claude/skills/harness/scripts/stale-rules.mjs` should name no unmapped folder.
3. Say per file what it states and what proves it. What lacked evidence becomes a `watch` entry in `.ai/proposals.md`.

Don't commit unless asked.
