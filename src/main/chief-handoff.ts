import { liveUsed, pickPrimaryWindow } from '../shared/quota-window';
import type { AgentInfo, ChiefHandoffRecord, UsageWindow } from '../shared/types';

/** 接手總管的最低主要額度剩餘百分比(5 小時優先;讀不到則看最短週期)。 */
export const CHIEF_HANDOFF_MIN_LEFT = 40;
/** 接任者出錯時最多再換幾次。 */
export const CHIEF_FAILOVER_MAX = 3;
/** 正在盯著的接任者與已經試過的節點。 */
export interface ChiefFailover { id: string; tried: string[]; ts: number }
/** 保留最近幾筆總管轉交紀錄。 */
export const CHIEF_HANDOFF_MAX = 50;

export type { ChiefHandoffRecord };

export interface ChiefHandoffCandidate {
  agent: AgentInfo;
  window: UsageWindow;
  leftPct: number;
  contextUsed: number;
  contextLabel: string;
}

export type ChiefHandoffDecision =
  | { action: 'off' }
  | { action: 'ok' }
  | { action: 'wait' }
  | { action: 'none'; minLeft: number }
  | { action: 'handoff'; target: ChiefHandoffCandidate; minLeft: number; reason: string };

const formatTokens = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)));

export function contextLabelOf(agent: AgentInfo): string {
  const c = agent.context;
  if (!c || !(c.max > 0)) return '脈絡無讀數';
  const pct = Math.round((c.used / c.max) * 100);
  return `脈絡 ${formatTokens(c.used)}/${formatTokens(c.max)} (${pct}%)`;
}

export function isEligibleChiefCandidate(a: AgentInfo, chiefId: string): boolean {
  if (a.parentId || a.id === chiefId) return false;
  if (a.terminal) return false;
  if (a.state === 'lost' || a.state === 'error') return false;
  if (a.sleepLock) return false;
  if (a.queuePaused) return false;
  return true;
}

/**
 * 決定是否需要自動轉交總管以及交給誰。
 * - quotaShift <= 0(關閉)時不轉交。
 * - 只在總管沒有進行中回合(閒置、出錯、失聯、休眠,且沒有卡住等待/通話)時轉交。
 * - 候選節點需符合資格且主要額度(5 小時優先,否則最短週期)至少剩 max(40%, quotaShift)。
 * - 依累積對話脈絡(agent.context.used)由多到少排序;無脈絡資料排在後,以 spent.tokens、idle 優先、建立時間決勝。
 */
export function pickChiefHandoff(args: {
  chief: AgentInfo | undefined;
  chiefBusy?: boolean;
  chiefLow: string | null;
  quotaShift: number;
  agents: AgentInfo[];
  windowsOf: (agent: AgentInfo) => UsageWindow[];
  /** 候選節點自己是否已被自動調度判為偏低(任一適用週期);偏低的不接手。 */
  lowOf?: (agent: AgentInfo) => string | null;
  /** 此刻不能接手的節點(終止、移除、轉移中,或已達使用者設定的額度上限)。 */
  blocked?: (agent: AgentInfo) => boolean;
  now: number;
}): ChiefHandoffDecision {
  const { chief, chiefBusy = false, chiefLow, quotaShift, agents, windowsOf, lowOf, blocked, now } = args;
  if (quotaShift <= 0) return { action: 'off' };
  if (!chief) return { action: 'ok' };
  if (!chiefLow) return { action: 'ok' };
  // 只有回合進行中(規劃、執行、等授權)要等;額度用完時總管常停在出錯,出錯/失聯/休眠都沒有進行中的回合
  if (chief.state === 'planning' || chief.state === 'working' || chief.state === 'awaiting' || chiefBusy) return { action: 'wait' };

  const minLeft = Math.max(CHIEF_HANDOFF_MIN_LEFT, quotaShift);
  const eligible: ChiefHandoffCandidate[] = [];
  for (const a of agents) {
    if (!isEligibleChiefCandidate(a, chief.id) || blocked?.(a)) continue;
    const w = pickPrimaryWindow(windowsOf(a), now);
    if (!w) continue; // 讀不到額度資料時保守視為不可接手
    const leftPct = Math.round((1 - liveUsed(w, now)) * 100);
    if (leftPct < minLeft) continue;
    // 5 小時夠但每週等其他週期偏低的,接手後下一輪又會被判偏低而互踢
    if (lowOf?.(a)) continue;
    const contextUsed = a.context && a.context.max > 0 ? a.context.used : -1;
    eligible.push({ agent: a, window: w, leftPct, contextUsed, contextLabel: contextLabelOf(a) });
  }

  if (!eligible.length) return { action: 'none', minLeft };

  eligible.sort((x, y) => {
    if (y.contextUsed !== x.contextUsed) return y.contextUsed - x.contextUsed;
    const sx = x.agent.spent?.tokens ?? 0;
    const sy = y.agent.spent?.tokens ?? 0;
    if (sy !== sx) return sy - sx;
    const ix = x.agent.state === 'idle' ? 0 : 1;
    const iy = y.agent.state === 'idle' ? 0 : 1;
    if (ix !== iy) return ix - iy;
    return x.agent.createdAt - y.agent.createdAt;
  });

  const target = eligible[0];
  const reason = `原總管「${chief.name}」額度偏低(${chiefLow}),由「${target.agent.name}」接手(${target.contextLabel},${target.window.label}剩 ${target.leftPct}%)`;
  return { action: 'handoff', target, minLeft, reason };
}

export function parseChiefHandoffs(raw: string | null | undefined): ChiefHandoffRecord[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((r): r is ChiefHandoffRecord =>
      !!r && typeof r.ts === 'number' && typeof r.fromId === 'string' && typeof r.fromName === 'string'
      && typeof r.toId === 'string' && typeof r.toName === 'string' && typeof r.reason === 'string');
  } catch {
    return [];
  }
}

export function appendChiefHandoff(list: ChiefHandoffRecord[], rec: ChiefHandoffRecord): ChiefHandoffRecord[] {
  return [...list, rec].slice(-CHIEF_HANDOFF_MAX);
}
