// Only the bar of the preview window gets this. The previewed page under it has no preload at all.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('preview', {
  state: () => ipcRenderer.invoke('preview:state'),
  onChange: (show: (state: unknown) => void) => ipcRenderer.on('preview:changed', (_event, state) => show(state)),
  go: (address: string) => ipcRenderer.invoke('preview:go', address),
  back: () => ipcRenderer.invoke('preview:back'),
  reload: () => ipcRenderer.invoke('preview:reload'),
  capture: () => ipcRenderer.invoke('preview:capture'),
  cancel: () => ipcRenderer.invoke('preview:cancel'),
  add: (mark: { picture: string; note: string; x: number; y: number }) => ipcRenderer.invoke('preview:add', mark),
});
