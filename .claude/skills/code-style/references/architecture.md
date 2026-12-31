# Architecture

Layer folders are fixed. **Everything inside them comes from the project**:
area names, page names, entity names. Never carry folder or domain names over
from another project.

## Layers (one-way)

```
routes → layouts → components → hooks → services → utils
                                  ↑
                                  └── hooks/components may use utils directly
```

| Layer | Owns | Must not |
| ----- | ---- | -------- |
| `routes/` | URL → page, page composition, route params | be imported by anything below it |
| `layouts/` | app shell, scope-wide providers mounted once | import routes |
| `components/` | reusable UI, gates, UI-adjacent providers | import routes or layouts |
| `hooks/` | fetch lifecycle, loading/error state, toasts, UI state, context readers | expose raw service instances |
| `{{servicesDir}}/` | API calls, wire → domain mappers, domain types | import hooks/components/routes; toast |
| `utils/` | pure helpers, constants, channels, cross-cutting singletons | import anything above it |
| `config.ts`, `@types/` | typed runtime config, ambient types | — importable from anywhere |

Why: with no global store, the layering *is* the architecture. Anyone can find
where a fetch starts (hook), where wire types end (service), and where the
user is told something failed (hook) without reading the whole tree.

## Folder skeleton

Only the layer folders and the per-kind file shape are prescribed. The `<…>`
parts are decided by the project.

```
{{sourceRoot}}/
  @types/                      ambient d.ts (config, scss, svg)
  config.ts
  styles/variables.scss
  routes/
    index.tsx                  route table
    <Area>/                    a top-level section of this app, if it has sections
      index.tsx                area guard / param handling
      <Page>/
        index.tsx
        <Page>.scss
        <Page>.skeleton.tsx    when the page has a real loading state
        <Page>.skeleton.scss
        components/            components only this page uses
        assets/                svgs only this page uses
        __tests__/
  layouts/
    <Layout>/index.tsx, <Layout>.scss, __tests__/
  components/
    <Component>/
      index.tsx
      <Component>.scss
      components/              sub-components once the file nears ~400 lines
      __tests__/
  hooks/
    use<Thing>.ts
    __tests__/
  {{servicesDir}}/
    <Entities>.ts              one service per backend resource/service
    <entity>.ts                mappers shared by that concept
    __tests__/
  utils/
    <concern>.ts
    __tests__/
```

A small app may have no `<Area>` level — pages sit directly in `routes/`. Add
an area level only when the app genuinely has sections with their own guard
or param.

## Naming the inside

- Folder and component names: PascalCase, from the domain noun the user uses
  (`Invoices`, `OrderSummary`), not from implementation (`ListView2`).
- Hooks: `use<Thing>` named for what they give the caller (`useInvoices`,
  `useNavigationCollapsed`), not how (`useFetchData`).
- Services: `<Entities>Service` in `{{servicesDir}}/<Entities>.ts`.
- Utils: one concept per file, named for the concept (`timeUnits.ts`,
  `dateFormat.ts`), never `helpers.ts` / `misc.ts`.

## Where does this code go?

- Reused by 2+ pages → `components/`. Used by one page → that page's
  `components/`.
- Talks to the network → service method + a hook that calls it.
- Pure transform/predicate about a domain concept → exported function next to
  the hook that owns the concept, or `utils/` once two hooks need it.
- Configuration constants → an `UPPER_SNAKE` object in `utils/` or at the top
  of the owning file.
- State many components under one subtree read → provider + reader hook.
- "Something changed over there, resync here" across the tree → pub/sub
  channel in `utils/`. Not a global store.

## Runtime config

`config.ts` re-exports `window.config`, typed in `@types/config.d.ts`, filled
per environment by `config/config.<env>.js`. App code never reads
`process.env`. Adding a key = update the type and every env file in one
change. Config ships to the browser: no secrets.

Starter files for all of this: `assets/templates/starter/`.
