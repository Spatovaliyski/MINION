---
description: Adapters for Claude and Codex, their sign-in, environment, sandbox and errors
paths:
  - packages/contracts/src/provider.ts
  - packages/provider-claude/src/env.ts
  - packages/provider-claude/src/guard.ts
  - packages/provider-claude/src/failure.ts
  - packages/provider-codex/src/environment.ts
  - packages/provider-codex/src/sandbox.ts
symbols:
  - ProviderAdapter
  - toolsFor
---
# Providers

- `ProviderAdapter` in `packages/contracts/src/provider.ts` is the contract, and its comments count. No type of an SDK leaves the adapter - the rest of MINION doesn't know which provider it talks to.
- `run` never throws and ends with exactly one `done`. By then nothing that the turn started is still running.
- `whoAmI`, `readQuota` and `listModels` throw when they can't tell - a hiccup must not look like a lost login or a full limit.
- Every program starts with an environment built from `platform.minimalEnv` and the folder of its account - one variable left in could use another account without a sign of it.
- Don't trust what a program says about its sandbox. `proveSandbox` lets a real command try it.
- An agent gets a list of allowed tools (`toolsFor`), never "all but" - new versions add tools that would go around the board and the limits.
- Texts for the owner say what to do in MINION, not which command of Claude Code or Codex to type (`reasonOf`).
- Something new in the contract goes into `packages/provider-fake` in the same change - tests and the demo run on it.
- Tests use the stand-ins `packages/provider-claude/src/__tests__/fake-cli.mjs` and `packages/provider-codex/src/testing/fake-app-server.ts`. They show what we believe a program does: say in your summary that the real one was not tried.
