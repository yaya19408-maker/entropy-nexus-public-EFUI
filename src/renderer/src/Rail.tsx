import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { STATE_LABEL, type AgentInfo } from '../../shared/types';
import { orderAgents } from '../../shared/node-order';
import { BACKEND_COLOR, hex } from './theme';
import { useAvatar } from './Ring';

/**
 * 對話視窗左側的節點列:對話視窗沒展開時,作業區左邊空出的一條放所有節點的頭像,點了切換到那個節點的對話。
 * 節點多時可以捲動,上下兩個按鈕一次捲三格。
 */
export function DialogRail({ agents, order, chiefId, selectedId, avatars, closing, onSelect }: {
  agents: AgentInfo[]; order: string[]; chiefId: string | null; selectedId: string; avatars: boolean; closing: boolean; onSelect: (id: string) => void;
}) {
  const byId = new Map(agents.map(a => [a.id, a]));
  const ordered = orderAgents(agents, order);
  const tops = ordered.filter(a => !a.parentId || !byId.has(a.parentId));
  const chief = tops.find(a => a.id === chiefId);
  const rows: { a: AgentInfo; sub: boolean }[] = [];
  // 總管最前;其餘醒著的節點在前(需要你處理的、執行中的優先),休眠的排在最後
  const RANK: Record<string, number> = { awaiting: 0, error: 0, lost: 0, working: 1, planning: 1, idle: 2, sleeping: 3 };
  const rest = tops.filter(x => x !== chief).map((a, i) => ({ a, i })).sort((p, q) => (RANK[p.a.state] ?? 2) - (RANK[q.a.state] ?? 2) || p.i - q.i).map(x => x.a);
  for (const a of chief ? [chief, ...rest] : rest) {
    rows.push({ a, sub: false });
    for (const s of ordered) if (s.parentId === a.id) rows.push({ a: s, sub: true });
  }
  const list = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ up: false, down: false });
  const measure = () => {
    const el = list.current;
    if (!el) return;
    setEdge({ up: el.scrollTop > 2, down: el.scrollTop + el.clientHeight < el.scrollHeight - 2 });
  };
  useEffect(() => {
    measure();
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rows.length]);
  // 切換後把目前的節點捲進可見範圍
  useEffect(() => { list.current?.querySelector('.rail-item.on')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [selectedId]);
  const page = (dir: 1 | -1) => list.current?.scrollBy({ top: dir * 3 * 66, behavior: 'smooth' });
  return (
    <nav className={`dlg-rail ${closing ? 'closing' : ''}`} aria-label="切換節點的對話">
      <div className="rail-head"><em>NODES</em><b>{String(rows.length).padStart(2, '0')}</b></div>
      <button type="button" className="rail-step up" disabled={!edge.up} onClick={() => page(-1)} aria-label="往上捲">▲</button>
      <div className="rail-list" ref={list} onScroll={measure}>
        {rows.map(({ a, sub }, i) => (
          <RailItem key={a.id} agent={a} sub={sub} chief={a.id === chiefId} on={a.id === selectedId} avatars={avatars} i={i} onSelect={onSelect} />
        ))}
      </div>
      <button type="button" className="rail-step down" disabled={!edge.down} onClick={() => page(1)} aria-label="往下捲">▼</button>
    </nav>
  );
}

function RailItem({ agent: a, sub, chief, on, avatars, i, onSelect }: { agent: AgentInfo; sub: boolean; chief: boolean; on: boolean; avatars: boolean; i: number; onSelect: (id: string) => void }) {
  const avatar = useAvatar(a.character, avatars);
  return (
    <button type="button" className={`rail-item s-${a.state} ${on ? 'on' : ''} ${sub ? 'sub' : ''}`} style={{ '--i': Math.min(i, 12), '--be': hex(BACKEND_COLOR[a.backend]) } as CSSProperties}
      onClick={() => onSelect(a.id)} aria-current={on ? 'true' : undefined} title={`${a.name}:${STATE_LABEL[a.state]}`}>
      <span className="rail-face">{avatar ? <img src={avatar} alt="" draggable={false} /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}</span>
      <span className="rail-name">{chief && <i>COMMAND</i>}{a.name}</span>
      <em className={`rn-st st-${a.state}`}>{STATE_LABEL[a.state]}</em>
    </button>
  );
}
