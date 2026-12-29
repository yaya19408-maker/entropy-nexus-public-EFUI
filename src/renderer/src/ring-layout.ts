/**
 * 主面板圓環 v2 的純幾何常數與計算(單一真相來源,供 Ring.tsx 與單元/e2e 測試共用)。
 * 單位為未縮放的邏輯 px;整體視圖在窄/矮視窗等比例縮放(下限 MIN_SCALE = 0.75)。
 */
export type RingZone = 'auth' | 'active' | 'planning' | 'standby' | 'fault';
export type RingTier = 1 | 2;

export interface RingSegDef {
  zone: RingZone;
  zh: string;
  tier: RingTier;
  /** 角度:0 是正上方,順時針(右半圓為 0°~180°)。 */
  from: number;
  to: number;
  rIn: number;
  rOut: number;
}

/** 基準版(1920x1080)總管頭像直徑 72px;新版 112px = 1.56× (落在 1.5–2×)。 */
export const BASE_CHIEF_FACE_D = 72;
export const CHIEF_FACE_D = 112;
export const CHIEF_FACE_R = CHIEF_FACE_D / 2;

/** 綠環與總管頭像間距 = 3 × 34 = 102px;總管綠環外半徑 158px(直徑 316px)。 */
export const BASE_HUB_GAP = 34;
export const HUB_GAP = BASE_HUB_GAP * 3;
export const HUB_R = CHIEF_FACE_R + HUB_GAP; // 158
export const PAD_LEFT = 28;
export const PAD_Y = 12;

/** 雙層右半圓(內層 L1 較窄 58px;外層 L2 較寬 64px,待命弧度最大 92°;確保標籤四周留足內距且 1280×720 完整不裁切)。 */
export const L1_IN = HUB_R + 6;   // 164
export const L1_OUT = 222;       // 58px 寬
export const L2_IN = 230;        // 8px 間隔
export const L2_OUT = 294;       // 64px 寬
export const SEG_GAP_DEG = 1.6;
export const ORBIT_R = L2_OUT + 10;

export const MIN_SCALE = 0.75;
export const TRAY_MAX_SCALE = 1.21;
export const CH_GAP = 26;        // L2 右緣到 L1 欄接點的垂直引線通道寬度
export const LEAD_STUB = 16;     // 從通道折進接點的小橫段
export const COL_MIN_W = 240;    // 單欄最小寬(接點+文字+5頭像+N)
export const COL_GAP = 32;       // L1 欄與 L2 欄間距
export const L1_POPOVER_THRESHOLD = 520; // 可用欄寬低於此值(含縮放到 0.75)時,L1 改浮出

/** 每一列頭像常數:固定超過 5 個收成 +N。 */
export const ROW_AV = 42;
export const ROW_STEP = 26;
export const ROW_MAX_V = 5;
export const ROW_MORE_W = 36;
export const ROW_LABEL_W = 112;
export const ROW_H = 56;
export const ROW_DOT_GAP = 10;

export const RING_SEGS: readonly RingSegDef[] = [
  // 第一層內圈(L1):右半圓 待授權、左半圓 異常
  { zone: 'auth',     zh: '待授權', tier: 1, from: 0,   to: 180, rIn: L1_IN, rOut: L1_OUT },
  { zone: 'fault',    zh: '異常',   tier: 1, from: 180,  to: 360, rIn: L1_IN, rOut: L1_OUT },
  // 第二層右半圓(外層):上 規劃、中 待命(弧度最大 92°)、下 執行
  { zone: 'planning', zh: '規劃',   tier: 2, from: 0,   to: 44,  rIn: L2_IN, rOut: L2_OUT },
  { zone: 'standby',  zh: '待命',   tier: 2, from: 44,  to: 136, rIn: L2_IN, rOut: L2_OUT },
  { zone: 'active',   zh: '執行',   tier: 2, from: 136, to: 180, rIn: L2_IN, rOut: L2_OUT },
];

export const degToRad = (d: number) => (d * Math.PI) / 180;
export const polar = (cx: number, cy: number, r: number, deg: number): [number, number] => [
  cx + r * Math.sin(degToRad(deg)),
  cy - r * Math.cos(degToRad(deg)),
];

export interface StageScale {
  scale: number;
  cx: number;
  cy: number;
  /** 未縮放座標系中的可見寬高 */
  lw: number;
  lh: number;
  /** L1 是否因寬度不足(縮到 75% 仍放不下兩欄)改為點開式浮層 */
  l1Popover: boolean;
}

/**
 * 計算整體等比例縮放與總管圓心(邏輯座標)。
 * meetingOnly 只放總管綠環與開會區,不含右半圓與欄位。
 */
/**
 * 依托盤收合後釋放出的寬高計算放大上限（等比例縮放）。
 * 全展開時（w <= baseW 且 h <= baseH）嚴格維持 1.0，避免影響既有 1.0 基準斷言；
 * 收合托盤後隨釋放空間連續平滑上調，最高不超過 TRAY_MAX_SCALE。
 */
export function computeTrayMaxScale(w: number, h: number, baseW: number, baseH: number): number {
  if (baseW <= 0 || baseH <= 0 || w <= 0 || h <= 0) return 1;
  const freedH = Math.max(0, h - baseH);
  const freedW = Math.max(0, w - baseW);
  if (freedH < 0.5 && freedW < 0.5) return 1;
  const hBonus = (freedH / baseH) * 0.85;
  const wBonus = (freedW / baseW) * 0.42;
  return Math.min(TRAY_MAX_SCALE, 1 + hBonus + wBonus);
}

export function computeStageLayout(
  w: number,
  h: number,
  meetingOnly: boolean,
  hasL1Open: boolean,
  hasL2Open: boolean,
  maxScale = 1,
): StageScale {
  if (w <= 0 || h <= 0) {
    return { scale: 1, cx: PAD_LEFT + HUB_R, cy: Math.max(HUB_R, h / 2), lw: w, lh: h, l1Popover: false };
  }
  if (meetingOnly) {
    const needW = (PAD_LEFT + HUB_R) * 2;
    const needH = (HUB_R + PAD_Y) * 2;
    const fitH = h / needH;
    const raw = Math.min(1, w / needW, fitH);
    const minScale = fitH < MIN_SCALE ? Math.max(0.5, fitH) : MIN_SCALE;
    const scale = Math.max(minScale, raw);
    const lw = w / scale;
    const lh = h / scale;
    return { scale, cx: Math.max(PAD_LEFT + HUB_R, lw / 2), cy: lh / 2, lw, lh, l1Popover: false };
  }
  // 高度需要容納外層右半圓直徑 + 上下安全留白(各 14px,不含已移除的引線繞行空間);
  // 寬度受限時下限維持 MIN_SCALE(0.75,不足則 L1 轉浮層);高度受限時(如 440px 矮舞台)允許再往下縮以免圓環上下被裁。
  const needH = (L2_OUT + 14) * 2;
  const bothOpen = hasL1Open && hasL2Open;
  // 圓環+雙半圓右緣到左側的總邏輯寬
  const ringSpan = PAD_LEFT + HUB_R + L2_OUT;
  const needW = ringSpan + CH_GAP + (bothOpen ? COL_MIN_W * 2 + COL_GAP : (hasL1Open || hasL2Open ? COL_MIN_W : 0)) + 20;
  const cap = Math.max(MIN_SCALE, maxScale);
  const fitH = h / needH;
  const byWidth = needW > ringSpan + CH_GAP ? w / needW : cap;
  const raw = Math.min(cap, fitH, byWidth);
  const minScale = fitH < MIN_SCALE ? Math.max(0.5, fitH) : MIN_SCALE;
  const scale = Math.max(minScale, raw);
  const lw = w / scale;
  const lh = h / scale;
  const availCols = lw - (ringSpan + CH_GAP + 16);
  const l1Popover = bothOpen && (availCols < L1_POPOVER_THRESHOLD || lh < needH - 12);
  return { scale, cx: PAD_LEFT + HUB_R, cy: lh / 2, lw, lh, l1Popover };
}

export interface MeetingNodePos {
  id: string;
  x: number;
  y: number;
  r: number;
  ring: 1 | 2;
  deg: number;
}

/**
 * 開會區半正多邊形排列(總管參加的會議):
 * - 避開總管頭像正下方的避讓區(給名稱與待命標籤,約 142°~218°)。
 * - 1–2 人時縮圖上限為總管頭像直徑的 70%。
 * - 人數增加時縮圖單調不增、絕不重疊,單層放不下改雙層內環。
 */
export function layoutMeetingNodes(
  ids: readonly string[],
  cx: number,
  cy: number,
): MeetingNodePos[] {
  const n = ids.length;
  if (n === 0) return [];
  const maxD = CHIEF_FACE_D * 0.7; // 78.4px
  // 可用角度:從 224° 順時針繞經頂部(0°)到 136° => 共 272° (避開底部 136°~224° 共 88° 避讓區)
  const ARC_START = 224; // 順時針
  const ARC_SPAN = 272;
  const INNER_MIN_R = CHIEF_FACE_R + 20; // 76 (確保與總管頭像 56px 及主持人外環 64px 保留 >=12px 淨空)
  const OUTER_MAX_R = HUB_R - 10;        // 148 (留在綠環內)
  const PAD = 6;

  const maxSingleD = (cnt: number, ringR: number) => {
    if (cnt <= 1) return maxD;
    const stepDeg = cnt === 2 ? 120 : ARC_SPAN / (cnt - 1);
    const chord = 2 * ringR * Math.sin(degToRad(Math.min(180, stepDeg) / 2));
    return Math.min(maxD, chord - PAD);
  };

  // 單層放得下(最小舒適直徑 34px 且 <= 7 人)用單層,否則改雙層
  const useTwo = n > 7 || maxSingleD(n, OUTER_MAX_R - 20) < 34;

  // 單調不增尺寸計算:用連續上限避免人多時反而變大
  const capByCount = Math.min(
    maxD,
    n <= 2 ? maxD : n <= 4 ? 54 : n <= 6 ? 44 : n <= 7 ? 38 : n <= 10 ? 32 : 28,
  );

  const out: MeetingNodePos[] = [];
  if (!useTwo) {
    // 確保半徑+縮圖半徑不超過 OUTER_MAX_R 且不低於 INNER_MIN_R
    let rItem = Math.min(Math.floor(capByCount / 2), Math.floor((OUTER_MAX_R - INNER_MIN_R) / 2));
    const ringR = Math.max(INNER_MIN_R + rItem, OUTER_MAX_R - rItem);
    const chordCap = n > 1 ? Math.floor((2 * ringR * Math.sin(degToRad(Math.min(180, (n === 2 ? 120 : ARC_SPAN / (n - 1))) / 2)) - PAD) / 2) : Math.floor(maxD / 2);
    rItem = Math.max(12, Math.min(rItem, chordCap, Math.floor(maxD / 2)));
    const finalR = Math.round((INNER_MIN_R + OUTER_MAX_R) / 2);
    for (let i = 0; i < n; i++) {
      let deg: number;
      if (n === 1) deg = 270; // 正左側對稱
      else if (n === 2) deg = i === 0 ? 295 : 65; // 左上與右上對稱,遠離底部避讓區
      else deg = (ARC_START + (ARC_SPAN * i) / (n - 1)) % 360;
      const [x, y] = polar(cx, cy, finalR, deg);
      out.push({ id: ids[i], x, y, r: rItem, ring: 1, deg });
    }
    return out;
  }

  // 雙層內環:外環多放幾個,內環放剩餘的並錯開半格(半正多邊形交錯)
  const outerN = Math.ceil(n * 0.58);
  const innerN = n - outerN;
  const rItem = Math.max(11, Math.min(
    Math.floor(capByCount / 2),
    Math.floor((OUTER_MAX_R - INNER_MIN_R - PAD) / 4),
  ));
  const outerR = OUTER_MAX_R - rItem;
  const innerR = INNER_MIN_R + rItem;
  // 再次依弦長收斂(防任何重疊)
  const chordR = (cnt: number, rr: number) => cnt <= 1 ? rItem : Math.floor((2 * rr * Math.sin(degToRad(ARC_SPAN / (cnt - 1) / 2)) - PAD) / 2);
  const safeR = Math.max(10, Math.min(rItem, chordR(outerN, outerR), chordR(innerN, innerR)));

  for (let i = 0; i < outerN; i++) {
    const deg = (ARC_START + (ARC_SPAN * i) / Math.max(1, outerN - 1)) % 360;
    const [x, y] = polar(cx, cy, outerR, deg);
    out.push({ id: ids[i], x, y, r: safeR, ring: 1, deg });
  }
  const innerPadDeg = innerN > 1 ? ARC_SPAN / (innerN * 2) : 0;
  for (let i = 0; i < innerN; i++) {
    const deg = innerN === 1 ? 0 : (ARC_START + innerPadDeg + ((ARC_SPAN - innerPadDeg * 2) * i) / Math.max(1, innerN - 1)) % 360;
    const [x, y] = polar(cx, cy, innerR, deg);
    out.push({ id: ids[outerN + i], x, y, r: safeR, ring: 2, deg });
  }
  return out;
}

/** 圓角正交折線路徑(供 L1 上下繞過 L2 半圓與 L2 穿過走道的引線使用)。 */
export function roundedPath(pts: ReadonlyArray<readonly [number, number]>, radius = 10): string {
  if (pts.length < 2) return '';
  if (pts.length === 2) return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}L${pts[1][0].toFixed(1)},${pts[1][1].toFixed(1)}`;
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [cx, cy] = pts[i];
    const [nx, ny] = pts[i + 1];
    const d1 = Math.hypot(cx - px, cy - py);
    const d2 = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 0.5) { d += `L${cx.toFixed(1)},${cy.toFixed(1)}`; continue; }
    const x1 = cx + ((px - cx) / d1) * r;
    const y1 = cy + ((py - cy) / d1) * r;
    const x2 = cx + ((nx - cx) / d2) * r;
    const y2 = cy + ((ny - cy) / d2) * r;
    d += `L${x1.toFixed(1)},${y1.toFixed(1)}Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += `L${last[0].toFixed(1)},${last[1].toFixed(1)}`;
  return d;
}

/** 檢查點是否落在 L2 半圓扇形內(供測試與幾何防呆用)。 */
export function isInsideL2Sector(px: number, py: number, cx: number, cy: number): boolean {
  const dx = px - cx;
  const dy = py - cy;
  if (dx < 0) return false;
  const dist = Math.hypot(dx, dy);
  return dist > L2_IN + 0.5 && dist < L2_OUT - 0.5;
}

/** 圓環右側分組的彈性排列順序(左欄優先填滿,放不下接到右欄;兩欄都滿才捲動)。 */
export const ZONE_FLOW_ORDER: readonly RingZone[] = ['auth', 'fault', 'planning', 'standby', 'active'];
export const SECTION_HEAD_H = 21;
export const SECTION_ROW_H = 50;
export const SECTION_ROW_GAP = 8;
export const SECTION_GAP = 14;

/** 估算單一狀態分組的邏輯高度(px),供彈性分欄計算。 */
export function estimateSectionHeight(rowCount: number): number {
  if (rowCount <= 0) return 0;
  return SECTION_HEAD_H + SECTION_ROW_GAP + rowCount * SECTION_ROW_H + (rowCount - 1) * SECTION_ROW_GAP;
}

export interface PackedSection { zone: RingZone; height: number }

export interface PackedRowSection { zone: RingZone; rowCount: number }
export interface ZoneSlice { zone: RingZone; start: number; count: number; total: number; continued: boolean }

/**
 * 以「列」為單位彈性分配兩欄（左欄優先填滿、以不捲動為優先）:
 * - 單一分組若放不下左欄,直接從該分組拆列接續到右欄(continued=true);
 * - 若左欄剩餘高度連標題+1列都放不下且左欄已有其他分組,整組移到右欄;
 * - 兩欄都滿才會超出 availH 觸發捲動與方向箭頭提示。
 */
export function packZoneRowColumns(
  sections: readonly PackedRowSection[],
  availH: number,
  gap = SECTION_GAP,
): { left: ZoneSlice[]; right: ZoneSlice[] } {
  const budget = Math.max(0, availH);
  const left: ZoneSlice[] = [];
  const right: ZoneSlice[] = [];
  let usedL = 0;
  let spilled = false;
  for (const s of sections) {
    if (s.rowCount <= 0) continue;
    if (spilled) {
      right.push({ zone: s.zone, start: 0, count: s.rowCount, total: s.rowCount, continued: false });
      continue;
    }
    const prefix = left.length === 0 ? 0 : gap;
    const fullH = estimateSectionHeight(s.rowCount);
    if (usedL + prefix + fullH <= budget) {
      left.push({ zone: s.zone, start: 0, count: s.rowCount, total: s.rowCount, continued: false });
      usedL += prefix + fullH;
      continue;
    }
    const rem = budget - usedL - prefix;
    const headAndOne = estimateSectionHeight(1);
    let fit = 0;
    if (rem >= headAndOne) {
      fit = 1 + Math.floor((rem - headAndOne) / (SECTION_ROW_H + SECTION_ROW_GAP));
    } else if (left.length === 0) {
      fit = 1;
    }
    if (fit >= s.rowCount) {
      left.push({ zone: s.zone, start: 0, count: s.rowCount, total: s.rowCount, continued: false });
      usedL += prefix + fullH;
      continue;
    }
    if (fit > 0) {
      left.push({ zone: s.zone, start: 0, count: fit, total: s.rowCount, continued: false });
      usedL += prefix + estimateSectionHeight(fit);
      right.push({ zone: s.zone, start: fit, count: s.rowCount - fit, total: s.rowCount, continued: true });
    } else {
      right.push({ zone: s.zone, start: 0, count: s.rowCount, total: s.rowCount, continued: false });
    }
    spilled = true;
  }
  return { left, right };
}

/**
 * 將非空分組依 ZONE_FLOW_ORDER 順序彈性填入兩欄:
 * - 左欄優先填補,以不捲動為優先;放不下時從該分組起接到右欄;
 * - 若所有分組都能塞進左欄,右欄保持空陣列(動態牆可取得完整雙欄寬度)。
 */
export function packZoneColumns(
  sections: readonly PackedSection[],
  availH: number,
  gap = SECTION_GAP,
): { left: RingZone[]; right: RingZone[] } {
  const ordered = sections.filter(s => s.height > 0);
  if (!ordered.length) return { left: [], right: [] };
  const budget = Math.max(0, availH);
  const left: RingZone[] = [];
  const right: RingZone[] = [];
  let usedL = 0;
  let spilled = false;
  for (const s of ordered) {
    if (!spilled) {
      const need = left.length === 0 ? s.height : usedL + gap + s.height;
      if (left.length === 0 || need <= budget) {
        left.push(s.zone);
        usedL = need;
        continue;
      }
      spilled = true;
    }
    right.push(s.zone);
  }
  return { left, right };
}
