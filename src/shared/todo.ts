/**
 * 「待你處理」區（第一版）共用型別與外部回報「需要你:」段落解析。
 * 不依賴 Node 或 Electron，主行程、桌面畫面與遠端測試共用。
 */

export type TodoKind = 'decision' | 'handoff';

export interface InboxTodoItem {
  /** 穩定 ID（由來源檔案、類型、對象與內容產生），劃掉狀態跨重開機仍能對應。 */
  id: string;
  kind: TodoKind;
  /** 轉交對象名稱（僅 handoff 有值）。 */
  target?: string;
  /** 決定文字，或轉交要貼的全文（可多行）。 */
  text: string;
  /** 來源名稱（例如 ChatGPT、Gemini 或 外部回報）。 */
  source: string;
  /** 來源檔案相對路徑。 */
  rel: string;
  /** 收件時間（毫秒）。 */
  at: number;
}

export interface TodoStateView {
  items: InboxTodoItem[];
  /** id → 劃掉時間（毫秒）。 */
  done: Record<string, number>;
}

const TODO_MAX_ITEMS = 50;
const TODO_TEXT_MAX = 4000;
const HEADER_RE = /^\s*(?:#{1,6}\s+)?需要你\s*[:：]\s*(.*)$/;
const ITEM_RE = /^\s*-\s*\[(決定|轉交\s*[:：]\s*([^\]\r\n]+))\]\s*(.*)$/;
const NONE_RE = /^(?:-\s*)?(?:無|沒有|none|n\/a)[。.]?$/i;

function fnv1a(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 ^= ch; h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff); h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** 決定一則待辦項目的穩定 ID。 */
export function todoIdOf(rel: string, kind: TodoKind, target: string | undefined, text: string): string {
  return `inbox:${fnv1a(`${rel}\n${kind}\n${target ?? ''}\n${text.trim()}`)}`;
}

/**
 * 解析外部回報最上方的「需要你:」段落。
 * 支援格式：
 * - [決定] 文字
 * - [轉交:名稱] 要貼的全文（可多行，直到下一個 `- [` 或分隔線 `---`／標題 `#` 為止）
 * 寫「無」或沒有這段時回傳空陣列。
 */
export function parseNeedYouItems(
  rawText: string,
  meta: { rel: string; source: string; at: number },
): InboxTodoItem[] {
  const lines = rawText.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n');
  let start = -1;
  let inlineAfterHeader = '';
  // 只掃描回報最上方（前 40 行），避免誤抓內文引用或範例段落
  const scanLimit = Math.min(lines.length, 40);
  for (let i = 0; i < scanLimit; i++) {
    const l = lines[i];
    const m = l.match(HEADER_RE);
    if (m) {
      start = i + 1;
      inlineAfterHeader = m[1].trim();
      break;
    }
    // 允許開頭空行、單一 Markdown 標題、或是簡短的「來源/日期」中繼行
    if (!l.trim() || /^\s*#{1,6}\s+/.test(l)) continue;
    if (i > 12) break;
  }
  if (start < 0) return [];
  if (inlineAfterHeader && NONE_RE.test(inlineAfterHeader)) return [];

  const out: InboxTodoItem[] = [];
  let cur: { kind: TodoKind; target?: string; lines: string[] } | null = null;
  const commit = () => {
    if (!cur) return;
    const text = cur.lines.join('\n').trim().slice(0, TODO_TEXT_MAX);
    const { kind, target } = cur;
    cur = null;
    if (!text) return;
    const id = todoIdOf(meta.rel, kind, target, text);
    if (out.some(x => x.id === id)) return;
    out.push({
      id,
      kind,
      ...(target ? { target } : {}),
      text,
      source: meta.source,
      rel: meta.rel,
      at: meta.at,
    });
  };

  if (inlineAfterHeader) {
    const im = `- ${inlineAfterHeader}`.match(ITEM_RE);
    if (im) {
      const target = im[2]?.trim();
      cur = target ? { kind: 'handoff', target, lines: [im[3]] } : { kind: 'decision', lines: [im[3]] };
    }
  }

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (!cur && NONE_RE.test(line.trim())) return [];
    const im = line.match(ITEM_RE);
    if (im) {
      commit();
      const target = im[2]?.trim();
      cur = target
        ? { kind: 'handoff', target: target.slice(0, 40), lines: [im[3]] }
        : { kind: 'decision', lines: [im[3]] };
      continue;
    }
    if (cur) {
      // 遇到下一個區塊標題或水平分隔線就結束「需要你:」段落
      if (/^\s*(?:#{1,6}\s+|---+\s*$|\*\*\*+\s*$)/.test(line)) {
        commit();
        break;
      }
      cur.lines.push(line);
    } else {
      if (!line.trim()) continue;
      // 還沒遇到第一個 `- [` 就碰到其他標題或正文，視為這段沒有有效項目
      break;
    }
  }
  commit();
  return out.slice(0, 20);
}

/** 將新解析的待辦項目併入清單，去重並保留最新 TODO_MAX_ITEMS 筆。 */
export function mergeTodoItems(existing: InboxTodoItem[], incoming: InboxTodoItem[]): InboxTodoItem[] {
  if (!incoming.length) return existing;
  const seen = new Set(existing.map(x => x.id));
  const added = incoming.filter(x => !seen.has(x.id));
  if (!added.length) return existing;
  return [...added, ...existing].slice(0, TODO_MAX_ITEMS);
}
