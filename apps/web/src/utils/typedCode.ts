import { linkCodeSchema, pairingNumberSchema, typedCodeSchema } from '@orc/contracts';

/** Takes a code the way people type it: small letters, spaces, or without the dash. Null when it can't be one. */
export const typedCode = (text: string): string | null => {
  const plain = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const code = `${plain.slice(0, 4)}-${plain.slice(4)}`;
  return typedCodeSchema.safeParse(code).success ? code : null;
};

/** The same for the longer code that links another computer. */
export const typedLinkCode = (text: string): string | null => {
  const code = (text.toUpperCase().replace(/[^A-Z0-9]/g, '').match(/.{1,4}/g) ?? []).join('-');
  return linkCodeSchema.safeParse(code).success ? code : null;
};

/** The six digits that are compared while linking, also when typed with the space they are shown with. */
export const typedNumber = (text: string): string | null => {
  const digits = text.replace(/[\s-]/g, '');
  return pairingNumberSchema.safeParse(digits).success ? digits : null;
};

/**
 * Whether this page came through the home network address. That one is HTTPS with a port, while
 * the PC itself uses plain HTTP and a phone comes through a name without a port.
 */
export const isHomeAddress = ({ protocol, port }: Pick<Location, 'protocol' | 'port'>): boolean => protocol === 'https:' && port !== '';
