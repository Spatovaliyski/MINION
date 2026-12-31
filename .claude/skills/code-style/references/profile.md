# Project profile (slots)

The skill knows *patterns*. A project supplies the *facts*: which design
system, which API base, which auth client, which folders. Those facts are
**slots**. Templates use them as `{{slot}}`; nothing project-specific is baked
into the skill.

## Where the profile lives

In the target project, in this order:
1. `.ai/style-profile.md` (written by the harness skill)
2. a `## Style profile` section in `AGENTS.md`
3. neither → **infer** from `package.json`, `tsconfig.json` and existing code,
   show the inferred profile, confirm with the user, then write
   `.ai/style-profile.md` so the next run doesn't have to ask.

A slot with no value means "this project doesn't have one" — use the fallback.

## Slots

Every `{{slot}}` the templates use, grouped by concern.

| Slot | Meaning | Fallback when empty |
| ---- | ------- | ------------------- |
| `{{sourceRoot}}` | source root, also the absolute-import base (`baseUrl`) | `src` |
| `{{appId}}` | short app id, prefixes storage keys | package name |
| `{{servicesDir}}` | folder for API clients, under source root | `services` |
| `{{configModule}}` | module exporting typed runtime config | `config` |
| `{{router}}` | router package (its version decides `useParams`/navigation API) | `react-router-dom` |
| **UI** | | |
| `{{designSystem}}` | package exporting UI primitives (`Button`, `Skeleton`, …) | `components/ui` (local) |
| `{{designSystemTokens}}` | the design system's SCSS token entry | none — define tokens in `styles/variables.scss` |
| `{{styleTokens}}` | SCSS file every stylesheet imports | `styles/variables.scss` |
| `{{toastModule}}` / `{{toastHook}}` | where the notification hook lives and its name; it returns `addToast({ kind, message })` | `hooks/useToast` / `useToast` |
| `{{i18n}}` | module exporting `useTranslation` | none — use a local `copy` table of strings |
| **API** | | |
| `{{apiBaseModule}}` / `{{apiBase}}` | base class that owns auth + transport | `utils/http` / `HttpClient` |
| `{{apiCall}}` | call idiom inside a service method, e.g. `this.call(this.service.list, request)` | `this.get<T>(path)` |
| `{{serviceUrlKey}}` | config key holding this service's base URL | `apiUrl` |
| `{{authClientModule}}` / `{{authClientName}}` | the auth singleton passed to services | none — drop the constructor arg |
| **Errors** | | |
| `{{specificErrorCodes}}` | array of codes that get specific wording | `[]` |
| `{{specificErrorKey}}` | i18n key prefix for those codes | `errors.specific` |
| `{{genericErrorKey}}` | i18n key prefix for every other code | `errors.code` |
| **Tests** | | |
| `{{testRenderer}}` | component test library | `@testing-library/react` |
| `{{hookRenderer}}` | module exporting `renderHook` + `waitFor` | `@testing-library/react` |

## Profile file format

```md
# Style profile

- sourceRoot: src
- appId: acme-portal
- servicesDir: api
- configModule: config
- router: react-router-dom@6
- designSystem: @acme/ui
- designSystemTokens: @acme/ui/tokens.scss
- styleTokens: styles/variables.scss
- toastModule: @acme/ui · toastHook: useToast
- i18n: react-i18next
- apiBaseModule: utils/http · apiBase: HttpClient
- apiCall: this.get<T>(`/scopes/${scopeId}/items`)
- serviceUrlKey: apiUrl
- authClientModule: utils/auth · authClientName: auth
- specificErrorCodes: [401, 403, 503] · specificErrorKey: errors.service · genericErrorKey: errors.code
- testRenderer: @testing-library/react · hookRenderer: @testing-library/react
```

Keep it short. Everything else project-specific (domain terms, which features
exist, which areas the app has) belongs in the project's own docs, not here.

## Naming tokens in templates

Separate from slots — these come from the thing being scaffolded:

| Token | Case | Example for "order summary" |
| ----- | ---- | --------------------------- |
| `__Name__` | PascalCase | `OrderSummary` |
| `__name__` | camelCase | `orderSummary` |
| `__name-kebab__` | kebab-case | `order-summary` |
| `__NAME__` | UPPER_SNAKE | `ORDER_SUMMARY` |
| `__Entity__` / `__entity__` | the domain noun a hook/service handles | `Order` / `order` |
| `__Entities__` / `__entities__` | its plural | `Orders` / `orders` |

Names always come from the user's request or the project's own domain —
never invent a domain the project doesn't have.
