import { LOCAL_HOST_NAME } from '@orc/contracts';

/**
 * Whether what an agent wrote may become a link. Not to MINION's own name: a browser sends the cookies of a name to each of
 * its ports, so an agent's server on another port would be given this browser's access.
 */
export const isWebLink = (href: string | undefined): href is string => {
  if (!/^(https?:|mailto:)/i.test(href ?? '')) return false;
  try {
    const host = new URL(href!).hostname.replace(/\.$/, '');
    return host !== LOCAL_HOST_NAME && !host.endsWith(`.${LOCAL_HOST_NAME}`);
  } catch {
    return false;
  }
};
