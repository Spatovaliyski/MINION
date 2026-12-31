# Testing

Run the smallest set of tests that can catch a mistake in what you changed. Starting a program takes about 0.1 s on Windows, and two test runs at once slow each other down until tests fail on their time limits.

| When | Command |
| --- | --- |
| While working, and before every commit | `pnpm check` |
| One test file | `pnpm vitest run <path>` |
| One group | `pnpm test:quick`, `pnpm test:system`, `pnpm test:app`, `pnpm test:crash` |
| A finished piece of work, once | `pnpm test` |

- `pnpm check` runs the types, the package boundaries and the tests that your uncommitted changes can break. After a commit it runs no tests, so run it before. Its last line names what it left out.
- Only one `pnpm check` or `pnpm test` works at a time on this PC, across all worktrees. Another one says that it waits for its turn. Start both in the background, because waiting can take longer than a command may run, and don't stop one that waits.
- `pnpm test` runs everything. Start it once, in the background, with no other test run going.
- Ask before that final run, in a normal message, not a question dialog, and start a 15-minute timer in the background (`sleep 900`). Run it on a yes, and leave it on a no. With no reply when the timer ends, the user is likely away: run it.
- Before it starts, look for another test run (a `node` process with `vitest` in its command line) and wait for that one to end.
- For a change to text, styling or documentation, `pnpm check` is enough.
- When a time limit runs out on a busy PC, run that test alone before treating it as a fault.
- Say which tests you ran and which you left out.

## Writing tests

- Add a test for new logic and for a real bug you fixed.
- A new component, hook or util comes with its test, as the `code-style` skill describes.
- Changes to text, styling or a constant need no new test.
- Test what our code does, not the libraries under it.
- Extend an existing test file before adding a new one.
