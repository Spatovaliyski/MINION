# How harness files are written

Agents read them during every task, so each word costs. Write for a fast, literal reader.

- Plain words and short sentences, as in the rest of the repository. No introduction, no summary.
- Tables for mappings, lists for rules, code blocks for shapes to copy.
- One reason per rule, after a dash.
- Keep code, paths, names, numbers and commands exactly as they are.
- Cite by name, never by line: `` `needProject` ``, `` `apps/daemon/src/emit.ts` ``.
- Give a path from the root of the repository. The check finds those that are gone.
- Don't repeat what TypeScript, `scripts/check-boundaries.mjs` or another document says.
- What only the owner could tell you gets `Source: owner`.

## The top of a rule file

MINION reads it with `readSkill` in `packages/brain/src/skill-file.ts`. Both lists are at the top level: it doesn't see nested ones.

```md
---
description: How database migrations are written
paths:
  - packages/db/src/migrations.ts
symbols:
  - Migration
---
```

| Field | For |
| --- | --- |
| `description` | Required. Its words decide which work the rule is offered to |
| `paths` | Required. The files that could make the rule wrong, not the whole area: each change of one asks whether the rule still holds. Globs: `*`, `**`, `?`, `{a,b}` |
| `symbols` | Optional, only for the scripts: exact names, looked for in the changed lines |
