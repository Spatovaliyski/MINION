import { MAX_PICTURE_BYTES, MAX_PICTURES, MAX_PICTURES_BYTES } from '@orc/contracts';
import { addPictures, attachedOf, attachedPictures, fileOf, keptOf, readPicture, storedPictures, uploadOf, videoProblem, type ChosenPicture } from 'utils/pictures';
import { pngFile, videoFile } from '../../testing/pictures';

const chosen = (bytes = 1): ChosenPicture => ({ id: `${Math.random()}`, url: 'data:image/png;base64,AA==', bytes });

describe('readPicture', () => {
  it('should read a picture by its content, whatever it is called', async () => {
    const file = pngFile('notes.txt', 'text/plain');
    const picture = (await readPicture(file)) as ChosenPicture;
    expect(picture).toMatchObject({ bytes: file.size, url: expect.stringMatching(/^data:image\/png;base64,iVBORw0K/) });
    expect(uploadOf(picture)).toMatch(/^iVBORw0K/);
  });

  it('should make a picture smaller that is only too large, such as a photo of a phone', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 8000, height: 6000, close: () => {} }));
    const context = { fillRect: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(pngFile()));

    const picture = await readPicture(pngFile('photo.png', 'image/png', MAX_PICTURE_BYTES + 1));

    expect(picture).toMatchObject({ bytes: pngFile().size });
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2576, 1932);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['type', new File(['<svg/>'], 'a.png', { type: 'image/png' })],
    ['type', new File([new Uint8Array(MAX_PICTURE_BYTES + 1)], 'clip.mp4', { type: '' })],
    ['bytes', pngFile('large.png', 'image/png', MAX_PICTURE_BYTES + 1)],
    ['pixels', pngFile('wide.png', 'image/png', 24, 9000)],
  ])('should refuse a file for its %s', async (why, file) => {
    expect(await readPicture(file)).toBe(why);
  });
});

describe('videoProblem', () => {
  it('should go by what the file holds', async () => {
    expect(await videoProblem(videoFile('a.txt'))).toBeNull();
    expect(await videoProblem(pngFile('clip.mp4', 'video/mp4', 100))).toBe('video');
    expect(await videoProblem(new File([], 'clip.mp4'))).toBe('video');
  });
});

describe('the sheets of a stored video', () => {
  const sheet = (id: string, moments: number[]) => ({ id, type: 'image/jpeg' as const, bytes: 5, video: { id: 'v', durationMs: 9_000, moments } });
  const stored = [{ id: 'a', type: 'image/png' as const, bytes: 1 }, sheet('s1', [0, 1_000]), sheet('s2', [5_000])];

  it('should be one thing to look at, to keep and to take off', () => {
    const [, video] = storedPictures(stored);
    expect(video).toMatchObject({ id: 'v', video: { durationMs: 9_000, progress: null } });
    expect(video!.video!.sheets).toEqual([expect.stringContaining('s1'), expect.stringContaining('s2')]);

    const attached = attachedPictures(stored);
    expect(attached).toHaveLength(2);
    expect(keptOf(attached)).toEqual(['a', 's1', 's2']);
    expect(attachedOf(attached)).toEqual({});
    expect(keptOf(attached.slice(0, 1))).toEqual(['a']);
  });
});

describe('fileOf', () => {
  it('should make a file of what was handed over in base64', async () => {
    const file = fileOf(btoa('abc'), 'image/png');
    expect(file).toMatchObject({ size: 3, type: 'image/png' });
  });
});

describe('addPictures', () => {
  it.each([
    ['nothing', [chosen()], [chosen()], 2, null],
    ['one that was refused', [], ['type' as const, chosen()], 1, 'type'],
    ['too many', Array.from({ length: MAX_PICTURES }, () => chosen()), [chosen()], MAX_PICTURES, 'count'],
    ['too much together', [chosen(MAX_PICTURES_BYTES)], [chosen()], 1, 'total'],
  ])('should say what was left out: %s', (_, current, added, count, problem) => {
    const result = addPictures(current, added);
    expect(result.pictures).toHaveLength(count);
    expect(result.problems.find(Boolean) ?? null).toBe(problem);
  });
});
