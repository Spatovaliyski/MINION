# Services and mappers

Templates: `service/`, `mapper/`.

A service is a thin class per backend resource. It builds the request, calls
through the project's base client (`{{apiBase}}`, which owns auth and
transport), maps the response to app-owned types, and lets errors propagate.
Whether the backend is gRPC, REST or GraphQL only changes `{{apiCall}}`.

## Rules

- Base URL from config (`config.{{serviceUrlKey}}`), never hard-coded.
- Always call through the base client; never call a generated client or
  `fetch` directly (auth lives in the base).
- Return domain types declared in `export namespace XService { export type … }`.
  Wire types (generated `AsObject`, DTOs, snake_case payloads) never leave
  `{{servicesDir}}/`.
- Rename awkward wire fields at the boundary (`display_name` → `name`,
  `created_at.seconds` → `createdAtEpochSeconds`).
- Defaults for optional arguments at the boundary (`tier || 0`, `list ?? []`).
- No toasts, no i18n. Errors propagate to the hook: just `await`. No
  `try { … } catch (e) { throw e; }` wrappers — they do nothing. A `catch` in
  a service only exists when it changes something (maps a wire error into a
  domain one), and then it says so in a comment.
- JSDoc any method whose name hides semantics: "replaces the complete set,
  not a delta", "admin only", "idempotent".

## Mappers

- Repeated conversions are standalone `toX` functions: at the top of the
  service file when local, in a sibling `<entity>.ts` when several services
  share the concept.
- Wire enums ↔ string unions in both directions (`toXStatus`,
  `toWireXStatus`), each with a `default` branch. String unions read well in
  JSX and tests, serialize cleanly to URLs and analytics, and decouple
  components from generated enum numbers.
- Values the app doesn't know yet (added server-side first) degrade to a safe
  default, or the row is dropped — never surfaced half-typed. Say which in a
  comment.

## Backward compatibility

Read fields that ship in the same release as the frontend change with
optional chaining so the UI still renders against an older backend. Removing a
field from the namespace type breaks every caller — update them all in the
same change.
