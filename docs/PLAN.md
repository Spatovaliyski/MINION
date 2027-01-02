# MINION: build plan

**Status:** approved 29 December 2026; all six stages, without stopping at a checkpoint
**Based on:** the first spec (draft v2), two UI images, the `code-style` skill, and probes run against the real packages. The spec, the images, the probes and the build notes are not part of this repository

## 1. What we're building

A web app that runs on your PC and controls a team of Claude Code and Codex agents. You open it in a browser at your desk, or on your phone from anywhere.

### Decided

| Topic | Decision |
| --- | --- |
| Form | Web app served by a local daemon. The UI stays independent of the browser shell, so a desktop app can wrap it later (spec M7) |
| Reach | Works from anywhere, including mobile data, but only on devices you have paired |
| Layout | On the desktop one title row across the window, below it a side bar, the page and one side panel with tabs; a single-column layout with a bottom bar on phones |
| Our own app | We build our own local app instead of using or forking `OrchestratorInc/agent-orchestrator`, so features can be tailored. We borrow ideas from it where they fit |
| Local first | Everything works on the PC first. Phone pairing comes after the team works and holds nothing up |
| Name | MINION since 29 December 2026; "Orchestrator" in older notes is the same app. It has its own mark, not the name or logo in the images |
| Repository | `github.com/Spatovaliyski/MINION`, public, begun anew without the earlier history. Keep local folder names, account names and other personal details out of it |
| Claude Code | Use the copy already on this PC (2.1.358, managed by the Claude app). Look it up at every start, because its folder contains the version. You can choose another copy in settings |

## 2. Access from your phone

The daemon keeps listening on `127.0.0.1` only, as the spec requires. A private network carries the connection to your phone.

**Since 30 December 2026** there is one exception, off by default: the home network address for other PCs (Settings, Home network). It has a port of its own (main port + 20), speaks HTTPS only, with a certificate that each PC trusts once and that is no authority, takes connections from the same network only, and gives paired PCs the rights of a phone. Not tried with a real second PC yet.

- **Default: Tailscale.** Installed on the PC and the phone, it gives the app a private HTTPS address that works on any network. Strangers can't reach that address. It isn't installed on this PC yet. You would install it and sign in yourself.
- **Alternative: a tunnel with a login page**, such as Cloudflare Tunnel with Access. Nothing to install on the phone, but the login page is on the public internet. The daemon only needs a different allowed address, so we can switch later.

Either way, these rules apply:

1. Each device is paired once with a QR code shown on the PC. Its token is stored only as a hash, and you can revoke any device in settings.
2. The daemon accepts only the addresses you allow, checked on every request and socket.
3. A phone can chat, answer questions, approve, stop agents and merge. **Adding accounts, changing the approval mode, allowing a command for good and pairing devices work only on the PC.**
4. The device token lives in an `HttpOnly` cookie that page scripts can't read, which also follows the skill's "no tokens in storage" rule. On the PC the app gets its own local name (such as `orchestrator.localhost`), so test servers started by agents on `localhost` don't receive that cookie. To be tested in stage 2.
5. The PC has to be on and awake. The app shows clearly when it can't be reached.

## 3. Changes to the spec

The probes suggested about 50 corrections. These change the design:

| # | Change | Why |
| --- | --- | --- |
| 1 | New `packages/contracts` with all types and schemas, fixed before parallel work starts | Lets agents build packages at the same time without guessing |
| 2 | `submit_result` only records the submission. The daemon commits and starts gates after the turn ends | Otherwise an agent can edit files while its tests run |
| 3 | The daemon makes the commits | Git data for a worktree lies outside the agent's sandbox, and no work is lost on a limit or crash |
| 4 | Stop creates an `owner_paused` hold | Otherwise the scheduler restarts the task at once |
| 5 | Merging never overwrites uncommitted work in your own checkout. If files overlap, the merge waits and names them | The base branch is usually open in your editor |
| 6 | Changes to what the checks start need your approval. Lockfiles, packages and test settings may land after a separate review where the project allows it (since January 2027, see "Two classes of protected files"). Every merge in a project without gates needs your approval as well | An agent could make `pnpm test` always pass |
| 7 | New lead tools: `get_diff`, `answer_worker` | The lead had no way to answer workers, or to review diffs on Claude |
| 8 | One slot is always kept for the lead; one to three for workers | The spec's formula shrinks as agents use memory |
| 9 | Claude runs with `settingSources: []`, an explicit tool list and a minimal environment | A repository's own hooks and settings would otherwise load without a trust prompt |
| 10 | Codex write tasks start only when the sandbox reports `workspaceWrite` | On Windows, a new account folder silently becomes read-only |
| 11 | Codex's own subagents are turned off | They would bypass the board, scheduler and quota rules |
| 12 | Basic crash recovery moves from M5 to M1 | Every later stage depends on it |
| 13 | `text_delta` event for live text, plus paged session history | Without them, text doesn't stream and old chat never loads |
| 14 | When a worker asks to run a command, you can always allow exactly that command, in the same shell and folder, for all tasks of the project. Commands that name `.git` ask every time, and the project settings list the allowed ones, where you can delete them. An allowed command can still run a script that the agent has changed | The only other way to fewer questions was full access |
| 15 | A task that rightly changed nothing ends as `closed`, without gates and without a merge. New lead tool: `close_task` | It has no commit, so "gates passed" and "merged" would both be untrue |
| 16 | A task can be a report: it only reads the project, hands in a text and ends as `accepted`. New lead tool: `accept_report` | Finding something out is work too. It counts as done and is passed on, so `closed` would be untrue as well |
| 17 | An "Open" menu for a project: its folder in the file manager, a terminal or an editor that is found on the PC, its page at the remote, and the app preview. The same for a task's own folder, without the page and the preview. Only on the PC itself. The page names an entry, and the daemon looks up the folder or address. These programs belong to you: they get your environment and go on when MINION ends | Everything else about a project happens outside MINION, and the way there was long |

Minimum Codex version: 0.162.1, which is what you have. Types come from 0.180.0.

## 4. UI

From the images: the sidebar, lead chat, workstation rail and brain graph. The same visual language is extended to the screens they don't show: Board, Team map, Settings > Accounts, first start, "Needs you", approvals and the phone layout.

Where the images and spec disagree, the spec wins:

- **Counted progress.** "3 of 7 tasks merged" instead of "15%".
- **Say why something waits**, for example "Codex Work at 97%, resets 1:22AM".
- **One title row**, from 960px, in the browser and the desktop app alike: the MINION name, the side bar button, the project, its tabs, progress and the workstation button. In the desktop app it is the title bar too, with the window buttons on the same middle line and nothing of the page under them.
- **The side bar has two sizes** and is never hidden: in full, or a strip of icons that still shows which project needs you. Its button stays in the same place, and the choice is remembered.
- **"Needs you"** gets its own strip at the top of the page, only when something is waiting.
- **Keys.** Ctrl+K (Cmd+K on a Mac) searches pages, projects, roles, open tasks and common actions; it only opens places. Ctrl+P goes to a file of the project and Ctrl+Shift+F searches in its files, see Files in section 5. N goes to the next entry of the "Needs you" list, in its order, and round again. ? lists the keys, as does the button beside Settings. N and ? do nothing while you type or a window is open, no key works with a modifier of the browser or the system, and no key approves, deletes or sends anything.
- **Where merged work is.** A merge happens on this computer. Each merged task says whether it is only here or on the remote, and the board counts the commits that wait, with a "Push" button. Before a push you see the commits, also those that MINION didn't make.
- **What waits for you** stands above the message box, one card at a time, wherever the chat is scrolled to: commands, file changes and tools that need your approval, questions, merges with a way to their changes, pushes, and tasks that stopped or have a result for you to read. The Manager chat has all of the project, any other chat only what its own agent waits for. A new one never replaces the card you are reading, and a card can be put away. For a moment after a card has changed it takes no press, so that nothing is approved by mistake.
- **"Lead" instead of "Project CEO"**, and the computer name instead of an app login, because there are no app accounts.
- **Usage bars** turn amber at 80% and red at 97%, always with text that says what it means.
- **Pictures and videos are the only attachments.** The image has a paperclip and the spec has nothing behind it. See "Pictures" and "Videos" in section 5.

Since 30 December 2026 the look follows the design handoff: colour says whose move it is, and pages share one title and one left edge. The values are in `apps/web/src/styles/variables.scss`.

The brain graph comes earlier than in the spec (M9), because you included it as expected UI. It draws real data: indexed files, features and skills.

### Style profile for the `code-style` skill

This becomes `.ai/style-profile.md`. Source root is `apps/web/src`.

| Slot | Value |
| --- | --- |
| appId | `minion` |
| servicesDir, configModule | `services`, `config` |
| router | `react-router` 8 |
| designSystem | local `components/ui`, with icons from `lucide-react` |
| styleTokens | `styles/variables.scss`. Plain `.scss` class maps work through a small Vite plugin |
| toast, i18n | `hooks/useToast`, `react-i18next` |
| apiBase | `utils/http`, `HttpClient` |
| tests | Vitest and Testing Library (`vi` instead of `jest`) |

**One exception to the skill's "no global state library" rule:** the spec calls for Zustand and TanStack Query. I'd leave both out and follow the skill: one event-stream provider with reader hooks. Fewer dependencies, and it matches how you write code.

## 5. The team (what the owner described)

You add a project and talk to its Manager instead of opening Claude Code or Codex. The rest follows from what you assigned.

| Part | How it works |
| --- | --- |
| **First start** | One page that changes, without steps to go through. You pick agents from a list, or none: the only thing MINION itself needs is Git. One button then installs Git where it is missing and the agents you picked, one after another. At last you sign in to them, and can leave that for later too. An agent that MINION can't work with yet isn't in the list. A chat without an agent leads to the same page and back. Only the PC can install and sign in |
| **Adding a project** | On one page, from a folder that is a Git repository, on the PC only. You choose it in the system's own window (desktop app only: a page in a browser never learns a path) or type its path, and MINION says at once whether it can be opened. Or MINION clones one first: from an https or SSH address (http and git:// work too) into a new folder at the place you choose, one clone at a time, with a button to stop it, and opens it when it is there. It begins with the team of your latest project, or the ready-made one, and its roles get your accounts. Other kinds of address are refused, so that none can run a program, and so is one with a password or token in it. Git asks no questions: your own Git setup signs you in, or the page says why it could not. A clone that fails or is stopped leaves nothing behind. Or MINION makes a folder a repository with a first commit (or gives one that has no commit its first), after you have seen the list: files that look like keys or passwords (by name), files over 10 MB unless you want them, folders that tools fill again such as `node_modules`, repositories inside it and links that lead out stay out and go into `.gitignore`. A `.gitignore` of yours counts. When the files have changed since you looked, you are shown the new list. Neither way works inside a hidden folder of your home folder or inside the data of MINION, and your home folder itself is never made a repository |
| **Ready-made team** | A new project starts with a Manager, Designer, Developer and Tester. You can rename, add or remove roles, or let MINION and one agent suggest a team that fits the project. That is offered in the project's chat until something was asked for there |
| **Assignment** | Each role has accounts in a fallback order, and each account in it a model from the list its provider gives. The latest models come first, and those that a newer one replaced are in a second list, "Older models". Codex says itself what was replaced; Claude Code lists only its latest, so MINION knows the older names (`packages/provider-claude/src/models.ts`). The Manager is told only of the latest. "Auto" lets the Manager pick one of these for each task, which then goes to an account that has it if one is free, and "usual model" leaves it to the provider. Next to the model is its effort, as far as the model offers levels. The page shows the levels its provider lists, with the names, order and notes of that provider, also one that is new. Claude Code reports only ids, so MINION adds the names and what Anthropic recommends from its documentation (`packages/provider-claude/src/models.ts`). "Auto" lets the Manager pick a level for each task, or you where a role reports to you; without a pick, or when the model of a turn lacks the level, the turn gets the usual effort. The scheduler uses exactly that and never picks an account you did not assign to the role |
| **Rules** | Each role has its own rules, and each project has rules for everyone. The app adds them to every session. The repository's own `AGENTS.md` goes along too, and a file in `.ai/rules` is offered to the work it fits. A task that changes any of these always needs your approval. A review names the rules in `.ai/rules` whose files were changed, because they may be out of date. An agent can write these files from the code, or from notes you choose on the Memory page: both open a task that you send yourself |
| **Manager** | The spec calls this role the lead. The UI says "Manager". It plans and delegates and has no tools to edit files. It splits a goal only where parts can run at the same time or need another role, because every task costs a session, a run of all checks and an approval |
| **What wakes the Manager** | A message from you, a question of a worker, a command it has to decide about, the answer of a role it asked, a report to read, a change its reviewer was not sure about, a task that got stuck, the end of a task it marked because the rest of the plan depends on it, your cancelling of a task that others depend on, and the end of the last task of a goal with several, however it ended. A message from you while its tasks go on belongs to the same goal. All other news waits for its next turn, also what the reviewer found good or sent back. Tasks that depend on a merged one start by themselves |
| **What is going on** | The Manager's chat has one line about the current goal above its message box: how many agents work, how many tasks are checked or merged, for how long, and how many are done. The Agents tab of the side panel has a card for each task, with its agent, what happens or what it waits for, and the agent's own steps. A chat shows what its agent does at the end of the running turn: thinking, reading, writing a file, running a command, trying again and why, each with its target and time. The output of a command can be opened. A finished turn folds to its time and number of steps. Failures and questions are never folded away. A mark turns only while something is really being done: a check that waits for a free place stands still. The side bar, the Team map and the bar at the top take all of it from the same place, `apps/web/src/utils/going.ts`. Away from the PC nothing turns and no time runs. No agent is asked for it |
| **Questions for you** | The Manager can suggest up to six answers, explain each, recommend one, and let you choose several together. Several open questions are answered one after the other and sent together, so that the agent reads all answers in one turn; you can also send those you have. The question stays in view above the message box until you answer it or put it away; put away, it is still open and counted under "Needs you". You can always write an answer of your own. Ctrl+Enter (Cmd+Enter on a Mac) sends what you chose, or else what is recommended, but only from the card or an empty message box. A message is never an answer. The first answer counts, and a second device is told |
| **Pictures** | You can paste, drop or pick pictures into a message to the Manager or a role, or into a task you add, on the PC and on a paired device. PNG, JPEG, WebP and GIF, checked by their content; five at most, 5 MB each and 10 MB together. The page makes a larger one, such as a phone's photo, smaller first. The agent gets them inside its prompt (an image block for Claude, an image item for Codex), never as a file to read, and once per conversation. A new conversation of a task gets the task's pictures again; a new chat is only told that there were some. When the provider refuses them twice, they are left out and you are told. The Manager can pass a picture on to a task it creates, and an agent can show one in its chat. The files are in the app's data folder, served only to paired devices, and go when their message or task goes |
| **Videos** | One for each message or task, up to 30 minutes and 500 MB: MP4, MOV, WebM and MKV, checked by their content. The file goes to this computer and nowhere else. Neither Claude nor Codex takes video, so the agent gets pictures of it. Before you send, the page looks through the whole video and makes an overview: sheets with the moments at which the picture changes most, each with its time, more of them the longer the video is and five at most. That is about 3,000 tokens a sheet, estimated. With the tool `see_video` the agent looks closely at any stretch, or at one moment in full size, as often as it needs, up to 24 sheets in a turn. At full detail it goes through about 7 minutes at once, and is told how far it got. There is no sound. The Manager can pass a video on to a task. Reading it needs the desktop app, or ffmpeg where MINION runs without it; without both there is only the overview, and so it is on a helper and after a project has moved. The desktop app reads the file in a window out of sight that reaches nothing but this file. It goes with its message or task, and after a day when it was never sent |
| **What an agent has seen** | A step that read a PNG, JPEG, WebP or GIF shows it in the transcript, and a press shows it large. It is a copy from when it was read: Claude passes on what the model got, Codex only says where the file lies, and then the daemon reads it, but not from its own folder, over the network or through a link that leads out of the working folder. The page asks for the copy by an id and can't name a file. Copies go after 30 days, or earlier when all together have more than 500 MB; the step stays as plain text |
| **Facts about a chat** | In the Agents tab of the side panel: the model and effort, the skills the agent has used in this chat, its branch and the folder it works in, as far as they are known. Model and effort are those the running turn was started with, or else the last one, so a change of the team shows from the next turn on. When the provider reports another model than was asked for, that one is shown. Before the first turn it is what that would start with, unless several accounts could take it. The agent without a team has both above the message box already, so they are here only when they differ. A skill counts as used when the provider reports that its `SKILL.md` was read: with the Read tool of Claude, or by a command that Codex says reads it. An agent of Claude that prints the file with a shell command is not counted |
| **Marking a spot** | In the desktop app, the Browser tab shows your app at an address you type, such as a dev server; it can also stand in a window of its own. You press "Mark a spot", click in a screenshot of it and write a note. The screenshot with the spot ringed, the note, and one line saying where the spot is go into that message box. Nothing is sent until you press Send there, and you can take it off or choose another recipient first. A browser and a phone have no such button, since a web page can't read another one. The previewed page is treated as untrusted: it has its own storage in memory, without MINION's cookies, and no preload; permissions, downloads, new windows, anything but web pages and every request to MINION are refused. The mark is drawn in a window of MINION, so the page can neither place one nor read the note. The address is remembered for each project, on this computer. When the window shows another computer's MINION, the preview still opens from this computer, so `localhost` means this one, and it says so |
| **The board** | Columns for what needs you, waits, is worked on, is checked and is done. Work under review stands with the work being checked, and its card says so. The **backlog** is for tasks that nobody wants done now: no agent starts one, whatever it waits for, and no goal waits for it. You move a task in or out with its menu, by dragging it, or in its panel, and the Manager does so when you ask for it; only one that nobody works on at the moment can go in. The column shows only while something is in it. Finished tasks can be taken off the board, one or all. That deletes nothing, and a button below the column shows them again |
| **Small changes** | You can give one clear change straight to a role, from the board or the search. Only what to do is needed. The Manager doesn't plan it. Checks, review and merge are the same as for any other task |
| **How much goes on without you** | One choice in the message box sets approvals, merging and review together. **Ask me:** you decide about commands that need permission and about every merge. **Manager decides:** the Manager answers workers about commands, and what the reviewer finds good is merged. **On its own:** agents run commands without asking, and work is merged when its checks pass. Whoever chose approvals and merging one by one has "Your own mix", and projects from before keep what they had. Only the PC can give more freedom; a phone can go back to "Ask me". Always yours, whatever is chosen: critical files, what the checks start, force pushes, releases, and commands that could destroy something outside the project |
| **Approvals** | Who decides when an agent that writes wants more than its normal tools and folder. **Ask for approval:** you. **Approve for me:** the safety check built into Claude Code (`auto` mode) or Codex (`auto_review`). What that leaves open in a task goes to the Manager. Claude's check uses extra tokens, and with Codex, MINION sees only what Codex passes on. **Full access:** nobody, without a sandbox, except for commands that MINION stops (below); it asks once before it turns this on. Commands that only read never ask. The Manager gets the command, its folder, what is unclear, the task as it was given and the files it changed. What the agent says about it is quoted and marked as unchecked. The Manager allows it once, declines it with a reason that the agent reads, or passes it on to you. You see it in the task and can answer it too; the first answer counts. It goes to you when the Manager doesn't answer within 5 minutes, is paused or has no quota left, and from the start when the role reports to you and when the command is longer than 4,000 characters. **In a task, a request never waits for you longer than 5 minutes, in all three modes.** Then it is declined, and the agent goes on in the same turn: it reads that nobody answered, that it must not try the same in another way, and that it can ask the Manager if the task can't be done without it. Nothing is ever allowed by waiting. A chat with you, and the agent without a team, wait for you. The task's history says who decided and why, or that nobody answered. It counts for the whole project from each agent's next turn |
| **No wait without an end** | A question of a worker goes to you too when the Manager doesn't answer within 5 minutes, and at once when it can't. A question to another role ends after 5 minutes. A command of an agent in a team that runs for more than 60 minutes is ended, with its turn; the limit is in the settings. When a task stops after failed checks or conflicts, the Manager may send it back with new instructions or cancel it, twice in the life of a task; after that it is yours, and so is one that you paused. When nothing moved for 15 minutes although work is open, you get one notice that names the cause |
| **While you were away** | Lists what was allowed, declined and merged without you, by whom and why, with what still waits. "Take back" undoes one merge with a new commit that the app makes itself, as a task of its own. Your press counts for exactly that commit, and it has to pass the checks like any other. Where later work changed the same lines, a worker sorts it out. Nothing in the history is rewritten |
| **Destructive commands** | In every mode MINION reads the text of a command before it runs, without a model, and sorts it into four kinds. **Harmless:** inside the task's folder or the temporary folders, or only reading. It runs. **Never needed:** a push by a worker, or a program straight from the internet. In a task it is declined at once, with the right way, and no card. **Unclear:** nobody can tell from its text what it would hit or which program it would end, or it names `.git`. It is a usual approval (above). **Never without you:** it would delete, move or overwrite something outside the agent's folder and the temporary folders, change a place of the system, your own files or MINION, read sign-ins, remove branches or history of the project, push with force, change disks, settings or rights, or end every program of a name, also those it did not start. What the check doesn't know belongs to the last kind. You see that kind at once as a red card and as a notification: which agent and task, the command, what it would have hit and why. You can allow exactly this command once, or stop the agent; there is no "always allow", and an earlier one doesn't count. The Manager is told of it, but can't allow it. In a task it is declined after 5 minutes. For the agent without a team, plain pushes and deleted branches are a usual question, because you ask it for them. An agent that tries three dangerous commands in one turn is stopped. If the check itself fails, the command doesn't run. What it can't see is under known limits |
| **An agent without a team** | A switch above the message box chooses who answers in the project's chat: the team, or one agent alone. It is saved for the project, so the phone and the PC show the same. The agent is meant to be like a session in Claude Code or Codex: it works in the project's own folder, makes no tasks, and runs through no checks, review or merge. It leaves its changes uncommitted until you ask for a commit. It gets your messages as you wrote them, few instructions, the repository's own rules, the notes, and tools to search the project and the notes. It asks as the approval mode says, like a worker. A new chat starts blank, without a summary. It has its own accounts, model and effort, which begin as the Manager's. It takes a slot of the Managers and doesn't count towards the turns of the hour. What the other side has begun goes on when you switch, so both can work at once. Only the PC can choose it for the first time in a project. Not there: subagents, skills, slash commands and hooks of your own setup |
| **Switching members off** | Beside that switch you see who works, and change for each member whether it is on, its account, model and effort, without leaving the chat. All of it counts from the next turn. A member that is off finishes the turn it is in, then its tasks wait and nobody can ask it or give it a task. A Manager in the middle of a chat is told with its next turn, which this alone does not cause. The Manager can't be switched off |
| **Who reviews** | A reviewer reads each result before you do, unless you switch that off. It is a short session of its own with the account of the Manager. It sees the task as it was given, the change and the results of the checks, and nothing of what the worker says about it. It finds the change good, sends it back with reasons, or is not sure, and then the Manager decides. So the Manager's own chat holds only the verdict and never the change. The review may take 30 minutes, then you are asked. The reviewer can't change or run anything, and its verdict counts for exactly the commit it read. The switch in the project's settings counts at once, for all open tasks of the project and for new ones. A single task can differ: in its form or its panel. Off means that the result comes straight to you, whatever the merge policy says. Where work merges by itself, "on" means that nobody reviews it, except for the sensitive files below. There, and where a good review is enough, only the PC can switch it on again. Reports are read by the Manager itself |
| **Two classes of protected files** | **Critical** files always need you, and no setting changes that: `minion.json`, the rules for agents (`AGENTS.md`, `CLAUDE.md`, `.ai`, `.claude`, `.agents`, `.codex`, `.mcp.json`, skills), files that such a manual takes in with `@`, files of CI services and Git hooks, `.env` and key files, everything else the project's `minion.json` names, and the scripts that the checks start. **Sensitive** ones are lockfiles, `package.json` and test settings. They may land without you when a reviewer found them good and all checks passed on that commit, if the project allows it; otherwise they need you too |
| **Past sessions** | An unfolded project lists them below its active work, newest first, five at first. "Clear" archives all of them at once. Archived ones are found with the search of the side bar and can be restored there. A chat with the Manager, a role or the agent alone can go on as itself: the next message opens it again, in the same step in which the present chat of that role moves to the past sessions. So there is one open chat per role, and no message is lost in a crash. The agent hears how long ago that was, what the chats since then left, and the Manager also gets the board. Refused while the present chat works. Where only one account had the conversation and it can't be used, or the provider has lost it, the page says why and offers a new chat with the summary. If that only turns out in the first turn, the chat pauses and waits for you instead of starting a new one by itself. The session of a finished task offers a follow-up task |
| **How full a chat is** | Every chat, also that of a worker, shows how much of the model's context window it takes. A press on it opens what fills it: messages, tools, prompt and so on, with what is left until the provider sums the chat up. The parts are what Claude Code reports at the end of a turn, asked for in a way that costs no tokens. Codex names only the total, and the panel says so. A new chat is started from the "..." menu of the top bar, or with the + beside the Manager in the side bar. It is the size as it stands, never a total of the session, and changes when a turn ends. Where the provider does not say, the chat says that instead of a number. Agents get no extra text for it |
| **An agent's own steps** | An agent with several steps of work keeps a to-do list with the tool of its provider, which can do nothing else. Its chat shows the latest list above the message box: done, going on and to come, with the time and tokens of the turn. What waits for you comes first, and the list then takes one line, or none on a phone or a low window. Nothing looks busy once the turn is over, and the list goes when the work is handed in. The Manager isn't asked for one, because its plan is the board. An estimated 2 % more tokens, so the project's settings can switch it off |
| **Pushing** | The project's settings choose between two ways. **I approve and push** (the start value): nothing goes online without a press of yours or a permission for a single task. You press "Push" on the board, choose "Approve and push" with a merge, answer the Manager's request, or switch on "The Manager may push this without asking" for a task. That permission covers one push after the merge, and only when every waiting commit belongs to tasks that have it. **Push by itself**, which only the PC can switch on: after each merge all merged work goes online. When commits that MINION didn't make wait too, it asks you first. Every permission is for the exact commits and the place that were shown, so what comes later never goes along. Only the daemon pushes, with your own Git sign-in: the base branch to the branch it follows, never with force, tags, hooks or other branches. When the remote has commits that aren't here, it says so and leaves them to you. Agents can't push. The Manager can only ask, with `request_push` |
| **Writing during a turn** | "Send" means now: the agent reads your message after its current step, in the same turn. "After this turn" keeps it for the next one, and "Interrupt" ends the turn first. This is so in every chat. Each message says whether it waits and for what, was read, or could not be confirmed. It is stored before it is sent and never given twice, so one whose arrival is unknown is shown to you and not repeated. A turn with an open request isn't ended by it. Nothing of a task is merged before its worker has read your message, and one to a task in review sends it back. While a task is being merged, messages are refused. Your messages don't count towards the turns of the hour |
| **The Manager and its workers** | The Manager can speak to an agent at work, for corrections and facts. Workers talk to the Manager, and not to each other. In the Manager's chat, a question and its answer are one row with both names, and the tasks it made stand below the message they came from |
| **What others changed** | When a task is handed in, and before a turn that continues one, the newest base branch comes in first. Without a conflict the daemon does it, and no agent is woken. With one, the worker resolves it in a short turn and learns whose change it was. It keeps its place for 30 minutes, the corrections it has left stay, and after five conflicts the task stops. The review after it shows what was resolved. A worker whose files were changed by a merge hears it once, in a few lines: which task, which files, one sentence. When the Manager plans a task for files that another one is changing, it is told so. That is advice and never a lock. For each branch MINION keeps its lines, files, commits ahead and behind, and conflicts, counted again only when a commit moved. The board, the Manager and the workers read the same numbers |
| **The side panel** | One panel with tabs stands beside every chat and the board: Task, Agents, Browser, Files, Terminal and Workstation. Its left edge can be dragged, also with the arrow keys, and a double click gives it its usual width back. When the workstation isn't open, the side bar shows its numbers in short. The Task tab begins with the branch, its size, what it lacks of the base branch, conflicts and the folder, and shows changes while the work goes on, marked as not handed in; those can't be approved |
| **Files** | The files of the project, or of a task, as a tree, with an editor beside it: tabs, colours of the language, search and replace, folding, and the way to where a name is defined. Only the PC itself can save. Saving is refused when the file has changed since it was opened, and you then choose. It is refused for links, for what lies in `.git` or outside the folder, while a task is being checked or merged, and for work on another computer. Files that often hold passwords aren't shown. The app asks before it closes on something unsaved. Ctrl+P (Cmd+P on a Mac) goes to a file by some letters of its name or path from everywhere in a project, except in a terminal, where the key belongs to the shell; `name:42` opens it at that line. Ctrl+Shift+F finds a text in all files, 500 lines at most and for ten seconds at most, and says when there is more. It leaves out what Git ignores, files that are no text or larger than 200 KB, and those that often hold passwords. Where files can be saved, a right click or F2 in the tree makes a new file or renames a file or folder, with the same limits as saving, never over something that is there, and not with a name that Git leaves out. A file that is open stays open under its new name with what isn't saved. A file that was open before, or that the pointer has rested on, appears at once. Until another one has arrived the one before stays, and only after half a second its tab shows that it loads. Deleting files and moving them to another folder isn't part of it |
| **Terminal** | Your own terminals, in the folder of the project or of a task. They run as your user and have nothing to do with agents, who can neither see nor use them. Only on the PC itself, eight at most. They go on while you look at something else, and end, with what was started in them, when you close them or MINION |
| **Browser** | In the desktop app, a tab with a page at an address you type, such as a dev server. It has the walls described under "Marking a spot", which works there too. An agent may look at a page of this computer, with a picture of what it shows; that happens in a page of its own, which nobody is signed in to. It can't click or type |
| **Designer** | Writes design notes and mock-ups into the project as normal tasks, when the look or the flow is still undecided and more than one screen depends on it. Developer tasks can depend on them |
| **Parallel projects** | Every project has its own Manager and team. Managers of different projects can work at the same time, and worker slots are shared fairly. A project can be renamed in the side bar |
| **Where agents work** | Only for a project that uses linked computers, in its settings. **Automatic**, the default: a task goes to the computer with the most free worker slots that may take it, and to this one when several have the same number. **Only this computer**. **Only linked computers**: no worker of the project starts here. "Runs on" chooses for one task and counts before the project's choice, until a computer has something of the task; after that it stays where it is. A choice gives no right that the helper's owner didn't lend, and work of a helper still runs here only after approval. When the chosen computer is full, not connected, has another version or doesn't take such work, the task waits, says so with its name, and never goes elsewhere by itself; another choice lets it go on at once. Unlinking a computer puts the tasks chosen for it back to the project's choice. A project on "Only linked computers" without any left starts nothing, and its tasks and its settings say why. The Manager, chats and the checks before a merge stay here |
| **Work for other computers** | On a helper, a page with the tasks and checks that run there now: who gave each, its project, title, role and account, since when, and how far it is. Below is what ended in the last hour, 20 at most. Opening one shows live what its agent writes and uses and its to-do list, or how each check goes. It is only to look at. Everything is decided, answered and stopped on the computer that gave the work, and the helper has no way to do it. The side bar leads there while this computer lends something or does something for another one, and the page opens first where there is no project of its own. The main sends only the title of a task for it, 200 characters at most. The steps are kept in memory alone, the latest 2,000 and 500,000 characters of each task, and the page says when the beginning is missing. They are gone after a restart, when the main has no more use for the task or stops sharing the project, when the link ends, and an hour after the end. What commands print and pictures are not shown |
| **Memory** | The team keeps notes that survive sessions and account changes |
| **Token use** | Stored for every turn whose provider reports it. A task shows what its workers have used. A goal shows its totals below its message in the Manager chat, and a project on its Project page, where the latest goals are listed too, as new input, input reused from the provider's cache and output, never as one number or as money. Both split them into Manager, the Manager's reviews (turns it was woken for only to review), workers, reviewers and chats with other roles. A goal begins with your first message to the Manager after the tasks of the one before are done, so a question it asks back before planning is part of it, as is one you asked in between. Its line stands below the last message you wrote to the Manager before it planned the first task. It has the tasks the Manager creates for it, its turns on them, and the turns that answer a question of it or of its workers. Your own tasks, your own chats with other roles and turns from before goals were counted are part of no goal, and are in the project's total only. A total with a turn whose provider said nothing is marked incomplete. A turn that was stopped or broke off may be counted only in part. Not counted: a turn until it ends, Claude's calls on the side such as summing up a long chat, and the question for a team suggestion, which belongs to no project yet. Agents get no extra text for it |
| **Notifications** | The system tells you when something newly needs you and when a goal is done: from the desktop app, also while its window is closed to the tray or shows another computer's MINION, and from an open browser tab. The app does so until you switch it off in Settings, a browser only after you switched it on there. Phones get none yet. Needs you: what the "Needs you" panel lists, apart from a merge you declined and a pause you made, and also a signed-out account, an account that needs a check, and work that waits for a usage limit or for disk space or memory. A goal is done when at least one of its tasks was finished and not cancelled, none is open, the Manager is idle with nothing waiting for it, and no question of the goal is open; the database notes it once. Each thing is told once, and the app or browser remembers it, so a reload, restart or reconnect says nothing again. A task or account that gets into that state a second time is told again. A wait for a usage limit or a budget is told once for each end that is named, and once a day where the provider names none. A new browser is not told of what is already there. Nothing is told of what you look at: with the window in front and used in the last three minutes, that is what the bar lists, the end of a goal in its project, and what concerns an account on the accounts page. What arrives together makes one notification, and there is at most one in ten seconds. A press brings up the window at the place. A notification can show on a lock screen, so it says only what kind of thing happened and the project's name. Agents get no extra text for it |

**Memory rules**

- Two levels: notes for one project, on its Memory page, and notes for all projects (how you like things done), in Settings. A project's page shows only its own; its agents get both.
- Agents save project notes with a team tool. Only you can add or approve a note for all projects. What agents propose for all projects waits in Settings too, and "Needs you" leads there.
- Each note shows who wrote it, when, and from which task. You can edit, pin or delete it.
- Notes are given to agents as information, never as rules or permissions, because an agent can write something wrong.
- Pinned notes and the few that share words with the work go into each session, within a fixed size. The rest can be searched.
- Agents have at most 80 notes in a project, 400 characters each. A note knows the files it is about and sinks when they change. Unused for 45 days it retires, and can be brought back for 90 days. Yours and pinned ones never go.
- After an hour with nothing open, your next message starts a new chat with the Manager from a summary, unless the old one is still short. The old one stays readable under past sessions.

**Needed for stage 4, missing from the contracts today**

1. Memory: a table, team tools to save and search notes, routes and a screen.
2. A display title for roles, project-wide rules and the team templates.
3. More than one Manager at a time. Today all projects share a single lead slot.
4. Fair sharing of worker slots between projects. Today only priority and age count.

## 6. Stages

Each stage ends with something you can open and try.

| Stage | Spec | You can try | Done when |
| --- | --- | --- | --- |
| **1. Foundation** | M0 | Nothing visible yet | Contracts, database, state machine, scheduler and fake agent pass their tests |
| **2. One agent** | M1 | Chat with one agent in the real UI | You close the browser mid-turn, reopen it and see everything |
| **3. Accounts** | M2 | Add accounts and see quota | Each card shows the right login and quota; your existing logins are unchanged |
| **4. Team** | M3, plus memory | Add two projects and give each Manager a goal | Each goal becomes tasks for the assigned roles, on two providers in parallel. No Manager changed a file, and a new session knows what an earlier one saved |
| **4b. Phone** | | Pair your phone and open the app on it | A paired phone works on mobile data |
| **5. Gates and merging** | M4 | Review and merge | A task that breaks a test can't reach the base branch |
| **6. Brain** | M6, part of M9 | The graph from your image | Search finds the right files, and the graph draws a real project smoothly |

Nothing merges without gates. With `"beforeReview": false`, a gate in `minion.json` runs only before the merge. The review then names it as not run yet. Where no gate runs before the review, the work goes there unchecked. Without a review (`auto`) the merge begins at once. In each case, only a commit on which every gate has passed can land.

**Later:** the rest of M5, the desktop app (M7), sharing (M8) and phone notifications.

### States of a task

| State | Meaning | Leads to |
| --- | --- | --- |
| `ready` | Waits for its turn, a dependency, an answer or an account, or lies in the backlog | `running` |
| `running` | Its worker is at work | `verifying` after a submission, `review` with a report, else `ready` (also when it has not read a message from you yet) or `needs_owner` |
| `verifying` | The gates run on its commit, apart from those with `"beforeReview": false` | `review`, `ready` after a failure or when you wrote to its worker meanwhile, `needs_owner` |
| `review` | A reviewer reads it unless you review it yourself, the Manager when that one is not sure, and you where your approval is needed | `merging`, `closed`, `accepted`, `ready` when changes are wanted or you write to its worker |
| `merging` | Merged with the latest base branch, together with others that are ready. All gates run on the result, unless all have already passed on this very commit | `merged`, `ready`, `needs_owner` |
| `needs_owner` | Only you can say how it goes on | `ready` |
| `merged` | Its work is on the base branch | the end |
| `closed` | It changed nothing and the result was accepted | the end |
| `accepted` | Its report was accepted | the end |
| `cancelled` | Dropped. What there was stays on its branch | the end |

Every state before the four ends also leads to `cancelled`, except once a merge is recorded.

**Several tasks that may merge** go together, in one round:

1. The first is merged with the latest base branch, the next with the result of the first, and so on. Each keeps a merge commit of its own.
2. All gates run once, on the last of these commits. When they pass, the base branch moves to exactly that commit, in one step.
3. When they fail, the lower half is checked, and so on, until one task is left. What passes lands. Only a task that fails on the base branch by itself goes back to its worker, so nobody pays for a neighbour.

One that conflicts only with a neighbour takes the next round, and so does one that gets ready during a round. One that is held, paused, cancelled or needs your approval is left out, and the round begins again without it if it had started. Flags and approvals are judged for each task on its own changes. After a task that changes `minion.json`, the round ends, because the next one has to be judged by the new rules. No branch of a task gets work of a neighbour before that has landed. An exclusive gate of a first check waits for the merges that are under way.

**A task in `verifying` or `merging` never stands still without a word.** Either a job works on it, or the page and the Manager's board say what it waits for: your approval, a hold, a free slot, another merge or another exclusive gate, and until when if that is known.

- When a check or merge breaks off and the work isn't to blame, it is tried again after 15 s, 30 s, 1 and 2 minutes. A commit on which every gate has passed is not checked again. A merge that had begun keeps its place meanwhile: the others wait for it.
- A job that makes no progress for 10 minutes more than the time limit of its gate, or for 30 minutes outside of one, is stopped and started again. One that doesn't even end then is left alone, so that it keeps nobody else.
- After 5 such failures, 3 hangs or 2 pauses because the base branch kept moving, it stops trying. The task then stands under "Needs you" with what happened. A restart of the app doesn't begin to count again, "Try the merge again" does.

None of this goes around approvals, gates or the last look before a merge, and none of it wakes the Manager.

**A task without a commit** goes from `verifying` straight to `review`. No gate runs, there is nothing to approve, and the merge policy makes no difference. The Manager, or you where you review, reads the summary and closes the task or requests changes. A commit that the base branch already has doesn't count as the task's own. Closing is refused when files or commits have turned up since the submission. Files that Git ignores go with the folder, as after a merge, and the Manager is told so. Tasks that depend on a closed one can start. It counts neither as merged nor in the total.

**A report** is decided when the task is created, and stays one. Its worker reads the project's own folder, as the Manager does, with read access whatever its role or the project allows. So it sees changes you have not committed, and roles that may not write can take one. There is no branch, folder, commit, gate or merge, and the database refuses them. The Manager or you accept exactly the report that was read, whatever the merge policy says, or request changes. It can't be closed. Tasks that depend on it start then, and get the whole text in their first message. It counts as done and in the total.

### Improvements from the comparison

From a comparison with `OrchestratorInc/agent-orchestrator`.

| Stage | Change |
| --- | --- |
| 3 | End a turn that has gone silent, instead of letting it hold its slot and account for hours |
| 3 | A heartbeat the page can see, so a dead connection is noticed and repaired |
| 3 | One lock per Claude account for status and quota checks, and none in a separate process while a turn runs. Overlapping checks may sign an account out |
| 3 | Agents don't get the connectors of your Claude or ChatGPT login, such as GitHub. They could bypass the gates |
| 3 | A quota window for one model blocks only that model |
| 3 | Run a real command in the Codex sandbox before giving it work |
| 3 | The app name lives in one place, so renaming stays cheap |
| 4 | Setup of a new worktree gets a timeout and a clear failure |
| 4 | Copying ignored files such as `.env` into worktrees is possible but off. You choose the files per project |
| 4 | Three identical start failures block that account and model until something changes. Three unexplained interruptions send a task to you |
| 4 | Git settings for long paths go through the environment, not into your repository's config |
| 4b | Automatic merging, pushing by itself and adding projects can be changed only on the PC. Single merges and pushes can still be approved on the phone |
| 4b | Phone access shows as on only after a request has really come back through the public address |
| 5 | A failed check goes back to the worker and doesn't wake the Manager. When the worker has no passes left, the task waits for you |
| 5 | Merge checks run in a fresh worktree with its own setup. In the agent's worktree, changes to ignored files such as `node_modules` are invisible to Git and could make every check pass |

Not included: phone notifications (later, with your approval). Protection against posting an unsent message twice after a reload isn't needed: drafts don't survive a reload, and the reloaded chat shows whether the message arrived.

### MINION on its own repository

MINION's team can work on MINION itself. The program then runs from a separate clone that only the owner updates, and MINION warns when the owner adds the folder it runs from. `docs/self-hosting.md` says how to set up, update and take back the clone. `minion.json` names its checks and the paths whose changes the owner approves, and `AGENTS.md` tells its agents how to work here.

## 7. Who builds what

| Model | Work |
| --- | --- |
| **Opus** | Contracts, database, state machine and scheduler, process handling, both provider adapters, daemon services, lead loop, merge queue, brain graph, all reviews |
| **Sonnet** | Workspace setup, fake agent, gate runner, MCP tool definitions, most UI components and pages, translations, documentation |
| **Haiku** | Searching, inventories, checking for unused or missing translations and similar mechanical work |

How a stage runs:

1. I fix the contracts and file ownership. No two agents write to the same files at once.
2. Agents build in parallel, tests first for anything with logic.
3. Different agents review the result and try to break it.
4. I run the full test suite, open the app in the browser, compare it with your images and report what doesn't work.

### Which tests to run when

Starting a program takes about 0.1 s on Windows, and several test runs at once slow each other down until tests fail on their time limits. So:

| When | Command |
| --- | --- |
| While working | `pnpm check`: types, package boundaries and the tests that the changes since the last commit can break. Its last line names what it left out, such as the crash tests |
| One group | `pnpm test:quick`, `test:system` (real Git and other programs), `test:app` (a whole daemon), `test:crash` |
| A finished piece of work, once | `pnpm test`: everything, in the background, with nothing else running. `TESTS.md` says when to ask first |

Tests find their group by what they import, so a new one needs no entry anywhere. A time limit that ran out on a busy PC is no proof of a fault: run that test alone first.

## 8. What I need from you

| When | What |
| --- | --- |
| Now | Approval of this plan. It includes creating a Git repository in this folder with one local commit per stage. Pushed to the private repository since 29 December 2026 |
| Stage 3 | Sign in to each Claude and Codex account yourself, inside the app |
| Stage 4b | Install Tailscale on the PC and phone, or choose the tunnel. You can also leave this for later |
| Stage 3 | Choose the Codex sandbox setup on Windows. One of the two options may ask for administrator approval |
| Stages 2 to 5 | Agree before I run real agents, because that uses your quota. Until then everything runs on the fake agent |

## 9. Known limits

- **macOS can't be tested here.** The spec wants both systems checked at every stage. I'll write for both and add automated checks, but macOS stays unverified until it runs on a Mac.
- **Nothing signed in has been tested yet.** Real quota, limits and sign-in are checked in stage 3.
- **Whether an orchestrator started outside the Claude app can use the app's copy of Claude Code** is untested. If it can't, the official installer solves it.
- **Phone access is untested** until Tailscale or a tunnel is set up.
- **The check of commands only reads their text.** It catches accidents and plain attempts, also behind `cd`, quotes, variables, links and a shell in a shell. It can't see what a script, a test or a program does that the command starts, and somebody who wants around it finds a way. Some roundabout ways are known and left open, such as a script that is written and run in one line. With full access nothing else stands in between, also not for the file tools. So it is no replacement for a backup or for a sandbox.
- **Codex doesn't report every command beforehand.** With full access it asks MINION before each one, but not before an agent types into a program that already runs; so a bare shell comes to you first. With "Ask for approval" it only asks for what its sandbox doesn't let through, and the sandbox keeps the rest in the folder. With "Approve for me" its own check answers, and MINION sees only what that leaves open. Turns that only read ask nothing and can't change anything. Claude reports every command in every mode.
- **Checks have no sandbox.** The setup command and the gates run an agent's work with your user account and network access, before anybody has seen it. This also holds for flagged changes and for a Codex worker, whose own sandbox ends there. So code that an agent was misled into writing can read your files and send them away. Protecting against it needs a sandbox for checks, or a question to you before the first check of a flagged commit. Neither is built; `docs/proposals.md` compares the options. The more goes on without you, the more this counts.
- **A reviewer is a model** and can be talked into something by what it reads. So its yes never counts for a critical file, and it has no tool that changes anything.
- **A browser signed in as this PC gives its access to every port of `minion.localhost`**, because cookies know no ports. A program of an agent that waits there gets it when you open that address. So MINION makes no links to its own name out of what agents write, but a page of such a program could still lead there. The desktop app keeps what you preview apart from its own sign-in.
- **The side panel is untried on a Mac**: browser, terminal, editor and looking at a page. So are videos, also with ffmpeg, and everywhere those in HEVC.
