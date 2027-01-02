# MINION

A local control center for a team of coding agents: a daemon and a web page. `docs/PLAN.md` says what it does and why, `.ai/context.md` how it works inside. Read only the part your task is about.

## Never

- **Touch the running MINION.** It may be the program that runs you. Don't stop, restart or call it, and leave port 4317 alone. Stop only processes you started, by their id.
- **Read or change `~/.minion`, `~/.claude` or `~/.codex`.** They hold the owner's data and sign-ins.
- Use a real account or a real agent. Tests use `@orc/provider-fake` and temporary folders.
- Change a migration in `packages/db/src/migrations.ts` that is on the base branch. Add a new one.

To see a change running, use the demo: `pnpm start --demo --print --port <a free one> --data-dir <a new temp folder>`. Never `pnpm start` alone: that opens the owner's data. Stop the demo and delete the folder afterwards. Not `pnpm dev`: its page talks to the running MINION.

## Packages and who changes them

Packages meet only through `@orc/contracts`, and the daemon wires them together. The web app may also use `@orc/graph-view`, the web and desktop apps `@orc/video`, tests also `@orc/platform` and `@orc/provider-fake`. Only `packages/platform` reads `process.platform`.

| Folder | What it holds | Role |
| --- | --- | --- |
| `apps/web` | The page | Developer; Designer for `src/styles` and `src/components/ui` |
| `apps/daemon` | HTTP, tasks, turns, merging, accounts | Developer |
| `apps/desktop` | The window around the daemon and page, and its installers | Developer |
| `packages/contracts` | Types and schemas all others share | Developer |
| `packages/core` | Decisions without I/O or a clock: scheduling, task states, instructions | Developer |
| `packages/db`, `git`, `gates`, `platform` | SQLite and migrations; Git; checks; processes and folders | Developer |
| `packages/provider-claude`, `provider-codex` | The real agents | Developer |
| `packages/provider-fake` | The simulated agents of tests and the demo | Developer, Tester |
| `packages/brain`, `mcp`, `graph-view`, `video` | Project index, tools for agents, graph, looking through videos | Developer |
| `docs` | Plan, notes, design notes | Whoever changes what they describe |
| `**/*.test.ts(x)`, `**/testing` | Tests and their helpers | Developer with the change, Tester for the rest |

Two tasks at once must not change the same package. A change of `packages/contracts` comes first and alone, because everything depends on it.

`minion.json` lists the protected paths. A change there is allowed when the task asks for it, but the owner approves the merge.

## Rules for one area

Before you change one of these, read its file in `.ai/rules`:

- `daemon.md`: a service, route or event
- `database.md`: a migration, table or query
- `agent-text.md`: any text or tool that agents get
- `providers.md`: Claude and Codex
- `safety.md`: secrets, programs, deleting, permissions

One is wrong or missing? Say so when you finish. Change it only when asked: the owner approves rules. The skill `.claude/skills/harness/SKILL.md` says how, and how work gets into `main`.

## Testing

Before you run or write any test, read @TESTS.md and follow it.

When MINION gave you a task that changes files, it commits your work and runs the gates of `minion.json` itself: run `pnpm check` before your turn ends, and leave out `pnpm test` and the commit.

## Style

- Frontend code follows `.claude/skills/code-style/SKILL.md`, with the facts of this project in `.ai/style-profile.md`. Read both before you change `apps/web`. Don't edit the skill, it belongs to the owner.
- Texts for people are in `apps/web/src/i18n/en`, in plain words and short sentences.
- Comments say why, not what.
- Keep the line endings a file has.
