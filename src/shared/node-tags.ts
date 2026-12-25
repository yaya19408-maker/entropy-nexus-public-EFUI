/**
 * 節點標籤(總管給的「專案簡稱/職責」,例如「主控/版本控制」):取代全文搜尋,讓使用者一眼認出節點在哪個專案負責什麼。
 * 標籤跟著節點,不跟著總管身分:節點當總管時畫面不顯示,解除總管後照樣顯示。
 */
export const NODE_TAG_MAX = 3;
const SHORT_MAX = 8;
const ROLE_MAX = 10;

/** 整理一個標籤:全形斜線改半形、去掉多餘空白;格式不對時回傳說明。 */
export function normalizeTag(raw: string): { tag: string } | { error: string } {
  const s = String(raw ?? '').replace(/[／\\]/g, '/').replace(/\s+/g, ' ').trim();
  const parts = s.split('/').map(p => p.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { error: `標籤「${s}」要寫成「專案簡稱/職責」,例如「主控/版本控制」` };
  if ([...parts[0]].length > SHORT_MAX) return { error: `標籤「${s}」的專案簡稱太長(最多 ${SHORT_MAX} 個字)` };
  if ([...parts[1]].length > ROLE_MAX) return { error: `標籤「${s}」的職責太長(最多 ${ROLE_MAX} 個字)` };
  return { tag: `${parts[0]}/${parts[1]}` };
}

/** 整理一組標籤:去重,最多 NODE_TAG_MAX 個;有任何一個格式不對就丟出錯誤。 */
export function normalizeTags(list: unknown): string[] {
  const arr = Array.isArray(list) ? list : typeof list === 'string' ? list.split(/[,，、\n]/) : [];
  const out: string[] = [];
  for (const raw of arr) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const r = normalizeTag(raw);
    if ('error' in r) throw new Error(r.error);
    if (!out.includes(r.tag)) out.push(r.tag);
  }
  if (out.length > NODE_TAG_MAX) throw new Error(`一個節點最多 ${NODE_TAG_MAX} 個標籤`);
  return out;
}

/** 篩選列的一格:專案簡稱(「主控」)或完整標籤(「主控/版本控制」)。 */
export interface TagChip { key: string; label: string; count: number; project: boolean }

type TagAgent = { id: string; parentId: string | null; tags?: string[] };

/**
 * 篩選列:從非總管、非子代理的節點收集標籤,依專案簡稱分組。每個專案先一格專案簡稱,
 * 專案底下有兩個以上職責時再列出各個完整標籤;count 是有這個標籤的節點數。
 */
export function tagChips(agents: TagAgent[], chiefId: string | null): TagChip[] {
  const byProject = new Map<string, Map<string, number>>();
  for (const a of agents) {
    if (a.parentId || a.id === chiefId) continue;
    const seen = new Set<string>();
    for (const t of a.tags ?? []) {
      const short = t.split('/')[0];
      const m = byProject.get(short) ?? new Map<string, number>();
      byProject.set(short, m);
      m.set(t, (m.get(t) ?? 0) + 1);
      if (!seen.has(short)) { seen.add(short); m.set('', (m.get('') ?? 0) + 1); }
    }
  }
  const out: TagChip[] = [];
  for (const [short, m] of [...byProject].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant'))) {
    out.push({ key: short, label: short, count: m.get('') ?? 0, project: true });
    const roles = [...m].filter(([k]) => k).sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant'));
    if (roles.length > 1) for (const [t, n] of roles) out.push({ key: t, label: t.split('/')[1], count: n, project: false });
  }
  return out;
}

/** 節點符不符合篩選:篩選是專案簡稱時比對簡稱,是完整標籤時比對整個標籤;子代理跟著上層節點。 */
export function tagMatches(agent: TagAgent, filter: string, byId: Map<string, TagAgent>): boolean {
  let a: TagAgent | undefined = agent;
  for (let i = 0; a?.parentId && i < 8; i++) a = byId.get(a.parentId) ?? undefined;
  const tags = (a ?? agent).tags ?? [];
  return filter.includes('/') ? tags.includes(filter) : tags.some(t => t.split('/')[0] === filter);
}

/** 篩選列:只列出專案簡稱(不列職責),依節點數由多到少排列(同數量依 zh-Hant 固定排序,重開不會跳)。 */
export function projectChips(agents: TagAgent[], chiefId: string | null = null): TagChip[] {
  const counts = new Map<string, number>();
  for (const a of agents) {
    if (a.parentId || a.id === chiefId) continue;
    const seen = new Set<string>();
    for (const t of a.tags ?? []) {
      const short = t.split('/')[0];
      if (!seen.has(short)) { seen.add(short); counts.set(short, (counts.get(short) ?? 0) + 1); }
    }
  }
  return [...counts]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'zh-Hant'))
    .map(([short, count]) => ({ key: short, label: short, count, project: true }));
}

export const PROJECT_TAG_SLOTS = ['yellow', 'magenta', 'mint'] as const;
export type ProjectTagSlot = typeof PROJECT_TAG_SLOTS[number] | 'overflow';

export const tagProject = (tag: string): string => tag.split('/')[0];
export const tagRole = (tag: string): string => tag.split('/')[1] ?? tag;

/** 依節點數由多到少(同數依 zh-Hant 固定排序)產生專案排名順序;純函式,重開不變。 */
export function projectOrderByCount(agents: TagAgent[], chiefId: string | null = null): string[] {
  return projectChips(agents, chiefId).map(c => c.key);
}

/** 專案對應的樣式槽位:只用三色(0 黃 → 1 洋紅 → 2 薄荷綠);第 4 個起一律回傳 overflow。 */
export function projectSlot(project: string, order: readonly string[]): ProjectTagSlot {
  const idx = order.indexOf(project);
  if (idx < 0 || idx >= PROJECT_TAG_SLOTS.length) return 'overflow';
  return PROJECT_TAG_SLOTS[idx];
}

export interface VisibleTagItem { full: string; label: string; project: string }

/** 卡片顯示的標籤:未選專案時顯示完整「專案/職責」並依專案排名排序;選了某專案時只留該專案職責。 */
export function visibleCardTags(tags: readonly string[] | undefined, filterProject: string, projectOrder?: readonly string[]): VisibleTagItem[] {
  if (!tags?.length) return [];
  const fp = filterProject.trim();
  const out: VisibleTagItem[] = [];
  for (const full of tags) {
    const project = tagProject(full);
    if (fp && project !== fp) continue;
    out.push({ full, label: fp ? tagRole(full) : full, project });
  }
  if (!fp && projectOrder?.length) {
    const rank = (p: string) => {
      const i = projectOrder.indexOf(p);
      return i >= 0 ? i : Number.POSITIVE_INFINITY;
    };
    out.sort((a, b) => (rank(a.project) - rank(b.project)) || a.project.localeCompare(b.project, 'zh-Hant') || a.full.localeCompare(b.full, 'zh-Hant'));
  }
  return out;
}

/**
 * 卡片三色分流:
 * - 未選專案且有前 3 名有色(黃/洋紅/薄荷)標籤時,直接顯示有色標籤,其餘收進 +N;
 * - 未選專案但完全沒有有色標籤時,第一個無色標籤用無色細框完整顯示「專案/職責」,其餘收進 +N;
 * - 選了某專案時直接顯示該專案職責。
 */
export function splitCardTags(
  tags: readonly string[] | undefined,
  filterProject: string,
  projectOrder?: readonly string[],
): { colored: VisibleTagItem[]; overflowCount: number } {
  const all = visibleCardTags(tags, filterProject, projectOrder);
  if (filterProject.trim() || !projectOrder?.length) return { colored: all, overflowCount: 0 };
  const colored: VisibleTagItem[] = [];
  const overflow: VisibleTagItem[] = [];
  for (const it of all) {
    if (projectSlot(it.project, projectOrder) === 'overflow') overflow.push(it);
    else colored.push(it);
  }
  if (!colored.length && overflow.length > 0) {
    return { colored: [overflow[0]], overflowCount: overflow.length - 1 };
  }
  return { colored, overflowCount: overflow.length };
}
