import { MAX_VIDEO_MS } from '@orc/contracts';
import { videoOverview } from 'utils/videoOverview';

/** The first bytes of a WebM file. What follows is missing, so the decoder gives up and the browser's own player takes over. */
const WEBM = new Blob([Uint8Array.from('\x1a\x45\xdf\xa3\x9f\x42\x82\x84webm', char => char.charCodeAt(0))]);

/** jsdom plays nothing: this video is loaded at once, and is where it is told to go. `looks`: how bright it is at a time. */
const fakeVideo = ({ duration = 16, isBroken = false, looks = (_at: number): number => 0 } = {}) => {
  const proto = HTMLMediaElement.prototype;
  let length = duration;
  let now = 0;
  vi.spyOn(proto, 'src', 'set').mockImplementation(function (this: HTMLMediaElement) {
    queueMicrotask(() => this.dispatchEvent(new Event(isBroken ? 'error' : 'loadeddata')));
  });
  vi.spyOn(proto, 'duration', 'get').mockImplementation(() => length);
  vi.spyOn(proto, 'currentTime', 'set').mockImplementation(function (this: HTMLMediaElement, at) {
    now = at;
    length = Number.isFinite(length) ? length : 16;
    queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
  });
  vi.spyOn(proto, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1920);
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1080);
  const fillText = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, fillRect: vi.fn(), fillText, drawImage: vi.fn(), getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4).fill(looks(now)) }) } as unknown as CanvasRenderingContext2D;
  } as never);
  return fillText;
};
const overview = (signal = new AbortController().signal, onProgress?: (part: number) => void) => videoOverview(WEBM, { signal, ...(onProgress && { onProgress }) });
const momentsOf = (found: Awaited<ReturnType<typeof overview>>) => (typeof found === 'string' ? found : found.sheets.map(({ moments }) => moments));

beforeEach(() => {
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(new Blob(['x'])));
});
afterEach(() => vi.restoreAllMocks());

describe('videoOverview', () => {
  it('should show what changes, with its times, and a still video once', async () => {
    const written = fakeVideo({ looks: at => (at >= 7.3 && at < 7.4 ? 250 : at > 12 ? 120 : 0) });
    const parts: number[] = [];
    const found = await overview(undefined, part => parts.push(part));
    expect(found).toMatchObject({ durationMs: 16_000, width: 1920, height: 1080, everyMs: 100 });
    expect(momentsOf(found)).toEqual([[0, 7300, 7400, 12_100]]);
    expect(written.mock.calls.map(([text]) => text)).toEqual(['0:00.00', '0:07.30', '0:07.40', '0:12.10']);
    expect(parts).toEqual(parts.toSorted((a, b) => a - b));
    expect(parts.at(-1)).toBeGreaterThan(0.9);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');

    fakeVideo();
    expect(momentsOf(await overview())).toEqual([[0]]);
  });

  it('should take more sheets for a longer one, and find the length of a recording that does not say it', async () => {
    const busy = (at: number) => (Math.round(at * 10) * 37) % 251;
    fakeVideo({ duration: 300, looks: busy });
    expect((momentsOf(await overview()) as number[][]).map(moments => moments.length)).toEqual([9, 9, 9, 9]);
    fakeVideo({ duration: Infinity, looks: busy });
    expect(await overview()).toMatchObject({ durationMs: 16_000 });
  });

  it('should be refused when the browser cannot play it, when it is too long and when it is not wanted any more', async () => {
    fakeVideo({ isBroken: true });
    expect(await overview()).toBe('video');
    expect(await videoOverview(new Blob(['x']), { signal: new AbortController().signal })).toBe('video');
    fakeVideo({ duration: MAX_VIDEO_MS / 1000 + 1 });
    expect(await overview()).toBe('video_long');
    fakeVideo();
    expect(await overview(AbortSignal.abort())).toBe('video');
  });
});
