import { mixRgb, parseColor, type Rgb, type Rgba } from './color.ts';
import type { GraphTheme, GroupTheme } from './types.ts';

export interface GroupColors {
  color: Rgb;
  nebula: Rgb;
  label: Rgba;
}

/** The theme as numbers. Built once per theme, so a bad colour is reported there and not in the middle of a frame. */
export interface Palette {
  background: Rgb;
  spark: Rgb;
  root: GroupColors;
  group(name: string): GroupColors;
  labelBackground: Rgba;
  labelBorder: Rgba;
  fontFamily: string;
}

const BLACK: Rgb = [0, 0, 0];

export const createPalette = (theme: GraphTheme): Palette => {
  const text = parseColor(theme.labels.text);
  const solid = (color: string): Rgb => mixRgb(BLACK, parseColor(color), 1);
  const read = ({ color, nebula, label }: GroupTheme): GroupColors => ({
    color: solid(color),
    nebula: nebula ? solid(nebula) : mixRgb(BLACK, parseColor(color), 0.3),
    label: label ? parseColor(label) : text,
  });
  const groups = new Map(Object.entries(theme.groups).map(([name, group]) => [name, read(group)]));
  const fallback = read(theme.fallback);
  return {
    background: solid(theme.background),
    spark: solid(theme.spark),
    root: read(theme.root),
    group: name => groups.get(name) ?? fallback,
    labelBackground: parseColor(theme.labels.background),
    labelBorder: parseColor(theme.labels.border),
    fontFamily: theme.labels.fontFamily,
  };
};

/** The look of the brain page for features and skills. Same values as the `$brain-*` tokens of the web app. */
export const DEFAULT_THEME: GraphTheme = {
  background: '#02050b',
  root: { color: '#a597fd', nebula: '#262c6c', label: '#f4f6ff' },
  groups: {
    skill: { color: '#2ecaff', nebula: '#0c365c', label: '#dde8ff' },
    feature: { color: '#5d8fff', nebula: '#2a1d50', label: '#a3b0cb' },
  },
  fallback: { color: '#8fa3c8', nebula: '#1a2744' },
  spark: '#f2fbff',
  labels: {
    text: '#dde8ff',
    background: 'rgba(8, 14, 28, 0.78)',
    border: 'rgba(120, 150, 210, 0.18)',
    fontFamily: "'Geist Variable', 'Segoe UI', system-ui, sans-serif",
  },
};
