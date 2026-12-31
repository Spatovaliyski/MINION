# Styling and design

Templates: every `*.scss` under `assets/templates/`, `starter/styles/variables.scss`.

## Files

- Each component/page/layout folder has its own `<Name>.scss`, imported as
  `import cssClasses from './<Name>.scss'` and used as `cssClasses.wrapper`.
- Every stylesheet starts with `@import '{{styleTokens}}';`.
- `styles/variables.scss` imports the design system's tokens, then adds the
  few app-level tokens the system lacks — each with a comment saying what it
  fits, and a TODO to move it upstream once a second app needs it.

## Tokens only

Spacing, sizes, colours, transitions, borders, radii, shadows and z-index come
from variables. No magic numbers in component SCSS; a genuinely new value
becomes a named token. Comments in SCSS explain coupling and layout intent
("keep in sync with the nav's width transition").

## Class names

camelCase for single words, kebab-case for multi-word (`wrapper`, `title`,
`with-nav`). One convention per file. Multi-word classes via bracket access:
`cssClasses['with-nav']`.

## Conditional classes

`classnames` object syntax; never string concatenation:

```tsx
className={classnames(cssClasses.body, { [cssClasses['with-nav']]: hasNav })}
```

## Design system first

- Reach for the design system's primitives (`{{designSystem}}`) before
  writing markup.
- Express intent through the primitive's props (`kind`, `loading`,
  `disabled`), not CSS overrides.
- Icons by name from the design system; one-off SVGs in the page's `assets/`,
  imported as components.

## Recurring UI patterns

These are shapes, not names — adapt to what the project actually has.

- **Loading**: a skeleton mirroring the page layout for pages; a small loader
  for gated sections; a full-screen loader only during app boot.
- **Empty / error**: `EmptyPlaceholder` — message plus optional CTA.
- **Locked / upsell**: title, description, a few feature bullets (icon +
  title + description), one CTA.
- **Confirm flows**: an inline bar with cancel / confirm / optional
  destructive action; a modal for anything destructive.
- **Shell**: header across the top, optional collapsible nav whose width
  transition is mirrored by the body margin, content capped in width and
  centred.

## Don't

- No inline `style={{}}` — skeletons included.
- No `dangerouslySetInnerHTML`; for basic markup in translations use the i18n
  library's safe HTML-node support.
