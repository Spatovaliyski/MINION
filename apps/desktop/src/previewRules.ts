/** What the preview of the owner's app may do. The page in it is treated like any page of the web. */
import { LOOPBACK } from '@orc/contracts';

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** Enough to tell which page it was. An address can be made as long as a page likes. */
const SHOWN_ADDRESS_CHARS = 200;

const parse = (text: string): URL | null => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

const isWeb = (url: URL): boolean => url.protocol === 'http:' || url.protocol === 'https:';

/**
 * Reads what the owner typed as the address of their app. A dev server speaks plain HTTP, so that
 * is what a missing scheme means. Null for anything but a web page, and for a name with a password.
 */
export const parsePreviewAddress = (text: string): string | null => {
  const trimmed = text.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return null;
  const url = parse(HAS_SCHEME.test(trimmed) ? trimmed : `http://${trimmed}`);
  return url && isWeb(url) && url.username === '' && url.password === '' ? url.href : null;
};

const portOf = (url: URL): string => url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? '443' : '80');

/** Whether an address leads to the MINION that the window shows, by whatever name. */
export const isMinionAddress = (address: string, minionOrigin: string): boolean => {
  const url = parse(address);
  const minion = parse(minionOrigin);
  if (!url || !minion || portOf(url) !== portOf(minion)) return false;
  return url.hostname === minion.hostname || (LOOPBACK.test(url.hostname) && LOOPBACK.test(minion.hostname));
};

/** Every request of the previewed page. It has no cookie of MINION, and it gets no way to knock there either. */
export const mayRequest = (address: string, minionOrigin: string): boolean => /^(https?|wss?|data|blob):/i.test(address) && !isMinionAddress(address, minionOrigin);

/** Every request of a page that an agent looks at. It stays on this computer, so that an agent without the internet doesn't get out through it, and away from MINION. */
export const mayLook = (address: string, ownPorts: readonly number[]): boolean => {
  if (/^(data|blob):/i.test(address)) return true;
  const url = parse(address);
  return url !== null && /^(https?|wss?):$/.test(url.protocol) && LOOPBACK.test(url.hostname) && !ownPorts.includes(Number(portOf(url)));
};

/** Where the page may go by itself. A frame inside it may also hold what never leaves the page. */
export const mayNavigate = (address: string, isMainFrame: boolean, minionOrigin: string): boolean => {
  if (!isMainFrame && /^(about|data|blob):/i.test(address)) return true;
  const url = parse(address);
  return url !== null && isWeb(url) && !isMinionAddress(address, minionOrigin);
};

/** The page's address as it goes into the message: without query and fragment, which can hold tokens. */
export const shownAddress = (address: string): string => {
  const url = parse(address);
  if (!url) return '';
  const shown = `${url.origin}${url.pathname}`;
  return shown.length > SHOWN_ADDRESS_CHARS ? `${shown.slice(0, SHOWN_ADDRESS_CHARS)}…` : shown;
};
