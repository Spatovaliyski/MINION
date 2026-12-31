---
name: code-style
description: Martin's personal React + TypeScript code style, packaged as a scaffold — layer architecture, file shapes and templates for components, pages, layouts, hooks (data, UI-state, context), API services, mappers, utils and tests, plus his conventions for errors, SCSS/design tokens and comments. Use this whenever creating, scaffolding, refactoring or reviewing frontend code in any of his projects (new project, page, component, hook, util, helper, service/API client, provider, test, stylesheet), and whenever he asks for code "in my style", "like I'd write it", or "scaffold a …" — even if he doesn't name the skill. It is project-agnostic: project facts come from the project's style profile, names come from the request.
---

# Code style (scaffold)

How Martin writes frontend code, as reusable shapes. The skill carries
**patterns only**. Two things always come from outside it:

- **Project facts** (design system, API base, auth, error codes, folders) →
  the project's *style profile*. See `references/profile.md`.
- **Names** (areas, pages, entities) → the user's request and the project's
  own domain. Never import names, folders or concepts from another project.

## Workflow

1. **Load the profile.** Read `.ai/style-profile.md` or the `## Style profile`
   section of `AGENTS.md`. Missing? Infer slots from `package.json`,
   `tsconfig.json` and existing code, show the result, confirm, and write
   `.ai/style-profile.md`. Project rules in `AGENTS.md` / `.ai/rules/` win over
   this skill where they're more specific.
2. **Pick the kind** (table below) and the layer it lands in
   (`references/architecture.md`). If the project already has a sibling of
   that kind, read it — match the closer of sibling and template.
3. **Copy the template** from `assets/templates/<kind>/`, rename files,
   replace `__Name__`-style tokens with names from the request and
   `{{slot}}` tokens with profile values. Delete what the request doesn't
   need — templates are starting shapes, not boilerplate to keep.
4. **Test first.** The test ships with the template: adapt it to the actual
   behaviour, run it, see it fail, then fill in the implementation.
5. **Write the "why" comments** (see Voice). Placeholder comments in
   templates (`<…>`) must be replaced with real reasons or deleted.

| Kind | Template | Rules |
| ---- | -------- | ----- |
| New project / missing infra | `starter/` | `architecture.md` |
| Component | `component/` | `components.md` |
| Component with variants | `variant-component/` | `components.md` |
| Page (route) + skeleton | `page/` | `components.md` |
| Layout / shell | `layout/` | `components.md` |
| Data hook | `data-hook/` (args change → `keyed-data-hook/`) | `hooks.md`, `errors.md` |
| UI-state hook | `ui-state-hook/` | `hooks.md` |
| Provider + reader hook | `context/` | `hooks.md` |
| API service | `service/` | `services.md` |
| Wire ↔ domain mappers | `mapper/` | `services.md` |
| Pure util / constants | `util/` | `utils-helpers.md` |
| Cross-tree resync | `channel/` | `utils-helpers.md` |
| Stylesheet | any `*.scss` | `styling-design.md` |
| Tests | each template's `__tests__/` | `testing.md` |

## Core principles

**One-way layers.** `routes → layouts → components → hooks → services → utils`.
Pages compose; hooks own lifecycle; services own the wire; utils are pure.
That's what keeps a large SPA navigable without a global store.

**One job per layer at the error boundary.** Services just `await` and let
errors propagate (no rethrow wrappers). Hooks catch, set `error`, and call
`toastError` from the starter's `useErrorToast` — one place maps codes to
translated messages, never backend text. Components render off
`{ loading, error }` and never re-fetch.

**Stable domain types.** Wire shapes stop at the service. `toX` mappers turn
them into app-owned types in `namespace XService { export type … }`. Unknown
values degrade to a safe default.

**Data over branching.** Typed lookup tables (`Record<Union, Config>`,
`as const`) instead of `if`/`switch` chains when variants are configuration.
A missing variant becomes a type error.

**Pure logic out of components.** Domain predicates and transforms are
exported functions beside their hook or in `utils/`, testable without
rendering.

**Smallest sharing tool.** Lift state → provider + reader hook → keyed pub/sub
channel. No global state library.

**Pay for a read once.** Several consumers of one read → one provider. Gate by
wrapping a page, not early-returning inside it.

**Fail safe, and say which way.** Permissions/entitlements fail closed.
Storage and preferences fail soft. Multi-part writes return
`{ ok, failed }`.

## Voice

- Comments explain **why, constraints or contracts** — never what the next
  line does. "Kept in a ref so the subscription survives re-renders without
  re-registering." "Keep in sync with the nav's width transition."
- JSDoc on every exported hook, provider and non-obvious function, stating
  what the signature can't: when it resolves `null`, "complete set, not a
  delta", what it returns out of scope.
- Named constants at module top in `UPPER_SNAKE_CASE`, each with a line on
  why it exists.
- Private sub-components in the same file; one public export.
- Domain-speaking names: `isAllowed`, `refetch({ silent })`,
  `SaveOutcome { ok, failed }`. Booleans as `is/has/should`.

## House rules

- `import * as React from 'react'`; hooks called as `React.useState`.
- Components: `export function Name`. Data hooks: typed const
  (`export const useX: (a) => { … } = a => …`) so the contract leads. Small
  hooks: `export function useX`.
- Services/hooks keep one instance per mount: `React.useState(() => new X())`.
- Stale-update guards: `let cancelled` in arg-driven effects; a `mounted` ref
  for mutations.
- Browser storage: non-sensitive UI preferences only, namespaced key
  (`{{appId}}.…`), every access in `try/catch`. Never tokens or user data.
- Tests: React Testing Library, behaviour first. Snapshots only for tiny
  presentational components.
- Absolute imports from `{{sourceRoot}}`; relative only for siblings
  (`./Name.scss`, `./components/X`).
- One PascalCase folder per component: `index.tsx`, `Name.scss`,
  `__tests__/`, optional skeleton, nested `components/` near ~400 lines.
- Every user-visible string through `t('key')`.
- SCSS only, design tokens only, `classnames` object syntax. No inline
  `style={{}}`, no `dangerouslySetInnerHTML`.
- Polling only through `useInterval`.
- One library per job; use what the project pins.

## Editing existing code

When this skill and Martin's own older code disagree, the skill wins — it
reflects his newer, preferred style. Older code in a project may not follow this. Follow the skill for new code,
don't rewrite untouched code unasked, and mention notable drift in the
summary.
