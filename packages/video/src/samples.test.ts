import { describe, expect, it } from 'vitest';
import { readTrack, type ReadPart } from './samples.ts';

const u32 = (...values: number[]): number[] => values.flatMap(value => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const ascii = (text: string): number[] => [...text].map(char => char.charCodeAt(0));
const box = (type: string, ...parts: number[][]): number[] => {
  const body = parts.flat();
  return [...u32(body.length + 8), ...ascii(type), ...body];
};
const zeros = (count: number): number[] => Array.from({ length: count }, () => 0);

const AVC = [1, 0x64, 0, 0x28, 0xff];
/** At 1,000 units a second. `tables` say where the pictures are. */
const movie = (tables: number[][], { matrix = [0x10000, 0, 0, 0, 0x10000], edits = [] as number[], more = [] as number[] } = {}): number[] =>
  box('moov',
    box('mvhd', u32(0, 0, 0, 1000, 0)),
    box('trak',
      box('tkhd', u32(0, 0, 0, 1, 0, 0), zeros(16), u32(...matrix), zeros(24)),
      edits,
      box('mdia',
        box('mdhd', u32(0, 0, 0, 1000, 0, 0)),
        box('hdlr', u32(0, 0), ascii('vide'), zeros(12)),
        box('minf', box('stbl', box('stsd', u32(0, 1), box('avc1', zeros(78), box('avcC', AVC))), ...tables)))),
    more);

const readerOf = (bytes: number[]): [ReadPart, number] => {
  const file = new Uint8Array(bytes);
  return [async (offset, length) => file.slice(offset, offset + length), file.length];
};
const read = (type: 'video/mp4' | 'video/webm', bytes: number[]) => readTrack(type, ...readerOf(bytes));

describe('readTrack of MP4', () => {
  const head = box('ftyp', ascii('isom'));
  /** Two chunks: three pictures, then one. The third shows before the second. */
  const tables = (first: number, second: number) => [
    box('stsz', u32(0, 0, 4, 10, 4, 3, 9)),
    box('stsc', u32(0, 2, 1, 3, 1, 2, 1, 1)),
    box('stco', u32(0, 2, first, second)),
    box('stts', u32(0, 1, 4, 40)),
    box('ctts', u32(0, 3, 1, 40, 1, 80, 2, 0)),
    box('stss', u32(0, 2, 1, 4)),
  ];

  it('finds each picture, when it shows and which stand on their own', async () => {
    const data = box('mdat', zeros(40));
    // Cameras begin at the first picture that shows, which is 40 later than the clock.
    const edits = box('edts', box('elst', u32(0, 1, 160, 40, 0x10000)));
    const track = await read('video/mp4', [...head, ...data, ...movie(tables(20, 37), { edits, matrix: [0, 0x10000, 0, -0x10000, 0] })]);

    expect(track).toMatchObject({ codec: 'avc1.640028', turn: 90 });
    expect([...track.description!]).toEqual(AVC);
    expect(track.samples).toEqual([
      { at: 0, offset: 20, size: 10, isKey: true },
      { at: 80_000, offset: 30, size: 4, isKey: false },
      { at: 40_000, offset: 34, size: 3, isKey: false },
      { at: 80_000, offset: 37, size: 9, isKey: true },
    ]);
  });

  it('reads one that was written while it was recorded', async () => {
    const start = [...head, ...movie([], { more: box('mvex', box('trex', u32(0, 1, 1, 50, 7, 0x10000))) })];
    // The first is a key by its own flags, and both have sizes of their own.
    const moof = box('moof', box('traf', box('tfhd', u32(0x20000, 1)), box('tfdt', u32(0, 500)), box('trun', u32(0x205, 2, 100, 0, 5, 6))));
    const { samples } = await read('video/mp4', [...start, ...moof, ...box('mdat', zeros(40))]);

    expect(samples).toEqual([
      { at: 500_000, offset: start.length + 100, size: 5, isKey: true },
      { at: 550_000, offset: start.length + 105, size: 6, isKey: false },
    ]);
  });

  it('refuses a broken one, and does not trust its counts', async () => {
    await expect(read('video/mp4', [...head, ...box('mdat', zeros(40))])).rejects.toThrow('table of contents');
    await expect(read('video/mp4', [...head, ...u32(0xffffffff), ...ascii('moov')])).rejects.toThrow('broken');
    await expect(read('video/mp4', [...head, ...movie([])])).rejects.toThrow('no pictures');
    // A billion pictures of one byte that are nowhere.
    const endless = [box('stsz', u32(0, 1, 1_000_000_000)), box('stsc', u32(0, 1, 1, 1_000_000_000, 1)), box('stco', u32(0, 1, 4_000_000_000)), box('stts', u32(0, 1, 1_000_000_000, 1))];
    await expect(read('video/mp4', [...head, ...movie(endless)])).rejects.toThrow('no pictures');
  });
});

describe('readTrack of WebM', () => {
  const element = (id: number[], body: number[]): number[] => [...id, 0x40 | (body.length >> 8), body.length & 255, ...body];
  const open = (id: number[]): number[] => [...id, 0x01, 255, 255, 255, 255, 255, 255, 255];
  const entry = (number: number, kind: number, codec: string) => element([0xae], [...element([0xd7], [number]), ...element([0x83], [kind]), ...element([0x86], ascii(codec))]);
  const tracks = (codec: string) => element([0x16, 0x54, 0xae, 0x6b], [...entry(1, 2, 'A_OPUS'), ...entry(2, 1, codec)]);
  const head = [...element([0x1a, 0x45, 0xdf, 0xa3], ascii('webm')), ...open([0x18, 0x53, 0x80, 0x67])];
  const cluster = (time: number) => [...open([0x1f, 0x43, 0xb6, 0x75]), ...element([0xe7], [time >> 8, time & 255])];

  it('finds the pictures in clusters that do not say how long they are', async () => {
    const start = [...head, ...tracks('V_VP9'), ...cluster(0), ...element([0xa3], [0x82, 0, 0, 0x80, 1, 2, 3])];
    const sound = element([0xa3], [0x81, 0, 0, 0x80, 9]);
    const group = element([0xa0], [...element([0xa1], [0x82, 0xff, 0xf6, 0, 5, 5]), ...element([0xfb], [1])]);
    const track = await read('video/webm', [...start, ...sound, ...cluster(1000), ...group]);

    expect(track).toMatchObject({ codec: 'vp09.00.51.08', turn: 0 });
    expect(track.samples).toEqual([
      { at: 0, offset: start.length - 3, size: 3, isKey: true },
      { at: 990_000, offset: expect.any(Number), size: 2, isKey: false },
    ]);
  });

  it('refuses a format it does not know and a file without pictures', async () => {
    await expect(read('video/webm', [...head, ...tracks('V_THEORA')])).rejects.toThrow('V_THEORA');
    await expect(read('video/webm', [...head, ...tracks('V_VP8')])).rejects.toThrow('no pictures');
    await expect(read('video/webm', head)).rejects.toThrow('no track');
  });
});
