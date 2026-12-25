import { useEffect, useRef, useState, type MouseEvent } from 'react';

/** 深淺主題:存在 localStorage('nexus.theme'),沒存過就是深色。<html data-theme> 在 main.tsx 載入前先寫好,避免閃一下。 */
export type Theme = 'dark' | 'light';
export const loadTheme = (): Theme => (localStorage.getItem('nexus.theme') === 'light' ? 'light' : 'dark');
export const applyTheme = (t: Theme) => { document.documentElement.dataset.theme = t; window.nexus?.setTitleBarTheme?.(t); };

const MECH = 'cubic-bezier(0.7, 0, 0.2, 1)';

/**
 * iOS 式左右切換鍵:左淺色、右深色。放在頂部命令列最右端。
 * 切換時從按鈕擴散一個圓揭開新主題(深淺揭幕,約 3000 像素/秒,240–600ms)。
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
    <button type="button" role="switch" aria-checked={dark} className={`ghost theme-btn ${dark ? 'dark' : 'light'}`} onClick={flip}
      title={dark ? '目前深色，點擊切換到淺色' : '目前淺色，點擊切換到深色'}
      aria-label={dark ? '深淺主題開關：目前深色，點擊切換到淺色' : '深淺主題開關：目前淺色，點擊切換到深色'}>
      <b className={`tt-side ${dark ? '' : 'on'}`}>淺</b>
      <span className="tt-track" aria-hidden>
        <svg className="tt-icon tt-sun" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <circle cx="8" cy="8" r="3" />
          <path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3" />
        </svg>
        <svg className="tt-icon tt-moon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12.9 10.2A5.2 5.2 0 0 1 5.8 3.1a5.4 5.4 0 1 0 7.1 7.1Z" />
        </svg>
        <i className="tt-thumb" />
      </span>
      <b className={`tt-side ${dark ? 'on' : ''}`}>深</b>
    </button>
  );
}
