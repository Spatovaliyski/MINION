# Hooks

Four kinds. Pick one; mixing kinds in one hook is a smell.

| Kind | Template | Returns |
| ---- | -------- | ------- |
| Data (fetch lifecycle) | `data-hook/`, `keyed-data-hook/` | `{ <data>, loading, error, refetch?, ...mutations }` |
| UI state | `ui-state-hook/` | state + intent-named actions (`{ collapsed, toggle }`) |
| Context (provider + reader) | `context/` | the context value |
| Infra (wraps a browser/React primitive) | `starter/hooks/useInterval.ts` | whatever the primitive needs |

## Declaration form

- **Data hooks**: typed const, so the return contract sits on top before
  any implementation:
  `export const useX: (scopeId: string) => { x: X; loading: boolean; … } = scopeId => { … }`
- **Small hooks** (UI state, infra, setter contexts):
  `export function useX() { … }`.
- **Context readers**: one-line arrow,
  `export const useX = (): X => React.useContext(XContext);`

## Data hooks

- Hold the service in `React.useState(() => new XService(...))`: one instance
  per mount, built lazily.
- `loading` starts `true` for mount-time reads.
- Return an object. Callers get state, never the service or a raw promise.
- Lists looked up by id become `Record<id, T>`.
- `refetch` reloads without flipping `loading` (no skeleton flash after a
  save) and resolves `null` on failure after toasting. A `{ silent: true }`
  option when both behaviours are needed.
- On failure: `error = true`, data reset to empty, and
  `toastError(error)` from `useErrorToast()` (starter). Never re-implement
  the code → message mapping in a hook (see errors.md).
- Domain types the hook introduces are exported plain types from the hook
  file. Spell out the full return type when it has more than three or four
  members.

**Arguments that change while mounted** → `keyed-data-hook/`: a local
`let cancelled` flag in the effect, checked before every `set…`, flipped in
cleanup. A slow stale response must not overwrite a newer one.

**Mutations** live in the same hook, set a `saving` flag, and return a typed
outcome rather than throwing at the component. Mutations run from event
handlers, not effects, so they can't use the effect's `cancelled` flag:
guard their `set…` calls with a `mounted` ref instead.

```ts
const mounted = React.useRef(true);
React.useEffect(
  () => () => {
    mounted.current = false;
  },
  []
);
```

```ts
/** `failed` lists what was rejected, so the UI can say exactly what didn't save. */
export type SaveOutcome = { ok: boolean; failed: string[] };
```

`Promise.all` fan-out is for reads. Fanning out writes needs an idempotency
story first.

**Domain helpers beside the hook**: pure predicates about the hook's concept
(`isEnabledIn(state, id)`, `isEqualState(a, b)`) are exported from the same
file so components and tests use them without rendering.

## UI-state hooks

Small and synchronous. Storage is read lazily (`useState(read)`) and every
access is wrapped in `try/catch` with a fallback — private-mode browsers
reject writes. Keys namespaced with the app id. Non-sensitive preferences
only.

## Context: provider + reader

- Default context value is a safe "nothing in scope" object, so a consumer
  outside the provider **fails closed** instead of crashing.
- The exported provider renders an inner provider with `key={scopeId}`: the
  read runs on mount, so a new scope gets a fresh instance.
- Memoize the value object.
- Reader hook is a one-liner: `export const useX = (): X => React.useContext(XContext);`
- When the provider must refresh on an external signal, keep the latest
  `refetch` in a ref (`refetchRef.current = refetch`) and subscribe once per
  scope — the subscription survives re-renders without re-registering.

Lighter variant: a setter context that lets a deep child publish a value up
(e.g. a page naming the last breadcrumb), clearing it on unmount:

```ts
export function usePublishedLabel(label?: string) {
  const { setLabel } = React.useContext(LabelContext);

  React.useEffect(() => {
    setLabel(label || null);
    return () => setLabel(null);
  }, [label]);
}
```

## Infra hooks

Wrap primitives once so the rest of the app never touches them raw:
`useInterval` (the only `setInterval`), `usePagination` (the pagination
contract), URL search-param state, route-derived ids (with a named
`RESERVED_SEGMENTS`-style constant and a JSDoc listing when it returns
`undefined`).

## Don't

- Don't call `setInterval` outside `useInterval`.
- Don't fetch in render; fetch in `useEffect` or an event handler.
- Don't add a hook that repeats a read a provider already holds — read the
  context.
