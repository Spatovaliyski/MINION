/** 128 random bits as text. Not `randomUUID`, which some browsers offer on HTTPS only. */
export const randomKey = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
