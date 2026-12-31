# Installing Claude Code and Codex with one click

Stages 0 to 4 are built, stage 5 is open, see section 7. Facts about the two programs were read on 31 December 2026 from their documentation and from the npm registry. The trial of stage 0 was done the same day on Windows, see section 6.

## 1. The goal

Someone with a new PC opens MINION, picks Claude or Codex, presses one button and signs in in the browser. No terminal, no Node, no Claude or ChatGPT app.

The two command line programs stay necessary. They read files, run commands and use the plan the person pays for. MINION only takes over getting them.

**Not part of this:**

- OpenCode. It can use the same button later, see `docs/opencode.md`.
- Changing or removing a program that the owner installed.

## 2. What the owner sees

The first start is one page:

1. A list of the agents, with nothing ticked. Below it one line says whether Git is there or will be installed.
2. "Install" gets Git first if it is missing, then the picked agents, one after another. It shows how far each is and can be stopped. What is installed stays.
3. A row for each picked agent has "Sign in", which opens the browser, and "Use an API key". Both can wait.

Later, the programs are in Settings under "Agents".

### The "Agents" page in Settings

One page per computer with one block for each agent, Claude Code and Codex first. It stands next to "Accounts", which stays as it is: Agents is about the programs, Accounts about logins and limits.

| Part of a block | What it holds |
| --- | --- |
| Program | The version and where it comes from: installed by MINION, found on this computer, or a path the owner chose. Buttons to install, update, or remove MINION's own copy. A link to the maker's own instructions |
| Accounts | The names of this agent's accounts, and a link to the page "Accounts" |
| Models | Which models the accounts offer. Only to look at. OpenCode later needs a choice here, see `docs/opencode.md` |

- A program that is missing, too old or doesn't start says so in the first line of its block.
- "This computer" keeps Git, with a button to install it, and the storage.
- Adding an account whose program is missing leads to this page.
- Blocks below each other are enough for two or three agents. The list with a search that Orchestrator has pays off with many more.

Only the computer that MINION runs on can install. A phone sees the state, not the button.

## 3. Decisions

| Question | Choice | Why |
| --- | --- | --- |
| Where from | The makers' own packages in the npm registry, fetched directly. Npm itself is not needed | One way for both. Each package holds the finished program for one system |
| Which version | Exactly the one MINION was tested with, with its checksum inside MINION | A changed file is noticed, and no surprise version breaks a turn |
| Where to | `programs/<name>/<version>` in MINION's data folder | Nothing else on the computer changes, no administrator is needed, and removing it is deleting a folder |
| Which copy is used | A path chosen in Settings, then MINION's own copy, then what is installed on the computer | Whoever pressed the button wants that copy. Nobody gets one without pressing |
| Not inside the installer | Download on the click | MINION's installer would grow by about 340 MB, and most people need one of the two |

The sizes on Windows with an Intel or AMD processor:

| | Version | Download | On the disk |
| --- | --- | --- | --- |
| Claude Code | 2.1.358 | 169 MB | 329 MB |
| Codex | 0.180.0 | 173 MB | 515 MB |

The version of Claude Code should be the one that belongs to the Agent SDK in MINION. Today that is 0.3.358 and 2.1.358. Both move together.

### Git

| System | What the button does |
| --- | --- |
| Windows | Downloads MinGit, the Git for Windows project's own package for programs, from its GitHub releases. Same way as the agents: a fixed version with its checksum, into `programs/git/<version>`. It brings no installer, no windows and no Git Bash |
| Mac | Asks macOS for it (`xcode-select --install`). Apple's window opens, the owner agrees there, and MINION waits until Git answers |
| Linux | A link. Each system has its own way |

Other than with an agent, MINION's copy of Git counts only while no other Git works on the computer. The owner's Git has their sign-ins and settings.

The download of MinGit and Apple's window have not been tried on a real computer yet.

## 4. How an install runs

1. MINION picks the package for the system and processor. If there is none, it shows the link.
2. It checks that the disk has room for the download and the unpacked program together.
3. It downloads into a temporary folder inside `programs` and calculates the checksum meanwhile.
4. If the checksum doesn't match, it deletes the file and says so. Nothing was unpacked or started.
5. It unpacks with the `tar` that Windows and macOS bring, started by its full path.
6. It asks the program for its version. The first start can take long because of the virus scanner. MINION already waits up to 30 seconds.
7. It moves the folder to its final name. Only now does the search find it, so a half finished install is never used.
8. Work that waited for the program goes on. This exists: `programsChanged` in the daemon does it today when a path is changed in Settings.

A stop, a lost connection or an ended MINION leaves at most the temporary folder, which the next start deletes. One install runs at a time.

### Updates

- MINION already tells Claude Code not to update itself. A new version of either program comes with a new MINION, which knows its checksum.
- After such an update the older copy keeps working if it is new enough for MINION. Settings then offers "Update". If it is too old, the first start and Settings say that it is needed.
- An update goes into its own folder. Turns that run finish with the old one, and the next start of MINION deletes what nobody uses.
- A copy the owner installed is never updated by MINION.

## 5. What has to change

| Package | Change |
| --- | --- |
| `contracts` | A source "installed by MINION" for programs. An address to remove such a copy. Whether a program can be installed here, its download size and whether an update is there, in `SetupView`. Three local routes to start, read and stop an install, like the ones for a clone |
| `platform` | The list of versions, packages, sizes and checksums. Download, check, unpack, move. `programs` as a place to search |
| `daemon` | The three routes. `setup.ts`: a computer is ready as soon as Git works, and the first start takes care of the agent programs. Cleaning up old versions. The programs as their own line in the storage view, outside the limit that cleanup works towards |
| `web` | The page "Agents" next to "Accounts", the first start, the program list, both ways to add an account, and the texts |
| `scripts` | `pnpm pin-agents <Claude Code> <Codex> <Git for Windows>` reads the sizes and checksums of these versions from the registry and from GitHub into the list. A person looks at the change before it is committed |
| `minion.json` | The list of checksums becomes a protected path |

The database doesn't change. `minion.json` and `scripts` are protected, so the owner approves those merges.

### The demo and the tests

Tests use a small pretend package from a server on the same computer, never the registry. They cover a wrong checksum, a full disk, a connection that breaks, a stop at each step, a program that doesn't start, and an install next to a running turn. The demo shows the button and pretends.

## 6. The questions that can change the plan

### Does it work from MINION's folder?

Tried on Windows 11 with both programs in a new folder that was closed like MINION's data folder, with empty account folders and no sign-in. The folder is deleted.

| Tried | Result |
| --- | --- |
| Download with the daemon's own means and compare the checksum | Both match. Under 3 seconds each on this fast connection |
| Unpack with the `tar` of Windows, then move | 1 and 2 seconds, moved at the first try |
| Start and ask for the version | Both work, 0.6 seconds the first time |
| Signature of the maker | Valid for `claude.exe` and `codex.exe`. `rg.exe` has none, the checksum of the package covers it |
| Ask Claude Code for its login | Answers "not signed in" and uses only the account folder it was given |
| Codex's sandbox without administrator ("Unelevated") | MINION's own check passes. A command can write inside its folder and not outside. `rg.exe` starts |
| Codex's sandbox with administrator ("Elevated") | **Not tried** |

"Elevated" runs commands under two Windows accounts, `CodexSandboxOffline` and `CodexSandboxOnline`. All Codex folders of a computer share them, so a setup from a test folder could disturb the one in use. Those accounts have no right to read a closed folder, so `rg.exe` would probably fail there.

The way around it: the folder `programs`, and only that one, may be read by every account of the computer, and changed by none but the owner. It holds nothing private. This has to be tried in stage 5, on a computer where nobody uses Codex.

The finished installer was tried the same way on the same day: both programs downloaded, unpacked and started in 5 and 6 seconds, in a folder whose name has letters outside the Windows code page. A download that was stopped half way left nothing, and removing left only empty folders.

### Are we allowed to?

- **Codex** has the Apache 2.0 licence. Downloading and even passing it on is allowed if the licence stays with it.
- **Claude Code** isn't open source. Anthropic's [page on this](https://code.claude.com/docs/en/legal-and-compliance) says that a product which preinstalls or runs Claude Code needs to accept its Commercial Terms, must leave the program unchanged, and must not remove any way to sign in. People may sign in to the unchanged program with their own plan. The product may not handle that login itself.

The plan fits those conditions: the program is unchanged, comes from Anthropic's own package, and does its own sign-in in the browser. MINION never sees the login.

**Decided by the owner on 31 December 2026:** MINION goes public with the button. Other orchestrators work the same way: `OrchestratorInc/agent-orchestrator` also ships the Agent SDK in its app and runs the user's own Claude Code. Anthropic's page names its sales team for questions and can change, so read it again before the way of signing in or installing changes.

## 7. Stages

| Stage | Work | Done when |
| --- | --- | --- |
| **0. Trial** | Both programs by hand into a closed test folder, without a sign-in | Done on 31 December 2026, except for the "Elevated" sandbox |
| **1. Contracts** | Types and routes, alone | Built |
| **2. Platform** | The list, download and unpacking | Built |
| **3. Daemon** | Routes, setup, cleaning up | Built |
| **4. Page** | "Agents" in Settings, then the first start, texts | Built |
| **5. Real try** | A Windows without Claude and Codex, then a Mac | From the installer to a finished first task without a terminal, with both kinds of Codex's sandbox |

## 8. What can go wrong

- **A company network.** Where the internet only works through a proxy, the daemon's download can fail although the browser works. The error then names the link as the other way.
- **The virus scanner** may hold on to new files while they are moved. MINION tries again for a short time before it gives up.
- **A package is built differently one day.** That shows when a new version is put on the list, not on people's computers, because they only get versions on the list.
- **A bad version on the list** needs a new MINION. The older copy of someone who already had one is still there until the next start.

## 9. Decisions of the owner

- **Git with the button too**, decided on 31 December 2026. Before, it stayed a link.
- **"Agents" stands next to "Accounts"**, decided on 31 December 2026.
- **Anthropic's terms:** decided, see "Are we allowed to?" above.
- Updates have a button and don't come by themselves: each one is a large download, and a team at work shouldn't change its tools unasked.

## Sources

- Claude Code: [setup](https://code.claude.com/docs/en/setup), [terms](https://code.claude.com/docs/en/legal-and-compliance), [package for Windows](https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/2.1.358)
- Codex: [package for Windows](https://registry.npmjs.org/@openai/codex/0.180.0-win32-x64), [licence](https://raw.githubusercontent.com/openai/codex/main/LICENSE), [Windows sandbox](https://learn.chatgpt.com/docs/windows/windows-sandbox)
