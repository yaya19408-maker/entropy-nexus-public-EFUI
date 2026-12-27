// 系統匣與視窗位置還原的純函式判斷(不依賴 electron,方便單元測試)。

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FallbackSize {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
}

/**
 * 按下關閉鈕時是否要「縮到系統匣(銷毀視窗)」。
 * 正在結束主程式或程式內更新交接進行中時絕不攔截,避免更新程序等不到舊主控台結束。
 */
export function shouldCloseToTray(input: { enabled: boolean; quitting: boolean; updateBusy: boolean }): boolean {
  return input.enabled && !input.quitting && !input.updateBusy;
}

/**
 * 按下關閉鈕時視窗怎麼處理。更新下載、交接進行中時不能讓主控台結束(下載子程序會跟著停,更新就丟了),也不能銷毀視窗(更新畫面要靠它):
 * 開了「縮到系統匣」就只藏起來,沒開就縮到工作列。正在結束主程式(含更新程序要求的結束)時一律照常關閉。
 */
export function closeAction(input: { enabled: boolean; quitting: boolean; updateBusy: boolean }): 'close' | 'tray' | 'hide' | 'minimize' {
  if (input.quitting) return 'close';
  if (input.updateBusy) return input.enabled ? 'hide' : 'minimize';
  return shouldCloseToTray(input) ? 'tray' : 'close';
}

/** 安全解析存檔中的視窗位置與大小;資料損毀或不合理時回傳 null。 */
export function parseWindowBounds(raw: string | null | undefined): WindowBounds | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<WindowBounds> | null;
    if (!v || typeof v !== 'object') return null;
    const { x, y, width, height, maximized } = v;
    if (
      typeof x !== 'number' || !Number.isFinite(x) ||
      typeof y !== 'number' || !Number.isFinite(y) ||
      typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
      typeof height !== 'number' || !Number.isFinite(height) || height <= 0
    ) {
      return null;
    }
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
      ...(maximized === true ? { maximized: true } : {}),
    };
  } catch {
    return null;
  }
}

function overlapArea(a: WindowBounds, b: DisplayWorkArea): { w: number; h: number; area: number } {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const w = Math.max(0, right - left);
  const h = Math.max(0, bottom - top);
  return { w, h, area: w * h };
}

/**
 * 依目前所有螢幕的可用範圍還原視窗位置與大小:
 * - 原螢幕還在且視窗有足夠可見範圍:夾限到該螢幕內。
 * - 原螢幕已拔除或視窗完全落在螢幕外:退回主螢幕的預設大小(不帶舊座標)。
 */
export function resolveWindowBounds(
  saved: WindowBounds | null,
  workAreas: DisplayWorkArea[],
  fallback: FallbackSize,
): { x?: number; y?: number; width: number; height: number; maximized: boolean } {
  if (!saved || workAreas.length === 0) {
    return {
      width: fallback.width,
      height: fallback.height,
      maximized: Boolean(saved?.maximized),
    };
  }
  const minVisW = Math.min(100, saved.width);
  const minVisH = Math.min(60, saved.height);
  let best: DisplayWorkArea | null = null;
  let bestArea = 0;
  for (const area of workAreas) {
    if (area.width <= 0 || area.height <= 0) continue;
    const ov = overlapArea(saved, area);
    if (ov.w >= minVisW && ov.h >= minVisH && ov.area > bestArea) {
      best = area;
      bestArea = ov.area;
    }
  }
  if (!best) {
    return {
      width: fallback.width,
      height: fallback.height,
      maximized: Boolean(saved.maximized),
    };
  }
  const minW = Math.min(fallback.minWidth, best.width);
  const minH = Math.min(fallback.minHeight, best.height);
  const width = Math.max(minW, Math.min(saved.width, best.width));
  const height = Math.max(minH, Math.min(saved.height, best.height));
  const maxX = best.x + best.width - width;
  const maxY = best.y + best.height - height;
  const x = Math.max(best.x, Math.min(saved.x, maxX));
  const y = Math.max(best.y, Math.min(saved.y, maxY));
  return { x, y, width, height, maximized: Boolean(saved.maximized) };
}
