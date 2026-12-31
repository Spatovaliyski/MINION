# More agents through ACP, OpenCode first

A plan. Nothing here is built. Facts about OpenCode were read on 31 December 2026 in its documentation and in the code of `OrchestratorInc/agent-orchestrator`. None of them was tried with the real program, so stage 0 comes first.

## 1. The goal

A third provider in MINION that gives access to many models with one more program, and an adapter that later agents can share.

**ACP** (Agent Client Protocol) is a common language between an app and a coding agent. The app starts the agent's program and both send each other JSON lines. Many agents speak it. OpenCode comes first because one program works with many model services.

**Done when** a worker on an OpenCode account takes a task, changes files in its worktree, asks you before it runs a command, submits its result and shows what it cost.

**Not part of this:**

- More agents than OpenCode. The adapter is prepared for them, nothing more.
- Your ChatGPT or Claude plan through OpenCode. MINION runs Codex and Claude Code directly.
- Models on your own PC, such as Ollama. OpenCode can use them, so this is a small step later.

## 2. Decisions

| Question | Choice | Why |
| --- | --- | --- |
| Which OpenCode | Version 2, package `@opencode/cli`, 2.7.0 on 31 December 2026, MIT licence | The current one. Version 1 has other names for its settings |
| Name in the data | The provider `opencode`, not a general `acp` | Accounts, limits and texts belong to one agent. The package is shared, the name is not |
| Package | `packages/provider-acp`: the shared part, and one file per agent | A second agent then needs its own file and a few entries in lists |
| Protocol library | `@agentclientprotocol/sdk` (Apache 2.0, needs only `zod`, which MINION has), at a fixed version | Kept up to date by those who write the protocol |
| Processes | One program per turn, ended with the turn | Settings, rights and working folder belong to the turn. Stopping a turn ends its process tree, which MINION can do already. How long a start takes is measured in stage 0 |
| Sign-in | API keys only | Fits what MINION has. Plans through a browser can follow |
| Sandbox | `not_applicable`, as for Claude on Windows | OpenCode has none. Its documentation says that commands run with your full rights |

## 3. Keeping it safe

This is the hard part. Four things differ from Claude and Codex.

### Code in the project folder

OpenCode loads and runs every `.ts` and `.js` file in `.opencode/plugins/` of a project. Its documentation mentions no question before that. An agent could write such a file in one turn, and the next turn would run it, with your rights and without an approval.

Two locks, and both have to hold:

1. Start OpenCode with project settings turned off. Orchestrator uses `OPENCODE_CONFIG_PROJECT_DISABLE=1`. The documentation names only `OPENCODE_DISABLE_PROJECT_CONFIG=1`, and only for `AGENTS.md`. **Stage 0 has to prove which one also stops plugins.**
2. Before every turn, MINION looks for `.opencode` folders and `opencode.json` or `opencode.jsonc` in the working folder and everywhere else OpenCode looks. If lock 1 can't be proved, a turn doesn't start when it finds one. File tools may never write to these places.

MINION already passes the rules of the repository in its own instructions, so nothing is lost when OpenCode doesn't read `AGENTS.md` itself.

### Rights

OpenCode allows nearly everything by default, also outside the project. The last rule that matches wins. So MINION starts with "deny everything" and then adds:

| Action | Turn that reads | Turn that writes | Full access |
| --- | --- | --- | --- |
| `read`, `glob`, `grep` | ask | ask | ask |
| `edit` (also write and patch) | deny | ask | ask |
| `shell` | deny | ask | ask |
| `external_directory` | ask | ask | ask |
| MINION's own tools | allow | allow | allow |
| Everything else: `subagent`, `skill`, `execute`, `browser`, `webfetch`, `websearch`, `question` and what comes in new versions | deny | deny | deny |

A turn without tools denies everything.

"Ask" means that OpenCode asks MINION, not you. MINION answers file questions at once with the rules that Claude's turns follow today: no writing outside the worktree or in `.git`, no reading of logins or of MINION's own folder. Only commands reach you, unless the project has full access. The answer is always "once", never "always", because OpenCode would remember that one by itself. A question that MINION doesn't understand is denied.

`execute` stays off because it runs code that can call other tools.

### The path rules are in the wrong place

They are in `packages/provider-claude/src/guard.ts`, and one provider may not import from another. The part that works out where a path really leads moves to `packages/platform`, behind the `Platform` interface. Claude's adapter then uses it from there, and its tests stay as they are. Copying it would mean fixing every later gap twice.

### The key

It lies in the account's folder. The settings point to it with `{file:path}`, so it is neither on a command line nor in the environment. A command that you allow could still read the file, as with Claude on Windows today.

## 4. How one turn runs

1. MINION checks the program, its version and the folder (section 3).
2. It writes the settings of this turn into the account's temporary folder: the agent `minion` with MINION's instructions, the rights and the key's place. A file, because Windows limits how long a variable can be, and instructions can be long.
3. It starts `opencode acp` in the working folder, with only the variables MINION allows.
4. `initialize`, then `session/new`, or `session/resume` when the conversation goes on. MINION's tools are passed as an HTTP server with the turn's token in a header. OpenCode's documentation says that this works.
5. It chooses the model, then the effort. The other way round, the model would reset the effort.
6. `session/prompt`. What comes back is translated:

| From ACP | In MINION |
| --- | --- |
| Pieces of the answer | `text_delta`, and one `text` at the end of each block |
| Tool calls | `tool`, start and end |
| Thoughts, plans | `alive` |
| `usage_update`: `used`, `size`, `cost` | `context` and `sessionCostUsd` |
| `usage` of the answer | `usage`, but only if cached tokens are listed separately. A wrong number is worse than none |
| `end_turn` | `ok` |
| `cancelled` | `interrupted` |
| `max_tokens`, `max_turn_requests`, `refusal` | `error` with a readable reason |
| Errors about the key, the limit, a lost session | `auth`, `limit`, `session_lost`. The exact texts come from stage 0 |

7. A stop sends `session/cancel`, waits briefly and then ends the process tree. A turn that ended without any text counts as an error, not as done.

## 5. What has to change

| Package | Change |
| --- | --- |
| `contracts` | `opencode` in `providerIdSchema`, `ProgramName`, `ProcessKind`, the programs in the settings and in `SetupView`, and `MIN_PROGRAM_VERSION`. The model service of an account. The models the owner picked. A name for temporary folders that isn't "Claude, or else Codex" |
| `db` | A new migration. `accounts.provider` and `processes.kind` have fixed lists that SQLite can't change, so both tables are made anew, as migration 4 did for tasks. The new ones have no list, because `contracts` checks it, so the next agent needs no migration for this. New columns for the service and the picked models |
| `platform` | Find `opencode`: PATH, WinGet, npm. The path rules from section 3 |
| `provider-acp` | New. The shared part, `agents/opencode.ts`, and a small pretend ACP agent for the tests |
| `provider-claude` | Uses the path rules from `platform` |
| `provider-fake` | Can play the third provider in the demo |
| `daemon` | Starts the new adapter. `setup.ts` accepts any one of the three programs. The sandbox state in `accounts.ts` isn't "Codex or else Claude" any more |
| `gates` | `OPENCODE` in the list of variables that checks never see |
| `web` | Name and icon, adding an account with a service and a key, picking models, texts that say "Claude or Codex" |
| `minion.json` | The files with OpenCode's rights and turns become protected paths |

`gates`, `minion.json` and `guard.ts` are protected, so you approve those merges.

### Two rules that need care

- **Too many models.** Where a role uses "auto", the Manager is offered every model of its accounts. OpenCode can list hundreds, and each one would cost tokens in the Manager's chat. So an OpenCode account offers only the models you pick, and none until you do.
- **One key per provider and role.** A role can have one account with an API key for each provider. Two OpenCode accounts with different services can therefore not both serve the same role. I'd leave it so at first.

### Cost

Every turn costs money, unlike with a plan. The monthly budget of API-key accounts exists and stops new turns, but it relies on the cost OpenCode reports. If OpenCode doesn't know the price of a model, MINION shows "cost unknown" and doesn't offer a budget as if it worked.

The change adds nothing to the instructions and wakes no agent more often.

## 6. Stages

`contracts` comes alone, and no two tasks change the same package at once. The changes that are open now, for updates in the desktop app, touch `contracts`, `db` and the daemon. They have to be committed before stage 1.

| Stage | Work | Done when |
| --- | --- | --- |
| **0. Trial** | A small script outside the repository, with the real program in a folder of its own and a throwaway project | Every question below has an answer in this document |
| **1. Contracts and database** | `contracts`, then `db` | A copy of a database at version 14 opens with all its accounts, roles and turns |
| **2. Platform** | Finding the program, the path rules | Claude's guard tests pass unchanged |
| **3. Adapter** | `provider-acp` against the pretend agent | Tests cover each row of the tables in sections 3 and 4, a program that dies in the middle, and a stop at any moment |
| **4. Daemon and demo** | Wiring, setup, checks, `gates` | The demo runs a goal with three providers |
| **5. Page** | Account, models, setup | You can add an account and pick models |
| **6. First real task** | On a small project, with your key | "Done when" from section 1, with the cost compared to the service's own page |
| **7. Install button** | MINION downloads OpenCode itself, on a click | A PC without OpenCode gets it without a terminal |

Stage 2 can run beside the pretend agent of stage 3. The rest goes in order.

**Stage 7** takes the program from the npm registry in exactly the version MINION was tested with. Its checksum is part of MINION, and a file that doesn't match is deleted. It goes into MINION's own folder, so an OpenCode you installed yourself stays untouched. A new version comes with a new MINION, not by itself. It is the button from `docs/agent-programs.md`, which comes first for Claude Code and Codex.

### Questions for the trial

| Question | If the answer is no |
| --- | --- |
| Can project settings and plugins be turned off? Test with a plugin that writes a file | Refuse folders that have them, before every turn |
| Does every file and command question reach MINION, also for paths outside, links and `apply patch`? | **Stop.** OpenCode then gets roles that only read, or nothing |
| Does "deny everything" also cover tools of plugins and `execute`? | **Stop**, same reason |
| Does the last rule really win over your own global settings and saved "always" answers? | A settings folder per account |
| Do key, conversations and settings all stay in the account's folder? Orchestrator moves the database with `OPENCODE_DB` | One OpenCode account per PC at most, or stop |
| Is a settings file with its own place accepted (`OPENCODE_CONFIG`), and `{file:}` for the key? | Pass the settings in `OPENCODE_CONFIG_CONTENT` and check their length |
| Does a conversation go on after the program was ended, with a new token for MINION's tools? | New session from the handoff each turn, which costs more tokens |
| Is the token kept in OpenCode's database or logs? | Acceptable only because it ends with the turn. Say so here |
| Are cached tokens and the cost reported? Do they match the service's page? | Leave tokens out, no budget |
| How does it list models, without a prompt? Orchestrator saw the list arrive late | Wait until it is quiet for a second |
| Does it work on Windows without WSL, and with which shell? OpenCode recommends WSL | Decide again whether OpenCode is the right first agent |
| How long does a start take, and is a tree really gone after a stop? | One program per account instead of per turn |

## 7. What can go wrong

- **OpenCode changes quickly.** Two of the variables above aren't in its documentation. MINION therefore accepts only versions it was tested with, and says so when another one is installed.
- **Weaker models follow rules less well.** They may forget to submit or ask too often. That shows only with real tasks, and is a reason to start with small ones.
- **Your code goes to another company.** Which one, and what it may do with it, depends on the model. OpenCode's own page says that training and storage differ by model. The page for adding an account has to say this.
- **Commands have no sandbox on Windows.** Your answer to the question is the protection, as with Claude.

## 8. What to decide

1. **Whether to do the trial.** It needs your yes for downloading OpenCode from the npm registry (I name the size when I ask) and a key you create and enter yourself.
2. **Which service first.** I recommend OpenCode Go for the trial: 10 USD a month with limits, so the cost can't run away. The price is from its page on 31 December 2026. Check its terms before private code goes there. The trial itself uses only a throwaway project.
3. **What happens if the trial shows that not every question reaches MINION.** I recommend stopping then, instead of building it with a gap.

## Sources

- OpenCode: [ACP](https://opencode.ai/docs/acp/), [permissions](https://opencode.ai/docs/permissions/), [settings](https://opencode.ai/docs/config/), [agents](https://opencode.ai/docs/agents/), [plugins](https://opencode.ai/docs/plugins/), [rules](https://opencode.ai/docs/rules/), [tool servers](https://opencode.ai/docs/mcp-servers/), [Windows](https://opencode.ai/docs/windows-wsl/), [Go](https://opencode.ai/console/go), [package](https://registry.npmjs.org/@opencode/cli/latest)
- ACP: [a turn](https://agentclientprotocol.com/protocol/prompt-turn), [tool calls](https://agentclientprotocol.com/protocol/tool-calls), [sessions](https://agentclientprotocol.com/protocol/session-setup)
- Orchestrator: `backend/internal/adapters/chatdriver/opencodev2acp/driver.go`, `backend/internal/adapters/agent/opencodev2/transfer.go`
