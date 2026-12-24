import { useEffect, useRef, useState, type MouseEvent } from 'react';

/** 深淺主題:存在 localStorage('nexus.theme'),沒存過就是深色。<html data-theme> 在 main.tsx 載入前先寫好,避免閃一下。 */
export type Theme = 'dark' | 'light';
export const loadTheme = (): Theme => (localStorage.getItem('nexus.theme') === 'light' ? 'light' : 'dark');
export const applyTheme = (t: Theme) => { document.documentElement.dataset.theme = t; window.nexus?.setTitleBarTheme?.(t); };

const MECH = 'cubic-bezier(0.7, 0, 0.2, 1)';

/**
 * 切換鍵:放在頂部命令列最右端。切換時從按鈕擴散一個圓揭開新主題(深淺揭幕,約 3000 像素/秒,240–600ms)。
 * 系統視窗按鈕覆蓋層底色為透明('#00000000'),圓形揭幕直接透出;符號色依距離比例延遲切換以同步視覺(雙向一致)。
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const symbolTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (symbolTimer.current !== null) window.clearTimeout(symbolTimer.current);
  }, []);
  const flip = (e: MouseEvent<HTMLButtonElement>) => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    const commitDomOnly = () => { document.documentElement.dataset.theme = next; localStorage.setItem('nexus.theme', next); setTheme(next); };
    if (symbolTimer.current !== null) { window.clearTimeout(symbolTimer.current); symbolTimer.current = null; }
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };
    if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      commitDomOnly();
      window.nexus?.setTitleBarTheme?.(next);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const ms = Math.max(240, Math.min(600, (far / 3000) * 1000));
    const vt = doc.startViewTransition(commitDomOnly);
    // 揭幕圓由切換鍵往右上角擴散,約在 35% 時間覆蓋系統視窗按鈕區域
    symbolTimer.current = window.setTimeout(() => {
      symbolTimer.current = null;
      window.nexus?.setTitleBarTheme?.(next);
    }, Math.round(ms * 0.35));
    vt.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] },
        { duration: ms, easing: MECH, pseudoElement: '::view-transition-new(root)' } as KeyframeAnimationOptions,
      );
    }).catch(() => undefined);
  };
  const dark = theme === 'dark';
  return (
    <button type="button" className={`ghost theme-btn ${dark ? '' : 'light'}`} onClick={flip} aria-pressed={dark}
      title={dark ? '切換到淺色主題' : '切換到深色主題'} aria-label={dark ? '目前深色,切換到淺色主題' : '目前淺色,切換到深色主題'}>
      <i aria-hidden /><b>{dark ? '深色' : '淺色'}</b><em>{dark ? 'DARK' : 'LIGHT'}</em>
    </button>
  );
}
