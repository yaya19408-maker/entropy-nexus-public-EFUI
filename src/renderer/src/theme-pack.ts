/**
 * 主題包（Theme Pack）：
 * - 'ef'：現行 Endfield 主題（預設）
 * - 'vh'：Vectorheart 主題（#EBF0EE / #38F2A6 / #1A1E1D，圓環保留原四色）
 * - 'aq'：Aqua 主題（藍色玻璃，Liquid Glass 加 Frutiger Aero）
 *
 * 與深淺主題（nexus.theme / data-theme）獨立存放於 localStorage('nexus.themePack')
 * 與 <html data-theme-pack="ef|vh">，確保 EF深、EF淺、VH深、VH淺四種組合都能正確切換。
 */
export type ThemePack = 'ef' | 'vh' | 'aq';

/** 把任意值收斂成合法的 theme pack，未知值一律回 'ef'。 */
export function toThemePack(v: unknown): ThemePack {
  return v === 'vh' || v === 'aq' ? v : 'ef';
}

const PACK_KEY = 'nexus.themePack';
const listeners = new Set<(pack: ThemePack) => void>();

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function loadThemePack(): ThemePack {
  try {
    return toThemePack(localStorage.getItem(PACK_KEY));
  } catch {
    return 'ef';
  }
}

export function getActiveThemePack(): ThemePack {
  try {
    return toThemePack(document.documentElement.dataset.themePack);
  } catch {
    return 'ef';
  }
}

export function applyThemePack(pack: ThemePack, persist = false): void {
  document.documentElement.dataset.themePack = pack;
  if (persist) {
    try {
      localStorage.setItem(PACK_KEY, pack);
    } catch { /* 存不進去仍維持當前視窗套用 */ }
  }
  try {
    window.nexus?.setThemePack?.(pack);
  } catch { /* 遠端頁或舊版 preload 可略過 */ }
  for (const cb of listeners) cb(pack);
}

export function subscribeThemePack(cb: (pack: ThemePack) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** 給沒有獨立狀態的元件讀目前的 theme pack。 */
export function isVhPack(): boolean {
  return getActiveThemePack() === 'vh';
}

/** 給沒有獨立狀態的元件讀目前是不是 AQ 主題。 */
export function isAqPack(): boolean {
  return getActiveThemePack() === 'aq';
}
