---
description: Secrets and tokens, starting and ending a program, deleting a folder, permissions of agents and devices
paths:
  - apps/daemon/src/redact.ts
  - apps/daemon/src/brain/secrets.ts
  - apps/daemon/src/access/tokens.ts
  - packages/contracts/src/access.ts
  - packages/contracts/src/gates.ts
  - packages/contracts/src/platform.ts
symbols:
  - createStreamRedactor
  - MANUAL_PATHS
  - looksSecret
---
# Safety

An agent, a repository and another device can each be hostile. Only the owner is trusted.

## Secrets

- Output of agents and programs goes through `redact` before it is stored, sent or logged. Text that arrives in pieces goes through `createStreamRedactor` - a secret can be split between two pieces.
- A file that `looksSecret` gets into the index by its path only - the index is given to every agent and shown on every device.
- Tokens of devices are stored as a hash, and pages never see theirs: it is in an `HttpOnly` cookie. One-time links don't go into the log.

## Programs and folders

- Start programs through `Platform`: `spawn`, `shell` or `exec`, with a full environment and an `owner` - only then does `recover` find and end them after a crash. `owner: null` is for short helpers alone.
- End only what MINION started. `reap` compares the start time and marker, because Windows gives process ids out again.
- Delete folders with `removeDir` and name the folder they have to be in.
- What depends on the operating system goes into `packages/platform`.

## What needs the owner

- Checks, protected paths and rules are read from the base branch, never from the worktree - an agent could change what it is judged by.
- A reviewer approves one commit. When the branch has moved, the approval doesn't count (`stale`).
- Adding accounts, pairing devices and widening what agents may do work only on the PC (`local` routes).
- A new way to change files, run commands or merge gets a test that tries to misuse it, as in `apps/daemon/src/merging/hostile.test.ts` and `apps/daemon/src/phone/security.test.ts`.
