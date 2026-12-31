# Testing

Every template kind (except `starter/`) ships its test. Use it as the
starting point.

## Workflow

Test first for any new hook, util, service, page, component or behaviour
change: write the failing test, run it, see it fail for the right reason,
then implement. Tests sit in a sibling `__tests__/`. Keep the project's
coverage gate; never lower it to pass.

## Shape

- Module mocks driven by **mutable state variables** declared at the top
  (`let hookState = …`), reset in `beforeEach` with `jest.clearAllMocks()`.
- A `setup(overrides)` factory renders the subject and returns the mocks the
  test needs.
- Nested `describe` per scenario; `it('should …')` names that read as the
  behaviour.
- Arrange / act / assert separated by blank lines.
- Assert what the user would see or what the caller gets — not internals.
- Fixture factories with overrides: `const item = (o = {}) => ({ id: 'id-1', name: 'first', ...o })`.

## By kind

| Kind | Cover |
| ---- | ----- |
| Data hook | success (keyed data, `loading` false); failure → `error` true, data emptied, `toastError` called with the error; `refetch` resolves `null` on failure. Mock `hooks/useErrorToast` |
| `useErrorToast` | specific code → specific key; other code → generic key; no code → generic `undefined` key (once, in the starter) |
| Keyed data hook | above, plus: a stale response after the args change does not win |
| Context | default value outside provider fails closed; provider resets when the scope key changes |
| Service | request built correctly; wire → domain mapping; errors propagate untouched |
| Mapper | `it.each` over every wire value plus an unknown one, both directions |
| Util | `it.each` over the cases and edges |
| Page | loading → skeleton, error state, empty state, content (ordering, etc.) |
| Component | renders what props say; actions fire; optional parts absent when not given |

## Snapshots

Only for small presentational components, one per visual variant. Never as
the only test of anything with logic. Review snapshot diffs before committing.

## Shared test infra

- Global mocks for i18n (`t` returns the key, so tests assert keys), the auth
  client, and stylesheets (identity proxy).
- A setup file that loads the test config and stubs network globals.
- A test config with a placeholder for every runtime config key.
