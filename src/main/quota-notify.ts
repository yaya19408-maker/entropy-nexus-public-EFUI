import type { Backend, BackendUsage, UsageWindow } from '../shared/types';
import { isFiveHourWindow, isWeekWindow, liveUsed } from '../shared/quota-window';

/**
 * 視窗不在前景時的「低額度 5 小時補滿」Windows 系統通知判斷(純函式,主程序與單元測試共用)。
 * - 只看各組的「5 小時」視窗;讀不到 5 小時的不發。
 * - 原本剩不到 20%(remaining < 0.2)、之後補滿(>= 0.999)才通知。
 * - 同一個重置週期不重複發;無重置時間時至少間隔 5 小時(留 10 分鐘誤差)。
 * - 不影響 renderer 既有的「任何未滿 → 補滿」App 內 QuotaToast。
 */
export type QuotaNotifyKey = 'agy-gemini' | 'claude' | 'codex' | 'agy-other';

export interface LowQuotaMemo {
  remaining: number;
  resetsAt: number | null;
  lowSeen: boolean;
  notifiedCycle?: number | null;
  notifiedAt?: number;
}

export interface LowQuotaRefillNotice {
  key: QuotaNotifyKey;
  name: string;
  resetsAt: number | null;
  weeklyOut: boolean;
}

export const QUOTA_LOW_REFILL_BELOW = 0.2;
export const QUOTA_FULL = 0.999;
const FIVE_HOURS_MS = 5 * 3_600_000;
const RESET_SLACK_MS = 10 * 60_000;

const GROUP_ORDER: QuotaNotifyKey[] = ['agy-gemini', 'claude', 'codex', 'agy-other'];
const GROUP_NAME: Record<QuotaNotifyKey, string> = {
  'agy-gemini': 'Antigravity Gemini',
  claude: 'Claude Code',
  codex: 'Codex',
  'agy-other': 'Antigravity Claude/GPT',
};

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const agyKind = (w: UsageWindow): 'agy-gemini' | 'agy-other' =>
  [w.group ?? '', ...(w.match ?? [])].some(s => /gemini/i.test(s)) ? 'agy-gemini' : 'agy-other';

function windowsByGroup(usage: Partial<Record<Backend, BackendUsage>>): Record<QuotaNotifyKey, UsageWindow[]> {
  const agy = usage.antigravity?.windows ?? [];
  return {
    'agy-gemini': agy.filter(w => agyKind(w) === 'agy-gemini'),
    claude: (usage.claude?.windows ?? []).filter(w => !w.group),
    codex: (usage.codex?.windows ?? []).filter(w => !w.group),
    'agy-other': agy.filter(w => agyKind(w) === 'agy-other'),
  };
}

/** 找出所有 5 小時視窗裡最近一個尚未到達的重置時間(毫秒),供主程序安排定時檢查。 */
export function nextFiveHourResetMs(usage: Partial<Record<Backend, BackendUsage>>, nowMs: number): number | null {
  let next: number | null = null;
  for (const u of Object.values(usage)) {
    for (const w of u?.windows ?? []) {
      if (!isFiveHourWindow(w) || w.resetsAt === null) continue;
      const t = w.resetsAt * 1000;
      if (t > nowMs && (next === null || t < next)) next = t;
    }
  }
  return next;
}

/**
 * 檢查四組 5 小時額度是否由「剩不到 20%」補滿。
 * 回傳應通知清單與更新後的 memo;呼叫端需一律更新 memo(避免視窗回背景後補發過期通知)。
 */
export function lowQuotaRefillCheck(
  memo: Partial<Record<QuotaNotifyKey, LowQuotaMemo>>,
  usage: Partial<Record<Backend, BackendUsage>>,
  nowMs: number,
): { notices: LowQuotaRefillNotice[]; memo: Partial<Record<QuotaNotifyKey, LowQuotaMemo>> } {
  const next: Partial<Record<QuotaNotifyKey, LowQuotaMemo>> = { ...memo };
  const notices: LowQuotaRefillNotice[] = [];
  const grouped = windowsByGroup(usage);

  for (const key of GROUP_ORDER) {
    const fives = grouped[key].filter(isFiveHourWindow);
    if (!fives.length) continue;
    const primary = fives.reduce((a, b) => (liveUsed(b, nowMs) > liveUsed(a, nowMs) ? b : a));
    const remaining = clamp(1 - liveUsed(primary, nowMs));
    const weeklyOut = grouped[key].filter(isWeekWindow).some(w => liveUsed(w, nowMs) >= QUOTA_FULL);
    const before = memo[key];
    let notifiedCycle = before?.notifiedCycle;
    let notifiedAt = before?.notifiedAt;
    let lowSeen = before?.lowSeen ?? false;

    if (remaining < QUOTA_LOW_REFILL_BELOW - 1e-9) {
      lowSeen = true;
    } else if (remaining >= QUOTA_FULL) {
      if (before && lowSeen) {
        const cycle = before.resetsAt;
        const due = (!notifiedAt || nowMs - notifiedAt >= FIVE_HOURS_MS - RESET_SLACK_MS)
          && (cycle === null || cycle !== notifiedCycle);
        if (due) {
          notices.push({ key, name: GROUP_NAME[key], resetsAt: primary.resetsAt, weeklyOut });
          notifiedCycle = cycle;
          notifiedAt = nowMs;
        }
      }
      lowSeen = false;
    }

    next[key] = { remaining, resetsAt: primary.resetsAt, lowSeen, notifiedCycle, notifiedAt };
  }

  return { notices, memo: next };
}

function hhmm(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function lowQuotaNotificationText(n: LowQuotaRefillNotice, nowSec = Date.now() / 1000): { title: string; body: string } {
  const title = `${n.name} 5 小時額度已補滿`;
  const body = n.weeklyOut
    ? '5 小時額度已重置補滿，但每週額度仍已用盡'
    : n.resetsAt && n.resetsAt > nowSec
      ? `下次重置 ${hhmm(n.resetsAt)}`
      : '下次使用後起算';
  return { title, body };
}
