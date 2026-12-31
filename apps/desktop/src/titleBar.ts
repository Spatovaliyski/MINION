import { TITLE_AREA_MARK } from '@orc/contracts';
import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron';

/** The height of the page's title row, which the window controls fill. Keep in sync with $header-height in apps/web. */
const TITLE_HEIGHT = 48;
/** How tall a Mac's window buttons are, with the room the system counts to them. */
const TRAFFIC_LIGHTS_HEIGHT = 16;
/** They sit on the middle line of the title row, as far from the side as from the top. */
const TRAFFIC_LIGHTS_INSET = (TITLE_HEIGHT - TRAFFIC_LIGHTS_HEIGHT) / 2;
/** $color-ink-muted of apps/web, in both themes. */
const SYMBOLS = { light: '#55555f', dark: '#a6a6b0' };
/** No ground of their own, so the page shows through, also when a dialog dims it. */
const CLEAR = '#00000000';
/** A computer that says nothing is left to the page load, which tells the owner. */
const PROBE_TIMEOUT_MS = 10_000;

/** The window controls that Windows and Linux draw over the page. */
export const overlayOf = (isDark: boolean): TitleBarOverlayOptions => ({ color: CLEAR, symbolColor: isDark ? SYMBOLS.dark : SYMBOLS.light, height: TITLE_HEIGHT });

/** How a window is made whose title area belongs to the page. */
export const titleBarOf = (isMac: boolean, isDark: boolean): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay' | 'trafficLightPosition'> => ({
  titleBarStyle: 'hidden',
  // On a Mac this only tells the page where the buttons are.
  titleBarOverlay: isMac ? true : overlayOf(isDark),
  ...(isMac && { trafficLightPosition: { x: TRAFFIC_LIGHTS_INSET, y: TRAFFIC_LIGHTS_INSET } }),
});

/**
 * Whether the MINION of another computer keeps room for the window controls. An older one doesn't,
 * and under them its page could not be moved and would be partly hidden. Asked before the window
 * is made, because its title bar can't be changed afterwards. False when in doubt.
 */
export const keepsRoom = async (fetchPage: (url: string, init: { signal: AbortSignal }) => Promise<{ text(): Promise<string> }>, origin: string): Promise<boolean> => {
  try {
    const response = await fetchPage(`${origin}/`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return (await response.text()).includes(`name="${TITLE_AREA_MARK}"`);
  } catch {
    return false;
  }
};
