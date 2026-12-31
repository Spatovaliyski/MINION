# Components

Templates: `component/`, `variant-component/`, `page/`, `layout/`,
`starter/components/EmptyPlaceholder/`.

## Shape

- `export function Name(props: Name.Props)` — function declaration, props
  destructured in the signature.
- Props (and any helper types callers need) in a co-located
  `export namespace Name { export interface Props … }`. `Name.Props`,
  `Name.Action` stay discoverable from the component name; no separate
  types file.
- Optional sections render with `cond && <X />`.
- A button's behaviour, text and state travel together as an object:
  `{ action, label, disabled }`.
- Callbacks that may be async are typed `() => void | Promise<void>`.
- Styled containers spread the rest and merge `className`:
  `<div {...rest} className={classnames(cssClasses.wrapper, rest.className)}>`.

## Variants: a table, not branches

When a component has variants that differ by configuration (copy, icons,
which check applies), put them in a typed table at module top and keep the
render code variant-free:

```tsx
const VARIANTS: Record<Name.Variant, VariantConfig> = {
  first: { title: 'name.first.title', icon: 'star' },
  second: { title: 'name.second.title', icon: 'bolt' },
};
```

`Record<Variant, …>` turns a forgotten variant into a type error. Explain in a
comment anything about the table a reader would question.

## Private sub-components

Parts only the exported component uses stay in the same file, unexported
(`function Body(…)`, `function SomethingGuard(…)`). One public export per
file. When different variants need different hooks, give each its own private
component, so every variant only runs the reads it needs and the rules of
hooks hold.

## Gating

Gate by **wrapping** a page (`<Gate page="x"><Page /></Gate>`) rather than
early-returning inside it: the page's own hooks fetch on mount, so an early
return inside would still pay for the data.

## Pages

- A page reads route params, calls hooks, composes components. Fetching lives
  in hooks — a page does not build services.
- Order of render: loading → skeleton; error → error state (the hook already
  toasted); empty → `EmptyPlaceholder`; else content.
- Page configuration as module-level tables typed against domain types
  (`SORTING`, column definitions).
- Split into the page's `components/` as it nears ~400 lines.

## Skeletons

Pages with a real loading state ship `<Page>.skeleton.tsx` + `.skeleton.scss`
beside `index.tsx`, built from the design system's `Skeleton` and mirroring
the real layout so the swap doesn't jump. Sections as static members of one
export (`Loading.Bar`, `Loading.List`). Positioning in the SCSS, never inline.

## Layouts

Compose the shell and mount scope-wide providers **once** so every page under
the layout shares one read. Pull a repeated JSX block into a local
`const body = (…)` rather than duplicating it across branches.

## Don't

- No fetching, toasting or service construction in reusable components.
- No inline `style={{}}`, no `dangerouslySetInnerHTML`.
- No hard-coded class strings — always `cssClasses.x`.
- No speculative `React.memo` / `useMemo` / `useCallback`; use them where an
  identity actually matters (a context value, a subscription callback).
