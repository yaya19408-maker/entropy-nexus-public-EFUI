import type { Backend, BackendUsage, UsageWindow } from '../../shared/types';

/**
 * 額度顯示用的四組:Claude Code、Codex、Antigravity 的 Gemini 群組、Antigravity 調用的 Claude/GPT 群組。
 * 只看 5 小時視窗的剩餘(1 − used);每週額度用盡另外標出。還沒有讀數時 remaining 為 null,畫面畫虛線空框。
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

const is5h = (w: UsageWindow) => w.label === '5 小時';
const isWeek = (w: UsageWindow) => w.label === '每週';
const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Antigravity 的群組屬於哪一組:群組名稱或模型清單提到 gemini 的是 Gemini,其餘(Claude、GPT)算另一組 */
const agyKind = (w: UsageWindow): 'agy-gemini' | 'agy-other' =>
  [w.group ?? '', ...(w.match ?? [])].some(s => /gemini/i.test(s)) ? 'agy-gemini' : 'agy-other';

/**
 * 重置時間已經過了的視窗當成用量 0:用量資料常常要等下一個回合才更新,過了重置時間還顯示舊值會誤導。
 * 和主程序 src/main/quota-resume.ts 的 liveUsed 同一條規則(renderer 不能直接 import main 的模組,所以這裡另寫一份)。
 */
export const liveUsed = (w: UsageWindow, nowMs: number): number => (w.resetsAt !== null && w.resetsAt * 1000 <= nowMs ? 0 : w.used);

function pick(key: QuotaKey, windows: UsageWindow[], nowMs: number): QuotaGroup {
  const m = META[key];
  // 5 小時額度:同一組有多條(例如 Gemini Pro 與 Flash)時取用量最高的那條,和每週額度的取法一致
  const fives = windows.filter(is5h);
  const five = fives.length ? fives.reduce((a, b) => (liveUsed(b, nowMs) > liveUsed(a, nowMs) ? b : a)) : null;
  // 每週額度:不分模型的那一條;有任何一條用盡就標「週額度用盡」
  const weeks = windows.filter(isWeek);
  const weeklyOut = weeks.some(w => liveUsed(w, nowMs) >= 0.999);
  const week = weeks.length ? weeks.reduce((a, b) => (liveUsed(b, nowMs) > liveUsed(a, nowMs) ? b : a)) : null;
  return {
    key, name: m.name, en: m.en, short: m.short,
    remaining: five ? clamp(1 - liveUsed(five, nowMs)) : null,
    resetsAt: five?.resetsAt ?? null,
    weeklyOut,
    weeklyRemaining: week ? clamp(1 - liveUsed(week, nowMs)) : null,
  };
}

/** 各組的 5 小時與每週視窗裡,最近一個還沒到的重置時間(毫秒);到時要重算一次。沒有就回傳 null。 */
export function nextResetMs(usage: Partial<Record<Backend, BackendUsage>>, nowMs: number): number | null {
  let next: number | null = null;
  for (const u of Object.values(usage)) {
    for (const w of u?.windows ?? []) {
      if ((!is5h(w) && !isWeek(w)) || w.resetsAt === null) continue;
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

/** 百分比文字:沒有讀數時顯示「—」,不當成 0% 或 100% */
export const pctText = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}`);

export function hhmm(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 下次重置時間的文字;沒有時間或時間已過(額度已補滿、要等下次使用才起算)都寫「使用後起算」。fmt 換掉時間的寫法(總覽卡片要帶日期) */
export function resetText(resetsAt: number | null, nowSec = Date.now() / 1000, fmt: (ts: number) => string = hhmm): string {
  return resetsAt && resetsAt > nowSec ? `${fmt(resetsAt)} 重置` : '使用後起算';
}

/** 補滿的通知文字;還不知道下次重置時間(或時間已過)時寫「下次使用後起算」;每週額度用盡時加註,5 小時補滿了也還不能用 */
export function refillText(g: QuotaGroup, nowSec = Date.now() / 1000): string {
  if (g.weeklyOut) return `${g.name} 5 小時額度已補滿,但每週額度仍用盡`;
  const next = g.resetsAt && g.resetsAt > nowSec ? `下次重置 ${hhmm(g.resetsAt)}` : '下次使用後起算';
  return `${g.name} 5 小時額度已補滿 · ${next}`;
}

/** 補滿通知要記住的狀態:上一次有讀數時的剩餘與重置時間,以及上次通知的週期 */
export interface RefillMemo { remaining: number; resetsAt: number | null; notifiedCycle?: number | null; notifiedAt?: number }
export const QUOTA_FULL = 0.999;
const FIVE_HOURS_MS = 5 * 3600_000;
/** 兩次補滿通知的間隔可以比 5 小時短這麼多(時鐘與更新延遲) */
const RESET_SLACK_MS = 10 * 60_000;

/**
 * 判斷哪幾組這次要發補滿通知,並回傳更新後的狀態(純函式,單元測試直接測)。
 * - 第一次看到、或還沒有讀數(null)的不通知;沒有讀數時不覆寫上次的狀態,下一次有讀數照常比較。
 * - 從未滿變成補滿才通知。
 * - 去重:上一次未滿時記下的重置時間就是這一輪的週期,同一個週期只通知一次;
 *   5 小時視窗補滿一次之後,下一次補滿至少要再等一整個視窗,所以上次通知後不到 5 小時(留 10 分鐘誤差)不再通知,
 *   重置後讀數在 0%/1% 來回也不會重複跳。
 */
export function refillCheck(memo: Partial<Record<QuotaKey, RefillMemo>>, groups: QuotaGroup[], nowMs: number): { keys: QuotaKey[]; memo: Partial<Record<QuotaKey, RefillMemo>> } {
  const next: Partial<Record<QuotaKey, RefillMemo>> = { ...memo };
  const keys: QuotaKey[] = [];
  for (const g of groups) {
    if (g.remaining === null) continue;
    const before = memo[g.key];
    let notifiedCycle = before?.notifiedCycle, notifiedAt = before?.notifiedAt;
    if (before && before.remaining < QUOTA_FULL && g.remaining >= QUOTA_FULL) {
      const cycle = before.resetsAt;
      const due = (!notifiedAt || nowMs - notifiedAt >= FIVE_HOURS_MS - RESET_SLACK_MS) && (cycle === null || cycle !== notifiedCycle);
      if (due) { keys.push(g.key); notifiedCycle = cycle; notifiedAt = nowMs; }
    }
    next[g.key] = { remaining: g.remaining, resetsAt: g.resetsAt, notifiedCycle, notifiedAt };
  }
  return { keys, memo: next };
}

/** 剩餘低於這個比例時加斜紋 */
export const QUOTA_LOW = 0.15;
