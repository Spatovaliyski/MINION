# Utils, helpers, constants

Templates: `util/`, `channel/`, `starter/utils/`.

`utils/` is pure helpers and cross-cutting infra. It imports nothing from
services, hooks, components or routes. One concept per file.

## Constants as data

- Codes the app reacts to: `as const` objects instead of `enum`, with a
  comment saying where the numbers come from.

  ```ts
  /** Status codes the app reacts to explicitly (see <spec link>). */
  export const Status = { NOT_FOUND: 5, PERMISSION_DENIED: 7 } as const;
  ```

- Configuration bundles: one `UPPER_SNAKE` object (`LIST_DEFAULTS = { pageSize: 25, … }`).
- Domain defaults carry the reason they exist:
  `/** Enabled for everyone; the API doesn't return them. */`
- Lookup tables replace branching when variants are configuration:
  `const X_BY_Y: Partial<Record<Y, X>> = { … }` plus a one-line predicate
  over it (`isX = (y: Y) => !!X_BY_Y[y]`).

## Pure helpers

- Arrow-function exports, named for the question they answer
  (`determineUnitFromSeconds`, `isEqualState`).
- Early returns for the cases; `switch` with an explicit `default` when
  mapping.
- Equality and predicates over domain objects are helpers, not inline JSX
  expressions.
- Table-driven tests (`it.each`) for every case and the edge.

## Pub/sub channel

When a write in one part of the tree must make a reader elsewhere resync, use
a module-level channel keyed by scope (`channel/`). `subscribe` returns its
own unsubscribe so it drops straight into `useEffect`; empty sets are deleted
so it never leaks. The JSDoc names who reads, who writes, and why a reload
isn't acceptable.

## Wrappers over globals

Third-party globals (analytics layers, SDK singletons) get a thin exported
function that guards their absence, so the rest of the app never touches the
global.

## Singletons

Cross-cutting instances (auth client, http client) are built once in
`utils/` and imported. Never construct a second one.

## Libraries

Use what the project already pins (one date library, per-method lodash
packages). Never add a second library for the same job.
