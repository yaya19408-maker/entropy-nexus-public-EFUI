import { contextBridge, ipcRenderer } from 'electron';

/**
 * 更新功能給畫面的介面:只能讀取提示與回報畫面狀態,沒有「開始更新」。
 * 開始更新由這裡(隔離環境)直接監聽真正的點擊:畫面上的程式呼叫 click() 或派送事件都不算(isTrusted 為 false)。
 */
export function exposeUpdate(): void {
  addEventListener('click', e => {
    if (e.isTrusted && e.target instanceof Element && e.target.closest('[data-update-confirm]')) ipcRenderer.send('nexus-update:confirm');
  }, true);
  contextBridge.exposeInMainWorld('nexusUpdate', {
    hello: () => ipcRenderer.invoke('nexus-update:hello'),
    entered: () => ipcRenderer.send('nexus-update:entered'),
    painted: () => ipcRenderer.send('nexus-update:painted'),
    left: () => ipcRenderer.send('nexus-update:left'),
    on: (what: 'enter' | 'leave' | 'cancel' | 'state' | 'offer', cb: (arg?: unknown) => void) => { ipcRenderer.on(`nexus-update:${what}`, (_e, a) => cb(a)); },
  });
}
