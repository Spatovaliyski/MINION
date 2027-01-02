# Style profile

- sourceRoot: apps/web/src
- appId: minion
- servicesDir: services
- configModule: config
- router: react-router@8 (RouterProvider comes from react-router/dom)
- designSystem: components/ui (local), icons from lucide-react
- designSystemTokens: none
- styleTokens: styles/variables.scss, loaded with `@use 'styles/variables' as *;` (Sass deprecated @import)
- toastModule: hooks/useToast · toastHook: useToast
- i18n: react-i18next
- apiBaseModule: utils/http · apiBase: HttpClient
- apiCall: this.get<T>(path), this.post<T>(path, body), this.patch, this.put, this.delete
- serviceUrlKey: apiUrl
- authClientModule: none (HttpOnly cookie; page code never sees the token)
- specificErrorCodes: ['unauthorized', 'forbidden', 'conflict', 'offline'] · specificErrorKey: errors.specific · genericErrorKey: errors.code
- testRenderer: @testing-library/react · hookRenderer: @testing-library/react

## Differences from the templates

- Vitest: vi.* instead of jest.*, `await vi.importActual` instead of jest.requireActual.
- React 19 types: `React.useRef(initialValue)` always takes an argument.
- Error codes are strings from the daemon's error body, not numbers.
- No Zustand or TanStack Query: one event-stream provider with reader hooks.
- Only VirtualList, Menu, and the libraries inside TerminalPanel and the editor of FilesPanel may set element styles, through refs or style sheets made in code, because the page's CSP refuses `style` attributes; bars use native progress elements.
