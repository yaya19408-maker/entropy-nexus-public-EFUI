/**
 * 對話窗內建元件的資料格式:```choices(可點選項)與 ```flow(流程卡)。
 * 只做逐行解析,所有值都是純文字;任何一行不合格式就回傳 null,由畫面照一般程式碼區塊顯示。
 * 不認得的欄位忽略。
 */
export interface Choice { id: string; label: string; note: string }
export interface ChoicesBlock { prompt: string; options: Choice[] }
export type StepState = 'done' | 'active' | 'pending';
export interface FlowStep { id: string; label: string; state: StepState; detail: string }
export interface FlowBlock { title: string; steps: FlowStep[] }

const FIELD_MAX = 300;
const SOURCE_MAX = 4000;
const PAIR = /^([A-Za-z_]+):(?:\s+(.*))?$/;

function unquote(v: string): string {
  const t = v.trim();
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0] ? t.slice(1, -1).trim() : t;
}

/** 頂層「鍵: 值」加上一個清單鍵(`- 鍵: 值` 與縮排的續行)。 */
function parse(src: string, listKey: string): { top: Map<string, string>; items: Map<string, string>[] } | null {
  if (src.length > SOURCE_MAX) return null;
  const top = new Map<string, string>();
  const items: Map<string, string>[] = [];
  let inList = false;
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    const indented = /^\s/.test(line);
    const body = line.trim();
    const dash = inList && body.startsWith('- ');
    const m = PAIR.exec(dash ? body.slice(2).trim() : body);
    if (!m) return null;
    const key = m[1];
    const value = unquote(m[2] ?? '');
    if (value.length > FIELD_MAX) return null;
    if (dash) items.push(new Map([[key, value]]));
    else if (inList && indented) {
      const item = items[items.length - 1];
      if (!item || item.has(key)) return null;
      item.set(key, value);
    } else {
      if (indented || top.has(key)) return null;
      inList = key === listKey;
      if (inList && value) return null;
      top.set(key, value);
    }
  }
  return { top, items };
}

export function parseChoices(src: string): ChoicesBlock | null {
  const p = parse(src, 'options');
  const prompt = p?.top.get('prompt');
  if (!p || !prompt || p.items.length < 2 || p.items.length > 4) return null;
  const options = p.items.map(i => ({ id: i.get('id') ?? '', label: i.get('label') ?? '', note: i.get('note') ?? '' }));
  if (options.some(o => !o.id || o.id.length > 2 || !o.label)) return null;
  if (new Set(options.map(o => o.id)).size !== options.length) return null;
  return { prompt, options };
}

export function parseFlow(src: string): FlowBlock | null {
  const p = parse(src, 'steps');
  const title = p?.top.get('title');
  if (!p || !title || p.items.length < 2 || p.items.length > 6) return null;
  const steps: FlowStep[] = [];
  for (const i of p.items) {
    const id = i.get('id'), label = i.get('label'), state = i.get('state');
    if (!id || !label || (state !== 'done' && state !== 'active' && state !== 'pending')) return null;
    steps.push({ id, label, state, detail: i.get('detail') ?? '' });
  }
  if (new Set(steps.map(s => s.id)).size !== steps.length) return null;
  return { title, steps };
}

/** 按下「送出」時送給節點的文字;帶著問題,節點看得出是在回答哪一題。 */
export function choiceReply(block: ChoicesBlock, choice: Choice): string {
  return `「${block.prompt}」我選 ${choice.id}:${choice.label}`;
}

/** 附在節點身分提示裡的格式說明(每個節點只送一次,刻意寫得很短)。 */
export const DIALOG_BLOCKS_HINT = `對話窗能把兩種區塊畫成元件,只在真的需要時用。要使用者在 2~4 個方案裡挑一個時:
\`\`\`choices
prompt: 問題(一行)
options:
  - id: A
    label: 方案名
    note: 一句補充(可省略)
  - id: B
    label: 另一個方案
\`\`\`
說明 3~4 個步驟的進度時(state 是 done、active 或 pending):
\`\`\`flow
title: 標題
steps:
  - id: a
    label: 第一步
    state: done
    detail: 一兩行說明
  - id: b
    label: 第二步
    state: pending
\`\`\``;
