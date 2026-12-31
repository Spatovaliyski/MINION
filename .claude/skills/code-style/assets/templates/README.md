# Templates

Copy a kind's folder, rename files, replace tokens, then adapt. Templates are
starting shapes, not finished code: delete what the request doesn't need.

- `__Name__`, `__name__`, `__name-kebab__`, `__NAME__`, `__Entity__`, `__entity__`,
  `__Entities__`, `__entities__` → names from the request (see `references/profile.md`).
- `{{slot}}` → values from the project's style profile.

| Kind | Folder | Lands in |
| ---- | ------ | -------- |
| component | `component/` | `components/__Name__/` (or a page's `components/`) |
| variant component (config table + private parts) | `variant-component/` | same |
| page (route) + skeleton | `page/` | `routes/<area>/__Name__/` |
| layout | `layout/` | `layouts/__Name__/` |
| data hook | `data-hook/` | `hooks/` (+ `hooks/__tests__/`) |
| data hook, args change while mounted | `keyed-data-hook/` | `hooks/` |
| UI-state hook | `ui-state-hook/` | `hooks/` |
| context provider + reader hook | `context/` | `hooks/` |
| service (API client) | `service/` | `{{servicesDir}}/` |
| wire ↔ domain mappers | `mapper/` | `{{servicesDir}}/` beside its service |
| pure util | `util/` | `utils/` |
| pub/sub channel | `channel/` | `utils/` |
| project starter (infra every project gets: `useErrorToast`, `useInterval`, `usePagination`, `EmptyPlaceholder`, config, tokens) | `starter/` | source root, merged |

Data-hook templates import `hooks/useErrorToast` — scaffold `starter/` first in
a new project, or check that hook exists.

Every kind ships with its test (in `starter/`, the hooks and components with
logic). Write/run the test first.
