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
  remaining: number | null;
  resetsAt: number | null;
  weeklyOut: boolean;
  weeklyRemaining: number | null;
}

/** 圓環內的位置依序:左上、右上、右下、左下(和規格的表格相同) */
export const QUOTA_ORDER: QuotaKey[] = ['agy-gemini', 'claude', 'codex', 'agy-other'];

const META: Record<QuotaKey, { name: string; en: string; backend: Backend }> = {
  'agy-gemini': { name: 'Antigravity Gemini', en: 'AGY / GEMINI', backend: 'antigravity' },
  claude: { name: 'Claude Code', en: 'CLAUDE', backend: 'claude' },
  codex: { name: 'Codex', en: 'CODEX', backend: 'codex' },
  'agy-other': { name: 'Antigravity Claude/GPT', en: 'AGY / C-GPT', backend: 'antigravity' },
};

const is5h = (w: UsageWindow) => w.label === '5 小時';
const isWeek = (w: UsageWindow) => w.label === '每週';
const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Antigravity 的群組屬於哪一組:群組名稱或模型清單提到 gemini 的是 Gemini,其餘(Claude、GPT)算另一組 */
const agyKind = (w: UsageWindow): 'agy-gemini' | 'agy-other' =>
  [w.group ?? '', ...(w.match ?? [])].some(s => /gemini/i.test(s)) ? 'agy-gemini' : 'agy-other';

function pick(key: QuotaKey, windows: UsageWindow[]): QuotaGroup {
  const m = META[key];
  const five = windows.find(is5h);
  // 每週額度:不分模型的那一條;有任何一條用盡就標「週額度用盡」
  const weeks = windows.filter(isWeek);
  const weeklyOut = weeks.some(w => w.used >= 0.999);
  const week = weeks.length ? weeks.reduce((a, b) => (b.used > a.used ? b : a)) : null;
  return {
    key, name: m.name, en: m.en,
    remaining: five ? clamp(1 - five.used) : null,
    resetsAt: five?.resetsAt ?? null,
    weeklyOut,
    weeklyRemaining: week ? clamp(1 - week.used) : null,
  };
}

export function quotaGroups(usage: Partial<Record<Backend, BackendUsage>>): QuotaGroup[] {
  const claude = (usage.claude?.windows ?? []).filter(w => !w.group);
  const codex = (usage.codex?.windows ?? []).filter(w => !w.group);
  const agy = usage.antigravity?.windows ?? [];
  const by: Record<QuotaKey, UsageWindow[]> = {
    'agy-gemini': agy.filter(w => agyKind(w) === 'agy-gemini'),
    claude,
    codex,
    'agy-other': agy.filter(w => agyKind(w) === 'agy-other'),
  };
  return QUOTA_ORDER.map(k => pick(k, by[k]));
}

/** 百分比文字:沒有讀數時顯示「—」,不當成 0% 或 100% */
export const pctText = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}`);

export function hhmm(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 下次重置時間的文字;沒有時間或時間已過(額度已補滿、要等下次使用才起算)都寫「使用後起算」 */
export function resetText(resetsAt: number | null, nowSec = Date.now() / 1000): string {
  return resetsAt && resetsAt > nowSec ? `${hhmm(resetsAt)} 重置` : '使用後起算';
}

/** 剩餘低於這個比例時加斜紋 */
export const QUOTA_LOW = 0.15;
