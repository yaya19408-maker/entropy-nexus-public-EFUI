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
  const arr = Array.isArray(list) ? list : typeof list === 'string' ? list.split(/[,、,\n]/) : [];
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
