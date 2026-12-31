import type { IpcMain } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createCheckAnswers, type CheckAnswerParts } from './checkAnswers.ts';

const ORIGIN = 'http://orchestrator.localhost:4400';
const FAILED = { found: 'error' as const, details: 'ENOSPC C:\\Users\\me' };

const setup = () => {
  const listeners = new Map<string, (event: never) => void>();
  const contents = { send: vi.fn() };
  const window = { webContents: contents } as never;
  const parts = {
    ipcMain: { on: (channel: string, listener: Parameters<IpcMain['on']>[1]) => void listeners.set(channel, listener) } as never,
    minion: vi.fn<CheckAnswerParts['minion']>(() => ({ window, origin: ORIGIN, isRemote: false })),
    bringUp: vi.fn(),
    showDialog: vi.fn(),
  };
  const tell = createCheckAnswers(parts);
  const unheard = (parent: object | null = null) => listeners.get('page:check-unheard')!({ sender: contents, senderFrame: { url: `${ORIGIN}/`, parent } } as never);
  return { ...parts, window, contents, tell, unheard };
};

describe('createCheckAnswers', () => {
  it('lets the page show it, without the details of an error', () => {
    const { tell, contents, bringUp, window, showDialog } = setup();

    tell({ found: 'nothing', version: '0.2.0' });
    tell(FAILED);

    expect(contents.send.mock.calls).toEqual([
      ['page:check', { found: 'nothing', version: '0.2.0' }],
      ['page:check', { found: 'error' }],
    ]);
    expect(bringUp).toHaveBeenCalledWith(window);
    expect(showDialog).not.toHaveBeenCalled();
  });

  it('shows it itself while there is no page', () => {
    const { tell, minion, showDialog } = setup();
    minion.mockReturnValue(null);

    tell(FAILED);

    expect(showDialog).toHaveBeenCalledWith(FAILED);
  });

  it('shows it itself, once, when nobody in the page does', () => {
    const { tell, unheard, showDialog } = setup();
    unheard();
    expect(showDialog).not.toHaveBeenCalled();

    tell(FAILED);
    unheard({});
    expect(showDialog).not.toHaveBeenCalled();
    unheard();
    unheard();

    expect(showDialog.mock.calls).toEqual([[FAILED]]);
  });
});
