/**
 * 主面板圓環 v2 排序與溢位切分(純函式):
 * 1. 兩層穩定分層:活躍(0: 所有非 sleeping 狀態) → 休眠(1: sleeping 一律在後)。
 * 2. 同一層內:手動排過(存在於 order)的節點照手動順序排在前面;
 *    沒排過的節點排在後面,依最近互動時間(stateSince ?? createdAt)由新到舊排序。
 * 3. 切分可見頭像與「+N」溢位清單:超過 maxv(預設 5)才收折;若 selectedId 落在 +N 裡,
 *    拉到可見最後一格,且不重複出現在 +N 清單中。
 */
import type { OrderAgent } from '../../shared/node-order';

export interface RingOrderAgent extends OrderAgent {
  state: string;
  stateSince?: number;
}

/** ⤒ 移到最前面:只把被動到的 id 放到明確手動清單最前,其他未排過的節點維持不在清單內(繼續照最近互動排)。 */
export function promoteExplicitOrder(explicitOrder: readonly string[], id: string): string[] {
  return [id, ...explicitOrder.filter(x => x !== id)];
}

/**
 * 拖動放開後更新明確手動清單:
 * 照預覽的順序,把同一層從開頭到被拖節點為止的所有最上層節點寫進明確清單,後面接原本清單剩下的部分。
 * 如此放開後的實際排序保證與預覽完全一致,且排在被拖節點後面的未排過節點仍繼續照最近互動排。
 */
export function dropExplicitOrder<T extends RingOrderAgent>(
  explicitOrder: readonly string[],
  previewList: readonly T[],
  id: string,
): string[] {
  const at = previewList.findIndex(a => a.id === id);
  if (at < 0) return [...explicitOrder];
  const tier = memberTier(previewList[at].state);
  let lo = at;
  while (lo > 0 && memberTier(previewList[lo - 1].state) === tier) lo--;
  const prefix = previewList
    .slice(lo, at + 1)
    .filter(a => !a.parentId)
    .map(a => a.id);
  const prefixSet = new Set(prefix);
  return [...prefix, ...explicitOrder.filter(x => !prefixSet.has(x))];
}

/** 兩層分層:0 活躍(忙碌/待機/異常/待授權)、1 休眠。 */
export const memberTier = (state: string): 0 | 1 => (state === 'sleeping' ? 1 : 0);

const recency = (a: RingOrderAgent) => a.stateSince ?? a.createdAt;

/**
 * 依使用者決定 1 排序:
 * - 休眠一律排在活躍後面(即使休眠的最近互動較新)。
 * - 同層內:手動排過的(manualOrder 含其 id)優先並照手動順序;
 *   未手動排過的接在後面,依最近互動由新到舊排。
 */
export function sortRowMembers<T extends RingOrderAgent>(members: readonly T[], manualOrder: readonly string[] = []): T[] {
  const rank = new Map<string, number>();
  manualOrder.forEach((id, i) => { if (!rank.has(id)) rank.set(id, i); });
  return [...members].sort((p, q) => {
    const td = memberTier(p.state) - memberTier(q.state);
    if (td !== 0) return td;
    const pr = rank.get(p.id), qr = rank.get(q.id);
    if (pr !== undefined && qr !== undefined) return pr - qr;
    if (pr !== undefined) return -1;
    if (qr !== undefined) return 1;
    const rd = recency(q) - recency(p);
    if (rd !== 0) return rd;
    return p.createdAt - q.createdAt;
  });
}

/** 切分一列的可見頭像與 +N 溢位清單;若 selectedId 落在 +N 裡,就換到可見最後一格且不重複。 */
export function splitRowMembers<T extends { id: string }>(sorted: readonly T[], maxv = 5, selectedId: string | null = null): { vis: T[]; rest: T[] } {
  if (sorted.length <= maxv) return { vis: [...sorted], rest: [] };
  const vis = sorted.slice(0, maxv);
  const rest = sorted.slice(maxv);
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
