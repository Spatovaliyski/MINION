# merge: a finished branch into main

Only when the owner asks. "Merge" doesn't include a push, and neither includes a release.

1. **Ready?** Everything committed, `pnpm check` passed on what is there now, the harness check too.
2. **Look at the main folder first**: `git -C <main folder> status`. Changes there belong to the owner or another session. Never stash, reset or overwrite them.
3. **Newest state**: `git fetch`. When `main` has moved, merge it into the branch, solve conflicts there and run `pnpm check` before you commit that merge.
4. **Merge** with a merge commit: `git merge --no-ff <branch>`, message `Merge branch '<branch>'`.
   Git refuses because of uncommitted files in the main folder: make the merge commit in your own worktree and leave that folder alone. Say that the local `main` has to follow.
5. **Push** when asked: `git push origin main`. `origin` is the public `MINION`, so look for secrets, local paths and personal details first. Push only `main`: older local branches and tags hold a history that must stay private. Never force.
6. **No tag.** A pushed `v*` tag publishes a version to everybody. Releases follow `docs/releasing.md`, and only when the owner asks for one.
7. **Report** the commit, what else went along with the push, and what is still open.
