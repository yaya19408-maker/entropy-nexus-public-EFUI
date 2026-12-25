import type { Backend, BackendUsage, UsageWindow } from '../../shared/types';
import { isFiveHourWindow, isWeekWindow, liveUsed, pickPrimaryWindow, shortPeriod, windowDurationMs } from '../../shared/quota-window';

export { liveUsed, shortPeriod };

/**
 * 額度顯示用的四組:Claude Code、Codex、Antigravity 的 Gemini 群組、Antigravity 調用的 Claude/GPT 群組。
 * 優先顯示 5 小時視窗的剩餘(1 − used);沒有時顯示該組最短的其他週期(例如 30 天、每週)並標出期間;
 * 每週額度用盡另外標出。還沒有讀數時 remaining 為 null,畫面畫虛線空框。
 */
export type QuotaKey = 'agy-gemini' | 'claude' | 'codex' | 'agy-other';
export interface QuotaGroup {
  key: QuotaKey;
  /** 通知與提示文字用的名稱 */
  name: string;
  /** 扇區與卡片上的拉寬大寫拉丁眉標 */
  en: string;
  /** 右欄展開時那一排用的短眉標(顏色和圓環相同,完整名稱在提示文字裡) */
  short: string;
  /** 目前顯示的視窗期間(例:「5 小時」「每週」「30 天」);沒有讀數時為 null */
  period: string | null;
  remaining: number | null;
  resetsAt: number | null;
  weeklyOut: boolean;
  weeklyRemaining: number | null;
}

/** 圓環內的位置依序:左上、右上、右下、左下(和規格的表格相同) */
export const QUOTA_ORDER: QuotaKey[] = ['agy-gemini', 'claude', 'codex', 'agy-other'];

const META: Record<QuotaKey, { name: string; en: string; short: string; backend: Backend }> = {
  'agy-gemini': { name: 'Antigravity Gemini', en: 'AGY / GEMINI', short: 'GEMINI', backend: 'antigravity' },
  claude: { name: 'Claude Code', en: 'CLAUDE', short: 'CLAUDE', backend: 'claude' },
  codex: { name: 'Codex', en: 'CODEX', short: 'CODEX', backend: 'codex' },
  'agy-other': { name: 'Antigravity Claude/GPT', en: 'AGY / C&G', short: 'C&G', backend: 'antigravity' },
};

const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Antigravity 的群組屬於哪一組:群組名稱或模型清單提到 gemini 的是 Gemini,其餘(Claude、GPT)算另一組 */
export const agyKind = (w: UsageWindow): 'agy-gemini' | 'agy-other' =>
  [w.group ?? '', ...(w.match ?? [])].some(s => /gemini/i.test(s)) ? 'agy-gemini' : 'agy-other';

/** 依視窗長短排序(穩定排序:短的在上、長的在下;認不出的排最後)。 */
export const byWindowLength = (list: UsageWindow[]): UsageWindow[] =>
  [...list].sort((a, b) => windowDurationMs(a.label) - windowDurationMs(b.label));

/**
 * 總覽卡精簡版每家後台最多列兩個額度:
 * - 不分模型的額度優先(Claude / Codex)。
 * - Antigravity 優先顯示 Gemini 主群組,不要被空掉的副額度(Claude and GPT)蓋過;沒有 Gemini 時才退回其他群組。
 * - 同群組內每種視窗取目前用量最高(liveUsed)的那一條。
 */
export function compactWindows(windows: UsageWindow[], backend?: Backend, nowMs = Date.now()): UsageWindow[] {
  const plain = windows.filter(w => !w.group);
  if (plain.length) return byWindowLength(plain).slice(0, 2);
  let pool = windows;
  if (backend === 'antigravity') {
    const gemini = windows.filter(w => agyKind(w) === 'agy-gemini');
    if (gemini.length) pool = gemini;
  }
  const worst = new Map<string, UsageWindow>();
  for (const w of pool) {
    const m = worst.get(w.label);
    if (!m || liveUsed(w, nowMs) > liveUsed(m, nowMs)) worst.set(w.label, w);
  }
  return byWindowLength([...worst.values()]).slice(0, 2);
}

/** Antigravity 副群組(Claude/GPT)的每週額度是否已用盡(過期重置視為未用盡)。 */
export function isAgyOtherWeeklyOut(windows: UsageWindow[], nowMs = Date.now()): boolean {
  return windows
    .filter(w => agyKind(w) === 'agy-other' && isWeekWindow(w))
    .some(w => liveUsed(w, nowMs) >= 0.999);
}

function pick(key: QuotaKey, windows: UsageWindow[], nowMs: number): QuotaGroup {
  const m = META[key];
  // 優先 5 小時;沒有就取期間最短的其他視窗(例:Codex 免費版只有「30 天」)
  const primary = pickPrimaryWindow(windows, nowMs);
  // 每週額度:有任何一條用盡就標「週額度用盡」
  const weeks = windows.filter(isWeekWindow);
  const weeklyOut = weeks.some(w => liveUsed(w, nowMs) >= 0.999);
  const week = weeks.length ? weeks.reduce((a, b) => (liveUsed(b, nowMs) > liveUsed(a, nowMs) ? b : a)) : null;
  return {
    key, name: m.name, en: m.en, short: m.short,
    period: primary ? primary.label.trim() : null,
    remaining: primary ? clamp(1 - liveUsed(primary, nowMs)) : null,
    resetsAt: primary?.resetsAt ?? null,
    weeklyOut,
    weeklyRemaining: week ? clamp(1 - liveUsed(week, nowMs)) : null,
  };
}

/** 所有視窗裡,最近一個還沒到的重置時間(毫秒);到時要重算一次。沒有就回傳 null。 */
export function nextResetMs(usage: Partial<Record<Backend, BackendUsage>>, nowMs: number): number | null {
  let next: number | null = null;
  for (const u of Object.values(usage)) {
    for (const w of u?.windows ?? []) {
      if (w.resetsAt === null) continue;
      const t = w.resetsAt * 1000;
      if (t > nowMs && (next === null || t < next)) next = t;
    }
  }
  return next;
}

export function quotaGroups(usage: Partial<Record<Backend, BackendUsage>>, nowMs = Date.now()): QuotaGroup[] {
  const claude = (usage.claude?.windows ?? []).filter(w => !w.group);
  const codex = (usage.codex?.windows ?? []).filter(w => !w.group);
  const agy = usage.antigravity?.windows ?? [];
  const by: Record<QuotaKey, UsageWindow[]> = {
    'agy-gemini': agy.filter(w => agyKind(w) === 'agy-gemini'),
    claude,
    codex,
    'agy-other': agy.filter(w => agyKind(w) === 'agy-other'),
  };
  return QUOTA_ORDER.map(k => pick(k, by[k], nowMs));
}

/** 該組是否正在顯示預設以外的週期(例如 30 天、每週),需要額外標示期間。 */
export const isAltPeriod = (g: Pick<QuotaGroup, 'period'>): boolean =>
  !!g.period && !isFiveHourWindow({ label: g.period, used: 0, resetsAt: null });

/** 百分比文字:沒有讀數時顯示「—」,不當成 0% 或 100% */
export const pctText = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}`);

export function hhmm(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 下次重置時間的文字;沒有時間或時間已過(額度已補滿、要等下次使用才起算)都寫「使用後起算」。fmt 換掉時間的寫法(總覽卡片要帶日期) */
export function resetText(resetsAt: number | null, nowSec = Date.now() / 1000, fmt: (ts: number) => string = hhmm): string {
  return resetsAt && resetsAt > nowSec ? `${fmt(resetsAt)} 重置` : '使用後起算';
}

/** 補滿的通知文字;還不知道下次重置時間(或時間已過)時寫「下次使用後起算」;每週額度用盡時加註。 */
export function refillText(g: QuotaGroup, nowSec = Date.now() / 1000): string {
  const period = g.period ?? '5 小時';
  if (g.weeklyOut && period !== '每週') return `${g.name} ${period}額度已補滿,但每週額度仍用盡`;
  const next = g.resetsAt && g.resetsAt > nowSec ? `下次重置 ${hhmm(g.resetsAt)}` : '下次使用後起算';
  return `${g.name} ${period}額度已補滿 · ${next}`;
}

/** 補滿通知要記住的狀態:上一次有讀數時的剩餘、週期與重置時間,以及上次通知的週期 */
export interface RefillMemo { remaining: number; period?: string | null; resetsAt: number | null; notifiedCycle?: number | null; notifiedAt?: number }
export const QUOTA_FULL = 0.999;
const FIVE_HOURS_MS = 5 * 3600_000;
/** 兩次補滿通知的間隔可以比視窗長度短這麼多(時鐘與更新延遲) */
const RESET_SLACK_MS = 10 * 60_000;

/**
 * 判斷哪幾組這次要發補滿通知,並回傳更新後的狀態(純函式,單元測試直接測)。
 * - 第一次看到、或還沒有讀數(null)的不通知;沒有讀數時不覆寫上次的狀態,下一次有讀數照常比較。
 * - 從未滿變成補滿才通知;切換不同週期(例如從「5 小時」變「30 天」)視為新的起始讀數,不誤發補滿。
 * - 去重:上一次未滿時記下的重置時間就是這一輪的週期,同一個週期只通知一次;
 *   不知道重置時間時,至少隔一個視窗長度(留 10 分鐘誤差)才再通知。
 */
export function refillCheck(memo: Partial<Record<QuotaKey, RefillMemo>>, groups: QuotaGroup[], nowMs: number): { keys: QuotaKey[]; memo: Partial<Record<QuotaKey, RefillMemo>> } {
  const next: Partial<Record<QuotaKey, RefillMemo>> = { ...memo };
  const keys: QuotaKey[] = [];
  for (const g of groups) {
    if (g.remaining === null) continue;
    const before = memo[g.key];
    const samePeriod = !before?.period || !g.period || before.period === g.period;
    let notifiedCycle = samePeriod ? before?.notifiedCycle : undefined;
    let notifiedAt = samePeriod ? before?.notifiedAt : undefined;
    if (before && samePeriod && before.remaining < QUOTA_FULL && g.remaining >= QUOTA_FULL) {
      const cycle = before.resetsAt;
      const dur = windowDurationMs(g.period ?? '5 小時');
      const gapMs = Number.isFinite(dur) ? dur : FIVE_HOURS_MS;
      const due = (!notifiedAt || nowMs - notifiedAt >= gapMs - RESET_SLACK_MS) && (cycle === null || cycle !== notifiedCycle);
      if (due) { keys.push(g.key); notifiedCycle = cycle; notifiedAt = nowMs; }
    }
    next[g.key] = { remaining: g.remaining, period: g.period, resetsAt: g.resetsAt, notifiedCycle, notifiedAt };
  }
  return { keys, memo: next };
}

/** 剩餘低於這個比例時加斜紋 */
export const QUOTA_LOW = 0.15;
