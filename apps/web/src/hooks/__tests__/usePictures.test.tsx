import { MAX_PICTURES, MAX_VIDEO_BYTES, OrcError } from '@orc/contracts';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { DraftsProvider, useCarryDraft } from 'hooks/useDraft';
import { usePictures } from 'hooks/usePictures';
import { attachedOf, isPreparing } from 'utils/pictures';
import { videoOverview } from 'utils/videoOverview';
import { pngFile, videoFile } from '../../testing/pictures';

const addToast = vi.fn();
vi.mock('hooks/useToast', () => ({ useToast: () => ({ addToast }) }));
vi.mock('utils/videoOverview', () => ({ videoOverview: vi.fn() }));
const upload = vi.fn();
const discard = vi.fn(async () => {});
vi.mock('services/Videos', () => ({ VideosService: class { upload = upload; discard = discard; } }));

const wrapper = ({ children }: { children: React.ReactNode }) => <DraftsProvider>{children}</DraftsProvider>;
const setup = () => renderHook(() => usePictures('a', 'p'), { wrapper });
const paste = (files: File[], text = '') => ({ clipboardData: { files, getData: () => text }, preventDefault: vi.fn() }) as unknown as React.ClipboardEvent;
const drop = (files: File[]) => ({ dataTransfer: { files, types: files.length > 0 ? ['Files'] : ['text/plain'] }, preventDefault: vi.fn() }) as unknown as React.DragEvent;

describe('usePictures', () => {
  beforeEach(() => addToast.mockReset());

  it('should attach what is picked, pasted or dropped, and take it off again', async () => {
    const { result } = setup();
    await act(() => result.current.add([pngFile()]));
    const pasted = paste([pngFile()]);
    act(() => result.current.target.onPaste(pasted));
    const dropped = drop([pngFile()]);
    act(() => result.current.target.onDrop(dropped));
    await waitFor(() => expect(result.current.pictures).toHaveLength(3));
    expect(pasted.preventDefault).toHaveBeenCalled();
    expect(dropped.preventDefault).toHaveBeenCalled();

    act(() => result.current.remove(result.current.pictures[0]!));
    expect(result.current.pictures).toHaveLength(2);
    act(() => result.current.sent([result.current.pictures[0]!]));
    expect(result.current.pictures).toHaveLength(1);
    expect(addToast).not.toHaveBeenCalled();
  });

  it('should attach copied files that come with their names as text, as from macOS', async () => {
    const { result } = setup();
    const copied = paste([pngFile('a.png'), pngFile('b.png')], 'a.png\rb.png');
    act(() => result.current.target.onPaste(copied));
    await waitFor(() => expect(result.current.pictures).toHaveLength(2));
    expect(copied.preventDefault).toHaveBeenCalled();
  });

  it('should leave pasted and dragged text alone', () => {
    const { result } = setup();
    const withText = paste([pngFile()], 'Words from a document');
    const plain = drop([]);
    act(() => {
      result.current.target.onPaste(withText);
      result.current.target.onDragOver(plain);
      result.current.target.onDrop(plain);
    });
    expect(withText.preventDefault).not.toHaveBeenCalled();
    expect(plain.preventDefault).not.toHaveBeenCalled();
    const files = drop([pngFile()]);
    result.current.target.onDragOver(files);
    expect(files.preventDefault).toHaveBeenCalled();
  });

  it('should say why it left one out', async () => {
    const { result } = setup();
    await act(() => result.current.add(Array.from({ length: MAX_PICTURES + 1 }, () => pngFile())));
    expect(result.current.pictures).toHaveLength(MAX_PICTURES);
    expect(addToast).toHaveBeenCalledWith({ kind: 'error', message: 'common.pictures.left_out' });
  });

  it('should say why once for each reason, and keep the rest', async () => {
    const { result } = setup();
    const notes = () => new File(['text'], 'notes.txt');
    await act(() => result.current.add([notes(), pngFile('wide.png', 'image/png', 24, 9000), notes(), pngFile()]));
    expect(result.current.pictures).toHaveLength(1);
    expect(addToast).toHaveBeenCalledTimes(2);
  });

  it('should keep them with their draft, and move them with it', async () => {
    // One provider, and a new mount for each draft, as when the owner chooses another chat.
    function Chat({ draft }: { draft: string }) {
      const { pictures, add } = usePictures(draft, 'p');
      const carry = useCarryDraft();
      return (
        <>
          <output>{pictures.length}</output>
          <button type="button" onClick={() => void add([pngFile()])}>
            add
          </button>
          <button type="button" onClick={() => carry(draft, 'b')}>
            carry
          </button>
        </>
      );
    }
    const at = (draft: string) => (
      <DraftsProvider>
        <Chat key={draft} draft={draft} />
      </DraftsProvider>
    );
    const view = render(at('a'));
    const count = () => screen.getByRole('status').textContent;
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    await waitFor(() => expect(count()).toBe('1'));

    view.rerender(at('c'));
    expect(count()).toBe('0');
    view.rerender(at('a'));
    expect(count()).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'carry' }));
    view.rerender(at('b'));
    expect(count()).toBe('1');
    view.rerender(at('a'));
    expect(count()).toBe('0');
  });
});

describe('usePictures with a video', () => {
  const overview = { durationMs: 5_000, width: 100, height: 50, everyMs: 100, sheets: [{ file: new Blob(['one']), moments: [0, 400] }, { file: new Blob(['two']), moments: [900] }] };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(videoOverview).mockResolvedValue(overview);
    upload.mockResolvedValue({ id: 'file' });
  });

  it('should be there at once, and ready once it was looked through and sent', async () => {
    let finish = (_sent: { id: string }) => {};
    upload.mockImplementation((_project, _file, { onProgress }) => {
      onProgress(0.5);
      return new Promise(done => (finish = done));
    });
    const { result } = setup();
    let adding = Promise.resolve();
    act(() => void (adding = result.current.add([videoFile(), pngFile()])));
    await waitFor(() => expect(result.current.pictures.at(-1)?.video).toMatchObject({ progress: 0.25, durationMs: 5_000 }));
    expect(isPreparing(result.current.pictures)).toBe(true);
    expect(attachedOf(result.current.pictures).video).toBeUndefined();

    await act(async () => {
      finish({ id: 'file' });
      await adding;
    });
    expect(isPreparing(result.current.pictures)).toBe(false);
    expect(upload).toHaveBeenCalledWith('p', expect.any(File), expect.anything());
    expect(attachedOf(result.current.pictures)).toEqual({
      pictures: [expect.stringMatching(/^iVBOR/)],
      video: { id: 'file', durationMs: 5_000, width: 100, height: 50, everyMs: 100, sheets: [{ picture: btoa('one'), moments: [0, 400] }, { picture: btoa('two'), moments: [900] }] },
    });
    act(() => result.current.sent(result.current.pictures));
    expect(result.current.pictures).toHaveLength(0);
    expect(discard).not.toHaveBeenCalled();
  });

  it('should stop and forget one that is taken off', async () => {
    let signal = new AbortController().signal;
    upload.mockImplementationOnce((_project, _file, options) => {
      ({ signal } = options);
      return new Promise((_, refuse) => signal.addEventListener('abort', () => refuse(new DOMException('x', 'AbortError'))));
    });
    const { result } = setup();
    act(() => void result.current.add([videoFile()]));
    await waitFor(() => expect(result.current.pictures[0]?.url).toMatch(/^data:/));
    act(() => result.current.remove(result.current.pictures[0]!));
    await waitFor(() => expect(signal.aborted).toBe(true));
    expect(discard).not.toHaveBeenCalled();
    expect(result.current.pictures).toHaveLength(0);

    await act(() => result.current.add([videoFile()]));
    act(() => result.current.remove(result.current.pictures[0]!));
    expect(discard).toHaveBeenCalledWith('p', 'file');
    expect(addToast).not.toHaveBeenCalled();
  });

  it('should take one, and say why it left out another', async () => {
    const { result } = setup();
    const huge = Object.defineProperty(videoFile(), 'size', { value: MAX_VIDEO_BYTES + 1 });
    await act(() => result.current.add([huge, new File(['text'], 'a.mp4', { type: 'video/mp4' })]));
    expect(upload).not.toHaveBeenCalled();
    await act(() => result.current.add([videoFile(), videoFile()]));
    expect(addToast).toHaveBeenCalledTimes(3);
    expect(result.current.pictures).toHaveLength(1);
    act(() => result.current.remove(result.current.pictures[0]!));

    vi.mocked(videoOverview).mockResolvedValueOnce('video_long');
    await act(() => result.current.add([videoFile()]));
    upload.mockRejectedValueOnce(new OrcError('offline', 'x'));
    await act(() => result.current.add([videoFile()]));
    expect(addToast).toHaveBeenCalledTimes(5);
    expect(result.current.pictures).toHaveLength(0);
  });
});
