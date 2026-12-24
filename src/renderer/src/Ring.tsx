import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { BACKEND_LABEL, STATE_LABEL, STATE_ZONE, usageWindowsFor, type AgentInfo, type Backend, type BackendUsage, type LinkInfo, type MeetingView, type Zone } from '../../shared/types';
import { dropOrder, moveToFront, orderAgents, sameOrder, topOrder } from '../../shared/node-order';
import { moveInTier, sortRowMembers, splitRowMembers } from './ring-order';
import { BACKEND_COLOR, hex } from './theme';

/**
 * 主面板(圓環版):總管在圓環中央,圓環分成幾個狀態區段;其他節點排在環外,用引線接到自己所在的狀態區段。
 * 開會時,與會節點移進圓環內,彼此連線;節點互相呼叫時畫一條虛線。指著節點看詳細狀態,點了打開對話。
 */

type RingZone = Exclude<Zone, 'chief'>;
interface Seg { zone: RingZone; zh: string; from: number; to: number }
/** 區段的角度(0 是正上方,順時針)。右半圈是待授權、執行、規劃,左半圈是待命、異常;節點排在圓環左右兩側的欄裡。 */
const SEGS: Seg[] = [
  { zone: 'auth', zh: '待授權', from: 0, to: 62 },
  { zone: 'active', zh: '執行', from: 62, to: 122 },
  { zone: 'planning', zh: '規劃', from: 122, to: 180 },
  { zone: 'standby', zh: '待命', from: 180, to: 272 },
  { zone: 'fault', zh: '異常', from: 272, to: 360 },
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
  canReorder?: boolean;
  onReorder?: (ids: string[]) => void;
  links: LinkInfo[];
  meetings: MeetingView[];
  roomId: string | null;
  onRoom: (meetingId: string) => void;
  onSelect: (id: string | null) => void;
  onHover: (h: { id: string; x: number; y: number } | null) => void;
  onAddChief: () => void;
  usage?: Partial<Record<Backend, BackendUsage>>;
  /** 旁聽會議、會議室只佔右半邊時:左半邊只畫圓環與環內開會的節點。 */
  meetingOnly?: boolean;
}

interface Placed { id: string; x: number; y: number; ax: number; ay: number; zone: RingZone | 'chief' | 'meeting'; inner: boolean }
interface Row { key: string; zone: RingZone; backend: Backend; model: string; members: AgentInfo[]; side: 'L' | 'R'; y: number; ax: number; ay: number; path: string }
interface DragState { rowKey: string; id: string; side: 'L' | 'R'; startX: number; baseList: AgentInfo[]; previewList: AgentInfo[]; fromIdx: number; dropIdx: number; active: boolean }
const BUSY = new Set(['working', 'planning', 'awaiting']);
/** 列裡頭像的直徑、相鄰頭像的間距(疊在一起)、最多疊幾個、列的高度、標籤寬度、引線最短長度。 */
const AV = 46, STEP = 26, MAX_V = 8, RING_MIN = 150, ROW_H = 56, LABEL_W = 124, LEAD = 34, FADE = 44;

export function Ring({ agents, selectedId, avatars, chiefId, order, canReorder = false, onReorder, links, meetings, roomId, onRoom, onSelect, onHover, onAddChief, usage, meetingOnly = false }: RingProps) {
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
  const allTopIds = useMemo(() => topOrder(agents, order), [agents, order]);
  const allTopIdsRef = useRef(allTopIds);
  allTopIdsRef.current = allTopIds;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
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
  const [moreKey, setMoreKey] = useState<string | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;
  const skipClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const closeT = useRef<number | undefined>(undefined);
  const closeMore = useCallback((restoreFocus = false) => {
    setMoreKey(prev => {
      if (restoreFocus && prev) {
        const btn = moreBtnRefs.current.get(prev);
        if (btn) window.requestAnimationFrame(() => btn.focus());
      }
      return null;
    });
  }, []);
  // 環外列太多時,兩側各自捲動的距離
  const [scroll, setScroll] = useState({ L: 0, R: 0 });
  const [scrolling, setScrolling] = useState<'L' | 'R' | null>(null);
  const scrollT = useRef<number | undefined>(undefined);
  const openZ = (z: RingZone) => { window.clearTimeout(closeT.current); setOpenZone(z); };
  const closeZ = () => { window.clearTimeout(closeT.current); closeT.current = window.setTimeout(() => setOpenZone(null), 320); };
  useEffect(() => () => window.clearTimeout(closeT.current), []);

  // 展開中的節點:指著的區段、固定的區段、正在對話的節點所在的區段(要在排版前算好:只有展開的列參與排版,
  // 收起的列不佔位置,否則某一側列很多又捲動過時,另一區的列會被排到畫面外)
  const calls = links.filter(l => l.active && l.kind === 'ask').flatMap(l => l.to.map(to => ({ id: `${l.id}:${to}`, from: l.from, to })));
  const selAgent = selectedId ? byId.get(selectedId) : undefined;
  const selZone = selAgent && selAgent !== chief && !meetingOf.has(selAgent.id) && tops.includes(selAgent) ? STATE_ZONE[selAgent.state] : undefined;
  const shownZones = new Set<string>([openZone, pinZone, selZone].filter(Boolean) as string[]);
  const rowShown = (r: Row) => shownZones.has(r.zone) || r.members.some(a => calls.some(c => c.from === a.id || c.to === a.id));
  const shownKey = [...shownZones].sort().join('|');
  useEffect(() => { setScroll({ L: 0, R: 0 }); }, [shownKey]);

  // ---- 幾何 ----
  const { w, h } = size;
  const cy = h / 2;
  const top = 40, bottom = h - 74;
  // 環外:同一區段裡同一家、同一個模型的節點排成一列,頭像疊在一起;越靠近圓環的越新,圖層越上面
  const rows: Row[] = [];
  for (const sg of SEGS) {
    const byKey = new Map<string, Row>();
    for (const a of zones[sg.zone]) {
      if (meetingOnly || meetingOf.has(a.id)) continue;
      const key = `${sg.zone}|${a.backend}|${a.model}`;
      if (!byKey.has(key)) { const r: Row = { key, zone: sg.zone, backend: a.backend, model: a.model, members: [], side: (sg.from + sg.to) / 2 < 180 ? 'R' : 'L', y: 0, ax: 0, ay: 0, path: '' }; byKey.set(key, r); rows.push(r); }
      byKey.get(key)!.members.push(a);
    }
  }
  // 穩定分層排序:忙碌(0) → 醒著(1) → 休眠(2),同層內保留 orderAgents 的手動順序
  for (const r of rows) r.members = sortRowMembers(r.members);
  // 一列最多疊幾個頭像:視窗窄、圓環已經縮到最小時再少一點,列與標籤才不會超出左右邊緣
  // (圓環小於 RING_MIN 時先減少疊的頭像,讓圓環保持看得清楚的大小)
  // 只有一側有列時,圓環往另一側讓,把空間留給列
  const sideW = (maxv: number, side: 'L' | 'R') => {
    const len = (n: number) => AV + (Math.min(n, maxv) - 1) * STEP + (n > maxv ? 34 : 0);
    return Math.max(16, ...rows.filter(r => r.side === side).map(r => len(r.members.length) + LABEL_W + LEAD));
  };
  const ringFor = (maxv: number) => Math.min(h * 0.38, 228, (w - sideW(maxv, 'L') - sideW(maxv, 'R')) / 2 - 24);
  let MAXV = MAX_V;
  while (MAXV > 2 && ringFor(MAXV) < Math.min(RING_MIN, h * 0.38)) MAXV--;
  const R2 = Math.max(96, ringFor(MAXV));
  const cx = Math.max(R2 + 30, Math.min(w - R2 - 30, w / 2 + (sideW(MAXV, 'L') - sideW(MAXV, 'R')) / 2));
  const R1 = R2 - Math.max(56, Math.min(74, R2 * 0.34));
  const at = (r: number, deg: number): [number, number] => [cx + r * Math.sin(rad(deg)), cy - r * Math.cos(rad(deg))];
  const RA = R2 + 7;
  // 每列的高度:先對準所屬區段在那一側的高度範圍,再上下推開,彼此不重疊;引線盡量水平接進區段
  const rowH = (n: number) => Math.max(AV + 6, Math.min(ROW_H, (bottom - top) / Math.max(n, 1)));
  const scrollMax = { L: 0, R: 0 };
  for (const side of ['L', 'R'] as const) for (const vis of [true, false]) {
    const dir = side === 'R' ? 1 : -1;
    const mine = rows.filter(r => r.side === side && rowShown(r) === vis);
    const gap = rowH(mine.length);
    for (const sg of SEGS) {
      const list = mine.filter(r => r.zone === sg.zone);
      if (!list.length) continue;
      // 區段外緣在這一側的高度範圍(留一點邊,引線才接得進去);列太密時整組以範圍中央為準排開
      const ys = Array.from({ length: 25 }, (_, i) => at(RA, sg.from + GAP * 2 + ((sg.to - sg.from - GAP * 4) * i) / 24)).filter(([x]) => (x - cx) * (side === 'R' ? 1 : -1) > 0).map(([, y]) => y);
      if (!ys.length) ys.push(cy);
      const lo = Math.max(Math.min(...ys), cy - RA * 0.985), hi = Math.min(Math.max(...ys), cy + RA * 0.985);
      const step = list.length > 1 ? (hi - lo) / list.length : 0;
      const sp = Math.max(step, gap);
      const mid = (lo + hi) / 2;
      list.forEach((r, k) => { r.ay = mid + (k - (list.length - 1) / 2) * sp; });
    }
    mine.sort((p, q) => p.ay - q.ay);
    // 放不下時改成可以捲動:列照固定間距往下排,指著這一側用滾輪捲,靠近上下緣的列淡出
    const over = (mine.length - 1) * gap + AV - (bottom - top);
    if (vis) scrollMax[side] = Math.max(0, over + FADE);
    const sc = vis ? Math.min(scrollMax[side], Math.max(0, scroll[side])) : 0;
    const ys = over > 0 ? mine.map((_, i) => top + AV / 2 + FADE / 2 + i * gap - sc) : relax(mine.map(r => r.ay), gap, top + AV / 2, bottom - AV / 2);
    const end = cx + dir * (RA + LEAD);
    mine.forEach((r, i) => {
      const sg = SEGS.find(x => x.zone === r.zone)!;
      r.y = ys[i];
      const dy = r.y - cy;
      // 這個高度上的圓周還在同一區段裡:水平直接接進去
      if (Math.abs(dy) < RA * 0.99) {
        const ax = cx + dir * Math.sqrt(RA * RA - dy * dy);
        const deg = (Math.atan2(ax - cx, cy - r.y) * 180 / Math.PI + 360) % 360;
        if (deg >= sg.from + GAP && deg <= sg.to - GAP) { r.ax = ax; r.ay = r.y; r.path = `M${f(ax)},${f(r.y)}L${f(end)},${f(r.y)}`; return; }
      }
      // 不在同一區段(被上下推開了):從區段外緣接出,轉一次直角
      const [ax, ay] = at(RA, Math.min(sg.to - GAP * 3, Math.max(sg.from + GAP * 3, (Math.atan2(dir, -Math.sign(dy) || 1) * 180 / Math.PI + 360) % 360)));
      const ex = end - dir * 14;
      r.ax = ax; r.ay = ay;
      r.path = `M${f(ax)},${f(ay)}L${f(ex)},${f(ay)}L${f(ex)},${f(r.y)}L${f(end)},${f(r.y)}`;
    });
  }
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  // 浮層「另外 N 個」:開啟時把焦點移進清單;點外部或按 Esc 關閉;按 Esc 或 × 關閉時把焦點還給 +N
  useEffect(() => {
    if (!moreKey) return;
    const focusT = window.setTimeout(() => {
      const first = moreRef.current?.querySelector<HTMLButtonElement>('.bm-list .bm-row') ?? moreRef.current?.querySelector<HTMLButtonElement>('.bm-head button');
      first?.focus();
    }, 0);
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      const trigger = moreBtnRefs.current.get(moreKey);
      if (!moreRef.current?.contains(t) && !trigger?.contains(t)) closeMore(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMore(true); }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(focusT);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [moreKey, closeMore]);

  const startDrag = useCallback((row: Row, vis: AgentInfo[], agent: AgentInfo, idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canReorder || row.zone !== 'standby' || agent.parentId || e.button !== 0) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const dir = row.side === 'R' ? 1 : -1;
    const init: DragState = { rowKey: row.key, id: agent.id, side: row.side, startX, baseList: vis, previewList: vis, fromIdx: idx, dropIdx: idx, active: false };
    dragRef.current = init;

    const finish = (commit: boolean) => {
      const cur = dragRef.current;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      dragRef.current = null;
      setDrag(null);
      if (!cur || !cur.active) return;
      skipClickRef.current = true;
      window.setTimeout(() => { skipClickRef.current = false; }, 0);
      if (commit) {
        const next = dropOrder(allTopIdsRef.current, cur.previewList, cur.id);
        if (!sameOrder(allTopIdsRef.current, next)) onReorderRef.current?.(next);
      }
    };
    const onMove = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const dx = ev.clientX - cur.startX;
      if (!cur.active && Math.abs(dx) < 6) return;
      const deltaIdx = Math.round((dx * dir) / STEP);
      const moved = moveInTier(cur.baseList, cur.id, cur.fromIdx + deltaIdx);
      const next: DragState = { ...cur, active: true, previewList: moved.list, dropIdx: moved.idx };
      dragRef.current = next;
      setDrag(next);
      onHover(null);
    };
    const onUp = () => finish(true);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
    const onBlur = () => finish(false);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onBlur);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onBlur);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [canReorder, onHover]);

  const placed = new Map<string, Placed>();
  const rowSplits = new Map<string, { vis: AgentInfo[]; rest: AgentInfo[] }>();
  for (const r of rows) {
    const split = splitRowMembers(r.members, MAXV, selectedId);
    rowSplits.set(r.key, split);
    const dir = r.side === 'R' ? 1 : -1;
    const end = cx + dir * (RA + LEAD);
    split.vis.forEach((a, i) => {
      const x = end + dir * (AV / 2 + i * STEP);
      placed.set(a.id, { id: a.id, x, y: r.y, ax: r.ax, ay: r.ay, zone: r.zone, inner: false });
    });
  }
  // 圓環內:每場會議分到一塊扇形,與會節點排在內圈
  // 與會節點排在內圈邊緣(頭像 40px,名字疊在頭像下緣),總管縮小留在中央,彼此不重疊
  const Rm = R1 - 34;
  meetings.forEach((m, mi) => {
    const ids = [m.hostId, ...m.participants.map(p => p.id)].filter(id => byId.has(id) && id !== chief?.id);
    const sector = 360 / meetings.length;
    const base = mi * sector - (meetings.length === 1 ? 0 : sector / 2);
    ids.forEach((id, i) => {
      const deg = meetings.length === 1 ? (360 * i) / Math.max(ids.length, 1) - 90 : base + (sector * (i + 0.5)) / ids.length;
      const [x, y] = at(Rm, deg);
      placed.set(id, { id, x, y, ax: x, ay: y, zone: 'meeting', inner: true });
    });
  });
  if (chief) placed.set(chief.id, { id: chief.id, x: cx, y: cy, ax: cx, ay: cy, zone: 'chief', inner: true });

  useEffect(() => { if (meetingOnly && moreKey) closeMore(false); }, [meetingOnly, moreKey, closeMore]);

  const hover = (id: string, e: MouseEvent<HTMLElement>) => {
    const box = host.current?.getBoundingClientRect();
    const r = e.currentTarget.getBoundingClientRect();
    setHoverId(id);
    const p = placed.get(id);
    const z = p?.zone;
    if (z && z !== 'chief' && z !== 'meeting') openZ(z);
    // 環外列裡的頭像用自己的提示卡;總管與開會中的節點用原本的資訊卡
    if (p && !p.inner) { onHover(null); return; }
    onHover({ id, x: r.right - (box?.left ?? 0) - 24, y: r.top - (box?.top ?? 0) + 22 });
  };
  const leave = () => { setHoverId(null); onHover(null); closeZ(); };
  // 互相呼叫中的兩個節點也展開,虛線才接得到
  const isShown = (p: Placed) => p.inner || shownZones.has(p.zone) || calls.some(c => c.from === p.id || c.to === p.id);
  // 同一區的列依序出現:k 是列在區段裡的順序
  const rank = new Map<string, number>();
  for (const sg of SEGS) rows.filter(r => r.zone === sg.zone).forEach((r, k) => rank.set(r.key, k));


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
    <div className={`ring ${h - 114 < 4 * SPACING ? 'tight' : ''} ${meetingOnly ? 'meeting-only' : ''}`} ref={host}>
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
                <text className="ring-zh" x={f(tx)} y={f(ty - 2)} textAnchor="middle">{s.zh}</text>
                <text className="ring-n" x={f(tx)} y={f(ty + 14)} textAnchor="middle">{pad2(n)}</text>
              </g>
            );
          })}
          {/* 引線:每一列一條,接到所在的區段,接點是一個小方塊 */}
          <defs>
            <linearGradient id="ring-fade-g" gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={0} y2={h}>
              <stop offset={f((top - 12) / h)} stopColor="#000" /><stop offset={f((top + FADE) / h)} stopColor="#fff" />
              <stop offset={f((bottom - FADE) / h)} stopColor="#fff" /><stop offset={f((bottom + 12) / h)} stopColor="#000" />
            </linearGradient>
            <mask id="ring-fade" maskUnits="userSpaceOnUse" x={0} y={0} width={w} height={h}><rect width={w} height={h} fill="url(#ring-fade-g)" /></mask>
          </defs>
          {(['L', 'R'] as const).map(side => (
          <g key={side} className={`ring-leads ${scrolling === side ? 'scrolling' : ''}`} mask={scrollMax[side] > 0 ? 'url(#ring-fade)' : undefined}>
          {rows.filter(r => r.side === side).map(r => {
            const lit = r.members.some(a => a.id === hoverId || a.id === selectedId) || hoverZone === r.zone;
            const k = rank.get(r.key) ?? 0;
            const st = r.members.find(a => a.state === 'awaiting' || a.state === 'error' || a.state === 'lost') ?? r.members.find(a => BUSY.has(a.state)) ?? r.members[0];
            return (
              <g key={`ld-${r.key}`} className={`ring-lead s-${st.state} ${lit ? 'lit' : ''} ${rowShown(r) ? 'in' : 'off'}`} style={{ '--d': `${k * 45}ms` } as CSSProperties}>
                <path pathLength={100} style={{ d: `path('${r.path}')` } as CSSProperties} />
                <rect style={{ transform: `translate(${f(r.ax - 4)}px, ${f(r.ay - 4)}px)` }} width={8} height={8} />
              </g>
            );
          })}
          </g>
          ))}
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
          <ChiefCore agent={chief} speaking={meetingOf.get(chief.id)?.speakerId === chief.id} r={meetings.length ? Math.max(30, Rm - 46) : R1 * 0.7} selected={chief.id === selectedId} avatars={avatars} now={now}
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
        {!meetingOnly && meetings.map((m, mi) => {
          // 會議室標籤放在圓環上方的缺口外面,不擋住環內的節點
          const [x, y] = [cx + (mi - (meetings.length - 1) / 2) * 196, Math.max(4, cy - R2 - 62)];
          return (
            <button key={m.id} className={`ring-room ${m.id === roomId ? 'on' : ''}`} style={{ left: x, top: y }} onClick={() => onRoom(m.id)} title={`旁聽會議「${m.topic}」`}>
              <em>MEETING</em><b>{m.topic}</b><span>{m.round > 0 ? `第 ${m.round} / ${m.rounds} 輪` : '開場'}</span>
            </button>
          );
        })}

        {/* 環外的列 */}
        {(['L', 'R'] as const).map(side => {
          const dir = side === 'R' ? 1 : -1;
          const end = cx + dir * (RA + LEAD);
          const can = scrollMax[side] > 0;
          const fade = `linear-gradient(to bottom, transparent ${f(top - 12)}px, #000 ${f(top + FADE)}px, #000 ${f(bottom - FADE)}px, transparent ${f(bottom + 12)}px)`;
          return (
            <div key={side} className={`ring-side side-${side} ${can ? 'can-scroll' : ''} ${scrolling === side ? 'scrolling' : ''}`}
              style={can ? { WebkitMaskImage: fade, maskImage: fade } as CSSProperties : undefined}
              onWheel={can ? e => {
                const d = e.deltaY;
                setScroll(s => ({ ...s, [side]: Math.min(scrollMax[side], Math.max(0, Math.min(scrollMax[side], s[side]) + d)) }));
                setScrolling(side);
                window.clearTimeout(scrollT.current);
                scrollT.current = window.setTimeout(() => setScrolling(null), 160);
              } : undefined}>
              {/* 這一側的整塊區域都能捲動(沒有捲軸) */}
              {can && <div className="ring-side-hit" style={side === 'L' ? { left: 0, width: Math.max(0, end) } : { left: end, right: 0 }}
                onMouseEnter={() => window.clearTimeout(closeT.current)} onMouseLeave={closeZ} />}
              {rows.filter(r => r.side === side).map(r => (
                <RingRow key={r.key} row={r} split={rowSplits.get(r.key)!} x={end} shown={rowShown(r)} delay={(rank.get(r.key) ?? 0) * 45} hoverId={drag?.active ? null : hoverId} selectedId={selectedId} avatars={avatars}
                  canReorder={canReorder} drag={drag?.rowKey === r.key && drag.active ? drag : null} moreOpen={moreKey === r.key}
                  onMoreRef={el => { moreBtnRefs.current.set(r.key, el); }}
                  onToggleMore={() => { setPinZone(r.zone); setMoreKey(k => (k === r.key ? null : r.key)); }}
                  onStartDrag={(vis, a, i, e) => startDrag(r, vis, a, i, e)}
                  onSelect={id => { if (!skipClickRef.current) onSelect(id); }} onHover={hover} onLeave={leave} />
              ))}
            </div>
          );
        })}

        {moreKey && (() => {
          const r = rows.find(x => x.key === moreKey);
          const split = r ? rowSplits.get(r.key) : undefined;
          if (!r || !split || !split.rest.length) return null;
          const dir = r.side === 'R' ? 1 : -1;
          const end = cx + dir * (RA + LEAD);
          const width = Math.min(248, Math.max(180, w - 16));
          const anchorX = end + dir * (AV + (split.vis.length - 1) * STEP);
          const left = Math.max(8, Math.min(w - width - 8, r.side === 'R' ? anchorX - 24 : anchorX - width + 24));
          const above = r.y > h / 2;
          const style: CSSProperties = above
            ? { left, width, bottom: `calc(100% - ${Math.round(Math.max(56, r.y - 22))}px)`, maxHeight: Math.max(110, Math.min(340, r.y - 34)) }
            : { left, width, top: Math.round(Math.min(h - 120, r.y + 22)), maxHeight: Math.max(110, Math.min(340, h - r.y - 34)) };
          return (
            <div className="board-more" ref={moreRef} style={style} role="dialog" aria-label={`${BACKEND_LABEL[r.backend]} ${r.model || '預設模型'} 的其他節點`}>
              <div className="bm-head">
                <b>{BACKEND_LABEL[r.backend]}</b><span>另外 {split.rest.length} 個</span>
                <button type="button" className="ghost" aria-label="關閉清單" onClick={() => closeMore(true)}>×</button>
              </div>
              <div className="bm-list">
                {split.rest.map(a => (
                  <div key={a.id} className="bm-item">
                    <button type="button" className={`bm-row s-${a.state}`} onClick={() => { closeMore(false); onSelect(a.id); }} title={`打開「${a.name}」的對話視窗`}>
                      <i style={{ background: hex(BACKEND_COLOR[a.backend]) }} />
                      <span className="bm-name">{a.parentId ? '↳ ' : ''}{a.name}</span>
                      <span className="bm-state">{a.detail || STATE_LABEL[a.state]}</span>
                    </button>
                    {canReorder && !a.parentId && (
                      <button type="button" className="ghost bm-front" onClick={() => {
                        const next = moveToFront(allTopIds, a.id);
                        if (!sameOrder(allTopIds, next)) onReorder?.(next);
                        if (split.rest.length <= 1) closeMore(true);
                      }} title={`把「${a.name}」移到最前面`} aria-label={`把「${a.name}」移到最前面`}>⤒</button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {!drag?.active && (() => {
          const p = hoverId ? placed.get(hoverId) : undefined;
          const r = p && !p.inner ? rows.find(x => x.members.some(m => m.id === hoverId)) : undefined;
          return r && p && rowShown(r) ? <RowNote key={hoverId} agent={byId.get(hoverId!)!} x={p.x} y={p.y} side={r.side} w={w} usage={usage?.[r.backend]} subs={subsOf.get(hoverId!)?.length ?? 0} now={now} /> : null;
        })()}

        {/* 開會中的節點 */}
        {[...placed.values()].filter(p => p.inner && p.zone !== 'chief').map(p => {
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

/** 總管底層的環圈(規格 EN-2026-SYS-01 · HUB RING V3):外圈四段粗弧與四個菱形、內細圈、上方兩道短弧、下半部等高線。顏色由 CSS 控制。 */
const arcD = (r: number, a0: number, a1: number) => {
  const p = (a: number) => [50 + r * Math.sin(a * Math.PI / 180), 50 - r * Math.cos(a * Math.PI / 180)].map(v => +v.toFixed(2));
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M${x0} ${y0}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};
const HUB_OUTER = [0, 90, 180, 270].map(c => arcD(47, c + 9, c + 81)).join('');
const HUB_INNER = arcD(37.5, -58, 52) + arcD(33.5, -36, 18);
const HUB_CONTOUR = Array.from({ length: 7 }, (_, i) => {
  const y = 60 + i * 4.6, k = 2.4 + i * 0.5;
  return `M6 ${y.toFixed(1)}C20 ${(y - k).toFixed(1)} 30 ${(y + k).toFixed(1)} 50 ${y.toFixed(1)}S78 ${(y - k * 1.3).toFixed(1)} 94 ${(y + 0.6).toFixed(1)}`;
}).join('');
const HUB_TICKS = Array.from({ length: 72 }, (_, i) => {
  const a = (i * 5 * Math.PI) / 180, big = i % 6 === 0;
  const r0 = 51, r1 = big ? 55 : 53;
  return <path key={i} className={big ? 'big' : ''} d={`M${(50 + r0 * Math.sin(a)).toFixed(2)} ${(50 - r0 * Math.cos(a)).toFixed(2)}L${(50 + r1 * Math.sin(a)).toFixed(2)} ${(50 - r1 * Math.cos(a)).toFixed(2)}`} />;
});
function HubRing() {
  return (
    <svg className="rc-hub" viewBox="0 0 100 100" aria-hidden>
      <clipPath id="rc-hub-clip"><circle cx="50" cy="50" r="41.5" /></clipPath>
      <path className="hub-contour" d={HUB_CONTOUR} clipPath="url(#rc-hub-clip)" />
      <circle className="hub-thin" cx="50" cy="50" r="42.5" />
      <path className="hub-outer" d={HUB_OUTER} />
      <path className="hub-inner" d={HUB_INNER} />
      {[0, 90, 180, 270].map(a => <rect key={a} className="hub-dia" x="47.6" y="0.6" width="4.8" height="4.8" transform={`rotate(${a} 50 50) rotate(45 50 3)`} />)}
      {/* 工業光紋:沿外圈繞行的一段亮光;刻度環:指著、選取、發言時出現並慢慢轉 */}
      <g className="hub-sweep"><path d={arcD(47, -28, 0)} /></g>
      <g className="hub-dial">{HUB_TICKS}</g>
    </svg>
  );
}

function ChiefCore({ agent: a, speaking, r, selected, avatars, now, style, onSelect, onHover, onLeave }: { agent: AgentInfo; speaking: boolean; r: number; selected: boolean; avatars: boolean; now: number; style: CSSProperties; onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void }) {
  const avatar = useAvatar(a.character, avatars);
  const busy = a.state === 'working' || a.state === 'planning' || a.state === 'awaiting';
  const d = Math.round(r * 2);
  const small = d < 170;
  const tiny = d < 124;
  return (
    <button type="button" className={`ring-core s-${a.state} ${speaking ? 'speaking' : ''} ${selected ? 'on' : ''} ${small ? 'small' : ''} ${tiny ? 'tiny' : ''}`} style={{ ...style, width: d, height: d }}
      onClick={() => onSelect(a.id)} onMouseEnter={e => onHover(a.id, e)} onMouseLeave={onLeave} aria-label={`總管 ${a.name},${STATE_LABEL[a.state]}。打開對話視窗`} data-agent={a.id}>
      <HubRing />
      <span className="rc-face" style={{ borderColor: hex(BACKEND_COLOR[a.backend]) }}>{avatar ? <img src={avatar} alt="" draggable={false} /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}</span>
      <em>{BACKEND_LABEL[a.backend]}{a.model ? ` · ${a.model}` : ''}</em>
      <b className="rc-name">{a.name}</b>
      <span className="rc-state"><i className={`rn-st st-${a.state}`}>{STATE_LABEL[a.state]}</i>{busy && <time>{elapsed(a.stateSince, now)}</time>}</span>
      {!small && <span className="rc-line">{a.detail || '等你交代下一件事'}</span>}
    </button>
  );
}

/** 亂碼後落定:shown 從 false 變 true 時,名稱先亂碼,再一個字一個字落定(每個字晚一點,全程約 600ms) */
const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#/_+';
interface RowProps {
  row: Row; split: { vis: AgentInfo[]; rest: AgentInfo[] }; x: number; shown: boolean; delay: number; hoverId: string | null; selectedId: string | null; avatars: boolean;
  canReorder: boolean; drag: DragState | null; moreOpen: boolean;
  onMoreRef: (el: HTMLButtonElement | null) => void;
  onToggleMore: () => void;
  onStartDrag: (vis: AgentInfo[], agent: AgentInfo, idx: number, e: ReactPointerEvent<HTMLButtonElement>) => void;
  onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void;
}

/** 環外的一列:同一區段裡同一家、同一個模型的節點。指著某個頭像時它跳出來,上方擦入提示卡。 */
function RingRow({ row: r, split, x, shown, delay, hoverId, selectedId, avatars, canReorder, drag, moreOpen, onMoreRef, onToggleMore, onStartDrag, onSelect, onHover, onLeave }: RowProps) {
  const n = r.members.length;
  const { vis, rest } = split;
  const displayVis = drag ? drag.previewList : vis;
  const len = AV + (vis.length - 1) * STEP + (rest.length ? 34 : 0);
  const label = useScramble(BACKEND_LABEL[r.backend], shown, delay + 260);
  return (
    <div className={`ring-row side-${r.side} ${shown ? 'in' : 'off'}`} data-row={r.key} style={{ transform: `translate(${f(x)}px, ${f(r.y)}px)`, '--d': `${delay + 260}ms`, '--be': hex(BACKEND_COLOR[r.backend]) } as CSSProperties} aria-hidden={shown ? undefined : true}>
      <span className="rr-label" style={{ [r.side === 'R' ? 'left' : 'right']: len + 12 } as CSSProperties}>
        <b>{label}</b>
        <span>{r.model || '預設模型'} · {n}</span>
      </span>
      {displayVis.map((a, i) => (
        <RowFace key={a.id} agent={a} i={i} up={a.id === hoverId} selected={a.id === selectedId}
          draggable={canReorder && r.zone === 'standby' && !a.parentId} dragging={drag?.id === a.id}
          side={r.side} delay={delay + 300 + i * 38} avatars={avatars}
          onPointerDown={e => onStartDrag(vis, a, i, e)}
          onSelect={onSelect} onHover={onHover} onLeave={onLeave} />
      ))}
      {drag && (
        <span className="rr-drop-line" aria-hidden style={{ [r.side === 'R' ? 'left' : 'right']: drag.dropIdx * STEP + (drag.dropIdx > drag.fromIdx ? AV + 2 : -4) } as CSSProperties} />
      )}
      {rest.length > 0 && (
        <button type="button" ref={onMoreRef} className="rr-more" style={{ [r.side === 'R' ? 'left' : 'right']: AV + (vis.length - 1) * STEP - 6 } as CSSProperties}
          aria-expanded={moreOpen} aria-label={`顯示 ${BACKEND_LABEL[r.backend]} ${r.model || '預設模型'} 另外 ${rest.length} 個節點`}
          title={rest.map(a => `${a.name}(${STATE_LABEL[a.state]})`).join('、')}
          onClick={e => { e.stopPropagation(); onToggleMore(); }}>+{rest.length}</button>
      )}
    </div>
  );
}

function RowFace({ agent: a, i, up, selected, draggable, dragging, side, delay, avatars, onPointerDown, onSelect, onHover, onLeave }: {
  agent: AgentInfo; i: number; up: boolean; selected: boolean; draggable: boolean; dragging: boolean; side: 'L' | 'R'; delay: number; avatars: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void;
  onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void;
}) {
  const avatar = useAvatar(a.character, avatars);
  const off = i * STEP;
  return (
    <button type="button" className={`rr-face s-${a.state} ${i >= 3 ? "far" : ""} ${up ? "up" : ""} ${selected ? "on" : ""} ${draggable ? "draggable" : ""} ${dragging ? "dragging" : ""}`} data-agent={a.id}
      style={{ [side === 'R' ? 'left' : 'right']: off, zIndex: dragging ? 70 : up ? 60 : 30 - i, '--d': `${delay}ms` } as CSSProperties}
      onPointerDown={onPointerDown}
      onClick={() => onSelect(a.id)} onMouseEnter={e => onHover(a.id, e)} onMouseLeave={onLeave}
      aria-label={`${a.name},${STATE_LABEL[a.state]}。打開對話視窗`} aria-current={selected ? 'true' : undefined}>
      <span className="rr-disc">
        {avatar ? <img src={avatar} alt="" draggable={false} /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}
        {a.queued.length > 0 && <i className="rn-queue">{a.queued.length}</i>}
      </span>
    </button>
  );
}

/**
 * 環外列裡被指著的頭像的提示卡。畫在列的外面(不受列的淡出遮罩與圖層影響);
 * 頭像太靠上方、卡片放不下時改放在頭像下方。
 */
function RowNote({ agent: a, x, y, side, w, usage, subs, now }: { agent: AgentInfo; x: number; y: number; side: 'L' | 'R'; w: number; usage?: BackendUsage; subs: number; now: number }) {
  const busy = BUSY.has(a.state);
  const hm = (t?: number) => (t ? new Date(t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) : '');
  const when = busy ? `${STATE_LABEL[a.state]} ${elapsed(a.stateSince, now)}` : a.state === 'idle' ? (a.stateSince ? `上次執行 ${hm(a.stateSince)}` : '') : a.stateSince ? `${STATE_LABEL[a.state]}自 ${hm(a.stateSince)}` : '';
  const win = usageWindowsFor(a.model, usage?.windows ?? [])[0];
  const below = y - AV / 2 - 26 - 130 < 8;
  const left = side === 'L' ? Math.max(8, Math.min(w - 330, x - 30)) : undefined;
  const right = side === 'R' ? Math.max(8, Math.min(w - 330, w - x - 30)) : undefined;
  const stem = side === 'L' ? x - (left ?? 0) : w - x - (right ?? 0);
  return (
    <span className={`rr-note side-${side} ${below ? 'below' : ''}`} role="tooltip"
      style={{ left, right, top: below ? y + AV / 2 + 16 : undefined, bottom: below ? undefined : `calc(100% - ${f(y - AV / 2 - 34)}px)`, '--stem': `${f(stem)}px` } as CSSProperties}>
      <span className="nl"><em className={`rn-st st-${a.state}`}>{STATE_LABEL[a.state]}</em><b>{a.name}</b>{a.permissionMode === 'auto' && <i className="rn-auto">AUTO</i>}</span>
      <span className="ns">{BACKEND_LABEL[a.backend]} · {a.model || '預設模型'}{when ? ` · ${when}` : ''}</span>
      {a.detail && (a.state === 'awaiting' || a.state === 'error' || a.state === 'lost' || busy) && <span className="ns nd">{a.detail}</span>}
      <span className="ns">{win ? `${win.label}額度剩 ${Math.round((1 - win.used) * 100)}%` : '尚未取得額度'}{a.queued.length ? ` · 排隊 ${a.queued.length}` : ''}{subs ? ` · 子代理 ${subs}` : ''}</span>
    </span>
  );
}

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
