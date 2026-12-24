/**
 * 環外列排序與溢位切分(白板 #180,純函式):
 * 1. 分層穩定排序:忙碌(0) → 醒著(1) → 休眠(2),同一層內保留 orderAgents 的手動順序。
 * 2. 切分可見頭像與「+N」溢位清單:若選中的節點被收進 +N,把它拉到可見最後一格。
 */
import type { OrderAgent } from '../../shared/node-order';

export interface RingOrderAgent extends OrderAgent { state: string }

const BUSY = new Set(['working', 'planning', 'awaiting']);

/** 節點所屬的顯示分層:0 忙碌(最靠近圓環)、1 醒著、2 休眠(最外側並變暗)。 */
export const memberTier = (state: string): 0 | 1 | 2 => (BUSY.has(state) ? 0 : state === 'sleeping' ? 2 : 1);

/** 穩定分層排序:不改變同一層內 orderAgents 排好的手動順序。 */
export function sortRowMembers<T extends RingOrderAgent>(members: readonly T[]): T[] {
  return [...members].sort((p, q) => memberTier(p.state) - memberTier(q.state));
}

/** 切分一列的可見頭像與 +N 溢位清單;若 selectedId 落在 +N 裡,就換到可見最後一格。 */
export function splitRowMembers<T extends { id: string }>(sorted: readonly T[], maxv: number, selectedId: string | null): { vis: T[]; rest: T[] } {
  const cap = sorted.length > maxv ? Math.max(1, maxv - 1) : maxv;
  const vis = sorted.slice(0, cap);
  const rest = sorted.slice(cap);
  if (!selectedId) return { vis, rest };
  const idx = rest.findIndex(a => a.id === selectedId);
  if (idx < 0 || !vis.length) return { vis, rest };
  const displaced = vis[vis.length - 1];
  vis[vis.length - 1] = rest[idx];
  rest.splice(idx, 1);
  rest.unshift(displaced);
  return { vis, rest };
}

/** 把同層內某個節點移動到目標索引(回傳新陣列),用於拖動預覽。 */
export function moveInTier<T extends RingOrderAgent>(list: readonly T[], id: string, toIdx: number): { list: T[]; idx: number } {
  const from = list.findIndex(a => a.id === id);
  if (from < 0) return { list: [...list], idx: -1 };
  const tier = memberTier(list[from].state);
  let lo = from, hi = from;
  while (lo > 0 && memberTier(list[lo - 1].state) === tier) lo--;
  while (hi < list.length - 1 && memberTier(list[hi + 1].state) === tier) hi++;
  const clamped = Math.max(lo, Math.min(hi, toIdx));
  if (clamped === from) return { list: [...list], idx: from };
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(clamped, 0, item);
  return { list: out, idx: clamped };
}
