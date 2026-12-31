/**
 * 專案總覽:用白板、任務與節點狀態彙整出每個專案一張卡片(不呼叫模型),
 * 寫成一份 Markdown(overview.md),畫面只讀那份 Markdown。彙整、輸出與解析都是純函式。
 */
import { blockedBy, BOARD_STATUS_LABEL, needsUser, type BoardItem, type BoardLog } from './board';
import type { AgentInfo, TaskInfo } from './types';

export type OverviewStatus = 'active' | 'waiting' | 'dormant';
export const OVERVIEW_STATUS_LABEL: Record<OverviewStatus, string> = { active: '進行中', waiting: '等你決定', dormant: '全休眠' };

/** Esc 先關目前開啟的專案抽屜;沒有抽屜時由外層關閉總覽。 */
export function overviewEscapeTarget(drawerOpen: boolean): 'drawer' | 'overview' {
  return drawerOpen ? 'drawer' : 'overview';
}

export interface OverviewDep { name: string; label: string }
export interface OverviewProject {
  name: string;
  status: OverviewStatus;
  nodes: string[];
  tasks: string[];
  blocker: { title: string; reason: string } | null;
  deps: OverviewDep[];
  summaries: { time: string; text: string }[];
  updated: string;
}
export interface Overview { updated: string; projects: OverviewProject[] }

export interface OverviewInput {
  agents: ReadonlyArray<AgentInfo>;
  tasks: ReadonlyArray<TaskInfo>;
  items: ReadonlyArray<BoardItem>;
  chiefId: string | null;
  now: number;
}

const TEXT_MAX = 120;
const LABEL_MAX = 8;
const EMPTY_TASK = '目前沒有排定工作';

/** 自由文字壓成一行,避免在 Markdown 裡長出新的標題或欄位。 */
function line(v: string, max = TEXT_MAX): string {
  const t = v.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
/** 專案名稱與箭頭標籤還要避開依賴欄位用的分隔符號。 */
const token = (v: string, max: number) => line(v.replace(/[（）()、,，｜|]/g, ' '), max);

export function stamp(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const folder = (cwd: string) => cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd;
const tagName = (a: AgentInfo | undefined) => (a?.tags?.[0] ? a.tags[0].split('/')[0] : '');

interface Group { agents: AgentInfo[]; items: BoardItem[] }

/**
 * 卡片怎麼分:節點用第一個標籤的專案簡稱;白板項目跟著承辦節點的簡稱,
 * 沒有承辦節點時用同一個白板專案裡其他項目得到的簡稱,再沒有就用白板的專案名稱。
 * 總管與子代理不算;沒有標籤又沒有工作的節點不列。
 */
export function buildOverview(input: OverviewInput): Overview {
  const agents = input.agents.filter(a => !a.parentId && a.id !== input.chiefId);
  const byId = new Map(agents.map(a => [a.id, a]));
  const items = input.items.filter(i => !i.deleted);
  const owner = (i: BoardItem) => tagName(byId.get(i.assigneeId ?? i.plannedAssigneeId ?? ''));
  const boardName = new Map<string, Map<string, number>>();
  for (const i of items) {
    const n = owner(i);
    if (!n) continue;
    const m = boardName.get(i.projectId) ?? new Map<string, number>();
    boardName.set(i.projectId, m.set(n, (m.get(n) ?? 0) + 1));
  }
  const nameOfItem = (i: BoardItem) => token(owner(i) || [...(boardName.get(i.projectId) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] || i.projectName, 24);

  const groups = new Map<string, Group>();
  const group = (name: string) => {
    let g = groups.get(name);
    if (!g) groups.set(name, g = { agents: [], items: [] });
    return g;
  };
  const running = new Map<string, TaskInfo>();
  for (const t of input.tasks) if (t.status === 'running' || t.status === 'awaiting') running.set(t.agentId, t);
  const itemName = new Map(items.map(i => [i.id, nameOfItem(i)]));
  for (const i of items) group(itemName.get(i.id)!).items.push(i);
  for (const a of agents) {
    const name = token(tagName(a) || (running.has(a.id) || a.pendingApproval || a.pendingQuestion ? folder(a.cwd) : ''), 24);
    if (name) group(name).agents.push(a);
  }

  const projects: OverviewProject[] = [];
  const updated = stamp(input.now);
  for (const [name, g] of groups) {
    // 只剩完成或擱置的舊項目、也沒有節點的專案不佔版面
    if (!g.agents.length && g.items.every(i => i.status === 'done' || i.status === 'shelved')) continue;
    const onItem = new Set<string>();
    const tasks: string[] = [];
    for (const i of g.items.filter(x => x.status === 'doing')) {
      tasks.push(line(`#${i.seq} ${i.title}`));
      if (i.assigneeId) onItem.add(i.assigneeId);
    }
    for (const a of g.agents) {
      const t = running.get(a.id);
      if (t && !onItem.has(a.id)) tasks.push(line(`${a.name}:${t.title}`));
    }
    if (!tasks.length) for (const i of g.items.filter(x => x.status === 'assigned')) tasks.push(line(`待開工 #${i.seq} ${i.title}`));

    const waits: { title: string; reason: string }[] = [];
    for (const a of g.agents) {
      if (a.pendingApproval) waits.push({ title: line(`${a.name} 等你授權`), reason: line(`${a.pendingApproval.tool} · ${a.pendingApproval.summary}`, 300) });
      else if (a.pendingQuestion) waits.push({ title: line(`${a.name} 有問題問你`), reason: line(a.pendingQuestion.questions[0]?.question ?? '', 300) });
    }
    for (const i of g.items.filter(needsUser)) {
      const why = i.proposal ? '提議,等你決定要不要上白板' : i.suggestion && i.status === 'todo' ? `總管建議派給 ${i.suggestion.agentName},等你按` : BOARD_STATUS_LABEL[i.status];
      waits.push({ title: line(`#${i.seq} ${i.title}`), reason: line(`${why}${i.lastReport ? `。${i.lastReport}` : ''}`, 300) });
    }
    const blocker = waits.length ? { title: waits[0].title, reason: waits.length > 1 ? line(`${waits[0].reason}(另有 ${waits.length - 1} 件)`, 340) : waits[0].reason } : null;

    const asleep = g.agents.every(a => a.state === 'sleeping' || a.state === 'lost');
    const busy = g.items.some(i => i.status === 'doing' || i.status === 'assigned');
    const status: OverviewStatus = blocker ? 'waiting' : asleep && !busy ? 'dormant' : 'active';

    const deps = new Map<string, string>();
    for (const i of g.items) {
      if (i.status === 'done' || i.status === 'shelved') continue;
      for (const up of blockedBy(i, items)) {
        const from = itemName.get(up.id);
        if (from && from !== name && !deps.has(from)) deps.set(from, token(up.title, LABEL_MAX));
      }
    }

    const logs: BoardLog[] = g.items.flatMap(i => i.log.filter(l => l.kind === 'reported' || l.kind === 'review' || l.kind === 'stuck' || l.kind === 'accepted').map(l => ({ ...l, text: `#${i.seq} ${l.text || i.title}` })));
    const ids = new Set(g.agents.map(a => a.id));
    const ended = input.tasks.filter(t => ids.has(t.agentId) && t.status === 'done' && t.endedAt).map(t => ({ ts: t.endedAt!, text: `${t.agentName} 完成:${t.title}` }));
    const summaries = [...logs, ...ended].sort((a, b) => b.ts - a.ts).slice(0, 5).map(s => ({ time: stamp(s.ts).slice(5), text: line(s.text, 200) }));

    // 自己沒有工作、只是在等上游時照實寫,不要只留一句「沒有排定工作」
    if (!tasks.length && deps.size) tasks.push(line(`等上游:${[...deps.keys()].join('、')}`));

    projects.push({
      name, status, blocker,
      nodes: g.agents.map(a => token(a.name, 40)),
      tasks: tasks.slice(0, 6),
      deps: [...deps].map(([n, label]) => ({ name: n, label })),
      summaries, updated,
    });
  }
  const rank: Record<OverviewStatus, number> = { waiting: 0, active: 1, dormant: 2 };
  projects.sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name, 'zh-Hant'));
  return { updated, projects };
}

export function toMarkdown(o: Overview): string {
  const out = ['---', `updated: ${o.updated}`, 'mode: readonly', '---', ''];
  for (const p of o.projects) {
    out.push(`## ${p.name}`, `- 狀態：${OVERVIEW_STATUS_LABEL[p.status]}`);
    if (p.nodes.length) out.push(`- 節點：${p.nodes.join('、')}`);
    for (const t of p.tasks.length ? p.tasks : [EMPTY_TASK]) out.push(`- 進行中：${t}`);
    out.push(`- 卡住的事：${p.blocker ? `等你決定：${p.blocker.title}` : '無'}`);
    if (p.blocker?.reason) out.push(`- 卡住原因：${p.blocker.reason}`);
    out.push(`- 依賴：${p.deps.length ? p.deps.map(d => (d.label ? `${d.name}（${d.label}）` : d.name)).join('、') : '無'}`);
    for (const s of p.summaries) out.push(`- 摘要：${s.time}｜${s.text}`);
    out.push(`- 更新：${p.updated}`, '');
  }
  return out.join('\n');
}

/** 讀回 overview.md;不認得的欄位忽略,缺欄位用空值。 */
export function parseOverview(md: string): Overview {
  const o: Overview = { updated: '', projects: [] };
  let p: OverviewProject | null = null;
  for (const raw of md.split(/\r?\n/)) {
    const l = raw.trim();
    if (l.startsWith('## ')) {
      p = { name: l.slice(3).trim(), status: 'active', nodes: [], tasks: [], blocker: null, deps: [], summaries: [], updated: '' };
      o.projects.push(p);
      continue;
    }
    if (!p) { if (l.startsWith('updated:')) o.updated = l.slice(8).trim(); continue; }
    const m = /^- ([^：]+)：(.*)$/.exec(l);
    if (!m) continue;
    const [, key, value] = m;
    const v = value.trim();
    if (key === '狀態') p.status = (Object.keys(OVERVIEW_STATUS_LABEL) as OverviewStatus[]).find(s => OVERVIEW_STATUS_LABEL[s] === v) ?? 'active';
    else if (key === '節點') p.nodes = v.split('、').filter(Boolean);
    else if (key === '進行中') { if (v && v !== EMPTY_TASK) p.tasks.push(v); }
    else if (key === '卡住的事') { if (v && v !== '無') p.blocker = { title: v.replace(/^等你決定：/, ''), reason: '' }; }
    else if (key === '卡住原因') { if (p.blocker) p.blocker.reason = v; }
    else if (key === '依賴') {
      if (v !== '無') for (const part of v.split(/[、,，](?![^（]*）)/)) {
        const d = /^(.*?)(?:（(.*)）)?$/.exec(part.trim());
        if (d?.[1]) p.deps.push({ name: d[1].trim(), label: d[2]?.trim() ?? '' });
      }
    } else if (key === '摘要') {
      const i = v.indexOf('｜');
      p.summaries.push(i < 0 ? { time: '', text: v } : { time: v.slice(0, i), text: v.slice(i + 1) });
    } else if (key === '更新') p.updated = v;
  }
  return o;
}

/** 畫面上的排列:有相依的接在上游後面(箭頭短、方向一致),其餘照原本順序。 */
export function layoutOrder(projects: readonly OverviewProject[]): OverviewProject[] {
  const by = new Map(projects.map(p => [p.name, p]));
  const down = new Map<string, OverviewProject[]>();
  for (const p of projects) for (const d of p.deps) if (by.has(d.name)) down.set(d.name, [...(down.get(d.name) ?? []), p]);
  const out = new Set<OverviewProject>();
  const walk = (p: OverviewProject) => {
    if (out.has(p)) return;
    out.add(p);
    for (const next of down.get(p.name) ?? []) walk(next);
  };
  for (const p of projects) if (down.has(p.name) && !p.deps.some(d => by.has(d.name))) walk(p);
  // 互相依賴(環)的沒有起點,照原順序接著走
  for (const p of projects) if (down.has(p.name)) walk(p);
  for (const p of projects) walk(p);
  return [...out];
}

/** 「問總管」送出的文字:自動帶上專案名稱。 */
export const askChiefText = (project: string, question: string) => `［專案：${project}］${question.trim()}`;
