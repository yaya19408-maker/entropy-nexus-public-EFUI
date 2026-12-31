import { useSyncExternalStore } from 'react';

/**
 * 對話窗內建元件(```choices / ```flow)的全域開關。
 * 預設開啟;關閉後一律退回一般程式碼區塊顯示。
 */
const KEY = 'nexus.dialogBlocks';
const listeners = new Set<() => void>();

export function loadDialogBlocksOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export function setDialogBlocksOn(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch { /* 存不進去仍通知本次視窗 */ }
  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useDialogBlocksOn(): boolean {
  return useSyncExternalStore(subscribe, loadDialogBlocksOn, () => true);
}
