# MINION working on its own repository

MINION's team can develop MINION. The program must then run from **another folder** than the one its team merges into. Otherwise each merge changes the files of the running program: the next restart takes code nobody has started yet, and a faulty merge can keep MINION from starting, together with the team that should repair it.

| Folder | What it is |
| --- | --- |
| `orchestrator` | The project. You add this one in MINION, and merges change it |
| `minion-stable` | The program you start. Only you update it |
| `~/.minion` | Your data: accounts, projects, tasks. Stays where it is, whichever copy runs |

MINION warns you when you add the folder it runs from.

## Set up the stable copy

In the project folder, once:

```powershell
git clone . ../minion-stable
```

It has to be a **clone**. A linked worktree (`git worktree add`) isn't separate: MINION moves the base branch in whichever worktree has it checked out.

Then in `minion-stable`:

```powershell
pnpm start
```

That installs what is missing, builds the page and starts MINION.

Stop a MINION that still runs from the project folder first. Two can't use the same data at once, and the second one says so.

## Update the stable copy

When the merged work is worth running, and `pnpm test` passes on it:

1. Stop MINION with Ctrl+C. Running agents are told to stop, and their tasks go on after the restart.
2. In `minion-stable`, take over the new version and start it:

   ```powershell
   git pull --ff-only
   pnpm start
   ```

3. Reload pages that are still open, also on the phone.

## Go back

If the new version doesn't work, stop it, and in `minion-stable` go back to the commit from before the update. `git reflog` names it.

```powershell
git switch --detach <commit>
pnpm install --frozen-lockfile
pnpm build
```

An older version refuses a database whose format an update has changed. Before such a change MINION keeps a copy in `~/.minion`, named after the old format, such as `minion.db.backup-14`. Put it back: delete `minion.db`, `minion.db-wal` and `minion.db-shm`, then rename the copy to `minion.db`. There is only the copy from before the last change. What happened since then is lost, but commits and branches of tasks stay in the repository.

If this computer is linked with others, connect one of them that knows its projects before work goes on: start MINION there and wait until both show each other as online. A project may have moved to another main computer since the copy was made, and the old one learns that only from the others. Until then both could work on it, merge and push.

For the next update, first run `git switch main`.

## Try a change without touching your data

Never start a development copy with your real data. Give it a folder and a port of its own:

```powershell
pnpm start --demo --port 4400 --data-dir "$env:TEMP/minion-try"
```

`--demo` uses simulated agents, so it costs no quota.
