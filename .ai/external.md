# What lies outside this repository

| What | Used for | Where in the code | Who runs it |
| --- | --- | --- | --- |
| Claude Code and the Claude Agent SDK | Agents of Claude. Program and SDK versions belong together | `packages/provider-claude`, `packages/platform/src/agentPackages.ts` | Anthropic |
| Codex, its app-server | Agents of Codex | `packages/provider-codex` | OpenAI |
| npm registry | Download of both programs, checked by checksum | `packages/platform/src/agentPackages.ts` | npm |
| Git on the computer | Everything with repositories. The owner's own counts before a copy that MINION installed | `packages/git` | The owner |
| Git for Windows, on GitHub | Download of Git where Windows has none, checked by checksum. A Mac gets it from Apple | `packages/platform/src/agentPackages.ts`, `packages/platform/src/macGit.ts` | The Git for Windows project, Apple |
| `@lobehub/icons-static-svg` | Its drawings of the agents' logos, copied (MIT). The logos belong to their makers | `apps/web/src/components/ProviderTile/logos.tsx` | LobeHub |
| Tailscale | Access from a phone | `apps/daemon/src/phone` | Tailscale, the owner's account |
| GitHub Releases | Updates of the desktop app | `APP_REPOSITORY`, `docs/releasing.md` | The owner |
| Apple | Signing and checking the Mac app | `docs/releasing.md` | Apple, the owner's account |

Versions of both agents and of Git change only through `pnpm pin-agents`, see `docs/releasing.md`. What was learned about the programs: `docs/agent-programs.md`.

The remote `origin` is the public `MINION`, where the apps also look for updates. Everybody can read what is pushed there. It began anew without the earlier history, which must never get there. Source: owner. Never push unless the owner asks.
