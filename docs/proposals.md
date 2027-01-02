# Proposals

Not built, unless it says so. Each needs a decision by the owner.

## 1. An independent review before merging

**Built** (January 2027) as a variant of B: a separate short session with the Manager's account reads every change, and the Manager only gets the verdict. See "Who reviews" in `docs/PLAN.md`. Another provider than the author's, and C, are still open.

**Before.** After the checks pass, only the Manager reads the change, or you alone where you switched its review off. A task for the Tester that depends on it starts after the merge, because a dependent task begins when the one before it is merged. So the Manager is the only reviewer, and it reviews work it planned itself.

| Option | How it works | Cost | Weakness |
| --- | --- | --- | --- |
| A. Two providers, nothing to build | Put the Manager and the Developer on different providers in the team settings | None | Still one reviewer, and the one who wrote the brief |
| **B. A review step (recommended)** | After the checks, a role "Reviewer" reads the commit in a turn without write access, on another account than the author and on another provider when there is one. It gives a verdict and its findings through a tool of its own. The Manager gets both with its review request. A merge without the owner needs a yes for exactly this commit | One more turn per submission, so roughly the quota of one Manager review, and the time of one turn before each merge | Two agents can miss the same fault |
| C. Test before the merge | A task may start from the branch of an unmerged one, so that the Tester works on it first | The largest change: stacked branches, what happens to them when the first is sent back, merges in order | Slows down parallel work |

**What B costs in tokens** (estimated, nothing measured yet): at least a new session and one more reading of the change per submission. That is a third to a half of what one agent uses for a whole small change, on top of the Manager's review. For a goal of three tasks with one sent back it comes four times. So it works against the aim that MINION uses about as much as one agent, unless a project can leave it out.

Part of B should be a choice per project: every task, only tasks that touch protected paths or are large, or none. A rejected review uses a corrective pass, as the Manager's does. Without a free account the task waits and says so.

**What to decide:** whether to build B, and for which tasks.

## 2. A sandbox for setup and checks

**Today.** Setup and checks run code an agent wrote, with the owner's full rights and network access, before anybody has read it. A worker that was misled by a text in the repository could add a test that reads private files and sends them away. For a Codex worker this is also the way around its own sandbox. MINION's own checks make the choice harder: they start Git, PowerShell, local servers and process trees on Windows.

| Option | What it stops | Cost for you | Cost to build | Fits MINION's own checks |
| --- | --- | --- | --- | --- |
| A. Ask before the first check of a commit | Nothing by itself: you see the change first | One decision per submission, also at night | Small: approvals exist | Yes |
| **B. A Windows account of its own for checks (recommended)** | Reading your files and sign-ins, since other accounts can't open your user folder. With a firewall rule for that account also sending anything out | Administrator approval once. Its own package store on the disk | Medium: start programs as that account, rights on the check folders, network only for setup | Probably, needs a trial |
| C. The sandbox of Codex | Writing outside the folder, and the network. Not reading, in the mode without administrator rights | Codex must be installed | Small: MINION already runs a test command in it, without a model | Doubtful: the tests need local servers and other programs |
| D. Windows Sandbox | Everything except what is mapped into it. Thrown away after each run | Turn on a Windows feature. Several GB of memory while it runs. Only one at a time | Medium to large: put Node, Git and pnpm in on every start, get results out | Yes, but slowly |
| E. A Linux container (WSL, Docker) | Like D | Several GB of memory, an install | Medium | **No.** The checks need Windows. Good for web projects |
| F. GitHub Actions | Everything on this PC | Free plan: 12 USD a month, about 1,200 minutes on a Windows machine with two cores. Each commit is pushed before anybody has read it | Medium | Yes, but slower than here |

I recommend a short trial of B with this repository's own checks before building it, and A until then for projects whose agents read texts from strangers. C is worth having as a second choice for projects with simple tests.

One gap stays in all of them: setup needs the network to install packages. A package an agent adds could use it, so a change of a lockfile should always be shown to the owner before setup runs.

**What to decide:** whether to do the trial of B, which needs administrator approval once, and whether A should be available meanwhile.

Sources: [Windows Sandbox](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/), [Codex on Windows](https://developers.openai.com/codex/windows), [prices of GitHub's machines](https://docs.github.com/en/billing/reference/actions-runner-pricing).

## 3. A new Manager chat after an hour without open work

**Built** (January 2027). A chat below 30,000 tokens goes on, because a new one would have to read nearly as much.

**Before.** The Manager keeps one chat for days. Each new goal, and each question, sends all earlier goals along again. After a pause the provider no longer has them ready, so they count in full.

**Proposal.** When no task and no question is open and the last turn ended more than an hour ago, the owner's next message starts a new chat. It begins with a summary, and the old chat stays readable.

- **Saves** nothing within one goal. For each later one about a quarter of what one agent would use for a goal of three tasks, and for a single question about 70 percent.
- **Price:** the new chat knows only the summary, the last messages and the notes, not the details of the old one.

The numbers in 3 are estimates made before token use was stored. Compare them with the stored ones after the first real goals.

## 4. More agents through ACP, OpenCode first

A third provider with many models behind one program. The plan, its risks and a trial that comes before any code are in `docs/opencode.md`.

**What to decide:** whether to do the trial, and with which model service.

## 5. Installing Claude Code and Codex with one click

MINION downloads the two programs itself, so that nobody needs a terminal. It is built, see `docs/agent-programs.md`. 4 can use the same button.

**Still to try:** a computer without the two programs.

## 6. A manual for each project that stays true

**Built** (31 December 2026), all five steps, tried with tests and not yet with real agents. What the brief of step 4 brings out in a real project is unknown, see the end.

**Before.** Agents get `AGENTS.md` (or `CLAUDE.md`) of a project as the base branch has it. MINION didn't help to write one, didn't notice when it became wrong, and didn't protect it. What agents learn goes into notes, which count as information and not as rules.

**Proposal.** Take over the method of the owner's `harness` skill as a part of MINION: a small manual that the code backs up, rules that name the files they depend on, and the owner's yes for each change. In the page it is called "Project manual".

| File in the project | What it holds | Who gets it |
| --- | --- | --- |
| `AGENTS.md` | What the project is, its folders, the quick check, 3 to 8 rules that always count. At most about 4,000 characters | Every agent, with each request |
| `CLAUDE.md` | Only `@AGENTS.md`, for Claude Code outside MINION | Nobody in MINION |
| `.ai/rules/<topic>.md` | The rules for one area, each with its reason | An agent whose work touches that area gets one line with the path, and reads the file |

A rule file begins like this. The skill nests these lists under `triggers`, which MINION's index can't read:

```md
---
description: How checks are run and judged
paths:
  - packages/gates/**
---
```

### The steps

Each can be used without the ones after it.

| Step | What changes | Where | Size | Needs |
| --- | --- | --- | --- | --- |
| **1. Protect it** | `AGENTS.md`, `CLAUDE.md`, `.ai/**`, `.claude/**` and every `SKILL.md` are always protected, as `minion.json` is | `contracts` | Small | - |
| **2. Read the rules** | The index knows `.ai/rules/*.md` and offers those that fit the work | `brain` | Small | - |
| **3. Warn of outdated rules** | A review names the rules whose files a task has changed | `contracts`, then `brain`, daemon, web | Small to medium | 2 |
| **4. "Write a manual"** | A button opens a new task with a ready brief | `contracts`, then web | Medium | 1, 2 |
| **5. Notes become rules** | On the Memory page, chosen notes open such a task too | Web | Small | 4 |

**1. Protect it.** Where the Manager merges, or work merges by itself, an agent could change the rules for all agents after it, and nobody asked the owner. Now such a change always waits for the owner. By default the owner approves every merge anyway.

- The paths are added in `configFileSchema`, where `minion.json` is added already, so a project can't leave them out.
- They are part of the configuration's hash. After the update, checks that passed before no longer count, and tasks in review run them once more before the merge.

**2. Read the rules.** `.ai/rules/*.md` is read as a skill is, with the name taken from the file name. `INDEX_VERSION` goes up, so each project is indexed again once.

- Rules share the room that skills have in the first message, about 450 tokens. No limit goes up.
- Unlike a skill, a rule is left out when neither its paths nor the words of its name and description fit the work. The first message still says how many there are, and where.
- The paths count through the features of the project index. Those that belong to no feature, such as a settings file in the root, fit only by words, and the Brain page says so.
- In the first message they are called "area guides", because the text around it says that nothing in it is a rule.
- A rule file without `description` or `paths` is named on the Brain page, as a faulty skill is today.
- A running conversation doesn't get new rules. The next one does.

**3. Warn of outdated rules.** After a submission, MINION compares the changed files with the `paths` of each rule on the base branch. A match becomes a review flag of its own, "This rule may be out of date".

- The Manager's review request and the task panel show flags already, so there is no new message and no new turn. The database stores flags as JSON and needs no migration.
- It is a hint. It doesn't ask for the owner's approval, and doesn't stop a merge.
- A rule that the task itself has changed is left out.
- The patterns come from the repository, so they are matched with the matcher of `brain`, which can't be made to run for minutes.
- Only paths count, not names of symbols as in the skill. In a trial, a name in the README already set off a warning.
- **To watch:** a rule with wide paths, such as `src/**`, is named in nearly every review and soon ignored. The briefs of steps 4 and 5 ask for narrow ones.

**4. "Write a manual".** In the project settings while there is none, and always beside the project's rules, where it says "Update the manual" once there is one. It opens the form for a new task, filled in. The owner can change it, picks the role and starts it. The result is a normal change: checks, review, and the owner's yes because of step 1.

The brief says, in short:

1. Take over what is there (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, rules of other tools). Never drop or weaken a rule without asking.
2. Read manifests, the settings of build, lint and tests, the top folders and the entry points.
3. Write only what a file proves, and name that file, without line numbers. Give the reason for each rule.
4. Write a rule file only for a pattern found in two places or more, with narrow paths.
5. Name one quick check. The full checks belong in `minion.json`.
6. Leave out what a formatter or linter enforces, and what `minion.json` says.
7. Ask when two patterns contradict each other. In the summary, say what was left out for lack of proof.

It is not offered for a project without code. The project index says whether there is code and a manual, so it shows only after the first index. The brief is one text in `contracts` (`manual.ts`), and no agent gets it outside of this task.

The filled form has a draft of its own, so a task that the owner has begun to write stays as it is.

**5. Notes become rules.** The owner ticks notes on the Memory page and chooses "Add to the manual". Several go into one task, because each task costs a session and a run of the checks. The worker compares them with the code first, and says for each where it went. Notes for all projects can't be chosen, because a manual belongs to one. What doesn't fit into the brief of one task (20,000 characters) is refused. After the merge the owner deletes the notes, so that nothing is said twice.

### What stays out of the skill

| Part | Why |
| --- | --- |
| Stop hook | Claude runs without a project's settings here, so it would never start. Step 3 does its job for Codex too |
| `implement`, `create-pr`, `new-feature` | They wait for a person and push. Workers here do neither |
| `.ai/proposals.md` | Tasks that run at the same time would all change it, and conflict. Notes do this job |
| Its scripts, `harness.conf`, templates for CI and pull requests | They need Bash, and MINION can check by itself |
| `context.md`, `glossary.md`, `external.md` | More files to keep true. `AGENTS.md` has room for what matters, and the index finds the rest |

The skill stays as it is for projects without MINION. Its rule files then need the flat form above, a change in the owner's `dev-kit`.

### What it costs in tokens

| Step | Cost |
| --- | --- |
| 1 | None |
| 2 | A line for each rule that fits, inside the present limit, and the reading of that file |
| 3 | A line for each rule in a review request |
| 4 | One task per project. After that `AGENTS.md` goes along with each request, about 1,000 tokens at 4,000 characters, mostly from the provider's cache |
| 5 | One task each time |

These are estimates. Whether a manual saves more reading than it costs isn't known. Compare the tokens of similar tasks before and after, in a project that had none.

### Tests

- **1:** a project whose `minion.json` leaves the paths out has them all the same, and a change of `AGENTS.md` waits for the owner under each merge policy.
- **2:** a rule that fits is offered, one that doesn't is not, and a faulty one is named. The limits in `budget.test.ts` stay.
- **3:** a match gives the flag without asking for approval, and a rule changed in the same task gives none.
- **4 and 5:** the form is filled in, and nothing starts before the owner sends it.

### Still to try

The method has never been used on a real project. Choose "Write a manual" in one, and read what comes out before you approve it. This uses the owner's quota. If the result is poor, only the text in `manual.ts` has to change.

MINION's own repository needs no such task. `AGENTS.md`, `TESTS.md` and `.ai/style-profile.md` do this already.

**What to decide:** which project the trial uses.

Decided: the protection of step 1 counts in every project.
