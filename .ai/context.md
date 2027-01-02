# How MINION works inside

What it does for its owner, and why: `docs/PLAN.md`. The packages and who changes them: `AGENTS.md`.

## The parts of the daemon

`apps/daemon/src/app.ts` creates every service and connects them. Nothing else does.

| Folder | What it does |
| --- | --- |
| `apps/daemon/src/http` | Fastify server, routes, the event stream to the pages, the built page |
| `apps/daemon/src/access` | Paired devices, one-time codes, tokens |
| `apps/daemon/src/phone`, `apps/daemon/src/home` | The doors for other devices: over Tailscale, and in the home network |
| `apps/daemon/src/link` | Linked computers: pairing, the connection, projects and work that go between them |
| `apps/daemon/src/accounts` | Sign-in, limits and checks of Claude and Codex accounts |
| `apps/daemon/src/turns` | The dispatcher starts what may run, the runner carries out one turn, approvals. `telling.ts` brings messages into a running turn, `leadRequests.ts` asks the Manager about commands and ends requests nobody answers. `danger.ts` gives the check of commands in `packages/core/src/danger` what it has to know of this computer |
| `apps/daemon/src/lead` | Conversations without a task: the Manager's, those with other roles, the one agent without a team. `goOn.ts` opens past chats again |
| `apps/daemon/src/tasks` | Tasks, their workers, questions, reports, holds. `newestBase.ts` brings in the base branch, `facts.ts` counts what a branch holds, `takeBack.ts` undoes a merge |
| `apps/daemon/src/team` | The tools that agents call, behind `packages/mcp` |
| `apps/daemon/src/merging` | Checks of a commit, review flags, the reviewer (`review.ts`), merging |
| `apps/daemon/src/projects`, `apps/daemon/src/proposal` | Adding a project, its roles and configuration; suggesting a team. `browsing.ts` lists and reads files for the page, `replaceInside.ts` saves one |
| `apps/daemon/src/terminal` | The owner's terminals, on this computer only |
| `apps/daemon/src/brain`, `apps/daemon/src/memory` | Project index, and notes of the team |
| `apps/daemon/src/machine` | Free memory and disk, installed programs, storage, staying awake |
| `apps/daemon/src/pictures` | Pictures and videos in messages and tasks |
| `apps/daemon/src/testing` | A whole daemon with simulated agents, for tests |

## Who depends on whom

`packages/contracts` ← every other package ← `apps/daemon`. `apps/web` talks to the daemon over HTTP and one socket only, and draws the project graph with `packages/graph-view`. It and the desktop app look through videos with `packages/video`. `apps/desktop` starts the daemon as a process of its own and shows its page. `scripts/check-boundaries.mjs` enforces the imports.

## Start

`startApp` in `apps/daemon/src/app.ts`: lock on the data folder → database → providers → services → `recover`, which ends programs left by a crash → server on 127.0.0.1 → doors for other devices → checks, tasks, dispatcher. Agents run last, because they need everything above. Each step adds what undoes it to `undo`, and stopping goes through that list backwards.

## The way of a task

1. The Manager calls `create_task` (`apps/daemon/src/team`), or the owner adds one on the board.
2. `schedule` in `packages/core/src/schedule.ts` decides what may run, and `apps/daemon/src/turns/dispatcher.ts` starts it.
3. The worker runs in its own worktree, one turn after another, through a `ProviderAdapter` (`packages/contracts/src/provider.ts`).
4. It submits. The daemon commits, not the agent, and runs the gates in a fresh worktree (`apps/daemon/src/merging/verify.ts`, with `packages/gates`), without those that have `"beforeReview": false` in `minion.json`.
5. `apps/daemon/src/merging/flags.ts` marks what needs the owner (critical) or at least a fresh review (sensitive). `merging/review.ts` decides who reviews exactly that commit: a session of the reviewer, which only reads it and gives a verdict, then the Manager where that one is not sure, or the owner. Reports go to the Manager itself.
6. `apps/daemon/src/merging/merge.ts` merges it with the latest base branch, and runs all gates on the result, unless every one of them has already passed on that very commit on this computer (`gateEvidence` in `packages/core/src/merge.ts`). When several tasks of a project are ready, `apps/daemon/src/merging/stacks.ts` merges them on top of each other, checks the last merge once and lands all of them. Which part of a stack comes next is decided in `packages/core/src/stack.ts`.

`apps/daemon/src/merging/merging.ts` looks at all tasks in `verifying` and `merging` every 5 seconds and after each change. Each one gets a job (`jobs.ts`, which also watches for hanging ones), or has a stored reason why it waits: a hold, an open approval, or `task.wait`. A job needn't say why it ended: `settleEnded` finds tasks that nobody explained, and `setbacks.ts` decides when they are tried again and when the owner is asked.

What each state leads to: "States of a task" in `docs/PLAN.md`, decided in `packages/core/src/transition.ts`.

## How a change reaches the page

`store.tx` changes the database and stores events in one transaction → `apps/daemon/src/http/events.ts` sends each event to every page, in order → the hooks of `apps/web` apply it. A page that can't follow gets `resync` and loads everything again.

## What the desktop app adds to the page

The daemon can't open windows, so `apps/desktop` starts it with a channel for messages and does four things for it and the page. `preview.ts` lays the Browser tab over the place that the page names (`BrowserPanel` in `apps/web`), and hides it as soon as something of the page would lie under it. `look.ts` opens a local page out of sight for an agent's `look_at_page`, which the daemon asks for in `looking.ts`. `watch.ts` does the same with one video file for `see_video` (`watching.ts`, and `pictures/ffmpeg.ts` where there is no desktop app). `unsaved.ts` asks the page whether something isn't saved before the app quits.

The Files tab keeps open files and unsaved text in `useFileDesk`. Saving sends the hash of the text it began with, and `replaceInside.ts` refuses when the file is another one by now. A terminal has a socket of its own, apart from the event stream, and ends with the daemon.

## How commits reach another computer

`packages/git/src/transfer.ts` packs the commits that the other side lacks (`packCommits`) and takes a pack in (`receiveCommits`), without a remote. A pack first lies in a folder outside the repository, where no other command sees its objects. Git and `packages/git/src/trees.ts` check it there: sizes, names, that nothing is missing and nothing extra came. Then Git locks the ref, the pack moves in, and the ref moves, all or nothing. Commits arrive only under `refs/heads/minion/` or `refs/minion/received/`, never on a branch that is checked out. The caller reads from `transferProblem` what went wrong.

The daemon does this in `apps/daemon/src/link`, only for a job that both computers have a record of. `jobs.ts` runs one exchange about a job and ends it with the connection, the job or its task. `packs.ts` sends and takes packs in pieces, each confirmed. `sharing.ts` is the main: it tells helpers what is shared, sends a task (`prepare`) and brings its work to the branch of that task alone (`collect`). `helping.ts` is the helper, and `copies.ts` keeps and deletes what it has of each main's projects, in `link/<computer>/` of the data folder. `space.ts` gives each main at most half of the disk space there is for them. The owner's switch `settings.machine.link` is off at first. Until it is turned on, nothing listens, no key is made and nothing is announced. Every `LINK_LOAD_MS` each computer also tells every connected one how busy it is, whoever lends (`loads.ts`). These numbers stay in memory: they are in the answer of `GET /api/link`, which the page polls while it shows them, and never in an event, because events are stored. `LINK_ENABLED` says whether a version has the feature at all.

Git older than `MIN_LINK_GIT_VERSION` is refused on both sides (`gitVersion.ts`), and only for this.

## How a helper runs checks

`apps/daemon/src/merging/checks.ts` decides where the gates before the review run. Those that the project lends out (`helperGates`) go to a helper first when one has room, and the rest runs here. When no helper can, and always before a merge, all of them run here. What a helper made runs nowhere but on helpers until it is approved.

`link/checksThere.ts` is the main: it offers a check, sends the commits and hears the results, and `merging/checkThere.ts` stores them as gate runs with the computer's id. `link/checksHere.ts` is the helper: it accepts only what its owner lends, runs the gates in a folder for this check alone, and ends their programs as soon as the job is over for whatever reason. When the connection breaks, the helper goes on for `HELPER_GRACE_MS`, and the main waits a little longer before it runs the check itself, so it never runs on both. After a restart of the main, its open run stays open and goes on if the helper still has the job.

## How a helper works on tasks

`packages/core/src/schedule.ts` chooses the computer together with the account. It knows the connected helpers from `MachineLimits.helpers`. This computer comes first, and a task stays where its folder and conversation are. An account counts its turns on all computers.

`apps/daemon/src/places.ts` is where the local way and the way over the link part: `tasks/worker.ts` and `turns/runner.ts` ask it for the workspace and the providers of a task's computer. `link/tasksThere.ts` is the main's side. To the runner it looks like a provider, and everything a helper says about tools, requests and events is checked there against the main's own records. `link/tasksHere.ts` is the helper's side. It runs the agent with the helper's own account and command check, and gives it a token that only that file knows, so its team tools reach nothing but the main of the job. The agent's file tools see only the folder of its task. Where Claude Code has a sandbox for commands, `lentReads` in `packages/provider-claude/src/session.ts` closes the whole data folder to them but for what the task needs. On Windows there is no such sandbox, so commands can read what the user can. Codex accounts are not lent at all (`canBeLent` in the contracts), because no sandbox mode of Codex limits reading. `link/outbox.ts` keeps what was not confirmed while the connection is gone.

Each turn there is one job with its own `runEpoch`, made in the transaction that starts the task and ended in the step that leaves `running`. So nothing that arrives late can count. `NotThere` says that the helper is gone: the task gets a handoff and is released (`release` in `tasks/steps.ts`). Without commits from a helper it is back in the queue. With them (`fromHelper`) it waits for a helper that may go on with them, or for the owner's `continueHere`. `NotNow` says that the app closes first, and the next start goes on.

What a helper hears or an agent there reads never names another computer, and never has notes for all projects.

## How a project moves to another main

`link/handover.ts` stores each step on both sides. `link/departing.ts` is the old main: it waits for work to end, then sends the commits, the rows (`packages/db/src/moving.ts`), pictures and logs. `link/arriving.ts` is the new main: all of it waits in `link/<computer>/handover-*`, outside the database, until every row, file and commit was checked and an import was tried. Rows come from a computer that may be in the wrong hands, so the importer sets itself whatever could be believed or run.

One step counts: `released`. The old main stores it in one transaction with a signed release (`link/releases.ts`) and with giving the project up (`link/stepDown.ts`). The new main imports only with that release, which names the sum of all that came. Everything before can be cancelled, and the project stays where it was. After it there can be a moment without a main, and never one with two that hear of each other.

`projects.main_state` says who decides, and `needMainProject` in `emit.ts` guards every change. `link/mains.ts` shows the signed steps at every connection, before anything else: whoever was away or comes from a backup steps down. When the owner took a project back (`recoverMain`) and the other computer had taken it after all, both rest in `conflict` until the owner chooses.

The old main can be gone for good before its release arrives. The new main then has a complete copy in `prepared` that may be the last one. Only the owner at that PC decides about it: `takeHandover` makes it the project and unlinks the old main in one transaction, and `unlinkMachine` deletes it only with `copyMayGo`. A link that the other side ends leaves it alone. The release is then signed by the new main itself. Over the link that is a claim and never a release: it stops both where the whole project had gone from one to the other, and nothing else.

A main that is restored from an old backup works on until it is connected, because only another computer can tell it that the project has moved. So after restoring one, connect a computer that knows its projects first, before work goes on.

Two limits follow. After `takeHandover` and `recoverMain` both computers can work on the project until they are linked again, because nothing else connects them. And an old main that is restored from a backup made before the handover, after a `takeHandover`, has no record of having sent the project, so it does not rest: the owner has to remove the project there.

## Not part of this repository

The agents themselves and what they cost, see `.ai/external.md`. MINION has no server of its own: everything runs on the owner's computer.
