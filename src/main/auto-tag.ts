import type { AgentInfo, TaskInfo } from '../shared/types';

export const AUTO_TAG_TURNS = 5;

export interface AutoTagEntry {
  /** 已累積的使用者完成回合數 */
  turns: number;
  /** 已滿 5 輪、尚未送達總管(例如目前沒有總管或總管忙線中) */
  pending?: boolean;
  /** 已送進總管佇列或已不必再提醒;重啟後也不再重複通知 */
  notified?: boolean;
}

export type AutoTagState = Record<string, AutoTagEntry>;

/** 使用者自己送出、且回合正常結束才算一輪(排除節點交辦、白板、排程、流程、會議、額度恢復、模擬自動運作、中斷/失敗)。 */
export function isUserTurn(task: Pick<TaskInfo, 'source' | 'from' | 'status'>): boolean {
  if (task.status !== 'done') return false;
  const source = task.source ?? 'desktop';
  if (source !== 'desktop' && source !== 'remote' && source !== 'call') return false;
  const f = task.from;
  if (f?.board || f?.flow || f?.schedule || f?.resume || f?.meeting || f?.id === 'report') return false;
  return true;
}

/** 通知前再次檢查:節點還存在、不是子代理、不是總管本身、且仍沒有任何標籤。 */
export function shouldNotifyAutoTag(
  agent: Pick<AgentInfo, 'id' | 'parentId' | 'tags'> | undefined,
  chiefId: string | null,
): boolean {
  if (!agent) return false;
  if (agent.parentId) return false;
  if (chiefId && agent.id === chiefId) return false;
  if (agent.tags && agent.tags.length > 0) return false;
  return true;
}

/** 通知文字只含節點名稱與工作目錄,不含對話內容。 */
export function formatAutoTagNotice(agent: Pick<AgentInfo, 'name' | 'cwd'>): string {
  return `新節點「${agent.name}」(工作目錄:${agent.cwd})已經和使用者對話滿 ${AUTO_TAG_TURNS} 輪,目前還沒有標籤。請依工作目錄或對話判斷它的專案與職責,用 node_tag 替它貼上「專案簡稱/職責」標籤。`;
}

export function parseAutoTagState(raw: string | null | undefined): AutoTagState {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: AutoTagState = {};
    for (const [id, entry] of Object.entries(v)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const turns = typeof e.turns === 'number' && Number.isFinite(e.turns) && e.turns >= 0 ? Math.floor(e.turns) : 0;
      const item: AutoTagEntry = { turns };
      if (e.pending === true) item.pending = true;
      if (e.notified === true) item.notified = true;
      out[id] = item;
    }
    return out;
  } catch {
    return {};
  }
}

export interface AutoTagDeps {
  enabled(): boolean;
  initial?: AutoTagState;
  save(state: AutoTagState): void;
  ready(agentId: string): void;
}

export class AutoTagTracker {
  private state: AutoTagState;
  private d: AutoTagDeps;

  constructor(d: AutoTagDeps) {
    this.d = d;
    this.state = { ...(d.initial ?? {}) };
  }

  private persist(): void {
    this.d.save(this.state);
  }

  /** 使用者新增節點時呼叫;只在功能開啟時開始追蹤。 */
  track(agentId: string): void {
    if (!this.d.enabled()) return;
    if (this.state[agentId]) return;
    this.state[agentId] = { turns: 0 };
    this.persist();
  }

  /** 節點被移除時清掉追蹤狀態。 */
  remove(agentId: string): void {
    if (!(agentId in this.state)) return;
    delete this.state[agentId];
    this.persist();
  }

  /** 回合結束時呼叫;滿 AUTO_TAG_TURNS 輪且仍符合條件時標記 pending 並通知總管送出。 */
  onTurnEnded(
    agent: Pick<AgentInfo, 'id' | 'parentId' | 'tags'>,
    task: Pick<TaskInfo, 'source' | 'from' | 'status'>,
    chiefId: string | null,
  ): boolean {
    if (!this.d.enabled()) return false;
    const entry = this.state[agent.id];
    if (!entry || entry.notified) return false;
    if (!shouldNotifyAutoTag(agent, chiefId)) return false;
    if (!isUserTurn(task)) return false;
    entry.turns += 1;
    if (entry.turns >= AUTO_TAG_TURNS && !entry.pending) {
      entry.pending = true;
      this.persist();
      this.d.ready(agent.id);
      return true;
    }
    this.persist();
    return false;
  }

  /** 總管通知確定已排進佇列時呼叫。 */
  markNotified(agentId: string): void {
    const entry = this.state[agentId];
    if (!entry) return;
    delete entry.pending;
    entry.notified = true;
    this.persist();
  }

  /** 通知送出前發現節點已經有標籤、成為總管或被刪除時呼叫:不再等待也不再重複提醒。 */
  clearPending(agentId: string): void {
    const entry = this.state[agentId];
    if (!entry || !entry.pending) return;
    delete entry.pending;
    entry.notified = true;
    this.persist();
  }

  /** 找出尚未送達總管的節點 id。 */
  pendingIds(): string[] {
    return Object.entries(this.state)
      .filter(([, e]) => e.pending && !e.notified)
      .map(([id]) => id);
  }

  /** 唯讀快照(測試用)。 */
  get(agentId: string): AutoTagEntry | undefined {
    return this.state[agentId] ? { ...this.state[agentId] } : undefined;
  }
}
