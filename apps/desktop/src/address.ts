/** What to open for another computer's MINION: the page, and the site the window stays on. */
export interface Address {
  origin: string;
  /** The pairing link when one was pasted, else the front page. */
  startUrl: string;
}

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

const isThisComputer = (hostname: string): boolean => hostname === '127.0.0.1' || hostname === 'localhost' || hostname.endsWith('.localhost');

/**
 * Reads what somebody typed or pasted: a host name, an address or a whole pairing link.
 * Null when it can't be opened safely. Plain HTTP is only for this computer: over a network
 * whoever listens could read the device's cookie and give orders to the agents.
 */
export const parseAddress = (text: string): Address | null => {
  const trimmed = text.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(HAS_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isThisComputer(url.hostname))) return null;
  if (url.username !== '' || url.password !== '') return null;
  const isPairing = url.pathname === '/pair' && url.hash.startsWith('#code=');
  return { origin: url.origin, startUrl: isPairing ? url.href : `${url.origin}/` };
};

/** Whether the window may go there itself. Everything else belongs in the browser. */
export const isWithin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
};

export const isWebLink = (url: string): boolean => /^https?:\/\//i.test(url);
