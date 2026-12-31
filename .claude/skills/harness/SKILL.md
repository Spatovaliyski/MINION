---
name: harness
description: Keeps MINION's own manual for agents true - AGENTS.md, .ai/context.md, .ai/rules and the workflows in .ai/commands. Use to add or change a rule, when code changes may have made one wrong, when the owner corrects you in a way that should last, before a commit, or to spec, build or merge a feature here.
---

# Harness

The harness is this repository's manual for AI agents: what MINION is, how it is laid out, which rules hold, how work gets from an idea to `main`. This skill keeps it true while the code changes.

It is about MINION's own repository. The feature "Project manual", which writes manuals for the projects of MINION's users, is product code: `packages/contracts/src/manual.ts`.

## Modes

| Mode | When | Read |
| --- | --- | --- |
| **evolve** | Code changed, a script named a rule, a feature landed, the owner corrected you, proposals wait | [references/evolve.md](references/evolve.md) |
| **check** | Before a commit, or "is the harness ok?" | Run the scripts below |
| **init** | An area has no rules yet, or a part of the harness is missing | [references/init.md](references/init.md) |
| **spec** | Work on an idea before it is built | `.ai/commands/new-feature.md` |
| **implement** | Build something that is agreed | `.ai/commands/implement.md` |
| **merge** | A finished branch goes into `main` | `.ai/commands/merge.md` |

Follow [references/doc-style.md](references/doc-style.md) whenever you write a harness file.

## Principles

**Grow, don't dump.** State only what the code backs up. A rule file appears when a pattern shows up in two places or more, or the owner states it. Every character of `AGENTS.md` goes along with each request of each agent, and the owner pays for it.

**Anchor every fact.** Each constant, type or path cites its file or symbol by name, without line numbers. No anchor: ask before you write it.

**Propose, then apply.** You draft, the owner approves. Never remove or weaken a rule without a clear yes. When it isn't the moment, add the change with its evidence to `.ai/proposals.md` and go on.

**Rules name their files.** `paths` and `symbols` at the top of a rule say what it depends on. The scripts compare them with the change, and MINION does the same in its reviews.

**Rules say why.** One clause. A rule without a reason gets broken by the first agent that finds it inconvenient.

**One home per fact.** `AGENTS.md` holds what always counts and points to the rest. `CLAUDE.md` only imports it. `TESTS.md`, `docs/` and the `code-style` skill are homes too: link to them, don't repeat them.

## Scripts

Run them with Node from anywhere in the repository. They change nothing.

| Script in `.claude/skills/harness/scripts` | What it does | Exit code |
| --- | --- | --- |
| `check-ai-context.mjs` | Finds what is broken: links, named paths that are gone, rules that MINION can't read or whose paths match no file, a manual that is too long | 1 on a problem |
| `stale-rules.mjs [base]` | Names the rules whose files or symbols the change touches, and source folders that no harness file names. Without `base`: since the branch left `origin/main`, with uncommitted work | 0 |
| `harness-stop-hook.mjs` | For Claude Code's `Stop` hook: asks once to look at the rules a session touched. Not switched on, see `references/init.md` | 0 |

They read rule files with the code of `packages/brain`, so they see exactly what MINION sees.

## Layout

```
AGENTS.md                 what MINION is, packages, what never to do, pointers (at most 4,000 characters)
CLAUDE.md                 @AGENTS.md
TESTS.md                  which tests to run when
minion.json               the full checks and protected paths
.ai/
  harness.conf            source_roots for the scripts
  context.md              parts, start of the daemon, way of a task
  glossary.md             words that mean something special here
  external.md             what lies outside the repository
  rules/<area>.md         one area per file, with description and paths
  commands/               new-feature, implement, merge
  template/feature-spec.md
  proposals.md            changes to the harness that wait for the owner
  style-profile.md        facts for the code-style skill (apps/web)
```

All of it is protected: MINION asks the owner before it merges a change there (`MANUAL_PATHS` in `packages/contracts/src/gates.ts`).
