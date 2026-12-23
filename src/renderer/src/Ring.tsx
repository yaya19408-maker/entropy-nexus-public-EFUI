import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactElement } from 'react';
import { BACKEND_LABEL, STATE_LABEL, STATE_ZONE, type AgentInfo, type LinkInfo, type MeetingView, type Zone } from '../../shared/types';
import { orderAgents } from '../../shared/node-order';
import { BACKEND_COLOR, hex } from './theme';

/**
 * 主面板(圓環版):總管在圓環中央,圓環分成幾個狀態區段;其他節點排在環外,用引線接到自己所在的狀態區段。
 * 開會時,與會節點移進圓環內,彼此連線;節點互相呼叫時畫一條虛線。指著節點看詳細狀態,點了打開對話。
 */

type RingZone = Exclude<Zone, 'chief'>;
interface Seg { zone: RingZone; zh: string; en: string; from: number; to: number }
/** 區段的角度(0 是正上方,順時針)。右半圈是待授權、執行、規劃,左半圈是待命、異常;節點排在圓環左右兩側的欄裡。 */
const SEGS: Seg[] = [
  { zone: 'auth', zh: '待授權', en: 'AUTH', from: 0, to: 62 },
  { zone: 'active', zh: '執行', en: 'ACTIVE', from: 62, to: 122 },
  { zone: 'planning', zh: '規劃', en: 'PLANNING', from: 122, to: 180 },
  { zone: 'standby', zh: '待命', en: 'STANDBY', from: 180, to: 272 },
  { zone: 'fault', zh: '異常', en: 'FAULT', from: 272, to: 360 },
];
/** 欄裡兩個節點的最小間距(圓形加名稱與狀態)。 */
const SPACING = 98;

/** 讓一串目標位置彼此至少相隔 gap,並留在 [lo, hi] 之內,盡量貼近原本的位置。 */
function relax(targets: number[], gap: number, lo: number, hi: number): number[] {
  const y = targets.map(t => Math.max(lo, Math.min(hi, t)));
  for (let i = 1; i < y.length; i++) y[i] = Math.max(y[i], y[i - 1] + gap);
  if (y.length && y[y.length - 1] > hi) {
    y[y.length - 1] = hi;
    for (let i = y.length - 2; i >= 0; i--) y[i] = Math.min(y[i], y[i + 1] - gap);
  }
  if (y.length && y[0] < lo) { const d = lo - y[0]; for (let i = 0; i < y.length; i++) y[i] += d; }
  return y;
}
const GAP = 1.4;
const rad = (d: number) => (d * Math.PI) / 180;
const f = (n: number) => +n.toFixed(1);
const pad2 = (n: number) => String(n).padStart(2, '0');

/** 角色的頭像網址;讀過就記住。 */
const avatarCache = new Map<string, string | null>();
export function useAvatar(character: string, on: boolean): string | null {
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

function elapsed(since: number | undefined, now: number): string {
  if (!since) return '';
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return s < 3600 ? `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}` : `${Math.floor(s / 3600)}H${pad2(Math.floor((s % 3600) / 60))}`;
}

interface RingProps {
  agents: AgentInfo[];
  selectedId: string | null;
  avatars: boolean;
  chiefId: string | null;
  order: string[];
  links: LinkInfo[];
  meetings: MeetingView[];
  roomId: string | null;
  onRoom: (meetingId: string) => void;
  onSelect: (id: string | null) => void;
  onHover: (h: { id: string; x: number; y: number } | null) => void;
  onAddChief: () => void;
}

interface Placed { id: string; x: number; y: number; ax: number; ay: number; zone: RingZone | 'chief' | 'meeting'; inner: boolean }

export function Ring({ agents, selectedId, avatars, chiefId, order, links, meetings, roomId, onRoom, onSelect, onHover, onAddChief }: RingProps) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = host.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const byId = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);
  const ordered = useMemo(() => orderAgents(agents, order), [agents, order]);
  const tops = useMemo(() => ordered.filter(a => !a.parentId || !byId.has(a.parentId)), [ordered, byId]);
  const subsOf = useMemo(() => {
    const m = new Map<string, AgentInfo[]>();
    for (const a of ordered) if (a.parentId && byId.has(a.parentId)) m.set(a.parentId, [...(m.get(a.parentId) ?? []), a]);
    return m;
  }, [ordered, byId]);
  const chief = tops.find(a => a.id === chiefId) ?? null;
  // 開會中的節點(主持人與與會者):移到圓環內
  const meetingOf = useMemo(() => {
    const m = new Map<string, MeetingView>();
    for (const r of meetings) for (const id of [r.hostId, ...r.participants.map(p => p.id)]) if (byId.has(id)) m.set(id, r);
    return m;
  }, [meetings, byId]);
  const zones = useMemo(() => {
    const z: Record<RingZone, AgentInfo[]> = { auth: [], active: [], planning: [], standby: [], fault: [] };
    for (const a of tops) if (a !== chief) z[STATE_ZONE[a.state]].push(a);
    // 待命區在左下(角度由下往上排):休眠的放前面落在下方,醒著的放後面排到上方,先看得到
    z.standby = [...z.standby.filter(a => a.state === 'sleeping'), ...z.standby.filter(a => a.state !== 'sleeping')];
    return z;
  }, [tops, chief]);

  const [now, setNow] = useState(Date.now());
  const ticking = agents.some(a => a.state === 'working' || a.state === 'planning' || a.state === 'awaiting');
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  const [hoverZone, setHoverZone] = useState<RingZone | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  // 環外節點預設收起;指著某個區段(或該區段的節點)時,那一區的節點才從區段展開。點區段可以固定展開
  const [openZone, setOpenZone] = useState<RingZone | null>(null);
  const [pinZone, setPinZone] = useState<RingZone | null>(null);
  const closeT = useRef<number | undefined>(undefined);
  const openZ = (z: RingZone) => { window.clearTimeout(closeT.current); setOpenZone(z); };
  const closeZ = () => { window.clearTimeout(closeT.current); closeT.current = window.setTimeout(() => setOpenZone(null), 320); };
  useEffect(() => () => window.clearTimeout(closeT.current), []);

  // ---- 幾何 ----
  const { w, h } = size;
  const cx = w / 2, cy = h / 2;
  // 先算左右兩側各有幾個環外節點、要排幾欄,再決定圓環能有多大,欄才不會壓到圓環或超出邊緣
  const top = 40, bottom = h - 74;
  const MIN_SP = 84;
  const cap = Math.max(1, Math.floor((bottom - top) / MIN_SP) + 1);
  const sideCount = { L: 0, R: 0 };
  for (const sg of SEGS) for (const a of zones[sg.zone]) if (!meetingOf.has(a.id)) sideCount[(sg.from + sg.to) / 2 < 180 ? 'R' : 'L']++;
  const colsOf = (n: number) => (n > cap ? 2 : 1);
  const GAP_X = 128;
  const sideNeed = Math.max(...(['L', 'R'] as const).map(k => (sideCount[k] ? 84 + (colsOf(sideCount[k]) - 1) * GAP_X + 66 : 40)));
  const R2 = Math.max(96, Math.min(h * 0.38, w * 0.2, 228, w / 2 - sideNeed));
  const R1 = R2 - Math.max(56, Math.min(74, R2 * 0.34));
  // 區段夠厚才放三行(中文、數量、英文),薄的時候只放中文與數量
  const tall = R2 - R1 >= 66;
  const at = (r: number, deg: number): [number, number] => [cx + r * Math.sin(rad(deg)), cy - r * Math.cos(rad(deg))];
  // 環外:每個節點先依所在區段算出接點,再排進圓環左右兩側的欄(由上往下,彼此不重疊)
  const placed = new Map<string, Placed & { ex: number }>();
  const sideList: Record<'L' | 'R', Array<{ id: string; ax: number; ay: number; zone: RingZone }>> = { L: [], R: [] };
  for (const s of SEGS) {
    const list = zones[s.zone].filter(a => !meetingOf.has(a.id));
    const span = s.to - s.from;
    list.forEach((a, k) => {
      const deg = s.from + (span * (k + 0.5)) / list.length;
      const [ax, ay] = at(R2 + 7, deg);
      sideList[Math.sin(rad(deg)) >= 0 ? 'R' : 'L'].push({ id: a.id, ax, ay, zone: s.zone });
    });
  }
  for (const side of ['L', 'R'] as const) {
    const dir = side === 'R' ? 1 : -1;
    const list = sideList[side].sort((p, q) => p.ay - q.ay);
    const cols = colsOf(list.length);
    const gapX = GAP_X;
    const col0 = cx + dir * (R2 + Math.max(84, Math.min(130, w / 2 - R2 - 66 - (cols - 1) * gapX)));
    for (let c = 0; c < cols; c++) {
      const mine = list.filter((_, i) => i % cols === c);
      // 間距:放得下就用 SPACING,太擠時縮到 MIN_SP
      const sp = mine.length > 1 ? Math.max(MIN_SP, Math.min(SPACING, (bottom - top) / (mine.length - 1))) : SPACING;
      const ys = relax(mine.map(p => p.ay), sp, top, bottom);
      const x = Math.max(64, Math.min(w - 64, col0 + dir * c * gapX));
      // 直角折線:先從接點水平往外,在 ex 轉成垂直,再水平接到節點;每條的垂直段錯開一點,不疊在一起
      mine.forEach((p, i) => {
        const straight = Math.abs(p.ay - ys[i]) < 3;
        const want = straight ? x - dir * 30 : x - dir * (38 + Math.min(i, 6) * 7);
        const ex = dir > 0 ? Math.max(want, p.ax + 14) : Math.min(want, p.ax - 14);
        placed.set(p.id, { id: p.id, x, y: ys[i], ax: p.ax, ay: p.ay, ex, zone: p.zone, inner: false });
      });
    }
  }
  // 圓環內:每場會議分到一塊扇形,與會節點排在內圈
  const Rm = R1 * 0.66;
  meetings.forEach((m, mi) => {
    const ids = [m.hostId, ...m.participants.map(p => p.id)].filter(id => byId.has(id) && id !== chief?.id);
    const sector = 360 / meetings.length;
    const base = mi * sector - (meetings.length === 1 ? 0 : sector / 2);
    ids.forEach((id, i) => {
      const deg = meetings.length === 1 ? (360 * i) / Math.max(ids.length, 1) - 90 : base + (sector * (i + 0.5)) / ids.length;
      const [x, y] = at(Rm, deg);
      placed.set(id, { id, x, y, ax: x, ay: y, ex: x, zone: 'meeting', inner: true });
    });
  });
  if (chief) placed.set(chief.id, { id: chief.id, x: cx, y: cy, ax: cx, ay: cy, ex: cx, zone: 'chief', inner: true });

  const hover = (id: string, e: MouseEvent<HTMLElement>) => {
    const box = host.current?.getBoundingClientRect();
    const r = e.currentTarget.getBoundingClientRect();
    setHoverId(id);
    const z = placed.get(id)?.zone;
    if (z && z !== 'chief' && z !== 'meeting') openZ(z);
    onHover({ id, x: r.right - (box?.left ?? 0) - 24, y: r.top - (box?.top ?? 0) + 22 });
  };
  const leave = () => { setHoverId(null); onHover(null); closeZ(); };
  const selZone = selectedId ? placed.get(selectedId)?.zone : undefined;
  // 展開中的節點:指著的區段、固定的區段、正在對話的節點所在的區段
  const shownZones = new Set<string>([openZone, pinZone, selZone].filter(Boolean) as string[]);
  // 互相呼叫中的兩個節點也展開,虛線才接得到
  const isShown = (p: Placed) => p.inner || shownZones.has(p.zone) || calls.some(c => c.from === p.id || c.to === p.id);
  // 同一區的節點依序出現:k 是在區段裡的順序
  const rank = new Map<string, number>();
  for (const sg of SEGS) zones[sg.zone].filter(a => placed.has(a.id) && !placed.get(a.id)!.inner).forEach((a, k) => rank.set(a.id, k));

  // 節點互相呼叫:畫在兩個節點之間
  const calls = links.filter(l => l.active && l.kind === 'ask').flatMap(l => l.to.map(to => ({ id: `${l.id}:${to}`, from: l.from, to })));

  const segPath = (s: Seg) => {
    const a0 = s.from + GAP, a1 = s.to - GAP;
    const o0 = at(R2, a0), o1 = at(R2, a1), i1 = at(R1, a1), i0 = at(R1, a0);
    const large = a1 - a0 > 180 ? 1 : 0;
    return `M${o0.map(f)}A${f(R2)} ${f(R2)} 0 ${large} 1 ${o1.map(f)}L${i1.map(f)}A${f(R1)} ${f(R1)} 0 ${large} 0 ${i0.map(f)}Z`;
  };
  const lockPath = (s: Seg) => {
    const a0 = s.from + GAP, a1 = s.to - GAP, r = R2 + 12;
    return `M${at(r, a0).map(f)}A${f(r)} ${f(r)} 0 0 1 ${at(r, a1).map(f)}`;
  };
  const ready = w > 0 && h > 0;
  const curve = (p: Placed, q: Placed) => {
    // 兩端在圓環同一側:往外彎;在兩側:從圓環上方或下方繞過去,不穿過圓環
    if (p.inner || q.inner) return `M${f(p.x)},${f(p.y)}L${f(q.x)},${f(q.y)}`;
    if (Math.sign(p.x - cx) === Math.sign(q.x - cx)) {
      const bx = p.x + Math.sign(p.x - cx) * 70;
      return `M${f(p.x)},${f(p.y)}C${f(bx)},${f(p.y)} ${f(bx)},${f(q.y)} ${f(q.x)},${f(q.y)}`;
    }
    const yc = (p.y + q.y) / 2 < cy ? cy - R2 - 34 : cy + R2 + 34;
    return `M${f(p.x)},${f(p.y)}C${f(p.x)},${f(yc)} ${f(q.x)},${f(yc)} ${f(q.x)},${f(q.y)}`;
  };

  return (
    <div className={`ring ${h - 114 < 4 * SPACING ? 'tight' : ''}`} ref={host}>
      {ready && <>
        <svg className="ring-svg" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
          <circle className="ring-orbit" cx={cx} cy={cy} r={R2 + 18} />
          <circle className="ring-inner" cx={cx} cy={cy} r={R1 - 10} />
          {SEGS.map((s, i) => {
            const n = zones[s.zone].length;
            const alert = (s.zone === 'auth' || s.zone === 'fault') && n > 0;
            const [tx, ty] = at((R1 + R2) / 2, (s.from + s.to) / 2);
            const lit = hoverZone === s.zone || (hoverId && placed.get(hoverId)?.zone === s.zone);
            return (
              <g key={s.zone} className={`ring-seg z-${s.zone} ${n ? 'has' : ''} ${alert ? 'alert' : ''} ${lit ? 'lit' : ''}`} style={{ '--i': i } as CSSProperties}>
                <path className="ring-lock" d={lockPath(s)} pathLength={100} />
                <path className="ring-plate" d={segPath(s)} />
                <text className="ring-zh" x={f(tx)} y={f(tall ? ty - 7 : ty - 2)} textAnchor="middle">{s.zh}</text>
                <text className="ring-n" x={f(tx)} y={f(tall ? ty + 10 : ty + 14)} textAnchor="middle">{pad2(n)}</text>
                {tall && <text className="ring-en" x={f(tx)} y={f(ty + 21)} textAnchor="middle">{s.en}</text>}
              </g>
            );
          })}
          {/* 引線:環外節點接到自己所在的區段,接點是一個小方塊 */}
          {[...placed.values()].filter(p => !p.inner).map(p => {
            const a = byId.get(p.id)!;
            const lit = hoverId === p.id || selectedId === p.id || hoverZone === p.zone;
            const k = rank.get(p.id) ?? 0;
            return (
              <g key={`ld-${p.id}`} className={`ring-lead s-${a.state} ${lit ? 'lit' : ''} ${isShown(p) ? 'in' : 'off'}`} style={{ '--d': `${k * 45}ms` } as CSSProperties}>
                <path pathLength={100} style={{ d: `path('M${f(p.ax)},${f(p.ay)}L${f(p.ex)},${f(p.ay)}L${f(p.ex)},${f(p.y)}L${f(p.x - Math.sign(p.x - cx) * 30)},${f(p.y)}')` } as CSSProperties} />
                <rect style={{ transform: `translate(${f(p.ax - 4)}px, ${f(p.ay - 4)}px)` }} width={8} height={8} />
              </g>
            );
          })}
          {/* 開會:與會節點彼此連線,主持人到每個人實線、與會者之間虛線;正在發言的那條是黃色 */}
          {meetings.map(m => {
            const ids = [m.hostId, ...m.participants.map(p => p.id)].filter(id => placed.has(id));
            const lines: ReactElement[] = [];
            for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
              const p = placed.get(ids[i])!, q = placed.get(ids[j])!;
              const fromHost = ids[i] === m.hostId || ids[j] === m.hostId;
              const speaking = !!m.speakerId && (ids[i] === m.speakerId || ids[j] === m.speakerId) && fromHost;
              lines.push(<line key={`${ids[i]}-${ids[j]}`} className={`ring-meet ${fromHost ? 'host' : ''} ${speaking ? 'speaking' : ''}`} x1={f(p.x)} y1={f(p.y)} x2={f(q.x)} y2={f(q.y)} pathLength={100} />);
            }
            return <g key={m.id} className="ring-meeting-lines">{lines}</g>;
          })}
          {calls.map(c => {
            const p = placed.get(c.from), q = placed.get(c.to);
            if (!p || !q) return null;
            return <path key={c.id} className="ring-call" d={curve(p, q)} pathLength={100} />;
          })}
        </svg>

        {/* 圓環中央:總管 */}
        {chief ? (
          <ChiefCore agent={chief} r={meetings.length ? R1 * 0.34 : R1 * 0.7} selected={chief.id === selectedId} avatars={avatars} now={now}
            style={{ left: cx, top: cy }} onSelect={onSelect} onHover={hover} onLeave={leave} />
        ) : (
          <button className="ring-core empty" style={{ left: cx, top: cy, width: R1 * 1.24, height: R1 * 1.24 }} onClick={onAddChief} title="指定總管:接收你交代的事,判斷交給哪個節點,再分派出去">
            <em>COMMAND</em><b>+ 指定總管</b><span>總管接收你交代的事,再分派給其他節點</span>
          </button>
        )}

        {/* 區段:指著時點亮它的引線 */}
        <svg className="ring-hits" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
          {SEGS.map(s => (
            <path key={s.zone} className={`ring-hit ${pinZone === s.zone ? 'pinned' : ''}`} d={segPath(s)}
              onMouseEnter={() => { setHoverZone(s.zone); openZ(s.zone); }}
              onMouseLeave={() => { setHoverZone(null); closeZ(); }}
              onClick={() => setPinZone(z => (z === s.zone ? null : s.zone))} />
          ))}
        </svg>

        {/* 會議室標籤 */}
        {meetings.map((m, mi) => {
          // 會議室標籤放在圓環上方的缺口外面,不擋住環內的節點
          const [x, y] = [cx + (mi - (meetings.length - 1) / 2) * 196, Math.max(4, cy - R2 - 62)];
          return (
            <button key={m.id} className={`ring-room ${m.id === roomId ? 'on' : ''}`} style={{ left: x, top: y }} onClick={() => onRoom(m.id)} title={`旁聽會議「${m.topic}」`}>
              <em>MEETING</em><b>{m.topic}</b><span>{m.round > 0 ? `第 ${m.round} / ${m.rounds} 輪` : '開場'}</span>
            </button>
          );
        })}

        {/* 節點 */}
        {[...placed.values()].filter(p => p.zone !== 'chief').map(p => {
          const a = byId.get(p.id)!;
          return (
            <RingNode key={a.id} agent={a} x={p.x} y={p.y} inner={p.inner} shown={isShown(p)} delay={(rank.get(p.id) ?? 0) * 45} selected={a.id === selectedId} avatars={avatars} now={now}
              subs={subsOf.get(a.id) ?? []} selectedId={selectedId} speaking={meetingOf.get(a.id)?.speakerId === a.id}
              onSelect={onSelect} onHover={hover} onLeave={leave} />
          );
        })}
      </>}
    </div>
  );
}

interface NodeProps {
  agent: AgentInfo; x: number; y: number; inner: boolean; shown: boolean; delay: number; selected: boolean; avatars: boolean; now: number;
  subs: AgentInfo[]; selectedId: string | null; speaking: boolean;
  onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void;
}

function RingNode({ agent: a, x, y, inner, shown, delay, selected, avatars, now, subs, selectedId, speaking, onSelect, onHover, onLeave }: NodeProps) {
  const avatar = useAvatar(a.character, avatars);
  const busy = a.state === 'working' || a.state === 'planning' || a.state === 'awaiting';
  const t = busy ? elapsed(a.stateSince, now) : '';
  // 引線畫出後(約 260ms)節點才彈出
  const name = useScramble(a.name, shown, delay + 260);
  return (
    <div className={`ring-node s-${a.state} ${inner ? 'inner' : ''} ${selected ? 'on' : ''} ${speaking ? 'speaking' : ''} ${shown ? 'in' : 'off'}`} style={{ transform: `translate(${f(x)}px, ${f(y)}px)`, '--d': `${delay + 260}ms` } as CSSProperties} data-agent={a.id} aria-hidden={shown ? undefined : true}>
      <button type="button" className="rn-face" style={{ '--be': hex(BACKEND_COLOR[a.backend]) } as CSSProperties}
        onClick={() => onSelect(a.id)} onMouseEnter={e => onHover(a.id, e)} onMouseLeave={onLeave}
        aria-label={`${a.name},${STATE_LABEL[a.state]}。打開對話視窗`} aria-current={selected ? 'true' : undefined}>
        {avatar ? <img src={avatar} alt="" draggable={false} /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}
        {a.queued.length > 0 && <i className="rn-queue" title={`排隊 ${a.queued.length} 筆`}>{a.queued.length}</i>}
      </button>
      <span className="rn-label">
        <b>{name}</b>
        <span><em className={`rn-st st-${a.state}`}>{STATE_LABEL[a.state]}</em>{a.permissionMode === 'auto' && <i className="rn-auto" title="自動執行:一般動作不先問你">AUTO</i>}{t && <time>{t}</time>}</span>
      </span>
      {subs.length > 0 && (
        <span className="rn-subs">
          {subs.map(s => (
            <button key={s.id} type="button" className={`rn-sub s-${s.state} ${s.id === selectedId ? 'on' : ''}`} onClick={() => onSelect(s.id)} onMouseEnter={e => onHover(s.id, e)} onMouseLeave={onLeave} title={`子代理「${s.name}」:${s.detail || STATE_LABEL[s.state]}`} aria-label={`子代理 ${s.name}`} />
          ))}
        </span>
      )}
    </div>
  );
}

function ChiefCore({ agent: a, r, selected, avatars, now, style, onSelect, onHover, onLeave }: { agent: AgentInfo; r: number; selected: boolean; avatars: boolean; now: number; style: CSSProperties; onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void }) {
  const avatar = useAvatar(a.character, avatars);
  const busy = a.state === 'working' || a.state === 'planning' || a.state === 'awaiting';
  const d = Math.round(r * 2);
  const small = d < 170;
  const tiny = d < 124;
  return (
    <button type="button" className={`ring-core s-${a.state} ${selected ? 'on' : ''} ${small ? 'small' : ''} ${tiny ? 'tiny' : ''}`} style={{ ...style, width: d, height: d }}
      onClick={() => onSelect(a.id)} onMouseEnter={e => onHover(a.id, e)} onMouseLeave={onLeave} aria-label={`總管 ${a.name},${STATE_LABEL[a.state]}。打開對話視窗`} data-agent={a.id}>
      <span className="rc-face" style={{ borderColor: hex(BACKEND_COLOR[a.backend]) }}>{avatar ? <img src={avatar} alt="" draggable={false} /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}</span>
      <em>COMMAND / {BACKEND_LABEL[a.backend]}</em>
      <b className="rc-name">{a.name}</b>
      <span className="rc-state"><i className={`rn-st st-${a.state}`}>{STATE_LABEL[a.state]}</i>{busy && <time>{elapsed(a.stateSince, now)}</time>}</span>
      {!small && <span className="rc-line">{a.detail || '等你交代下一件事'}</span>}
    </button>
  );
}

/** 亂碼後落定:shown 從 false 變 true 時,名稱先亂碼,再一個字一個字落定(每個字晚一點,全程約 600ms) */
const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#/_+';
function useScramble(text: string, shown: boolean, delay: number): string {
  const [out, setOut] = useState(text);
  const was = useRef(shown);
  useEffect(() => {
    const prev = was.current;
    was.current = shown;
    if (!shown || prev) { setOut(text); return; }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setOut(text); return; }
    const chars = [...text];
    const step = Math.min(40, 340 / Math.max(chars.length, 1));
    const t0 = performance.now() + delay;
    let raf = 0;
    const tick = (tm: number) => {
      const e = tm - t0;
      if (e < 0) { setOut(chars.map(c => (c === ' ' ? ' ' : GLYPHS[Math.floor(Math.random() * GLYPHS.length)])).join('')); raf = requestAnimationFrame(tick); return; }
      let done = true;
      setOut(chars.map((c, i) => {
        if (c === ' ' || e >= 260 + i * step) return c;
        done = false;
        return GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      }).join(''));
      if (!done) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shown, text, delay]);
  return out;
}
