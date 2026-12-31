import { MAX_PICTURE_BYTES, MAX_PICTURES, MAX_PICTURES_BYTES } from '@orc/contracts';
import { addPictures, fileOf, readPicture, uploadOf, type ChosenPicture } from 'utils/pictures';
import { pngFile } from '../../testing/pictures';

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
    ['bytes', pngFile('large.png', 'image/png', MAX_PICTURE_BYTES + 1)],
    ['pixels', pngFile('wide.png', 'image/png', 24, 9000)],
  ])('should refuse a file for its %s', async (why, file) => {
    expect(await readPicture(file)).toBe(why);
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
    expect(result.problem).toBe(problem);
  });
});
