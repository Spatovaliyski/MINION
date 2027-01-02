<div align="center">

<img src="apps/web/public/icon-192.png" width="96" height="96" alt="MINION logo">

# MINION

### Run a team of Claude Code and Codex agents on your own computer

MINION is a free, open source, local-first **orchestrator for AI coding agents**.<br>
Give the Manager a goal. It splits the work between agents, checks what they made, and merges it when you say yes.

[![Latest release](https://img.shields.io/github/v/release/Spatovaliyski/MINION?color=6048DC&label=release)](https://github.com/Spatovaliyski/MINION/releases/latest)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-6048DC)](LICENSE)
![Windows and macOS](https://img.shields.io/badge/runs%20on-Windows%20%7C%20macOS-6048DC)
![Node 24.16 or newer](https://img.shields.io/badge/node-%E2%89%A5%2024.16-6048DC)
![TypeScript](https://img.shields.io/badge/built%20with-TypeScript-6048DC)

[**Install**](#install) · [**Try the demo**](#try-the-demo) · [**Features**](#features) · [**How it works**](#how-it-works) · [**Run from source**](#run-from-source) · [**FAQ**](#faq)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/minion-demo-dark.webp">
  <img src="docs/images/minion-demo-light.webp" width="900" alt="MINION demo in seven scenes: a goal is typed into the chat, the Manager plans four tasks, an agent works on one, its work is checked, you are asked to approve the merge, other tasks go on, and all four tasks are done">
</picture>

<sub>The built-in demo, with simulated agents and a small sample shop. The waiting between the scenes is cut out.</sub>

</div>

## Why MINION

One coding agent in a terminal is easy to follow. Four of them are not: they edit the same files, stop at usage limits, and leave you to check and merge everything.

MINION gives them the structure of a team:

- **You talk to one Manager**, not to every agent.
- **Every coding task gets its own Git worktree and branch**, so agents don't get in each other's way.
- **Your tests decide first.** Work that breaks a check goes back to its agent before you see it.
- **You approve the merge**, unless you choose otherwise.

It uses the Claude and ChatGPT plans or API keys you already have. There is no MINION account and no cloud service in between.

## Install

| | Download | Then |
| --- | --- | --- |
| **Windows** | [The `.exe` from the latest release](https://github.com/Spatovaliyski/MINION/releases/latest) | Open it. If Windows warns you, choose **More info**, then **Run anyway** |
| **macOS** (Apple processor) | [The `.dmg` from the latest release](https://github.com/Spatovaliyski/MINION/releases/latest) | Open it and drag MINION to **Applications** |

Windows warns because the installer isn't signed with a paid certificate. The Mac app is signed, and Apple has checked it.

At the first start, MINION:

1. Lets you pick the agents you want: [Claude Code](https://claude.com/claude-code), [Codex](https://developers.openai.com/codex), both, or none for now.
2. Installs what is missing, [Git](https://git-scm.com) too.
3. Opens the sign-in for your own accounts, or takes an API key.

Then open a project, which is any folder on your computer or a repository to clone, and tell the Manager what you want.

### Desktop or browser

It is the same MINION with the same data, so use whichever you like.

| | How |
| --- | --- |
| **Desktop app** | Open MINION. It keeps working in the tray when you close the window |
| **Browser, with the app installed** | Click the MINION name in the app and choose **Open in the browser**. The app has to keep running |
| **Browser only** | [Run it from source](#run-from-source) with `pnpm start` |
| **Phone or another computer** | Pair it in **Settings → Phone**. See [Use it from another computer](docs/desktop.md#use-it-from-another-computer) |

Updates download by themselves, and you choose when to relaunch.

## Try the demo

The demo runs simulated agents on two sample projects. It needs no account and uses no quota. You need Git, [pnpm](https://pnpm.io/installation) and [Node](https://nodejs.org) 24.16 or newer.

```sh
git clone https://github.com/Spatovaliyski/MINION.git
cd MINION
pnpm start --demo
```

Your browser opens by itself. Type a goal such as `Add a gift card page` and watch the board. If the MINION app is already running, add `--port 4400`.

## Features

### Add a project on one page

Choose a folder, paste its path, or clone a repository and say where to store it. You arrive in the chat and can start at once. From there, MINION can look at the project and suggest a team, which counts only when you press "Use this team".

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/add-project-dark.webp">
  <img src="docs/images/add-project-light.webp" alt="Adding a project in MINION in seven scenes: the empty page, a chosen folder, a repository to clone with its folder location, the chat of the new project, what MINION found in the project, the team an agent suggests, and the chat with that team">
</picture>

### A board that says whose move it is

Every task shows its state and the reason it waits: for you, for another task, for an answer or for a usage limit. What nobody should start yet lies in the backlog, and finished tasks can be taken off the board.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.webp">
  <img src="docs/images/board-light.webp" alt="Task board for AI coding agents in MINION with 16 tasks in the columns Needs you, Waiting, Working, Checking, Review and Done. Two tasks have a button to review their changes">
</picture>

### Everything about a task in one place

Open a task to read what it should do, when it counts as done, what the agent says it did and how many tokens it used. Its changes, checks and history are one click away.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-dark.webp">
  <img src="docs/images/task-light.webp" alt="Task details in MINION, open over the board: a design task that waits for your approval, with the Manager's recommendation, the agent's summary, what to do, when it is done, the task it depends on and the tokens used">
</picture>

### Review before anything is merged

Read the diff, comment on a line, look at the checks, then approve or ask for changes. Changes to protected paths and test scripts always need you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/changes-dark.webp">
  <img src="docs/images/changes-light.webp" alt="Code review in MINION: the diff an AI agent made, with buttons to request changes or approve the merge">
</picture>

### Claude Code and Codex in one team

Start with a Manager, Designer, Developer and Tester, or build your own team. Each role has its own rules, accounts and model. When one account reaches its limit, the next one takes over.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/team-dark.webp">
  <img src="docs/images/team-light.webp" alt="Team page in MINION: Manager, Designer, Developer and Tester with Claude Code and Codex accounts in a fallback order">
</picture>

### Team map

See who works on what, right now. Each role shows its account, its tasks and what they wait for, and you see at the top when something needs you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/map-dark.webp">
  <img src="docs/images/map-light.webp" alt="Team map in MINION: two things need you, and below the Manager a Designer, a Developer and a Security Auditor work on their tasks">
</picture>

### Workstation

The column beside the chat shows how busy your computer is, how many agents work, and how much of each account's limit is used. When you close it, the side bar keeps a short form.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workstation-dark.webp">
  <img src="docs/images/workstation-light.webp" alt="Workstation column beside the Manager chat in MINION: processor, memory, 3 of 8 worker slots in use, and the 5-hour and weekly usage of the Claude and Codex accounts">
</picture>

### Brain

A map of the features and skills in your code, which agents search too. Select a feature to see its files, what it uses and which running tasks name it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brain-dark.webp">
  <img src="docs/images/brain-light.webp" alt="Brain page in MINION: a glowing graph of the features of a flower shop, with Checkout selected and a panel that lists its running task, the features it uses and its files">
</picture>

### Memory

Notes about a project survive new sessions and a change of account. You and the agents both write them, and pinned notes come first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/memory-dark.webp">
  <img src="docs/images/memory-light.webp" alt="Memory page in MINION: notes about a flower shop, some written by you and pinned, others by the Designer and the Manager, beside a form to add a note">
</picture>

### On your phone

Pair your phone with a QR code to chat, answer questions and approve merges while your computer does the work. The connection runs through your own [Tailscale](https://tailscale.com) network.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-chat-dark.webp">
    <img src="docs/images/phone-chat-light.webp" width="270" alt="MINION on a phone: approving a merge in the Manager chat">
  </picture>
  &nbsp;&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-map-dark.webp">
    <img src="docs/images/phone-map-light.webp" width="270" alt="MINION on a phone: the team map of AI coding agents">
  </picture>
</p>

### Linked computers (new)

Let a second computer help, such as a Mac beside your PC. It can run checks and, if you allow it, agents for your projects. You keep working in one place: the main computer of a project has its board, and it runs all checks again before a merge. You can also move a project to the other computer.

It is off until you turn it on. Both computers need the same version of MINION, and Git 2.50.1 or newer.

1. On both, open **Settings → Linked computers** and turn it on. They have to be in the same home network, or in the same private network such as Tailscale.
2. On one, choose **Show a code here**. On the other, choose **Enter a code here** and type it. The first one then shows a number: type that on the other one, and confirm on the first.
3. On the computer that should help, choose what it does for the other one: nothing, only checks, or your own choice. Nothing is the default. On the same page you also choose how many agents and checks may run there at the same time, for all linked computers together.
4. On the main computer, open the settings of a project and turn on the helper under **Linked computers**. It then gets a copy of the repository with its whole history.

Each task goes to the computer with the most free worker slots that takes such work, or to the main computer when several have the same number. Under **Where agents work**, in the same settings, you can keep a project's tasks on the main computer or send them only to linked ones. **Runs on** does the same for one task, until work on it begins. If the computer you chose is busy, offline or doesn't take such work, the task waits and says so. The Manager, the chats and the checks before a merge always stay on the main computer.

> [!WARNING]
> **What you lend runs as you.** Checks and agents from the other computer can reach what your user can reach there, also your files and sign-ins. We recommend a separate system user for MINION on the computer that helps.

Only Claude accounts can be lent. Codex accounts can't be lent yet. This feature is new. So far it was only tested with simulated agents on one computer, so start with a project that isn't important, and [report what breaks](https://github.com/Spatovaliyski/MINION/issues).

### And also

- **One agent alone.** Switch the chat from Team to Agent for a plain Claude Code or Codex session.
- **Several projects at once**, each with its own Manager and team.
- **You choose how much goes on without you.** "Ask me", "Manager decides" or "On its own". Protected files, releases and commands that could destroy something stay yours, and nothing waits all night: what nobody answers is declined, and the work goes on.
- **Talk to an agent while it works.** It reads your message after its current step.
- **Tokens in view.** See what a goal cost in tokens.
- **Files and a terminal beside the chat.** Browse and edit the project or the work of a task.
- **Pictures and videos.** Paste a screenshot, attach a screen recording that agents can look through, or mark a spot in your running app from the desktop app.

## How it works

```mermaid
flowchart LR
    You(["You"]) --> UI["Desktop app, browser or phone"]
    UI <--> Daemon["MINION daemon<br>127.0.0.1"]
    Daemon <--> DB[("SQLite")]
    Daemon <--> Claude["Claude Code"]
    Daemon <--> Codex["Codex"]
    Claude --> Trees["One Git worktree<br>per coding task"]
    Codex --> Trees
    Trees --> Gates{"Your checks"}
    Gates -- fail --> Daemon
    Gates -- pass --> Review["Review<br>and your approval"]
    Review --> Last{"All checks<br>on the merge"}
    Last -- fail --> Daemon
    Last -- pass --> Main["Base branch"]
```

1. **Plan.** The Manager reads the project and creates tasks with a role, acceptance criteria and dependencies. It can't edit files.
2. **Work.** A scheduler starts each task when its dependencies, an account and a worker slot are free.
3. **Check.** MINION commits the result and runs your checks, or only the quick ones, in a fresh worktree, not in the one the agent used.
4. **Review.** A reviewer reads the diff in a session of its own, then you do. Where it isn't sure, the Manager decides what comes next. You can switch this review off.
5. **Merge.** The work is merged with the latest base branch. That result has to pass all checks before it lands. Only a commit that has already passed all of them isn't checked again.

The agents talk to MINION through [MCP](https://modelcontextprotocol.io) tools such as `create_task`, `get_diff`, `search_project` and `submit_result`.

### Set up your checks

Put a `minion.json` in the root of your project and commit it to the base branch:

```json
{
  "baseBranch": "main",
  "setup": "pnpm install --frozen-lockfile",
  "gates": [
    { "name": "typecheck", "run": "pnpm typecheck", "timeoutSec": 180 },
    { "name": "test", "run": "pnpm test", "timeoutSec": 600, "exclusive": true }
  ],
  "protectedPaths": ["package.json", "db/migrations/**"]
}
```

| Key | What it does |
| --- | --- |
| `baseBranch` | The branch that tasks start from and merge into. `main` if left out |
| `setup` | Prepares each new worktree |
| `gates` | The checks. Each one is a command that has to exit with 0 |
| `exclusive` | Only one such check runs on the computer at a time |
| `beforeReview` | `false`: the check runs only before the merge, not before the review. `true` if left out |
| `protectedPaths` | Changes here always need your approval. So do changes to `minion.json`, rules for agents (such as `AGENTS.md`, `CLAUDE.md`, `.ai`, `.claude` and every `SKILL.md`), workflows such as `.github`, `.env` files and keys, listed or not |

Without a `minion.json`, or without checks in it, every merge needs you.

**Slow checks.** Give a check that takes long `"beforeReview": false`. Then only the others run before each review, and all of them run once before the merge, on the exact commit that lands. Tasks that merge together share that run. The review names the checks that have not run yet. If one fails before the merge, nothing is merged and the agent gets the work back.

If no check is left before the review, the work goes to the review unchecked, and the review says so. If passing checks are enough for a merge in your project, the merge begins right away, still with all checks before anything lands. A check before the review can't use what a later check makes, so a build has to run before it too.

### Rules for one area

Agents get your `AGENTS.md` with every request, so keep it short. What only counts for one part of the project can go into a file in `.ai/rules`, such as `.ai/rules/checkout.md`:

```md
---
description: How we calculate prices
paths:
  - src/checkout/**
---

- Amounts are in cents, because decimals lose money.
```

An agent is told of the file when its work fits the paths or the words of the description, and reads it before it starts there. The Brain page names a file that has no description or no paths. When a task changes files that a rule names, its review says that the rule may be out of date.

You don't have to write these files yourself. "Write a manual", in the project settings and beside the project's rules, opens a task for an agent that writes them from your code. On the Memory page, "Add to the manual" does the same with the notes you tick. Nothing starts before you send the task, and nothing is merged without your approval.

## Security and privacy

- **Local.** Projects, accounts and tasks stay in `.minion` in your home folder. What agents read goes to Anthropic or OpenAI, as it does without MINION.
- **Closed by default.** The daemon listens on `127.0.0.1` only. Access from other devices and linked computers is off until you turn it on, and each one has to be paired.

> [!WARNING]
> **Checks have no sandbox.** They run code that agents wrote, with your rights and network access, before you have seen it. Only add projects you trust.

## Run from source

You need Git, pnpm and Node 24.16 or newer.

| Command | What it does |
| --- | --- |
| `pnpm start` | Installs what is missing, builds the page and opens MINION in your browser |
| `pnpm start --demo` | The same with simulated agents and data of its own |
| `pnpm install`, then `pnpm desktop` | Runs the desktop app without an installer |
| `pnpm install`, then `pnpm desktop:build` | Makes an installer for your system in `apps/desktop/release` |

Only one MINION can use the same data at a time, so quit the desktop app before `pnpm start`.

<details>
<summary><b>Options of <code>pnpm start</code></b></summary>

<br>

| Option | Environment variable | What it does |
| --- | --- | --- |
| `--port <n>` | `ORC_PORT` | Port to listen on, `4317` if left out |
| `--data-dir <dir>` | `ORC_DATA_DIR` | Where data is kept, `~/.minion` if left out |
| `--phone-port <n>` | `ORC_PHONE_PORT` | Port that Tailscale passes phones on to, the main port + 10 if left out |
| `--print` | `ORC_PRINT=1` | Prints the link instead of opening the browser |
| `--demo` | `ORC_DEMO=1` | Simulated agents and sample projects |
| `--help` | | Shows all options |

</details>

<details>
<summary><b>What is in this repository</b></summary>

<br>

A pnpm monorepo in TypeScript. The page is React and Vite, the daemon is Fastify with WebSockets and SQLite, and the desktop app is Electron.

| Folder | What it holds |
| --- | --- |
| `apps/web` | The page |
| `apps/daemon` | HTTP, tasks, turns, merging and accounts |
| `apps/desktop` | The window around both, and the installers |
| `packages/contracts` | Types and schemas that all others share |
| `packages/core` | Decisions without I/O: scheduling, task states, instructions |
| `packages/db`, `git`, `gates`, `platform` | Storage, Git, checks, processes |
| `packages/provider-claude`, `provider-codex` | The real agents |
| `packages/provider-fake` | The simulated agents of the demo and the tests |
| `packages/brain`, `mcp`, `graph-view`, `video` | Project index, tools for agents, graph, looking through videos |

</details>

### Work on MINION

Run `pnpm check` before you commit: it covers the types, the package boundaries and the tests your changes can break. `pnpm test` runs everything.

| Read | For |
| --- | --- |
| [AGENTS.md](AGENTS.md) | The rules of this repository, for people and agents |
| [TESTS.md](TESTS.md) | Which tests to run, and when |
| [docs/PLAN.md](docs/PLAN.md) | What MINION does and why it is built this way |
| [docs/desktop.md](docs/desktop.md) | The desktop app and access from other devices |
| [docs/self-hosting.md](docs/self-hosting.md) | Letting MINION work on its own code |
| [docs/releasing.md](docs/releasing.md) | Publishing a version |

## FAQ

**Is MINION free?**<br>
Yes, and open source. You pay only for the Claude or ChatGPT plan or the API key that your agents use.

**Do I need both Claude Code and Codex?**<br>
No. One is enough. With both, you can give different roles to different providers.

**Can agents run in parallel without breaking each other's work?**<br>
Yes. Each coding task has its own Git worktree and branch, and tasks that depend on each other wait. Merges go through your checks.

**Does my code leave my computer?**<br>
Only what an agent reads, which goes to its provider, Anthropic or OpenAI. If you link another computer and use it for a project, that computer gets a copy of the repository.

**Will it merge without asking me?**<br>
Not unless you change that. You can let the Manager merge, or merge automatically once the checks pass. Protected paths still wait for you.

**Does it run on Linux or on a Mac with an Intel processor?**<br>
There are no installers for them at the moment.

**How finished is it?**<br>
It is young, and versions start with 0. It is developed on Windows, so the Mac app has had less testing. Please [report what breaks](https://github.com/Spatovaliyski/MINION/issues).

## License

Copyright 2026 Martin Spatovaliyski. [Apache License 2.0](LICENSE).

The libraries MINION uses keep their own licenses. Among them is Anthropic's Claude Agent SDK, which is not open source: its use falls under [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance).

MINION is an independent project. It is not made or endorsed by Anthropic or OpenAI.
