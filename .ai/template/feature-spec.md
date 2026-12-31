# <Name of the feature>

Leave out what doesn't apply.

**Today.** What the owner can't do, or what goes wrong.

**Goal.** What they can do afterwards, in one or two sentences.

**Not part of this.**

## How it behaves

What the owner sees and does, step by step. Also: nothing there yet, waiting, failed, phone width, a restart in the middle.

## What changes

| Part | Change |
| --- | --- |
| `packages/contracts` | Types, routes, events, limits |
| `packages/db` | Migration |
| Other packages | |
| `apps/daemon` | |
| `apps/web`, `apps/desktop` | |
| `docs/PLAN.md`, `README.md` | |

## Questions to answer

- **Tokens.** What does it add to each request of an agent? See `.ai/rules/agent-text.md`
- **Safety.** What could a hostile agent, repository or device do with it? Does it work only on the PC? See `.ai/rules/safety.md`
- **Older data.** What happens to databases and running tasks from before?
- **Providers.** Does it work with Claude and Codex? What do we only assume about them?

## Done when

- <What can be seen or tested>
- Tests:
- To try with real accounts:
