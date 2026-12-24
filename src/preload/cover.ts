import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('updateCover', {
  session: ipcRenderer.sendSync('cover:session'),
  painted: () => ipcRenderer.send('cover:painted'),
  onState: (cb: (s: unknown) => void) => { ipcRenderer.on('cover:state', (_e, s) => cb(s)); },
});
