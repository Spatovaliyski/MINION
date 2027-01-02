# Rework: a team that talks, decides and keeps moving

**Status:** approved by the owner on 1 January 2027, with every recommended decision. Built. Apart from 0.5, tried with simulated agents only. `docs/PLAN.md` says how each thing behaves now.
**Based on:** reading the code. What is marked *inferred* was not proven.

## What is wrong, and why

| # | Complaint | Cause in MINION |
| --- | --- | --- |
| 1 | The chat is a spinner | The adapters hear thinking, a tool call being written, retries and summing up, and turn them into "alive", which the runner drops. The Manager's chat shows "Waits for N workers", and nothing at all while checks and merges run |
| 2 | Agents don't converse, the Manager doesn't decide | They do, by question and answer between turns. The Manager's half shows only as a folded tool step without its text. It has no way to speak to a working agent, and its instructions are procedure, not authority |
| 3 | Animations | Folds and the to-do card jump open, and streamed text arrives in pieces. With "Animation effects" off in Windows, everything stands still |
| 4 | The board | Work sent back after a conflict or failed check lies under "Waiting", beside tasks that never began. Cards have no size, branch or checks |
| 5 | Pictures, video, browser, terminal | Pictures work in every chat, but behind a bare paperclip, and a wrong drop or paste says nothing. The browser is a separate window behind a crosshair. Video and a terminal inside the app don't exist |
| 6 | Branch and workspace | The branch is small grey text below a worker's chat. Size, commits behind and conflicts are recorded nowhere |
| 7 | Double work after merges | A task keeps the base it started from. Its first merge with the newest one comes after checks, review and approval. Workers are told nothing about other tasks |
| 8 | Messages wait | An agent gets one prompt per turn, and a worker's turn is often its whole task. After that the message still waits for a free place, and for holds |
| 9 | Autonomy | See below |
| 10 | Tokens and Brain | Brain names files, but gives no source, callers or tests, and skips functions inside functions, which is how the daemon is written. Agents that change code are never told to use it. The Manager's one long chat keeps every diff it has reviewed |

### The five hours

Git shows no commit on any branch between 04:42 and 09:45 on 1 January. The best explanation is *inferred*: a command waited for the owner, and the only other open task had changed protected files, so its merge could need the owner too. In v0.4.0 a request had no time limit in any mode.

v0.5.0, released that evening, fixes a part: with **Full access**, the Manager decides about unclear commands, and a request in a task is declined after 5 minutes. It can still happen again:

- In "Ask" and "Approve for me", a command request still waits for ever and keeps its place.
- A worker's question to the Manager has no time limit, and the Manager pauses itself after three turns without progress.
- After a third failed check or conflict, the task goes to `needs_owner`. Only the owner can take it out again, in every mode.
- Protected files need the owner under every merge policy. In this repository that is a large part of the work.

The history of the two tasks between 04:40 and 09:55 would show which request it was.

### Measured in this repository

One task had to resolve conflicts four times in one morning (09:54, 10:48, 12:03, 12:43). The change it first collided with was on `main` three minutes before it handed in its work, so a look at that moment would have found it.

## What stays

MINION is ahead here, and the rework must not lose it:

- The check of every command without a model. "Delete system32" is stopped by a rule, never by a model's opinion.
- Waiting never allows anything. Time running out only declines.
- One approval counts for one commit, and only a commit that passed all checks can land. Several tasks can share one full run.
- The daemon commits, checks and merges, not the agents.
- Question cards with a recommendation, the order of what needs the owner, and the exact reason why something waits.
- The limit on agent text.

## Part 0. Quick wins

Small, and no agent gets extra text.

- [x] **0.1 The workers in the Manager's chat.** One line for each unfinished task: who, what state in words, which step, how long, and a press opens its chat. The page already has nearly all of it. (`web`)
- [x] **0.2 Pictures that are easy to find.** The whole chat takes a drop, the button says what it does, and a refused file always says why. (`web`)
- [x] **0.3 No checks for outdated work.** When the Manager changes a brief during a turn, the worker reads it before its work is checked. (`daemon`)
- [x] **0.4 Count first.** Store with each turn what woke it, how large the answers of each tool were, and how long the first output took. Parts 2 and 6 are judged by this. (`contracts`, `db`, adapters, `daemon`, `web`)
- [x] **0.5 One trial with a real account**, with the owner's yes: how Claude takes a second message during a turn. 3.2 depends on it. Done on 2 January 2027: Claude read it after its current step, in the same turn, and followed it.

## Part 1. Nothing stands still

Points 9 and 2. The most important part.

- [x] **1.1 Every wait ends.** In every mode, a command request in a task is declined after 5 minutes, and the agent goes another way. A worker's question goes to the owner too after 5 minutes, or at once when the Manager is paused. A command that runs for more than 60 minutes is ended; the limit can be changed.
- [x] **1.2 Four kinds of danger** in place of two:

  | Kind | Examples | Who decides |
  | --- | --- | --- |
  | Harmless | Inside the task's folder or the temporary folders | Nobody |
  | Never needed | `git push` by a worker, a program straight from the internet | Declined at once, with the right way. No card |
  | Unclear | A target nobody can tell, ending programs by name, a command that names `.git` | The Manager |
  | Never without the owner | System and user folders, sign-ins, MINION's data, disks, rights, force-push, releases, history of the base branch | The owner alone. Declined after 5 minutes |

  What the check doesn't know belongs to the last kind.
- [x] **1.3 The Manager decides in "Approve for me" too**, not only with Full access. It gets the facts from the daemon: command, folder, brief and changed files. What the worker says about it is quoted and marked as unchecked. With Codex, MINION sees only what Codex passes on in that mode.
- [x] **1.4 The Manager can free a stuck task.** It may send it back with new instructions, split it or cancel it, twice per task. Then it is the owner's. Never for a task the owner paused.
- [x] **1.5 Merges in two classes.** *Critical* files always need the owner: `minion.json`, workflows, secrets, the code of guards, checks and merging, and the rules for agents. *Sensitive* ones, such as lockfiles, `package.json` and test settings, may land after a review in a fresh session that saw only the brief and the change, when all checks pass. This needs decision 1.
- [x] **1.6 One choice in the message box: "Ask me", "Manager decides", "On its own".** It sets approvals, merging and review together, and says below what still comes to the owner. Widening works only on the PC. Existing projects keep what they have.
- [x] **1.7 "While you were away"** lists what was allowed, declined, merged and left waiting, by whom and why, with "Take back" for merges. When nothing moved for 15 minutes although work is open, the owner gets one notice that names the cause.

**Done when** simulated agents run into each kind of wait with nobody there, and independent work goes on every time. Hostile tests show that a command, file name, diff or brief that says "the owner approved this" never gets anything of the last kind allowed.

**What stays risky.** A reviewer that is a model can be talked into something by text it reads. So it never sees the last kind, and allows one exact command once. What a script does inside, nobody sees. Checks run agents' code with the owner's rights until the sandbox of `docs/proposals.md`, section 2, exists. More autonomy makes that one more urgent.

## Part 2. No work twice

Point 7, and the facts for point 6.

- [x] **2.1 The newest base comes in when work is handed in**, before checks and review. When Git finds no conflict, the daemon does it and no agent is woken. A conflict goes back at once, before anything was spent on it. The same happens before each turn that continues a task.
- [x] **2.2 Facts for each branch**, stored with the two commits they belong to: files, lines, commits ahead and behind, conflicts and in which files. Counted again only when a commit moved. This is the shared pool: board, Manager and workers read the same facts.
- [x] **2.3 Workers hear what concerns them.** When something landed in files that a worker has changed, it is told once, in a few lines: which task, which files, one sentence. Workers that aren't affected get nothing.
- [x] **2.4 One conflict, one short turn.** The task keeps its place while it resolves, for 30 minutes at most. It learns whose change it was. The review after it shows only what was resolved. Conflicts no longer use up the two corrections.
- [x] **2.5 Plan around overlaps.** When the Manager creates a task in files that another one is changing, the tool's answer says so. Advice, never a lock.
- [x] **2.6 Notes that look after themselves.** At most 80 notes by agents per project, 400 characters each. A note knows its files and sinks when they change. Unused for 45 days, it retires, and can be brought back for 90 days. The owner's and pinned notes never go. Task states never become notes, because the facts of 2.2 are always right and notes get old.

**Done when** a replay of the task with four conflicts ends with at most one conflict turn.

## Part 3. A chat you can follow

Points 1, 2, 3 and 8.

- [x] **3.1 The adapters pass on what they hear:** thinking, writing a file, trying again and why, summing up, and for each step its target, time and result. The last part of a command's output can be opened. It is redacted, limited and never sent to agents. Claude reports no output while a command runs, so that is live for Codex only.
- [x] **3.2 Messages arrive during the turn.** "Send" means now: the agent reads it after its current step. "After this turn" and "Interrupt" stay. Each message says "Waiting", "Read" or "Not confirmed", and why it waits. It is stored first and never delivered twice. The owner's messages don't count towards the hourly limit. Changes "Writing to a worker" in `docs/PLAN.md`.
- [x] **3.3 The Manager can speak to a working agent** with one new tool, for corrections and facts only. Workers still talk through the Manager: fewer tokens, and everything in one place.
- [x] **3.4 The chat in turns.** The current step stands at the end of the running turn, with its target and time. A finished turn folds to "Worked for 3 min, 12 steps". Failures and questions are never folded away.
- [x] **3.5 The team's conversation.** A question and its answer are one row with both names in the Manager's chat, and open to the full text. Created tasks stand below the message they came from.
- [x] **3.6 A short text about authority** for the Manager: move the goal on without being asked, take steps that are easily undone, ask the owner only what is the owner's. It replaces lines of today's text, so the limit stays.
- [x] **3.7 Movement.** Folds open smoothly, text flows, the current step changes in place, ticks draw themselves. CSS only. A setting of MINION's own can differ from Windows. The short guard against wrong presses on approval cards stays.

**Done when** the owner can tell at any moment, from the Manager's chat alone, who works on what, and a message to a busy agent is read in the same turn.

## Part 4. Board and workspace

Points 4 and 6. Needs 2.2.

- [x] **4.1 Lanes that hold still.** "Needs you" is always there. Work that was sent back stands under "Working" with "Fixing a merge conflict" or "Fixing failed checks". The same words everywhere in the app.
- [x] **4.2 Cards to scan:** title, role, branch with lines and files, checks, one coloured phrase, time.
- [x] **4.3 One side panel with tabs** beside every chat and beside the board: Task, Changes, Files, and later Browser and Terminal. It replaces the task window that covers the page today.
- [x] **4.4 A line for the workspace** on top of it: branch and base, size, commits behind, conflicts, folder, with buttons to copy and to open.
- [x] **4.5 Changes while the work goes on**, marked as not handed in yet. They can't be approved.
- [x] **4.6 A calmer board:** a backlog for what nobody wants done now, one column for checks and review, cards with a foot that says how the task stands, and finished tasks that can be taken off the board.
- [x] **4.7 One bundle of answers:** several open questions are answered one after the other and sent together.

## Part 5. Browser, terminal, video

Point 5. Needs 4.3.

- [x] **5.1 Browser tab** in the desktop app, in every chat, with today's isolation and "Mark a spot".
- [x] **5.2 Terminal tab**, on the PC only and never from a paired device. It needs a native package (`node-pty`), which also has to be signed for the Mac, so a short trial comes first.
- [x] **5.3 Video.** Neither Claude nor Codex takes video. So the file stays on this computer, the agent gets an overview that grows with the length, and a tool to look closely at any stretch. This replaced the first idea of 8 pictures, which is far too little for 5 minutes.
- [x] **5.4 Pictures travel:** the Manager can pass one on to a worker, and an agent can show one in the chat.
- [x] **5.5 Agents look at the browser tab**, local addresses only. Needs decision 5.

## Part 6. Brain and tokens

Point 10. Needs the numbers of 0.4, and can run beside parts 4 and 5.

- [x] **6.1 Say when to use it.** One short rule for the Manager and for agents that change code.
- [x] **6.2 A deeper index:** functions inside functions, signatures, and who uses what.
- [x] **6.3 One question, one answer with code:** source with line numbers, callers and tests, from the agent's own folder, in at most 3,000 tokens.
- [x] **6.4 A lean Manager.** Every review runs in the fresh session of 1.5, and only the verdict goes into the main chat. After an hour without open work, a new chat starts with a summary (`docs/proposals.md`, section 3).
- [x] **6.5 About 15 fixed questions** on this repository score Brain in a test without a model. CodeGraph is the yardstick, not the engine: its data for this repository takes 1.3 GB, and it runs a program of its own.

**Done when** Brain finds the needed files at least as often as CodeGraph on those questions, and the Manager's tokens per turn stay about level during a goal.

## Decisions for the owner

| # | Question | Recommended |
| --- | --- | --- |
| 1 | May sensitive files land without you, after a fresh review? Reverses point 6 of section 3 in `docs/PLAN.md` | Yes. Never for critical ones |
| 2 | Does "Send" go into the running turn? | Yes |
| 3 | Does the 5-minute limit count in "Ask" too? | Yes, in tasks. In a chat with you, it waits |
| 4 | Does the side panel take the place of the workstation column, which becomes one of its tabs? | Yes |
| 5 | May agents look at the browser tab, and later click in it? | Look yes, click later |
| 6 | Is a native package for the terminal fine? | Yes, if the trial works on both systems |

## How to build it

- **Order:** 0, 1, 2, 3, then 4 and 5, with 6 beside them. Each part can be used without the next ones.
- **Each part begins with one change** of `packages/contracts` and the migrations, alone. Then at most two tasks at once, in different packages. Otherwise this work causes the conflicts it is meant to end.
- **Parts 1 and 2 change protected files**, so the owner approves those merges.
- **Real accounts** only for 0.5 and one goal after each part, each with a yes.

## Not proven

- Which request held the work up that morning, and which version, mode and merge policy were on.
- How Claude Code takes a second message during a turn.
- Whether "Animation effects" is off on the owner's PC.
- What each conflict, wake-up and review costs in tokens. 0.4 will show it.
