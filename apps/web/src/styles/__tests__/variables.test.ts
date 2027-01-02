import source from 'styles/variables.scss?raw';

type Theme = Record<string, string>;

/** The colours of one theme, as the stylesheets get them. */
const themeOf = (name: 'light' | 'dark'): Theme => {
  const map = new RegExp(`^\\$${name}: \\(([^]*?)^\\);`, 'm').exec(source)?.[1] ?? '';
  return Object.fromEntries([...map.matchAll(/^\s*([\w-]+): (#[0-9a-f]{6}|rgba\([^)]*\)),/gm)].map(([, token, colour]) => [token, colour]));
};

/** Red, green, blue and how much of what lies below it covers. */
const parts = (colour: string | undefined): number[] => {
  // A mistyped token, or a colour written so that themeOf skips it, would count as black and pass.
  if (!colour) throw new Error('A colour of the theme is missing or was not read');
  return colour.startsWith('#') ? [...[1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16)), 1] : (colour.match(/[\d.]+/g) ?? []).map(Number);
};

/** What a translucent colour looks like on an opaque one. */
const over = (top: string | undefined, below: string | undefined): string => {
  const [r = 0, g = 0, b = 0, alpha = 0] = parts(top);
  const under = parts(below);
  return `#${[r, g, b].map((value, at) => Math.round(value * alpha + (under[at] ?? 0) * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
};

/** As WCAG defines it: from 1 for the same colour to 21 for black on white. */
const contrast = (a: string | undefined, b: string | undefined): number => {
  const luminance = (colour: string | undefined) => {
    const [r = 0, g = 0, b = 0] = parts(colour).map(value => {
      const part = value / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};

/** What text and bars lie on. */
const SURFACES = ['surface', 'surface-sidebar', 'surface-subtle', 'surface-card', 'surface-raised', 'surface-field'];

const TEXT = ['ink', 'ink-body', 'ink-muted', 'ink-subtle', 'ink-placeholder', 'accent', 'accent-ink', 'pipe-ink', 'ok-ink', 'warn-ink', 'review-ink', 'danger-ink'];

/** Text on a ground of its own: a tag, a tile, a message or a filled button. */
const PAIRS: readonly (readonly [string, string])[] = [
  ['ink', 'surface-tile'],
  ['ink-muted', 'surface-tile'],
  ['ink', 'bubble'],
  ['ink', 'accent-soft'],
  ['accent-ink', 'accent-soft'],
  ['accent-ink', 'accent-softer'],
  ['pipe-ink', 'pipe-soft'],
  ['ok-ink', 'ok-soft'],
  ['warn-ink', 'warn-soft'],
  ['review-ink', 'review-soft'],
  ['danger-ink', 'danger-soft'],
  ['on-accent', 'accent-fill'],
  ['on-accent', 'accent-fill-hover'],
  ['on-warn', 'warn-fill'],
];

/** Shapes whose colour says something: a quota, a share of the tasks, a switch. */
const BARS = ['accent-bar', 'pipe-bar', 'ok', 'warn-bar', 'danger-bar', 'switch-on', 'switch-off', ...['violet', 'blue', 'teal', 'slate', 'amber', 'green', 'pink', 'brown'].map(name => `chart-${name}`)];

describe.each(['light', 'dark'] as const)('colours of the %s theme', name => {
  const theme = themeOf(name);

  it.each(TEXT)('should keep %s readable on every surface', token => {
    for (const surface of SURFACES) expect(contrast(theme[token], theme[surface]), surface).toBeGreaterThanOrEqual(4.5);
  });

  it.each(PAIRS)('should keep %s readable on %s', (text, ground) => {
    expect(contrast(theme[text], theme[ground])).toBeGreaterThanOrEqual(4.5);
  });

  // Both are translucent, so what counts is what they give on the surface below.
  it.each(['hover', 'selected'])('should keep text readable on %s', token => {
    for (const surface of SURFACES) {
      const ground = over(theme[token], theme[surface]);
      expect(contrast(theme['ink'], ground), surface).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme['ink-muted'], ground), surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(BARS)('should keep %s visible on every surface', token => {
    for (const surface of SURFACES) expect(contrast(theme[token], theme[surface]), surface).toBeGreaterThanOrEqual(3);
  });

  it.each(['on', 'off'])('should keep the knob of a switch that is %s visible on its track', state => {
    expect(contrast(theme[`switch-${state}-knob`], theme[state === 'on' ? 'switch-on' : 'switch-off-track'])).toBeGreaterThanOrEqual(3);
  });

  it('should make a disabled main button look disabled', () => {
    // Both have to step back: a grey box with a bright label still looks like something to press.
    const card = theme['surface-raised'];
    expect(contrast(theme['accent-disabled'], card)).toBeLessThan(contrast(theme['accent-fill'], card) * 0.6);
    expect(contrast(theme['on-accent-disabled'], theme['accent-disabled'])).toBeLessThan(contrast(theme['on-accent'], theme['accent-fill']));
  });
});

it('should keep the label of a disabled button readable in the dark theme', () => {
  const theme = themeOf('dark');
  expect(contrast(theme['on-accent-disabled'], theme['accent-disabled'])).toBeGreaterThan(4);
});
