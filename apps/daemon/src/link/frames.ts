import { LINK_FRAME } from '@orc/contracts';

const HEADER_BYTES = 5;
/** Somebody can send single bytes. Each would be kept as an object of its own, much larger than what it holds. */
const MAX_PIECES = 256;

export interface Frame {
  kind: number;
  body: Buffer;
}

export const frameOf = (kind: (typeof LINK_FRAME)[keyof typeof LINK_FRAME], body: Uint8Array): Buffer => {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32BE(body.length, 0);
  header[4] = kind;
  return Buffer.concat([header, body]);
};

export interface FrameReader {
  push(chunk: Buffer): void;
  /** The next whole one, or null. Throws as soon as a header names something that isn't accepted. */
  next(): Frame | null;
  /** Whether the beginning of one is waiting for the rest. */
  isPartial(): boolean;
}

/** Cuts a stream into frames. Keeps only what has arrived, whatever length was announced. */
export const createFrameReader = (accepts: (kind: number, length: number) => boolean): FrameReader => {
  let pieces: Buffer[] = [];
  let size = 0;
  let header: { kind: number; length: number } | null = null;

  const join = (): Buffer => {
    const whole = pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces);
    pieces = [whole];
    return whole;
  };
  const take = (length: number): Buffer => {
    const whole = join();
    pieces = whole.length > length ? [whole.subarray(length)] : [];
    size -= length;
    return whole.subarray(0, length);
  };

  return {
    push: chunk => {
      pieces.push(chunk);
      size += chunk.length;
      if (pieces.length > MAX_PIECES) join();
    },
    next: () => {
      if (!header) {
        if (size < HEADER_BYTES) return null;
        const bytes = take(HEADER_BYTES);
        const [kind, length] = [bytes[4]!, bytes.readUInt32BE(0)];
        if (!accepts(kind, length)) throw new Error(`A frame of kind ${kind} with ${length} bytes is not expected here`);
        header = { kind, length };
      }
      if (size < header.length) return null;
      const { kind, length } = header;
      header = null;
      return { kind, body: length === 0 ? Buffer.alloc(0) : take(length) };
    },
    isPartial: () => header !== null || size > 0,
  };
};
