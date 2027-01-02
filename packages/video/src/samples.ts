/**
 * Finds the pictures of a video in its file, so that they can be decoded one after the other, much faster than a browser
 * plays them. Knows what phones, cameras, screen recorders and browsers write. For anything else it throws, and the
 * browser's own player takes over. The file is as little trusted as the web: nothing here follows a length beyond the file.
 */
import type { VideoType } from '@orc/contracts';

export interface Sample {
  /** When it shows, in microseconds. They are in the order in which they have to be decoded. */
  at: number;
  offset: number;
  size: number;
  isKey: boolean;
}

export interface Track {
  codec: string;
  /** What the decoder needs to know besides the pictures. */
  description: Uint8Array<ArrayBuffer> | null;
  /** How far the picture has to be turned to the right, as a phone that was held upright says it. */
  turn: 0 | 90 | 180 | 270;
  samples: Sample[];
}

/** Reads a part of the file. Shorter at its end. */
export type ReadPart = (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;

/** More than thirty minutes have at any usual rate. */
const MAX_SAMPLES = 500_000;
const MAX_HEADER_BYTES = 64 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;

const unreadable = (why: string) => new Error(`This video file is not understood: ${why}`);

/** Reads ahead, because most parts that are asked for are a few bytes long and close together. */
export const readAhead = (read: ReadPart, size: number, chunkBytes = CHUNK_BYTES) => {
  let from = 0;
  let held: Uint8Array<ArrayBuffer> = new Uint8Array();
  return {
    size,
    at: async (offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> => {
      if (offset < from || offset + length > from + held.length) {
        held = await read(offset, Math.min(size - offset, Math.max(length, chunkBytes)));
        from = offset;
      }
      return held.subarray(offset - from, offset - from + length);
    },
  };
};
type Source = ReturnType<typeof readAhead>;

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const hex = (value: number): string => value.toString(16).padStart(2, '0');

const avcCodec = (config: Uint8Array): string => `avc1.${hex(config[1] ?? 0)}${hex(config[2] ?? 0)}${hex(config[3] ?? 0)}`;

const hevcCodec = (config: Uint8Array): string => {
  const view = viewOf(config);
  const first = view.getUint8(1);
  let flags = view.getUint32(2);
  let turned = 0;
  for (let i = 0; i < 32; i++, flags >>>= 1) turned = (turned * 2 + (flags & 1)) >>> 0;
  const limits = [6, 7, 8, 9, 10, 11].map(i => view.getUint8(i));
  while (limits.at(-1) === 0) limits.pop();
  return ['hvc1', `${['', 'A', 'B', 'C'][first >> 6]}${first & 31}`, turned.toString(16), `${first & 32 ? 'H' : 'L'}${view.getUint8(12)}`, ...limits.map(limit => limit.toString(16).toUpperCase())].join('.');
};

const two = (value: number): string => String(value).padStart(2, '0');
const av1Codec = (config: Uint8Array): string => {
  const [, levels = 0, rest = 0] = config;
  const depth = rest & 0x40 ? (rest & 0x20 ? 12 : 10) : 8;
  return `av01.${levels >> 5}.${two(levels & 31)}${rest & 0x80 ? 'H' : 'M'}.${two(depth)}`;
};

// MP4 and MOV -------------------------------------------------------------

interface Box {
  type: string;
  body: Uint8Array<ArrayBuffer>;
}

const boxesIn = (bytes: Uint8Array<ArrayBuffer>): Box[] => {
  const view = viewOf(bytes);
  const boxes: Box[] = [];
  for (let at = 0; at + 8 <= bytes.length; ) {
    const short = view.getUint32(at);
    const head = short === 1 ? 16 : 8;
    if (at + head > bytes.length) break;
    const size = short === 1 ? Number(view.getBigUint64(at + 8)) : short === 0 ? bytes.length - at : short;
    if (size < head || at + size > bytes.length) break;
    boxes.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), body: bytes.subarray(at + head, at + size) });
    at += size;
  }
  return boxes;
};
const boxAt = (bytes: Uint8Array<ArrayBuffer> | null, ...path: string[]): Uint8Array<ArrayBuffer> | null =>
  path.reduce<Uint8Array<ArrayBuffer> | null>((inside, type) => inside && (boxesIn(inside).find(box => box.type === type)?.body ?? null), bytes);

/** The numbers of a table whose rows have so many of them, 32 bits each, after a version and a count. */
const rowsOf = (body: Uint8Array | null, columns: number, skip = 4): DataView & { rows: number } => {
  const view = body ? viewOf(body) : new DataView(new ArrayBuffer(8));
  const count = body && body.length >= skip + 4 ? view.getUint32(skip) : 0;
  const rest = new DataView(view.buffer, view.byteOffset + skip + 4, Math.max(0, view.byteLength - skip - 4));
  return Object.assign(rest, { rows: Math.min(count, columns === 0 ? count : Math.floor(rest.byteLength / (4 * columns))) });
};

interface Mp4Track extends Omit<Track, 'samples'> {
  id: number;
  timescale: number;
  /** What the times of the pictures have to be moved by, in units of the track. */
  shift: number;
  tables: Uint8Array<ArrayBuffer>;
}

const codecOf = (entry: Box): Pick<Track, 'codec' | 'description'> => {
  // What every kind of video entry starts with.
  const inside = entry.body.subarray(78);
  const config = (type: string) => {
    const found = boxAt(inside, type);
    if (!found) throw unreadable(`${entry.type} without ${type}`);
    return found;
  };
  switch (entry.type) {
    case 'avc1':
    case 'avc3': {
      const description = config('avcC');
      return { codec: avcCodec(description), description };
    }
    case 'hvc1':
    case 'hev1': {
      const description = config('hvcC');
      return { codec: hevcCodec(description), description };
    }
    case 'vp08':
      return { codec: 'vp8', description: null };
    case 'vp09': {
      const [, , , , profile = 0, level = 10, depth = 0x80] = config('vpcC');
      return { codec: `vp09.${two(profile)}.${two(level)}.${two(depth >> 4)}`, description: null };
    }
    case 'av01':
      return { codec: av1Codec(config('av1C')), description: null };
    default:
      throw unreadable(`the format ${entry.type}`);
  }
};

const turnOf = (header: Uint8Array): Track['turn'] => {
  const view = viewOf(header);
  const at = view.getUint8(0) === 1 ? 52 : 40;
  const [a, b] = [Math.sign(view.getInt32(at)), Math.sign(view.getInt32(at + 4))];
  return a < 0 ? 180 : b > 0 ? 90 : b < 0 ? 270 : 0;
};

const trackIn = (moov: Uint8Array<ArrayBuffer>): Mp4Track => {
  const isVideo = (trak: Uint8Array<ArrayBuffer>) => {
    const handler = boxAt(trak, 'mdia', 'hdlr');
    return handler !== null && String.fromCharCode(...handler.subarray(8, 12)) === 'vide';
  };
  const trak = boxesIn(moov).find(({ type, body }) => type === 'trak' && isVideo(body))?.body ?? null;
  const [header, media, tables] = [boxAt(trak, 'tkhd'), boxAt(trak, 'mdia', 'mdhd'), boxAt(trak, 'mdia', 'minf', 'stbl')];
  const entry = boxesIn(boxAt(tables, 'stsd')?.subarray(8) ?? new Uint8Array())[0];
  if (!header || !media || !tables || !entry) throw unreadable('it has no track with pictures');
  const isLong = media[0] === 1;
  const timescale = viewOf(media).getUint32(isLong ? 20 : 12);
  const id = viewOf(header).getUint32(header[0] === 1 ? 20 : 12);
  if (timescale === 0) throw unreadable('its clock stands still');

  // Where the track begins: cameras cut off the first pictures, or start the track later than the sound.
  const movie = boxAt(moov, 'mvhd');
  const movieScale = movie ? viewOf(movie).getUint32(movie[0] === 1 ? 20 : 12) : 0;
  const list = boxAt(trak, 'edts', 'elst');
  let shift = 0;
  if (list && movieScale > 0) {
    const view = viewOf(list);
    const wide = list[0] === 1;
    const row = wide ? 20 : 12;
    for (let i = 0; i < view.getUint32(4) && 8 + (i + 1) * row <= list.length; i++) {
      const at = 8 + i * row;
      const length = wide ? Number(view.getBigUint64(at)) : view.getUint32(at);
      const start = wide ? Number(view.getBigInt64(at + 8)) : view.getInt32(at + 4);
      if (start === -1) shift += (length / movieScale) * timescale;
      else {
        shift -= start;
        break;
      }
    }
  }
  return { ...codecOf(entry), id, timescale, shift, turn: turnOf(header), tables };
};

const samplesOfTables = ({ tables, timescale, shift }: Mp4Track): Sample[] => {
  const [sizes, chunks, durations, shifts, keys] = [boxAt(tables, 'stsz'), rowsOf(boxAt(tables, 'stsc'), 3), rowsOf(boxAt(tables, 'stts'), 2), rowsOf(boxAt(tables, 'ctts'), 2), boxAt(tables, 'stss')];
  if (!sizes) return [];
  const fixed = viewOf(sizes).getUint32(4);
  const each = rowsOf(sizes, fixed === 0 ? 1 : 0, 8);
  const isWide = boxAt(tables, 'co64') !== null;
  const offsets = rowsOf(boxAt(tables, isWide ? 'co64' : 'stco'), isWide ? 2 : 1);
  const keyRows = rowsOf(keys, 1);
  const keyPlaces = new Set(Array.from({ length: keyRows.rows }, (_, i) => keyRows.getUint32(i * 4) - 1));
  const count = Math.min(each.rows, MAX_SAMPLES);

  const samples: Sample[] = [];
  let time = 0;
  let [durationRow, durationLeft] = [0, durations.rows > 0 ? durations.getUint32(0) : 0];
  let [shiftRow, shiftLeft] = [0, shifts.rows > 0 ? shifts.getUint32(0) : 0];
  for (let chunk = 0, row = 0; chunk < offsets.rows && samples.length < count; chunk++) {
    while (row + 1 < chunks.rows && chunks.getUint32((row + 1) * 12) <= chunk + 1) row++;
    let offset = isWide ? Number(offsets.getBigUint64(chunk * 8)) : offsets.getUint32(chunk * 4);
    const inChunk = chunks.rows > 0 ? chunks.getUint32(row * 12 + 4) : 0;
    for (let i = 0; i < inChunk && samples.length < count; i++) {
      const place = samples.length;
      while (durationLeft === 0 && durationRow + 1 < durations.rows) durationLeft = durations.getUint32(++durationRow * 8);
      while (shiftLeft === 0 && shiftRow + 1 < shifts.rows) shiftLeft = shifts.getUint32(++shiftRow * 8);
      const size = fixed || each.getUint32(place * 4);
      const later = shiftLeft > 0 ? shifts.getInt32(shiftRow * 8 + 4) : 0;
      samples.push({ at: Math.round(((time + later + shift) / timescale) * 1e6), offset, size, isKey: keys === null || keyPlaces.has(place) });
      offset += size;
      time += durationLeft > 0 ? durations.getUint32(durationRow * 8 + 4) : 0;
      if (durationLeft > 0) durationLeft--;
      if (shiftLeft > 0) shiftLeft--;
    }
  }
  return samples;
};

interface Defaults {
  duration: number;
  size: number;
  flags: number;
}
const NOT_A_KEY = 0x10000;

/** One part of a file that was written while it was recorded. `clock`: where the next one goes on that doesn't say it. */
const samplesOfFragment = (moof: Uint8Array<ArrayBuffer>, moofAt: number, track: Mp4Track, defaults: Defaults, clock: number, samples: Sample[]): number => {
  let time = clock;
  for (const { type, body: traf } of boxesIn(moof)) {
    const header = type === 'traf' ? boxAt(traf, 'tfhd') : null;
    if (!header || viewOf(header).getUint32(4) !== track.id) continue;
    const view = viewOf(header);
    const flags = view.getUint32(0) & 0xffffff;
    let at = 8;
    const next = (flag: number, bytes: number, usual: number): number => {
      if (!(flags & flag)) return usual;
      const value = bytes === 8 ? Number(view.getBigUint64(at)) : view.getUint32(at);
      at += bytes;
      return value;
    };
    const base = next(0x1, 8, moofAt);
    next(0x2, 4, 0);
    const own: Defaults = { duration: next(0x8, 4, defaults.duration), size: next(0x10, 4, defaults.size), flags: next(0x20, 4, defaults.flags) };
    const decodeTime = boxAt(traf, 'tfdt');
    if (decodeTime) time = decodeTime[0] === 1 ? Number(viewOf(decodeTime).getBigUint64(4)) : viewOf(decodeTime).getUint32(4);

    let offset = base;
    for (const { body } of boxesIn(traf).filter(box => box.type === 'trun')) {
      const run = viewOf(body);
      const has = run.getUint32(0) & 0xffffff;
      const count = run.getUint32(4);
      let place = 8;
      if (has & 0x1) offset = base + run.getInt32((place += 4) - 4);
      const first = has & 0x4 ? run.getUint32((place += 4) - 4) : null;
      const row = 4 * [0x100, 0x200, 0x400, 0x800].filter(flag => has & flag).length;
      for (let i = 0; i < count && place + row <= body.length && samples.length < MAX_SAMPLES; i++) {
        const value = (flag: number, usual: number) => (has & flag ? run.getUint32((place += 4) - 4) : usual);
        const duration = value(0x100, own.duration);
        const size = value(0x200, own.size);
        const sampleFlags = value(0x400, i === 0 && first !== null ? first : own.flags);
        const later = value(0x800, 0) | 0;
        samples.push({ at: Math.round(((time + later + track.shift) / track.timescale) * 1e6), offset, size, isKey: (sampleFlags & NOT_A_KEY) === 0 });
        offset += size;
        time += duration;
      }
    }
  }
  return time;
};

const readMp4 = async (source: Source): Promise<Track> => {
  let track: Mp4Track | null = null;
  let defaults: Defaults = { duration: 0, size: 0, flags: 0 };
  let clock = 0;
  const samples: Sample[] = [];
  const waiting: { at: number; body: Uint8Array<ArrayBuffer> }[] = [];
  for (let at = 0; at + 8 <= source.size && samples.length < MAX_SAMPLES; ) {
    const head = viewOf(await source.at(at, Math.min(16, source.size - at)));
    const short = head.getUint32(0);
    const type = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
    const headSize = short === 1 ? 16 : 8;
    const size = short === 1 && head.byteLength >= 16 ? Number(head.getBigUint64(8)) : short === 0 ? source.size - at : short;
    if (size < headSize) break;
    if (type === 'moov' || type === 'moof') {
      if (size > MAX_HEADER_BYTES || at + size > source.size) throw unreadable('its table of contents is broken');
      // A copy: what is read ahead is overwritten by what comes next.
      const body = (await source.at(at + headSize, size - headSize)).slice();
      if (type === 'moof') waiting.push({ at, body });
      else {
        track = trackIn(body);
        for (const sample of samplesOfTables(track)) samples.push(sample);
        const usual = boxesIn(boxAt(body, 'mvex') ?? new Uint8Array()).find(box => box.type === 'trex' && viewOf(box.body).getUint32(4) === track!.id)?.body;
        if (usual) defaults = { duration: viewOf(usual).getUint32(12), size: viewOf(usual).getUint32(16), flags: viewOf(usual).getUint32(20) };
      }
    }
    if (track) for (const part of waiting.splice(0)) clock = samplesOfFragment(part.body, part.at, track, defaults, clock, samples);
    at += size;
  }
  if (!track) throw unreadable('it has no table of contents');
  return { codec: track.codec, description: track.description, turn: track.turn, samples };
};

// WebM and MKV ------------------------------------------------------------

const ID = {
  segment: 0x18538067, info: 0x1549a966, scale: 0x2ad7b1, tracks: 0x1654ae6b, entry: 0xae, number: 0xd7, kind: 0x83, codec: 0x86, config: 0x63a2,
  cluster: 0x1f43b675, time: 0xe7, simple: 0xa3, group: 0xa0, block: 0xa1, reference: 0xfb,
} as const;
/** Opened instead of skipped. What is inside them comes as if it stood beside them, which also works for those that don't say how long they are. */
const OPENED: ReadonlySet<number> = new Set([ID.segment, ID.cluster]);

/** How many bytes a number takes, from the first one. */
const lengthOf = (first: number): number => Math.clz32(first) - 23;

interface Element {
  id: number;
  /** Null: not known, as while it is recorded. */
  size: number | null;
  head: number;
}

const elementAt = (bytes: Uint8Array, at: number): Element | null => {
  const idLength = lengthOf(bytes[at] ?? 0);
  const sizeLength = lengthOf(bytes[at + idLength] ?? 0);
  if (idLength > 4 || sizeLength > 8 || at + idLength + sizeLength > bytes.length) return null;
  let id = 0;
  for (let i = 0; i < idLength; i++) id = id * 256 + bytes[at + i]!;
  let size = bytes[at + idLength]! & (0xff >> sizeLength);
  let isUnknown = size === 0xff >> sizeLength;
  for (let i = 1; i < sizeLength; i++) {
    const byte = bytes[at + idLength + i]!;
    isUnknown &&= byte === 0xff;
    size = size * 256 + byte;
  }
  return { id, size: isUnknown ? null : size, head: idLength + sizeLength };
};

const childrenOf = (bytes: Uint8Array<ArrayBuffer>): { id: number; body: Uint8Array<ArrayBuffer> }[] => {
  const children: { id: number; body: Uint8Array<ArrayBuffer> }[] = [];
  for (let at = 0; at < bytes.length; ) {
    const element = elementAt(bytes, at);
    if (!element || element.size === null || at + element.head + element.size > bytes.length) break;
    children.push({ id: element.id, body: bytes.subarray(at + element.head, at + element.head + element.size) });
    at += element.head + element.size;
  }
  return children;
};
const numberIn = (bytes: Uint8Array | undefined, usual: number): number => (bytes ? bytes.reduce((sum, byte) => sum * 256 + byte, 0) : usual);

const webmCodec = (name: string, config: Uint8Array<ArrayBuffer> | null): Pick<Track, 'codec' | 'description'> => {
  const needed = () => {
    if (!config) throw unreadable(`${name} without its setup`);
    return config;
  };
  switch (name) {
    case 'V_VP8':
      return { codec: 'vp8', description: null };
    case 'V_VP9':
      return { codec: 'vp09.00.51.08', description: null };
    case 'V_AV1':
      return { codec: config ? av1Codec(config) : 'av01.0.13M.08', description: null };
    case 'V_MPEG4/ISO/AVC':
      return { codec: avcCodec(needed()), description: needed() };
    case 'V_MPEGH/ISO/HEVC':
      return { codec: hevcCodec(needed()), description: needed() };
    default:
      throw unreadable(`the format ${name}`);
  }
};

const readWebm = async (source: Source): Promise<Track> => {
  let scale = 1_000_000;
  let track: (Pick<Track, 'codec' | 'description'> & { number: number }) | null = null;
  let clusterTime = 0;
  const samples: Sample[] = [];

  /** A block: the number of its track, its time after that of the cluster, flags, then the picture. */
  const add = (block: Uint8Array, offset: number, size: number, isKey: boolean | null): void => {
    const length = lengthOf(block[0] ?? 0);
    if (!track || length > 4 || block.length < length + 3) return;
    let number = block[0]! & (0xff >> length);
    for (let i = 1; i < length; i++) number = number * 256 + block[i]!;
    if (number !== track.number) return;
    const view = viewOf(block);
    const flags = view.getUint8(length + 2);
    if (flags & 0x06) throw unreadable('several pictures in one block');
    samples.push({ at: Math.round(((clusterTime + view.getInt16(length)) * scale) / 1000), offset: offset + length + 3, size: size - length - 3, isKey: isKey ?? (flags & 0x80) !== 0 });
  };

  for (let at = 0; at < source.size && samples.length < MAX_SAMPLES; ) {
    const element = elementAt(await source.at(at, Math.min(12, source.size - at)), 0);
    if (!element) break;
    const { id, size, head } = element;
    at += head;
    if (OPENED.has(id)) continue;
    // One that was cut off by a crash: what came before it is fine.
    if (size === null || at + size > source.size) break;
    if (id === ID.time) clusterTime = numberIn(await source.at(at, size), 0);
    else if (id === ID.simple) add(await source.at(at, Math.min(size, 12)), at, size, null);
    else if (id === ID.group && size <= MAX_HEADER_BYTES) {
      const group = await source.at(at, size);
      const children = childrenOf(group);
      const block = children.find(child => child.id === ID.block)?.body;
      if (block) add(block, at + (block.byteOffset - group.byteOffset), block.length, !children.some(child => child.id === ID.reference));
    } else if ((id === ID.info || id === ID.tracks) && size <= MAX_HEADER_BYTES) {
      const children = childrenOf((await source.at(at, size)).slice());
      if (id === ID.info) scale = numberIn(children.find(child => child.id === ID.scale)?.body, scale);
      for (const entry of id === ID.tracks && track === null ? children : ([] as typeof children)) {
        const parts: ReadonlyMap<number, Uint8Array<ArrayBuffer>> = new Map(childrenOf(entry.body).map(part => [part.id, part.body]));
        if (entry.id !== ID.entry || numberIn(parts.get(ID.kind), 0) !== 1) continue;
        const name = String.fromCharCode(...(parts.get(ID.codec) ?? [])).replace(/\0+$/, '');
        track = { number: numberIn(parts.get(ID.number), 0), ...webmCodec(name, parts.get(ID.config) ?? null) };
        break;
      }
    }
    at += size;
  }
  if (!track) throw unreadable('it has no track with pictures');
  return { codec: track.codec, description: track.description, turn: 0, samples };
};

/** Throws for a file that isn't understood, or that has no pictures. */
export const readTrack = async (type: VideoType, read: ReadPart, size: number): Promise<Track> => {
  const source = readAhead(read, size);
  const track = type === 'video/mp4' || type === 'video/quicktime' ? await readMp4(source) : await readWebm(source);
  const samples = track.samples.filter(sample => sample.size > 0 && sample.offset + sample.size <= size);
  if (!samples.some(({ isKey }) => isKey)) throw unreadable('it has no pictures');
  return { ...track, samples };
};
