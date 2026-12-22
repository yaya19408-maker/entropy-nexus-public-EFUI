import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { BACKEND_LABEL, STATE_LABEL, STATE_ZONE, type AgentInfo, type LinkInfo, type MeetingView, type Zone } from '../../shared/types';
import { moveRelative, orderAgents, topOrder } from '../../shared/node-order';
import { BACKEND_COLOR, hex } from './theme';

/**
 * 主面板(endfield-ui 重建版):節點依狀態分在幾個區塊裡,每個節點是一張可以按的卡片(切一個角)。
 * 取代原本的 PixiJS 六角形面板:區塊排不下時在區塊內捲動,不再收進「另外 N 個」;待命區可以拖動卡片調整順序。
 */

interface ZoneDef { zone: Zone; en: string; zh: string; empty: string }
const ZONE_DEF: Record<Zone, ZoneDef> = {
  chief: { zone: 'chief', en: 'COMMAND', zh: '總管', empty: '還沒有總管。指定一個節點,讓它接收你交代的事並分派出去。' },
  auth: { zone: 'auth', en: 'AUTH', zh: '待授權', empty: '節點要求授權或向你提問時,會出現在這裡。' },
  fault: { zone: 'fault', en: 'FAULT', zh: '異常', empty: '出錯或失聯的節點會出現在這裡。' },
  active: { zone: 'active', en: 'ACTIVE', zh: '執行', empty: '正在執行的節點與進行中的會議會出現在這裡。' },
  planning: { zone: 'planning', en: 'PLANNING', zh: '規劃', empty: '正在思考下一步的節點會出現在這裡。' },
  standby: { zone: 'standby', en: 'STANDBY', zh: '待命', empty: '新增節點後,閒置的節點會在這裡待命。' },
};

const pad2 = (n: number) => String(n).padStart(2, '0');
/** 進入目前狀態多久:未滿一小時顯示 分:秒,之後顯示 時:分。 */
function elapsed(since: number | undefined, now: number): string {
  if (!since) return '';
  const s = Math.max(0, Math.floor((now - since) / 1000));
  if (s < 3600) return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
  return `${Math.floor(s / 3600)}H${pad2(Math.floor((s % 3600) / 60))}`;
}
const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));

/** 角色的頭像網址(角色資料夾裡的 avatar 圖檔);讀過就記住。 */
const avatarCache = new Map<string, string | null>();
function useAvatar(character: string, on: boolean): string | null {
  const [url, setUrl] = useState<string | null>(() => (on && character ? avatarCache.get(character) ?? null : null));
  useEffect(() => {
    if (!on || !character) { setUrl(null); return; }
    if (avatarCache.has(character)) { setUrl(avatarCache.get(character) ?? null); return; }
    let alive = true;
    window.nexus.getAvatar(character).then(u => { avatarCache.set(character, u || null); if (alive) setUrl(u || null); }, () => { avatarCache.set(character, null); });
    return () => { alive = false; };
  }, [character, on]);
  return url;
}

interface RosterProps {
  agents: AgentInfo[];
  selectedId: string | null;
  avatars: boolean;
  chiefId: string | null;
  order: string[];
  canReorder: boolean;
  links: LinkInfo[];
  meetings: MeetingView[];
  roomId: string | null;
  onRoom: (meetingId: string) => void;
  onSelect: (id: string | null) => void;
  onHover: (h: { id: string; x: number; y: number } | null) => void;
  onAddChief: () => void;
  onReorder: (ids: string[]) => void;
}

export function Roster({ agents, selectedId, avatars, chiefId, order, canReorder, links, meetings, roomId, onRoom, onSelect, onHover, onAddChief, onReorder }: RosterProps) {
  const host = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);
  const ordered = useMemo(() => orderAgents(agents, order), [agents, order]);
  const tops = useMemo(() => ordered.filter(a => !a.parentId || !byId.has(a.parentId)), [ordered, byId]);
  // 編號:最上層節點在使用者排的順序裡是第幾個
  const numberOf = useMemo(() => new Map(tops.map((a, i) => [a.id, i + 1])), [tops]);
  const subsOf = useMemo(() => {
    const m = new Map<string, AgentInfo[]>();
    for (const a of ordered) if (a.parentId && byId.has(a.parentId)) m.set(a.parentId, [...(m.get(a.parentId) ?? []), a]);
    return m;
  }, [ordered, byId]);
  const chief = tops.find(a => a.id === chiefId) ?? null;
  const zones = useMemo(() => {
    const z: Record<Zone, AgentInfo[]> = { chief: [], auth: [], fault: [], active: [], planning: [], standby: [] };
    for (const a of tops) z[a === chief ? 'chief' : STATE_ZONE[a.state]].push(a);
    return z;
  }, [tops, chief]);

  // 有節點在執行時每秒更新一次經過時間
  const [now, setNow] = useState(Date.now());
  const ticking = agents.some(a => a.state === 'working' || a.state === 'planning' || a.state === 'awaiting');
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  // 協作連線:誰正在呼叫誰
  const calls = useMemo(() => {
    const out = new Map<string, string[]>();
    const inc = new Map<string, string[]>();
    for (const l of links) {
      if (!l.active || l.kind !== 'ask') continue;
      const from = byId.get(l.from)?.name ?? '';
      for (const to of l.to) {
        const name = byId.get(to)?.name ?? '';
        if (name) out.set(l.from, [...(out.get(l.from) ?? []), name]);
        if (from) inc.set(to, [...(inc.get(to) ?? []), from]);
      }
    }
    return { out, inc };
  }, [links, byId]);
  const inMeeting = useMemo(() => {
    const m = new Map<string, MeetingView>();
    for (const r of meetings) for (const id of [r.hostId, ...r.participants.map(p => p.id)]) m.set(id, r);
    return m;
  }, [meetings]);

  const hover = (id: string, e: MouseEvent<HTMLElement>) => {
    const box = host.current?.parentElement?.getBoundingClientRect();
    const r = e.currentTarget.getBoundingClientRect();
    onHover({ id, x: r.right - (box?.left ?? 0) - 30, y: r.top - (box?.top ?? 0) + 30 });
  };

  // 待命區拖動調整順序(白板 #180)
  const [drag, setDrag] = useState<{ id: string; over: string | null; where: 'before' | 'after' } | null>(null);
  const dropOn = (ref: string, where: 'before' | 'after') => {
    if (!drag || drag.id === ref) { setDrag(null); return; }
    onReorder(moveRelative(topOrder(agents, order), drag.id, ref, where));
    setDrag(null);
  };
  const dragProps = (a: AgentInfo) => (canReorder && STATE_ZONE[a.state] === 'standby' && a !== chief ? {
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.id); setDrag({ id: a.id, over: null, where: 'before' }); onHover(null); },
    onDragEnd: () => setDrag(null),
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!drag || drag.id === a.id) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      const where = e.clientX < r.left + r.width / 2 ? 'before' : 'after';
      if (drag.over !== a.id || drag.where !== where) setDrag({ ...drag, over: a.id, where });
    },
    onDrop: (e: DragEvent<HTMLElement>) => { e.preventDefault(); if (drag) dropOn(a.id, drag.where); },
  } : {});

  const card = (a: AgentInfo, big = false) => (
    <UnitCard key={a.id} agent={a} no={numberOf.get(a.id) ?? 0} big={big} selected={a.id === selectedId} avatars={avatars} now={now}
      calling={calls.out.get(a.id) ?? []} calledBy={calls.inc.get(a.id) ?? []} meeting={inMeeting.get(a.id) ?? null}
      subs={subsOf.get(a.id) ?? []} selectedId={selectedId} isChief={a === chief}
      dropMark={drag && drag.over === a.id ? drag.where : null} dragging={drag?.id === a.id}
      onSelect={onSelect} onHover={hover} onLeave={() => onHover(null)} {...dragProps(a)} />
  );

  const section = (z: Zone, body: ReactNode, count: number, extra = '') => {
    const d = ZONE_DEF[z];
    return (
      <section className={`zone z-${z} ${count ? 'has' : 'empty'} ${extra}`} aria-label={`${d.zh}區塊`} data-zone={z}>
        <header className="zone-head">
          <span className="zone-name"><em>{d.en}</em><b>{d.zh}</b></span>
          <span className="zone-count" aria-label={`${count} 個`}>{pad2(count)}</span>
        </header>
        <div className="zone-body">
          {count ? body : <p className="zone-empty">{d.empty}</p>}
        </div>
      </section>
    );
  };

  return (
    <div className="roster" ref={host} onDragOver={e => { if (drag) e.preventDefault(); }}>
      <section className={`zone z-chief ${chief ? 'has' : 'empty'}`} aria-label="總管區塊" data-zone="chief">
        <header className="zone-head">
          <span className="zone-name"><em>COMMAND</em><b>總管</b></span>
        </header>
        <div className="zone-body">
          {chief ? card(chief, true) : (
            <button className="add-chief" onClick={onAddChief} title="指定總管:接收你交代的事,判斷交給哪個節點,再分派出去">
              <b>+ 指定總管</b>
              <span>{ZONE_DEF.chief.empty}</span>
            </button>
          )}
        </div>
      </section>
      <div className="zone-stack">
        {section('auth', zones.auth.map(a => card(a)), zones.auth.length)}
        {section('fault', zones.fault.map(a => card(a)), zones.fault.length)}
      </div>
      {section('planning', zones.planning.map(a => card(a)), zones.planning.length)}
      {section('active', [
        ...meetings.map(m => <RoomCard key={m.id} meeting={m} open={m.id === roomId} onOpen={onRoom} />),
        ...zones.active.map(a => card(a)),
      ], zones.active.length + meetings.length)}
      {section('standby', zones.standby.map(a => card(a)), zones.standby.length, canReorder ? 'reorder' : '')}
    </div>
  );
}

interface CardProps {
  agent: AgentInfo; no: number; big: boolean; selected: boolean; avatars: boolean; now: number;
  calling: string[]; calledBy: string[]; meeting: MeetingView | null; subs: AgentInfo[]; selectedId: string | null; isChief: boolean;
  dropMark: 'before' | 'after' | null; dragging: boolean;
  onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void;
  draggable?: boolean;
  onDragStart?: (e: DragEvent<HTMLElement>) => void; onDragEnd?: () => void; onDragOver?: (e: DragEvent<HTMLElement>) => void; onDrop?: (e: DragEvent<HTMLElement>) => void;
}

function UnitCard({ agent: a, no, big, selected, avatars, now, calling, calledBy, meeting, subs, selectedId, isChief, dropMark, dragging, onSelect, onHover, onLeave, ...drag }: CardProps) {
  const avatar = useAvatar(a.character, avatars);
  const ctx = a.context && a.context.max > 0 ? Math.min(1, a.context.used / a.context.max) : null;
  const busy = a.state === 'working' || a.state === 'planning';
  const time = busy || a.state === 'awaiting' ? elapsed(a.stateSince, now) : '';
  const line = a.pendingQuestion ? `提問:${a.pendingQuestion.questions[0]?.question ?? ''}` : a.pendingApproval ? `請求授權:${a.pendingApproval.tool} · ${a.pendingApproval.summary}` : a.detail || (a.cwd ? `工作目錄 │ ${a.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2).join('/')}` : STATE_LABEL[a.state]);
  const flags = [
    a.permissionMode === 'auto' && 'AUTO',
    a.terminal && '終端機',
    a.worktree && `分支 ${a.worktree.branch}`,
    a.sleepLock && '鎖定休眠',
    a.quotaHold && '等額度恢復',
  ].filter(Boolean) as string[];
  return (
    <div className={`unit-wrap ${dropMark ? `drop-${dropMark}` : ''} ${dragging ? 'dragging' : ''}`}>
      <button type="button" className={`unit s-${a.state} ${big ? 'big' : ''} ${selected ? 'on' : ''} ${isChief ? 'chief' : ''}`} data-agent={a.id}
        onClick={() => onSelect(a.id)} onMouseEnter={e => onHover(a.id, e)} onMouseLeave={onLeave}
        aria-label={`${a.name},${STATE_LABEL[a.state]}。打開對話視窗`} aria-current={selected ? 'true' : undefined} {...drag}>
        <span className="unit-top">
          <span className={`unit-no ${selected ? 'on' : ''}`}>No.{pad2(no)}</span>
          <span className="unit-be"><i style={{ background: hex(BACKEND_COLOR[a.backend]) }} />{BACKEND_LABEL[a.backend]}{a.model ? <em>/ {a.model}</em> : null}</span>
          {flags.map(f => <span key={f} className={`unit-flag ${f === 'AUTO' ? 'auto' : ''}`}>{f}</span>)}
        </span>
        <span className="unit-mid">
          <span className="unit-face" style={{ borderColor: hex(BACKEND_COLOR[a.backend]) }}>
            {avatar ? <img src={avatar} alt="" draggable={false} /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}
          </span>
          <span className="unit-id">
            <b className="unit-name">{a.name}</b>
            <span className="unit-state"><span className={`unit-st st-${a.state}`}>{STATE_LABEL[a.state]}</span>{time && <time>{time}</time>}</span>
          </span>
        </span>
        <span className="unit-line" title={line}>{line}</span>
        {(calling.length > 0 || calledBy.length > 0 || meeting) && (
          <span className="unit-links">
            {calling.length > 0 && <span>呼叫 → {calling.join('、')}</span>}
            {calledBy.length > 0 && <span>{calledBy.join('、')} 交辦</span>}
            {meeting && <span>開會中 │ {meeting.topic}</span>}
          </span>
        )}
        <span className="unit-foot">
          <span className="unit-ctx" title={ctx === null ? '還沒有記憶空間的資料' : `記憶空間已用 ${Math.round(ctx * 100)}%`}>
            <span className="unit-ctx-bar"><i style={{ width: `${Math.round((ctx ?? 0) * 100)}%` }} /></span>
            <em>CTX</em>{ctx === null ? '—' : `${Math.round(ctx * 100)}%`}
          </span>
          <span className="unit-num"><em>TOK</em>{a.spent.tokens > 0 ? tokens(a.spent.tokens) : '—'}</span>
          {a.queued.length > 0 && <span className={`unit-num q ${a.queuePaused ? 'paused' : ''}`}><em>排隊</em>{a.queued.length}</span>}
        </span>
      </button>
      {subs.length > 0 && (
        <span className="unit-subs">
          {subs.map(s => (
            <button key={s.id} type="button" className={`unit-sub s-${s.state} ${s.id === selectedId ? 'on' : ''}`} onClick={() => onSelect(s.id)} onMouseEnter={e => onHover(s.id, e)} onMouseLeave={onLeave} title={`子代理「${s.name}」:${s.detail || STATE_LABEL[s.state]}`}>
              <em>SUB</em><b>{s.name}</b><span className={`unit-st st-${s.state}`}>{STATE_LABEL[s.state]}</span>
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

function RoomCard({ meeting: m, open, onOpen }: { meeting: MeetingView; open: boolean; onOpen: (id: string) => void }) {
  const speaker = m.speakerId === m.hostId ? m.hostName : m.participants.find(p => p.id === m.speakerId)?.name ?? '';
  return (
    <div className="unit-wrap">
      <button type="button" className={`unit room ${open ? 'on' : ''}`} onClick={() => onOpen(m.id)} title={`旁聽會議「${m.topic}」`} aria-label={`會議室:${m.topic}。打開旁聽`}>
        <span className="unit-top">
          <span className="unit-no room-no">MEETING</span>
          <span className="unit-be">{m.round > 0 ? `第 ${m.round} / ${m.rounds} 輪` : '開場'}</span>
        </span>
        <span className="unit-mid">
          <span className="unit-face room-face"><b>{m.participants.length + 1}</b></span>
          <span className="unit-id">
            <b className="unit-name">會議室</b>
            <span className="unit-state"><span className="unit-st st-working">開會中</span></span>
          </span>
        </span>
        <span className="unit-line" title={m.topic}>{m.topic}</span>
        <span className="unit-links"><span>主持 {m.hostName}{speaker ? ` │ 發言 ${speaker}` : ''}</span></span>
      </button>
    </div>
  );
}
