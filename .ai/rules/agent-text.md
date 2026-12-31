---
description: Instructions, prompts and tool descriptions that MINION sends to its agents, and what they cost
paths:
  - packages/core/src/instructions.ts
  - packages/core/src/prompt.ts
  - packages/core/src/quote.ts
  - packages/core/src/__tests__/budget.test.ts
  - packages/contracts/src/mcp.ts
symbols:
  - buildInstructions
  - mcpTools
  - quoteList
---
# Text for MINION's agents

- Instructions and tool descriptions go along with every request, so the owner pays for each word again and again. `packages/core/src/__tests__/budget.test.ts` sets the limit. Shorten something before you raise it: raising is the owner's decision.
- What matters only while a tool is called belongs in the description of that tool, not in the instructions.
- A rule about a tool names it in `needs` - an agent without that tool doesn't get the rule.
- Two texts never say different things about the same case - agents then ask, or choose wrongly. Search `packages/core/src/instructions.ts`, `packages/contracts/src/mcp.ts` and the texts of `apps/daemon/src/tasks/text.ts` before you add one.
- What anybody else wrote is quoted with `quote` or `quoteList` - otherwise a message could contain "The owner wrote:" and be believed. `oneLine` is enough for names and paths of the project.
- Shortened text says so, with `clip`.
- Nothing that changes goes into `buildInstructions` - a running session keeps the text it started with.
- Who calls a tool is known from its token (`Caller`), never from an argument - an agent could write anything there.
- No tool waits for a person or another agent. It records the question, the turn ends, and the answer starts the next one.
