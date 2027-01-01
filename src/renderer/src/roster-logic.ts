import { backendLabel, type AgentInfo } from '../../shared/types.ts';
import { tagProject } from '../../shared/node-tags.ts';

export interface RosterFolder {
  id: string;
  label: string;
  isChief?: boolean;
  isIdleProject?: boolean;
  members: AgentInfo[];
}

export interface RosterFolderView {
  folder: RosterFolder;
  visibleMembers: AgentInfo[];
  overflowMembers: AgentInfo[];
  matchedCount: number;
  collapsed: boolean;
  autoExpanded: boolean;
}

/** 依視窗寬度決定單排資料夾最多顯示幾位成員（超出改以 +N 浮層籤匣展開）。 */
export function visibleCapForWidth(width: number): number {
  if (width >= 1920) return 7;
  if (width >= 1440) return 5;
  return 4;
}

/** 將節點依「總管 → 專案標籤 → 其他節點」分組，並標記全員 sleeping 的閒置專案。 */
export function groupAgents(agents: AgentInfo[], chiefId: string | null): RosterFolder[] {
  const chief = chiefId ? agents.find(a => a.id === chiefId) ?? null : null;
  const byProj = new Map<string, AgentInfo[]>();
  const ungrouped: AgentInfo[] = [];

  for (const a of agents) {
    if (chief && a.id === chief.id) continue;
    const tags = a.tags ?? [];
    const proj = tags.map(t => tagProject(t)).find(Boolean) || '';
    if (proj) {
      const list = byProj.get(proj) ?? [];
      list.push(a);
      byProj.set(proj, list);
    } else {
      ungrouped.push(a);
    }
  }

  const folders: RosterFolder[] = [];
  if (chief) folders.push({ id: 'CHIEF', label: '總管', isChief: true, isIdleProject: false, members: [chief] });
  const projKeys = [...byProj.keys()].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  for (const k of projKeys) {
    const members = byProj.get(k)!;
    const isIdleProject = members.length > 0 && members.every(a => a.state === 'sleeping');
    folders.push({ id: `p:${k}`, label: k, isIdleProject, members });
  }
  if (ungrouped.length || folders.length === 0) {
    const isIdleProject = ungrouped.length > 0 && ungrouped.every(a => a.state === 'sleeping');
    folders.push({ id: 'GENERAL', label: '其他節點', isIdleProject, members: ungrouped });
  }
  return folders;
}

/** 對話窗旁頁籤的狀態排序權重：執行中 → 待命 → 休眠。 */
function siblingStateRank(state: AgentInfo['state']): number {
  if (state === 'working' || state === 'planning' || state === 'awaiting') return 0;
  if (state === 'sleeping') return 2;
  return 1;
}

/** 依「執行中 → 待命 → 休眠」穩定排序兄弟節點，同狀態保留原本順序。 */
export function sortSiblingsByState(members: readonly AgentInfo[]): AgentInfo[] {
  return [...members].sort((a, b) => siblingStateRank(a.state) - siblingStateRank(b.state));
}

/** 給同一分組（含「總管」或專案標籤）回傳排序後的兄弟節點清單，供「翻開的檔案」書背分頁切換。單一成員的夾只回傳自己。 */
export function groupSiblingsOf(agents: AgentInfo[], chiefId: string | null, targetId: string): AgentInfo[] {
  const folders = groupAgents(agents, chiefId);
  const hit = folders.find(f => f.members.some(m => m.id === targetId));
  if (hit) return sortSiblingsByState(hit.members);
  const self = agents.find(a => a.id === targetId);
  return self ? [self] : [];
}

/** 名冊風琴夾：一個專案先顯示幾位成員，其餘收成「+N」。 */
export const ROSTER_MEMBER_CAP = 6;

/** 執行中（含規劃、待授權）或待命的節點算「有人在」；休眠、出錯、失聯不算。 */
export function isRosterOnDuty(state: AgentInfo['state']): boolean {
  return state === 'working' || state === 'planning' || state === 'awaiting' || state === 'idle';
}

/** 沒有執行中或待命成員的專案預設收合。 */
export function folderDefaultOpen(folder: RosterFolder): boolean {
  return folder.members.some(m => isRosterOnDuty(m.state));
}

/** 風琴夾是否展開：搜尋時一律展開；使用者手動展開或收合過的照記住的；其餘依預設。 */
export function resolveFolderOpen(
  folder: RosterFolder,
  manualOpen: ReadonlySet<string>,
  manualClosed: ReadonlySet<string>,
  searching: boolean,
): boolean {
  if (searching) return true;
  if (manualOpen.has(folder.id)) return true;
  if (manualClosed.has(folder.id)) return false;
  return folderDefaultOpen(folder);
}

/** 依「執行中 → 待命 → 休眠」排序後取前 cap 位，其餘算進 +N；showAll 時全部顯示。 */
export function rosterMemberSlice(
  members: readonly AgentInfo[],
  cap: number,
  showAll: boolean,
): { visible: AgentInfo[]; hiddenCount: number } {
  const sorted = sortSiblingsByState(members);
  if (showAll || sorted.length <= cap) return { visible: sorted, hiddenCount: 0 };
  return { visible: sorted.slice(0, cap), hiddenCount: sorted.length - cap };
}

/** 專案分組數 > 5 時才自動收合全員 sleeping 的閒置專案。 */
export function shouldAutoCollapseIdle(folders: RosterFolder[]): boolean {
  return folders.filter(f => !f.isChief && f.id !== 'GENERAL').length > 5;
}

/** 多詞 AND、不分大小寫比對名稱、專案、標籤、後台與模型。 */
export function matchesRosterQuery(agent: AgentInfo, folderLabel: string, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const terms = q.split(/\s+/).filter(Boolean);
  const beLabel = backendLabel(agent.backend) ?? '';
  const hay = [
    agent.name,
    folderLabel,
    ...(agent.tags ?? []),
    agent.backend,
    beLabel,
    agent.model ?? '',
  ].join(' ').toLowerCase();
  return terms.every(t => hay.includes(t));
}

/** 算出每個資料夾的顯示成員、+N 溢出成員與是否收合；搜尋命中時自動展開閒置專案與 +N 成員。 */
export function buildRosterViews(
  folders: RosterFolder[],
  rawQuery: string,
  cap: number,
  manualExpanded: ReadonlySet<string>,
  manualCollapsed: ReadonlySet<string>,
): RosterFolderView[] {
  const searching = rawQuery.trim().length > 0;
  const autoCollapse = shouldAutoCollapseIdle(folders);
  const safeCap = Math.max(1, cap);
  const views: RosterFolderView[] = [];

  for (const folder of folders) {
    const matched = searching
      ? folder.members.filter(a => matchesRosterQuery(a, folder.label, rawQuery))
      : folder.members;

    if (searching && matched.length === 0) continue;

    const isIdle = Boolean(folder.isIdleProject) && !folder.isChief;
    let collapsed = false;
    let autoExpanded = false;

    if (isIdle && !searching) {
      if (manualCollapsed.has(folder.id)) collapsed = true;
      else if (manualExpanded.has(folder.id)) collapsed = false;
      else collapsed = autoCollapse;
    } else if (isIdle && searching && (manualCollapsed.has(folder.id) || (autoCollapse && !manualExpanded.has(folder.id)))) {
      collapsed = false;
      autoExpanded = true;
    }

    const effectiveCap = searching ? matched.length : safeCap;
    const visibleMembers = collapsed ? [] : matched.slice(0, effectiveCap);
    const overflowMembers = collapsed ? [] : matched.slice(effectiveCap);

    views.push({
      folder,
      visibleMembers,
      overflowMembers,
      matchedCount: matched.length,
      collapsed,
      autoExpanded,
    });
  }
  return views;
}

/** 計算各層資料夾的垂直位置（收合的閒置專案只佔 28px 虛線折條＋6px 間距，避免重疊或空洞）。 */
export function computeWaterfallLayout(views: RosterFolderView[], stepPx: number): { tops: number[]; totalH: number } {
  const tops: number[] = [];
  let y = 0;
  for (let i = 0; i < views.length; i++) {
    tops.push(y);
    const isLast = i === views.length - 1;
    if (views[i].collapsed) {
      y += isLast ? 34 : 34;
    } else {
      y += isLast ? 82 : stepPx;
    }
  }
  return { tops, totalH: Math.max(82, y) };
}

export type RosterEscAction = 'close-card' | 'close-overflow' | 'clear-search' | 'close-roster';

/** 名冊開啟時的 Esc 優先順序：角色卡 → +N 浮層籤匣 → 清空搜尋 → 關閉名冊。 */
export function nextRosterEscAction(s: { hasPulling: boolean; hasOverflow: boolean; hasQuery: boolean }): RosterEscAction {
  if (s.hasPulling) return 'close-card';
  if (s.hasOverflow) return 'close-overflow';
  if (s.hasQuery) return 'clear-search';
  return 'close-roster';
}
