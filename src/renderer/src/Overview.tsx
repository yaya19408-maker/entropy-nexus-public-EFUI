import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Markdown } from './Markdown';
import { askChiefText, layoutOrder, OVERVIEW_STATUS_LABEL, overviewEscapeTarget, parseOverview, type Overview, type OverviewProject, type OverviewStatus } from '../../shared/overview';
import type { AgentInfo } from '../../shared/types';
import './overview.css';

export const overviewAvailable = typeof window.nexus.overviewState === 'function';

const REFRESH_MS = 30_000;

function StatusIcon({ status }: { status: OverviewStatus }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      {status === 'active' ? <><circle cx="7" cy="7" r="5" /><circle cx="7" cy="7" r="2" fill="currentColor" stroke="none" /></>
        : status === 'waiting' ? <><path d="M7 1.8 L13 12.2 L1 12.2 Z" /><path d="M7 5.6v3M7 10v.9" /></>
          : <path d="M11.4 8.6A4.8 4.8 0 1 1 5.4 2.6a3.9 3.9 0 0 0 6 6z" />}
    </svg>
  );
}
const Chip = ({ status }: { status: OverviewStatus }) => <span className={`ov-chip is-${status}`}><StatusIcon status={status} />{OVERVIEW_STATUS_LABEL[status]}</span>;

interface Edge { key: string; path: string; label: string; x: number; y: number; blocked: boolean }

/**
 * 箭頭一律走卡片之間的空隙:上下相鄰畫直線;同一列走下方空隙(左右的縫放不下標籤);其他走「下方空隙 → 目標左側空隙 → 目標上方空隙」,
 * 不會壓到卡片。
 */
function route(box: HTMLElement, projects: OverviewProject[]): Edge[] {
  const cards = new Map([...box.querySelectorAll<HTMLElement>('[data-ov]')].map(el => [el.dataset.ov!, el]));
  const gap = parseFloat(getComputedStyle(box).rowGap) || 48;
  const edges: Edge[] = [];
  let n = 0;
  for (const p of projects) for (const dep of p.deps) {
    const from = cards.get(dep.name), to = cards.get(p.name);
    if (!from || !to) continue;
    const a = { l: from.offsetLeft, t: from.offsetTop, w: from.offsetWidth, h: from.offsetHeight };
    const b = { l: to.offsetLeft, t: to.offsetTop, w: to.offsetWidth, h: to.offsetHeight };
    const shift = ((n++ % 5) - 2) * 7;
    const sameRow = Math.abs(a.t - b.t) < 2;
    const sameCol = Math.abs(a.l - b.l) < 2;
    let path: string, x: number, y: number;
    const down = b.t - (a.t + a.h), up = a.t - (b.t + b.h);
    if (sameCol && ((down > 0 && down <= gap + 2) || (up > 0 && up <= gap + 2))) {
      const sy = down > 0 ? a.t + a.h : a.t, ty = down > 0 ? b.t : b.t + b.h;
      x = a.l + a.w / 2 + shift * 4;
      y = (sy + ty) / 2;
      path = `M${x} ${sy}L${x} ${ty}`;
    } else if (!sameRow && down > 0 && down <= gap + 2) {
      const sx = a.l + a.w / 2 + shift * 4, tx = b.l + b.w / 2 + shift * 4;
      const gy = a.t + a.h + gap / 2 + shift;
      path = `M${sx} ${a.t + a.h}V${gy}H${tx}V${b.t}`;
      x = (sx + tx) / 2;
      y = gy;
    } else {
      const sx = a.l + a.w / 2 + shift * 4, tx = b.l + b.w / 2 + shift * 4;
      const g1 = a.t + a.h + gap / 2 + shift;
      const g2 = sameRow ? g1 : b.t - gap / 2 + shift;
      const rawGx = b.l - gap / 2 + shift;
      const gx = rawGx >= 10 ? rawGx : b.l + b.w + gap / 2 + shift;
      path = sameRow
        ? `M${sx} ${a.t + a.h}V${g1}H${tx}V${b.t + b.h}`
        : `M${sx} ${a.t + a.h}V${g1}H${gx}V${g2}H${tx}V${b.t}`;
      x = sameRow ? (sx + tx) / 2 : (gx + tx) / 2;
      y = sameRow ? g1 : g2;
    }
    const blocked = projects.find(q => q.name === dep.name)?.status === 'waiting';
    const width = (l: string) => Math.min(120, l.length * 11 + 14);
    const minX = width(dep.label) / 2 + 8;
    if (x < minX) x = minX;
    for (let k = 0; k < 6 && edges.some(e => e.label && Math.abs(e.y - y) < 18 && Math.abs(e.x - x) < (width(e.label) + width(dep.label)) / 2); k++) x += width(dep.label) + 4;
    edges.push({ key: `${dep.name}>${p.name}`, path, label: dep.label, x, y, blocked });
  }
  return edges;
}

function AskChief({ project, chief }: { project: string; chief: AgentInfo | undefined }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const why = !chief ? '還沒有指定總管,到主面板指定後才能問。' : chief.state === 'sleeping' || chief.state === 'lost' ? `總管「${chief.name}」沒有在執行,喚醒後才能送出。` : '';
  const can = !why && !busy && !!text.trim();
  const send = () => {
    if (!can || !chief) return;
    setBusy(true);
    setNote('');
    window.nexus.send(chief.id, askChiefText(project, text))
      .then((r: unknown) => { setText(''); setNote(r === true ? `總管「${chief.name}」正在忙,問題已排進它的佇列。` : `已送給總管「${chief.name}」,回覆在它的對話視窗。`); })
      .catch(e => setNote(String((e as Error).message ?? e)))
      .finally(() => setBusy(false));
  };
  return (
    <form className="ov-ask" onSubmit={e => { e.preventDefault(); send(); }}>
      <label htmlFor="ov-ask-input"><b>問總管</b><span className="ov-ask-tag">專案:{project}</span></label>
      <div>
        <input id="ov-ask-input" value={text} onChange={e => setText(e.target.value)} placeholder="想問這個專案什麼?" />
        <button type="submit" className="primary" disabled={!can}>送出</button>
      </div>
      {(why || note) && <span className="ov-note" role="status">{why || note}</span>}
    </form>
  );
}

function Drawer({ project, all, chief, onClose }: { project: OverviewProject; all: OverviewProject[]; chief: AgentInfo | undefined; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, [project.name]);
  const relations = [
    ...project.deps.map(d => ({ key: `u${d.name}`, text: `上游:${d.name}${d.label ? `(${d.label})` : ''}`, blocked: all.find(p => p.name === d.name)?.status === 'waiting' })),
    ...all.flatMap(p => p.deps.filter(d => d.name === project.name).map(d => ({ key: `d${p.name}`, text: `下游:${p.name}${d.label ? `(${d.label})` : ''}`, blocked: project.status === 'waiting' }))),
  ];
  return (
    <aside className="ov-drawer" role="dialog" aria-label={`${project.name} 詳細`}>
      <header>
        <h2>{project.name}</h2>
        <Chip status={project.status} />
        <button ref={close} type="button" className="ghost" onClick={onClose}>關閉</button>
      </header>
      <div className="ov-drawer-body">
        <h3>進行中項目</h3>
        {project.tasks.length ? <ul>{project.tasks.map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className="ov-none">目前沒有排定工作</p>}
        {project.blocker && <><h3>卡住原因</h3><div className="ov-blocker"><b>{project.blocker.title}</b>{project.blocker.reason && <Markdown text={project.blocker.reason} />}</div></>}
        {relations.length > 0 && <><h3>相依關係</h3><div className="ov-relations">{relations.map(r => <span key={r.key} className={r.blocked ? 'is-blocked' : ''}>{r.text}{r.blocked ? ' · 上游卡住' : ''}</span>)}</div></>}
        <h3>最近摘要</h3>
        {project.summaries.length ? <ol className="ov-summaries">{project.summaries.map((s, i) => <li key={i}><time>{s.time}</time><Markdown text={s.text} /></li>)}</ol> : <p className="ov-none">還沒有回報</p>}
        {project.nodes.length > 0 && <><h3>節點</h3><p>{project.nodes.join('、')}</p></>}
      </div>
      <AskChief key={project.name} project={project.name} chief={chief} />
    </aside>
  );
}

export function OverviewPage({ agents, chiefId, onClose }: { agents: AgentInfo[]; chiefId: string | null; onClose: () => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [edges, setEdges] = useState<Edge[]>([]);
  const grid = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    window.nexus.overviewState!()
      .then(r => { setData(parseOverview(r.markdown)); setError(''); })
      .catch(e => setError(String((e as Error).message ?? e)));
  }, []);
  // 節點狀態變了就早一點重新彙整,其餘定時更新
  const states = agents.map(a => `${a.id}:${a.state}:${a.tags?.[0] ?? ''}`).join() + chiefId;
  useEffect(() => { const t = setTimeout(load, 400); return () => clearTimeout(t); }, [states, load]);
  useEffect(() => { const t = setInterval(load, REFRESH_MS); return () => clearInterval(t); }, [load]);
  const projects = useMemo(() => layoutOrder(data?.projects ?? []), [data]);
  useLayoutEffect(() => {
    const box = grid.current;
    if (!box) return;
    const draw = () => setEdges(route(box, projects));
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(box);
    box.querySelectorAll('[data-ov]').forEach(el => ro.observe(el));
    return () => ro.disconnect();
  }, [projects]);
  const current = projects.find(p => p.name === open);
  const count = (s: OverviewStatus) => projects.filter(p => p.status === s).length;
  const chief = agents.find(a => a.id === chiefId);
  // 用 capture 確保焦點離開抽屜表單後,Esc 仍先關抽屜而不關總覽。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (overviewEscapeTarget(open !== null) === 'drawer') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);
  return (
    <div className="ov-page" role="region" aria-label="專案總覽">
      <header className="ov-head">
        <h1>專案總覽</h1>
        <span className="ov-meta">定時彙整,不呼叫模型{data ? ` · ${data.updated}` : ''}</span>
        <span className="spacer" />
        <span className="ov-legend">
          {(['active', 'waiting', 'dormant'] as const).map(s => <Chip key={s} status={s} />)}
          <span><i className="ov-line" />相依</span><span><i className="ov-line is-blocked" />上游卡住</span>
        </span>
        <button type="button" className="ghost" onClick={onClose}>關閉</button>
      </header>
      {error && <div className="line err">{error}</div>}
      <div className="ov-body">
        <div className="ov-scroll">
          {data && !projects.length && <p className="ov-none ov-empty">還沒有可以彙整的專案。替節點加上「專案/職責」標籤,或在白板上建立項目後就會出現。</p>}
          <div className={`ov-grid ${current ? 'has-open' : ''}`} ref={grid}>
            {projects.map(p => (
              <button key={p.name} type="button" data-ov={p.name} className={`ov-card is-${p.status} ${open === p.name ? 'is-open' : ''}`} aria-expanded={open === p.name} onClick={() => setOpen(p.name)}>
                <span className="ov-card-head"><b>{p.name}</b><Chip status={p.status} /></span>
                <span className="ov-field"><em>進行中</em><span>{p.tasks[0] ?? '目前沒有排定工作'}{p.tasks.length > 1 ? ` 等 ${p.tasks.length} 件` : ''}</span></span>
                <span className={`ov-field ${p.blocker ? 'ov-stuck' : ''}`}><em>卡住的事</em><span>{p.blocker ? `等你決定:${p.blocker.title}` : '無'}</span></span>
              </button>
            ))}
            <svg className="ov-arrows" aria-hidden="true">
              <defs>
                <marker id="ov-head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" /></marker>
                <marker id="ov-head-blocked" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" /></marker>
              </defs>
              {edges.map(e => <path key={e.key} className={e.blocked ? 'is-blocked' : ''} d={e.path} markerEnd={`url(#${e.blocked ? 'ov-head-blocked' : 'ov-head'})`} />)}
            </svg>
            {edges.filter(e => e.label).map(e => <span key={e.key} className={`ov-edge-label ${e.blocked ? 'is-blocked' : ''}`} style={{ left: e.x, top: e.y }}>{e.label}</span>)}
          </div>
        </div>
        {current && <Drawer project={current} all={projects} chief={chief} onClose={() => setOpen(null)} />}
      </div>
      <footer className="ov-foot">
        <span>共 {projects.length} 個專案 · {count('active')} 進行中 · {count('waiting')} 等你決定 · {count('dormant')} 全休眠</span>
        <span>來源:overview.md(唯讀 · 點卡片看詳細)</span>
      </footer>
    </div>
  );
}
