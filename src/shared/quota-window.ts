import type { UsageWindow } from './types';

/**
 * 額度視窗的共用判斷與週期排序(主程序與 renderer 共用)。
 * - 重置時間已過的視窗當成用量 0(用量資料常要等下一個回合才更新)。
 * - 顯示優先選「5 小時」;沒有時挑期間最短的其他視窗(例如「每週」「30 天」)。
 */

/** 重置時間已經過了的視窗當成用量 0。 */
export const liveUsed = (w: UsageWindow, nowMs: number): number => (w.resetsAt !== null && w.resetsAt * 1000 <= nowMs ? 0 : w.used);

export const isFiveHourWindow = (w: UsageWindow): boolean => w.label.trim() === '5 小時';
export const isWeekWindow = (w: UsageWindow): boolean => {
  const s = w.label.trim();
  return s === '每週' || s.startsWith('每週(');
};

/** 依視窗標籤估算期間長度(毫秒);認不出來時回傳 Infinity(排在已知期間後面,仍可作為唯一視窗使用)。 */
export function windowDurationMs(label: string): number {
  const s = label.trim();
  if (!s) return Number.POSITIVE_INFINITY;
  if (s === '5 小時') return 5 * 3_600_000;
  if (isWeekWindow({ label: s, used: 0, resetsAt: null })) return 7 * 86_400_000;
  if (s === '每月' || /^monthly$/i.test(s)) return 30 * 86_400_000;
  const minM = /^(\d+(?:\.\d+)?)\s*(?:分鐘|分|m|min|mins?)$/i.exec(s);
  if (minM) return Number(minM[1]) * 60_000;
  const hrM = /^(\d+(?:\.\d+)?)\s*(?:小時|時|h|hr|hrs?|hours?)$/i.exec(s);
  if (hrM) return Number(hrM[1]) * 3_600_000;
  const dayM = /^(\d+(?:\.\d+)?)\s*(?:天|日|d|days?)$/i.exec(s);
  if (dayM) return Number(dayM[1]) * 86_400_000;
  const wkM = /^(\d+(?:\.\d+)?)\s*(?:週|周|w|wk|wks?|weeks?)$/i.exec(s);
  if (wkM) return Number(wkM[1]) * 7 * 86_400_000;
  if (/^weekly$/i.test(s)) return 7 * 86_400_000;
  return Number.POSITIVE_INFINITY;
}

/**
 * 挑出該組最優先顯示的一條額度視窗:
 * 1. 有「5 小時」優先(多條時取 liveUsed 最高的);
 * 2. 沒有時挑期間最短的視窗(同期間多條時取 liveUsed 最高的)。
 */
export function pickPrimaryWindow(windows: UsageWindow[], nowMs: number): UsageWindow | null {
  if (!windows.length) return null;
  const fives = windows.filter(isFiveHourWindow);
  if (fives.length) return fives.reduce((a, b) => (liveUsed(b, nowMs) > liveUsed(a, nowMs) ? b : a));
  let best: UsageWindow | null = null;
  let bestDur = Number.POSITIVE_INFINITY;
  let bestUsed = -1;
  for (const w of windows) {
    const dur = windowDurationMs(w.label);
    const used = liveUsed(w, nowMs);
    if (!best || dur < bestDur || (dur === bestDur && used > bestUsed)) {
      best = w;
      bestDur = dur;
      bestUsed = used;
    }
  }
  return best;
}

/** 右欄狹窄格用的短期間文字(例:「30 天」→「30天」、「每週」→「週」)。 */
export function shortPeriod(period: string | null): string {
  const s = (period ?? '').trim();
  if (!s || s === '5 小時') return '';
  if (s === '每週') return '每週';
  return s.replace(/\s+/g, '');
}
