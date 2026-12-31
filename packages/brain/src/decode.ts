/** Null for a binary file. */
export function decodeText(bytes: Uint8Array): string | null {
  const [a, b] = bytes;
  // Some Windows tools still save source as UTF-16, which is full of zero bytes.
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.subarray(0, 8000).includes(0)) return null;
  const text = new TextDecoder().decode(bytes);
  // Old one-byte encodings give a few replacement characters, other data gives many.
  let bad = 0;
  const head = Math.min(text.length, 8000);
  for (let i = 0; i < head; i++) if (text.charCodeAt(i) === 0xfffd) bad++;
  return bad > head / 10 ? null : text;
}
