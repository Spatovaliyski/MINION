# Errors

## Boundary contract

| Layer | Does |
| ----- | ---- |
| Service | Lets errors propagate. Never toasts, never swallows. |
| Hook | Catches; `error = true`, `loading = false`, data reset to empty; toasts a translated message chosen by error code. |
| Provider (infra) | Catches; toasts one specific key; leaves state at its safe default. |
| Component / page | Renders error UI off the hook's `error` boolean. Never re-fetches. |

Why: one place decides what the user sees, and backend text never reaches the
UI.

## Classify by code, translate by key — in one place

The mapping lives once, in `hooks/useErrorToast.ts` (starter). Hooks call it:

```ts
const { toastError } = useErrorToast();
…
} catch (error) {
  setError(true);
  toastError(error);
}
```

Inside it:

```ts
const SPECIFIC_ERRORS = {{specificErrorCodes}};
addToast({
  kind: 'error',
  message: SPECIFIC_ERRORS.includes(code)
    ? t(`{{specificErrorKey}}.${code}`)
    : t(`{{genericErrorKey}}.${code}`),
});
```

- The specific bucket is for codes that deserve different wording
  (unavailable, unhealthy, forbidden). Everything else — including
  `undefined` — gets the generic per-code key.
- A new code needing its own text gets a new translation key; don't grow the
  bucket.
- Never put `error.message` or response metadata in a toast — it can contain
  backend internals.
- `error.code === undefined` means a non-API failure (network, token). Code
  that must react to that (redirect, re-auth) checks it explicitly.

## Fail direction — decide it and write it down

- **Fail closed** for entitlements and permissions: a failed read locks or
  denies, never exposes.
- **Fail soft** for convenience state (storage, preferences): fall back and
  keep working in-session.
- **Return an outcome** for multi-part writes: `{ ok, failed: string[] }`.
- **`refetch` resolves `null`** on failure, after toasting.

The comment states the direction: "Fails closed, so a failed read locks
rather than exposing …".

## Don't

- No `alert()`, silent `console.error`, or one-off inline error banners —
  one notification mechanism.
- No empty `catch` without a comment saying why ignoring is correct.
- Never log tokens or user identifiers.
