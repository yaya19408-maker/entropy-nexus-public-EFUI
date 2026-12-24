import { screen, type BrowserWindow } from 'electron';
import type { Place, Rect } from './link';

/** 視窗目前的實際像素位置(最大化時是還原後的位置)。 */
export const placeOf = (win: BrowserWindow): Place => ({ phys: screen.dipToScreenRect(win, win.getNormalBounds()), maximized: win.isMaximized() });

/** 把實際像素換算成這個程序目前的顯示單位,而且一定落在某個螢幕裡(更新途中螢幕可能被拔掉或改縮放)。 */
export function boundsOf(p: Place): Rect {
  const b = screen.screenToDipRect(null, p.phys);
  const a = screen.getDisplayMatching(b).workArea;
  const width = Math.min(b.width, a.width), height = Math.min(b.height, a.height);
  const seen = b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 8 && b.y < a.y + a.height - 40;
  if (seen && width === b.width && height === b.height) return b;
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2), width, height };
}
