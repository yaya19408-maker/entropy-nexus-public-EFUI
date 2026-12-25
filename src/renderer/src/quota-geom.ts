/** 額度扇區的幾何與文字排版(純函式,單元測試直接載入;畫面在 QuotaRing.tsx) */

export const QUOTA_R_IN = 70;
export const QUOTA_R_OUT = 134;
/** 扇區之間的間隙是一道等寬的十字縫:每格兩端各離軸線 HALF_GAP,收邊的線因此正好是垂直與水平 */
export const HALF_GAP = 4;

/** 字和弧線框之間至少留的距離(框線 1.5px 之外再空一點) */
export const TEXT_MARGIN = 6;

/**
 * 一列字(上緣 y1、下緣 y2,同在水平軸的同一側)在扇區裡可用的水平範圍 [x0, x1](絕對值,往外為正)。
 * 外側受外弧限制(取離水平軸最遠的那條邊),內側受內弧或垂直收邊限制(取最近的那條邊),兩邊都退 TEXT_MARGIN。
 */
export function rowSpan(y1: number, y2: number): [number, number] {
  const lo = Math.min(Math.abs(y1), Math.abs(y2)), hi = Math.max(Math.abs(y1), Math.abs(y2));
  const ro = QUOTA_R_OUT - TEXT_MARGIN, ri = QUOTA_R_IN + TEXT_MARGIN;
  if (lo < HALF_GAP + TEXT_MARGIN || hi >= ro) return [0, 0];
  const x1 = Math.sqrt(ro * ro - hi * hi);
  const x0 = Math.max(HALF_GAP + TEXT_MARGIN, lo < ri ? Math.sqrt(ri * ri - lo * lo) : 0);
  return [x0, Math.max(x0, x1)];
}

/** 各列字相對自己基線(週額度用盡是黃塊中心)的上緣與下緣:眉標 10px、百分比 24px、未讀取 13px、黃塊 20px */
export const ROWS = {
  en: { top: -8, bottom: 1 },
  pct: { top: -18, bottom: 2 },
  none: { top: -11, bottom: 1 },
  week: { top: -10.5, bottom: 10.5 },
} as const;
export type RowKey = keyof typeof ROWS;
/** 兩列字之間的空隙 */
const ROW_GAP = 7;
export interface RowPlace { x: number; y: number; k: number }
export type TextLayout = Record<RowKey, RowPlace>;

/**
 * 決定一格裡兩列字的位置:眉標和第二列(百分比、未讀取或週額度用盡)上下疊,整組沿扇區上下移動,
 * 找兩列都最寬鬆的高度(眉標固定在上,四格讀法一致)。
 * 每列各自在那一列的可用寬度裡置中;還是放不下就把那一列等比縮小(k < 1),不壓扁字形。
 * need 是各列字實際量到的寬度(量不到時用估計值),換字型時也不會貼到弧線。
 */
export function layoutText(sx: number, sy: number, need: Record<RowKey, number>, second: 'pct' | 'none' | 'week'): TextLayout {
  type Cand = { score: number; base: Partial<Record<RowKey, number>> };
  let best: Cand | null = null;
  for (const order of [['en', second]] as RowKey[][]) {
    const [a, b] = order;
    for (let y = 8; y <= 132; y += 0.5) {
      // 上面那一列的上緣在 -y(上半圈)或 y - 整組高度(下半圈),依序往下排
      const h = (ROWS[a].bottom - ROWS[a].top) + ROW_GAP + (ROWS[b].bottom - ROWS[b].top);
      const top = sy < 0 ? -y : y - h;
      const baseA = top - ROWS[a].top;
      const baseB = baseA + ROWS[a].bottom + ROW_GAP - ROWS[b].top;
      const fit = (r: RowKey, base: number) => {
        const [x0, x1] = rowSpan(base + ROWS[r].top, base + ROWS[r].bottom);
        return x1 > x0 ? (x1 - x0) / Math.max(1, need[r]) : 0;
      };
      // 先比較放不放得下(比例取 1 封頂),再偏好離扇區中段近的位置
      const fa = Math.min(1, fit(a, baseA)), fb = Math.min(1, fit(b, baseB));
      const mid = Math.abs((baseA + baseB) / 2 - sy * 80);
      const score = Math.min(fa, fb) * 1000 - mid * 0.1;
      if (!best || score > best.score) best = { score, base: { [a]: baseA, [b]: baseB } };
    }
  }
  const base = best!.base;
  const place = (r: RowKey): RowPlace => {
    const y = base[r] ?? base[second]!;
    const [x0, x1] = rowSpan(y + ROWS[r].top, y + ROWS[r].bottom);
    const w = x1 - x0;
    return { x: sx * +((x0 + x1) / 2).toFixed(2), y: +y.toFixed(2), k: need[r] > 0 && w < need[r] ? Math.floor((w / need[r]) * 1000) / 1000 : 1 };
  };
  return { en: place('en'), pct: place('pct'), none: place('none'), week: place('week') };
}
