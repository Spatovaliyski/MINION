/**
 * Whether an address may be handed to `git clone`. Git also takes local paths, and "name::rest"
 * makes it start the program git-remote-<name> with that rest, so only the address of a server over
 * one of its own protocols passes. A password or token never does: Git would write it into the
 * clone's configuration.
 */
const NAME = String.raw`[\p{L}\p{N}_][\p{L}\p{N}._+-]*`;
const HOST = String.raw`(?:\[[0-9a-fA-F:.]+\]|[\p{L}\p{N}][\p{L}\p{N}._-]*)`;

const URL_PARTS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i;
const AUTHORITY = new RegExp(`^(?:(${NAME})@)?${HOST}(?::\\d{1,5})?$`, 'u');
/** `user@host:path`, which is SSH. A host of one letter would be a drive of Windows. */
const SHORT = new RegExp(`^(?:${NAME}@)?[\\p{L}\\p{N}][\\p{L}\\p{N}._-]+:(?![:-]).+$`, 'u');

export const cloneAddressProblem = (address: string): 'address' | 'credentials' | null => {
  // A dash would make it an option. A backslash is a Windows path, or hides what the host is.
  if (address.startsWith('-') || /[\s\p{Cc}\\]/u.test(address)) return 'address';
  if (/^[^/:]*::/.test(address)) return 'address';

  const url = URL_PARTS.exec(address);
  if (!url) {
    if (/^[^/]*:[^/]*@/.test(address)) return 'credentials';
    return SHORT.test(address) ? null : 'address';
  }
  const [, written = '', authority = '', rest = ''] = url;
  const scheme = written.toLowerCase();
  if (!['https', 'http', 'ssh', 'git'].includes(scheme)) return 'address';
  const user = authority.slice(0, Math.max(0, authority.lastIndexOf('@')));
  // Over the web a name alone is often a token. SSH needs the name, but never a password.
  if (authority.includes('@') && (scheme !== 'ssh' || user.includes(':'))) return 'credentials';
  if (!AUTHORITY.test(authority) || /[?#]/.test(rest) || !/^\/./.test(rest)) return 'address';
  return null;
};
