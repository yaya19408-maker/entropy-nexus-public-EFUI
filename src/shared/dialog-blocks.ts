/**
 * 對話窗內建元件的資料格式:```choices(可點選項)與 ```flow(流程卡)。
 * 只做逐行解析,所有值都是純文字;任何一行不合格式、循環依賴或參照不存在的 id 就回傳 null,
 * 由畫面照一般程式碼區塊顯示。不認得的欄位忽略。
 */
export interface Choice { id: string; label: string; note: string }
export interface ChoicesBlock { prompt: string; options: Choice[] }
export type StepState = 'done' | 'active' | 'pending';
export interface FlowStep {
  id: string;
  label: string;
  state: StepState;
  detail: string;
  after?: string[];
  retry?: string;
  group?: string;
}
export interface FlowBlock {
  title: string;
  steps: FlowStep[];
  /** 至少有一步寫了 after 時採由上往下分層排版;否則維持直線。 */
  layered?: boolean;
  /** 依出現順序整理出的單層模組群組名。 */
  groups?: string[];
}

export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  layer: number;
}
export interface LayoutEdge {
  from: string;
  to: string;
  path: string;
}
export interface FlowLayout {
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  layers: string[][];
}

export interface FlowGroupSummary {
  name: string;
  steps: FlowStep[];
  state: StepState;
  doneCount: number;
}
export interface GroupGraph {
  groups: FlowGroupSummary[];
  /** 無跨模組相依時為空陣列(只畫框不畫箭頭)。 */
  edges: { from: string; to: string }[];
  /** 跨模組相依形成循環(但步驟本身無循環)時不畫繞圈線。 */
  cyclic: boolean;
  ungrouped: FlowStep[];
}

export const FLOW_NODE_W = 112;
export const FLOW_NODE_H = 62;
export const FLOW_COL_GAP = 16;
export const FLOW_ROW_GAP = 32;
export const FLOW_PAD = 8;

const FIELD_MAX = 300;
const SOURCE_MAX = 4000;
const ID_TOKEN = /^[A-Za-z0-9_-]+$/;
const PAIR = /^([A-Za-z_]+):(?:\s+(.*))?$/;

function unquote(v: string): string {
  const t = v.trim();
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0] ? t.slice(1, -1).trim() : t;
}

/** 解析 after: [a, b] 或 after: a(含空清單 []);格式不合回傳 null。 */
function parseIdList(raw: string): string[] | null {
  const t = raw.trim();
  if (!t) return [];
  if (t.startsWith('[') || t.endsWith(']')) {
    if (!t.startsWith('[') || !t.endsWith(']')) return null;
    const inner = t.slice(1, -1).trim();
    if (!inner) return [];
    const ids: string[] = [];
    for (const part of inner.split(',')) {
      const id = unquote(part);
      if (!id || !ID_TOKEN.test(id)) return null;
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  const single = unquote(t);
  return ID_TOKEN.test(single) ? [single] : null;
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

/** 檢查有向圖是否無循環(Kahn 演算法)。 */
export function isAcyclic(ids: string[], edges: { from: string; to: string }[]): boolean {
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of ids) { indeg.set(id, 0); adj.set(id, []); }
  for (const e of edges) {
    if (!indeg.has(e.from) || !indeg.has(e.to)) return false;
    adj.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const q: string[] = [];
  for (const [id, d] of indeg) if (d === 0) q.push(id);
  let seen = 0;
  while (q.length > 0) {
    const cur = q.shift()!;
    seen++;
    for (const next of adj.get(cur)!) {
      const nd = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, nd);
      if (nd === 0) q.push(next);
    }
  }
  return seen === ids.length;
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
  if (!p || !title || p.items.length < 2 || p.items.length > 8) return null;
  const steps: FlowStep[] = [];
  let hasAfter = false;
  for (const i of p.items) {
    const id = i.get('id'), label = i.get('label'), state = i.get('state');
    if (!id || !label || (state !== 'done' && state !== 'active' && state !== 'pending')) return null;
    const step: FlowStep = { id, label, state, detail: i.get('detail') ?? '' };
    if (i.has('after')) {
      const parsedAfter = parseIdList(i.get('after')!);
      if (parsedAfter === null) return null;
      if (parsedAfter.length > 0) {
        step.after = parsedAfter;
        hasAfter = true;
      }
    }
    const retry = i.get('retry')?.trim();
    if (retry) {
      if (!ID_TOKEN.test(retry)) return null;
      step.retry = retry;
    }
    const group = i.get('group')?.trim();
    if (group) step.group = group;
    steps.push(step);
  }
  const idSet = new Set(steps.map(s => s.id));
  if (idSet.size !== steps.length) return null;

  // 驗證參照存在且無自我依賴、無循環
  const edges: { from: string; to: string }[] = [];
  for (const s of steps) {
    if (s.after) {
      for (const dep of s.after) {
        if (!idSet.has(dep) || dep === s.id) return null;
        edges.push({ from: dep, to: s.id });
      }
    }
    if (s.retry && !idSet.has(s.retry)) return null;
  }
  if (hasAfter && !isAcyclic(steps.map(s => s.id), edges)) return null;

  const groups: string[] = [];
  for (const s of steps) if (s.group && !groups.includes(s.group)) groups.push(s.group);

  return {
    title,
    steps,
    ...(hasAfter ? { layered: true } : {}),
    ...(groups.length > 0 ? { groups } : {}),
  };
}

/** 檢查單一水平或垂直線段是否穿過指定矩形內部(不含端點貼邊)。 */
function segmentIntersectsNode(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  n: LayoutNode,
  margin = 1
): boolean {
  const minX = n.x - margin;
  const maxX = n.x + n.w + margin;
  const minY = n.y - margin;
  const maxY = n.y + n.h + margin;
  if (Math.abs(x1 - x2) < 0.001) {
    const x = x1;
    const lo = Math.min(y1, y2);
    const hi = Math.max(y1, y2);
    return x > minX && x < maxX && hi > minY && lo < maxY;
  }
  const y = y1;
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  return y > minY && y < maxY && hi > minX && lo < maxX;
}

/** 檢查正交折線各段是否穿過非端點卡片。 */
function routeHitsOtherNode(
  pts: [number, number][],
  fromId: string,
  toId: string,
  nodes: LayoutNode[]
): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    for (const n of nodes) {
      if (n.id === fromId || n.id === toId) continue;
      if (segmentIntersectsNode(x1, y1, x2, y2, n)) return true;
    }
  }
  return false;
}

/** 將正交點列轉成 SVG path 字串。 */
function toOrthoPath(pts: [number, number][]): string {
  const out: string[] = [`M ${pts[0][0]} ${pts[0][1]}`];
  for (let i = 1; i < pts.length; i++) {
    const [px, py] = pts[i - 1];
    const [x, y] = pts[i];
    if (Math.abs(x - px) < 0.001 && Math.abs(y - py) < 0.001) continue;
    if (Math.abs(x - px) < 0.001) out.push(`V ${y}`);
    else out.push(`H ${x}`);
  }
  return out.join(' ');
}

/** 由上往下分層排版(純函式,可供渲染與單元測試共用)。呼叫端應已通過 isAcyclic 檢查。 */
export function layoutGraph(
  ids: string[],
  edges: { from: string; to: string }[],
  opts?: { nodeW?: number; nodeH?: number; colGap?: number; rowGap?: number; pad?: number }
): FlowLayout {
  const nodeW = opts?.nodeW ?? FLOW_NODE_W;
  const nodeH = opts?.nodeH ?? FLOW_NODE_H;
  const colGap = opts?.colGap ?? FLOW_COL_GAP;
  const rowGap = opts?.rowGap ?? FLOW_ROW_GAP;
  const pad = opts?.pad ?? FLOW_PAD;
  const trackGap = 14;

  const parents = new Map<string, string[]>();
  for (const id of ids) parents.set(id, []);
  for (const e of edges) if (parents.has(e.to)) parents.get(e.to)!.push(e.from);

  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const computeDepth = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let d = 0;
    for (const p of parents.get(id) ?? []) d = Math.max(d, computeDepth(p) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const id of ids) computeDepth(id);

  const layersMap = new Map<number, string[]>();
  let maxLayer = 0;
  for (const id of ids) {
    const l = depth.get(id) ?? 0;
    if (l > maxLayer) maxLayer = l;
    if (!layersMap.has(l)) layersMap.set(l, []);
    layersMap.get(l)!.push(id);
  }
  const layers: string[][] = [];
  let maxCols = 1;
  for (let l = 0; l <= maxLayer; l++) {
    const row = layersMap.get(l) ?? [];
    if (row.length > 0) {
      layers.push(row);
      if (row.length > maxCols) maxCols = row.length;
    }
  }

  let width = maxCols * nodeW + (maxCols - 1) * colGap + pad * 2;
  const height = layers.length * nodeH + (layers.length - 1) * rowGap + pad * 2;
  const nodes: LayoutNode[] = [];
  const nodeById = new Map<string, LayoutNode>();

  layers.forEach((row, r) => {
    const rowW = row.length * nodeW + (row.length - 1) * colGap;
    const startX = (width - rowW) / 2;
    const y = pad + r * (nodeH + rowGap);
    row.forEach((id, c) => {
      const n: LayoutNode = { id, x: startX + c * (nodeW + colGap), y, w: nodeW, h: nodeH, layer: r };
      nodes.push(n);
      nodeById.set(id, n);
    });
  });

  const minNodeX = Math.min(...nodes.map(n => n.x));
  const maxNodeRight = Math.max(...nodes.map(n => n.x + n.w));
  let leftTracks = 0;
  let rightTracks = 0;
  const pendingPaths: { from: string; to: string; pts: [number, number][] }[] = [];

  for (const e of edges) {
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    if (!a || !b) continue;
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + b.w / 2;
    const y2 = b.y;

    const midY = y2 - rowGap / 2;
    const directPts: [number, number][] = Math.abs(x1 - x2) < 0.5
      ? [[x1, y1], [x1, y2 - 2]]
      : [[x1, y1], [x1, midY], [x2, midY], [x2, y2 - 2]];

    if (b.layer <= a.layer + 1 || !routeHitsOtherNode(directPts, e.from, e.to, nodes)) {
      pendingPaths.push({ from: e.from, to: e.to, pts: directPts });
      continue;
    }

    // 跨層會穿過中間卡片:改走外圍側邊通道,依左右交替分配獨立軌道避免重疊
    const useRight = rightTracks <= leftTracks;
    const trackIdx = useRight ? rightTracks++ : leftTracks++;
    const channelX = useRight
      ? maxNodeRight + trackGap * (trackIdx + 1)
      : minNodeX - trackGap * (trackIdx + 1);
    const gutter = Math.min(Math.max(6, 7 + (trackIdx % 3) * 3), Math.max(6, rowGap / 2 - 3));
    const exitY = y1 + gutter;
    const entryY = y2 - gutter;
    pendingPaths.push({
      from: e.from,
      to: e.to,
      pts: [
        [x1, y1],
        [x1, exitY],
        [channelX, exitY],
        [channelX, entryY],
        [x2, entryY],
        [x2, y2 - 2],
      ],
    });
  }

  // 若有左側外通道,整體右移避免負 X 裁切
  const shiftX = leftTracks > 0 ? trackGap * leftTracks : 0;
  if (shiftX > 0) {
    for (const n of nodes) n.x += shiftX;
  }
  const extraW = shiftX + (rightTracks > 0 ? trackGap * rightTracks : 0);
  width += extraW;

  const laidEdges: LayoutEdge[] = pendingPaths.map(p => ({
    from: p.from,
    to: p.to,
    path: toOrthoPath(p.pts.map(([x, y]) => [x + shiftX, y])),
  }));

  return { width, height, nodes, edges: laidEdges, layers };
}

/** 整理單層模組群組摘要與跨模組相依邊。 */
export function buildGroupGraph(steps: FlowStep[]): GroupGraph {
  const byId = new Map(steps.map(s => [s.id, s]));
  const map = new Map<string, FlowStep[]>();
  const ungrouped: FlowStep[] = [];
  for (const s of steps) {
    if (!s.group) { ungrouped.push(s); continue; }
    if (!map.has(s.group)) map.set(s.group, []);
    map.get(s.group)!.push(s);
  }
  const groups: FlowGroupSummary[] = [];
  for (const [name, list] of map) {
    const doneCount = list.filter(s => s.state === 'done').length;
    const state: StepState = list.some(s => s.state === 'active')
      ? 'active'
      : doneCount === list.length
        ? 'done'
        : 'pending';
    groups.push({ name, steps: list, state, doneCount });
  }
  const edgeKeys = new Set<string>();
  const edges: { from: string; to: string }[] = [];
  for (const s of steps) {
    if (!s.group || !s.after) continue;
    for (const dep of s.after) {
      const p = byId.get(dep);
      if (!p?.group || p.group === s.group) continue;
      const k = `${p.group}\0${s.group}`;
      if (edgeKeys.has(k)) continue;
      edgeKeys.add(k);
      edges.push({ from: p.group, to: s.group });
    }
  }
  const cyclic = edges.length > 0 && !isAcyclic(groups.map(g => g.name), edges);
  return { groups, edges, cyclic, ungrouped };
}

/**
 * 按下「送出」時送給節點的文字;帶著問題,節點看得出是在回答哪一題。
 * extra 是使用者自己多填的一句(手機版),收成一行放在序號行之前;不填時和桌面版逐字相同。
 */
export function choiceReply(block: ChoicesBlock, choice: Choice, messageSeq?: number, extra?: string): string {
  const condition = choice.note ? `\n補充條件：${choice.note}` : '';
  const line = (extra ?? '').replace(/\s+/g, ' ').trim();
  const added = line ? `\n我的補充：${line}` : '';
  const cardRef = messageSeq === undefined ? '' : `\n選項卡訊息序號：${messageSeq}`;
  return `「${block.prompt}」我選 ${choice.id}:${choice.label}${condition}${added}${cardRef}`;
}

/** 這段使用者訊息回覆的是不是序號 messageSeq 的這張卡;是的話傳回選了哪一項(有沒有多填一句都認得)。 */
export function answeredChoice(block: ChoicesBlock, messageSeq: number, text: string): Choice | null {
  const ref = `\n選項卡訊息序號：${messageSeq}`;
  if (!text.endsWith(ref)) return null;
  const body = text.slice(0, -ref.length);
  return block.options.find(o => {
    const base = choiceReply(block, o);
    return body === base || (body.startsWith(`${base}\n我的補充：`) && !body.slice(base.length + 1).includes('\n'));
  }) ?? null;
}

/** 附在節點身分提示裡的精簡格式說明(每個節點只送一次)。 */
export const DIALOG_BLOCKS_HINT = `預設用一般文字回覆。只在要使用者選擇,或講步驟/模組結構時附元件;文字說明不省略;使用者要詳細說明時用純文字。
要使用者在 2~4 個方案挑一個:
\`\`\`choices
prompt: 問題
options:
  - id: A
    label: 方案名
    note: 補充(可省)
  - id: B
    label: 另一個方案
\`\`\`
步驟或模組(2~8 步,state: done/active/pending;選填 after:[前置id] 分支匯合、retry:id 標「回到 X」、group:模組名且只一層):
\`\`\`flow
title: 標題
steps:
  - id: a
    label: 起點
    state: done
  - id: b
    label: 分支甲
    state: active
    after: [a]
    detail: 一兩行說明
  - id: c
    label: 分支乙
    state: pending
    after: [a]
  - id: d
    label: 匯合
    state: pending
    after: [b, c]
\`\`\``;
