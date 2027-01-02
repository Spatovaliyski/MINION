// What the window of MINION gets, for its own page and for another computer's: `DesktopBridge` in
// the contracts. The main process checks every sender, so this is a convenience and not the guard.
import type { DesktopBridge, DesktopCheck, DesktopUpdate, PreviewMark } from '@orc/contracts';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const checkTakers = new Set<(check: DesktopCheck) => void>();
// Always there, so that an answer nobody shows goes back to the app and is not lost.
ipcRenderer.on('page:check', (_event, check: DesktopCheck) => {
  if (checkTakers.size === 0) ipcRenderer.send('page:check-unheard');
  for (const take of checkTakers) take(check);
});

const bridge: DesktopBridge = {
  openPreview: (projectId, to) => ipcRenderer.invoke('page:preview', projectId, to),
  placePreview: place => ipcRenderer.invoke('page:place-preview', place),
  onMark: take => {
    const listener = (_event: IpcRendererEvent, id: number, mark: PreviewMark) => {
      const answer = (taken: boolean) => ipcRenderer.send('page:mark-taken', id, taken);
      void take(mark).then(answer, () => answer(false));
    };
    ipcRenderer.on('page:mark', listener);
    return () => void ipcRenderer.removeListener('page:mark', listener);
  },
  menu: () => ipcRenderer.invoke('page:menu'),
  act: action => ipcRenderer.invoke('page:act', action),
  notify: notice => ipcRenderer.invoke('page:notify', notice),
  onOpen: take => {
    const listener = (_event: IpcRendererEvent, to: string) => take(to);
    ipcRenderer.on('page:open', listener);
    return () => void ipcRenderer.removeListener('page:open', listener);
  },
  onUpdate: take => {
    const listener = (_event: IpcRendererEvent, update: DesktopUpdate) => take(update);
    ipcRenderer.on('page:update', listener);
    return () => void ipcRenderer.removeListener('page:update', listener);
  },
  onCheck: take => {
    // Its own entry for each call: the same function can be passed twice.
    const taker = (check: DesktopCheck) => take(check);
    checkTakers.add(taker);
    return () => void checkTakers.delete(taker);
  },
  chooseFolder: start => ipcRenderer.invoke('page:folder', start),
};

contextBridge.exposeInMainWorld('minionDesktop', bridge);
