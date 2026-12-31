# evolve: keep the harness true

You propose, the owner approves.

## Signals

| Signal | Where it comes from | What to do |
| --- | --- | --- |
| **Rule may be out of date** | `stale-rules.mjs`, or the flag "This rule may be out of date" in a MINION review | Read the change and the rule. Still true: say so in one line. Wrong or incomplete: propose an edit |
| **Unmapped folder** | `stale-rules.mjs` | Add a row to `.ai/context.md` |
| **Feature landed** | Last step of `.ai/commands/implement.md` | New pattern seen twice? New word, dependency, setting, check? Propose each |
| **The owner corrects you** | "No, we always…", "don't use X here" | If it holds beyond this one line, ask "make this a rule?" and draft it with its reason. One-offs stay one-offs |
| **Proposals wait** | `.ai/proposals.md` | Oldest first: check against the code, propose, apply after a yes, delete the entry |

## Steps

1. **Check against the code.** When the wish or the description contradicts it, say so and stop.
2. **Find its home.** One file owns each fact:

   | Fact | Home |
   | --- | --- |
   | Counts for all work | `AGENTS.md` |
   | Counts for one area | `.ai/rules/<area>.md` |
   | Parts, start, main flow | `.ai/context.md` |
   | A word with a special meaning | `.ai/glossary.md` |
   | Outside the repository | `.ai/external.md` |
   | Which tests, when | `TESTS.md` |
   | How the page is written | `.ai/style-profile.md`. The `code-style` skill belongs to the owner: don't edit it |
   | What the product does, and why | `docs/PLAN.md` |
   | What to build next | `docs/backlog.md`, or `docs/proposals.md` while it needs a decision |

   No file for the area yet: make one only with two rules or more.
3. **Edit little.** Only the part concerned. Keep `paths` and `symbols` in step with the anchors.
4. **Show it, with the evidence.** Apply after a yes.
5. **Run `check-ai-context.mjs`** and fix what it finds.
6. **Report** one line per file: what changed and why.

A rule about text for MINION's agents, in `packages/core/src/instructions.ts`, is product code and not harness.

## An entry in proposals.md

```md
- [ ] 2026-12-31 · rules/daemon.md · add: services are stopped in reverse order
  - evidence: `apps/daemon/src/app.ts`, `undo`
  - why: second service that needed it
- [ ] 2026-12-31 · watch · `packages/graph-view` has one user; a rule once it has two
```

## When not to

- In the middle of something else: add an entry, say so in one line, go on.
- A pattern seen once: a `watch` entry.
- What TypeScript or `scripts/check-boundaries.mjs` enforces: no rule, at most a pointer.
- In a task that MINION gave you: say it in your summary. An edit here would make the merge wait for the owner.
