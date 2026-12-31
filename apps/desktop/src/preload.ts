// Only the connect window gets this. Pages of MINION, here or on another computer, get nothing.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('connect', {
  state: () => ipcRenderer.invoke('connect:state'),
  useThisComputer: () => ipcRenderer.invoke('connect:local'),
  useAnother: (address: string) => ipcRenderer.invoke('connect:remote', address),
});
