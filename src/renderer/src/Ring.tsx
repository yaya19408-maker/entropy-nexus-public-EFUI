import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { backendLabel, STATE_LABEL, STATE_ZONE, usageWindowsFor, type AgentInfo, type Backend, type BackendUsage, type LinkInfo, type MeetingView } from '../../shared/types';
import { orderAgents, sameOrder } from '../../shared/node-order';
import { dropExplicitOrder, moveInTier, promoteExplicitOrder, sortRowMembers, splitRowMembers } from './ring-order';
import {
  CH_GAP,
  CHIEF_FACE_D,
  COL_GAP,
  COL_MIN_W,
  HUB_R,
  L1_IN,
  L1_OUT,
  L2_IN,
  L2_OUT,
  ORBIT_R,
  RING_SEGS,
  ROW_AV,
  ROW_MAX_V,
  ROW_STEP,
  SEG_GAP_DEG,
  ZONE_FLOW_ORDER,
  packZoneRowColumns,
  type ZoneSlice,
  computeStageLayout,
  computeTrayMaxScale,
  layoutMeetingNodes,
  polar,
  type RingSegDef,
  type RingZone,
} from './ring-layout';
import { backendColorNum, hex } from './theme';
import { getActiveThemePack, subscribeThemePack } from './theme-pack';
import { ActivityFeed } from './ActivityFeed';
import { QuotaRing } from './QuotaRing';
import { quotaGroups, type QuotaGroup } from './quota';
import { useAvatar } from './useAvatar';
export { useAvatar };

/**
 * 主面板(圓環 v2 · PR3 完整版):
 * - 左側總管圓環(頭像 112px = 1.56× 基準、綠環間距 102px = 3× 基準)
 * - 開會區只顯示總管參加的那一場(半正多邊形/雙層內環、底部避讓區、1–2 人 ≤ 70%);
 *   其他會議以 MEETING 標籤置於綠環上方
 * - 雙層右半圓:L1 內層(待授權/異常)、L2 外層(規劃/待命大弧/執行),支援多選、00 禁用與自動收合
 * - 解 A 兩欄配置:L1 上下分段(待授權靠上、異常靠下),
 *   僅 L2 展開時往左補位;極窄時(縮至 75% 仍擠)L1 改浮層
 * - 單列順序:模型文字(.rr-label) → 頭像(.rr-faces,超過 5 個收 +N,浮層在列右側)
 */

const f = (n: number) => +n.toFixed(1);
const pad2 = (n: number) => String(n).padStart(2, '0');
const BUSY = new Set(['working', 'planning', 'awaiting']);
const ZONE_EXIT_MS = 230;
const ZONE_GLIDE_MS = 280;
const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
  /** 動態牆的標籤篩選(App 持有,任務面板共用)。 */
  tagFilter?: string;
  onTagFilter?: (tag: string) => void;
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
  onOpenRoster?: () => void;
  usage?: Partial<Record<Backend, BackendUsage>>;
  meetingOnly?: boolean;
  /** 額度扇區用的四組;App 會在重置時間到時重算後傳進來,沒傳時從 usage 自己算 */
  quota?: QuotaGroup[];
  stageBaseline?: { w: number; h: number };
}

interface Row { key: string; zone: RingZone; tier: 1 | 2; backend: Backend; model: string; members: AgentInfo[] }
interface DragState { rowKey: string; id: string; startX: number; baseList: AgentInfo[]; previewList: AgentInfo[]; fromIdx: number; dropIdx: number; active: boolean }

// 左端位於垂直直徑(from=0°、to=180°)的切口不扣 SEG_GAP_DEG,讓兩層半圓四個左端皆垂直切齊於 x = cx;
// 標籤與鍵盤按鈕亦共用此實際可見角度範圍計算中點。
const visibleArcAngles = (from: number, to: number): [number, number] => [
  from === 0 ? 0 : from + SEG_GAP_DEG,
  to === 180 ? 180 : to - SEG_GAP_DEG,
];
// EF L1 改佔左右完整半圓(上下對稱留 SEG_GAP_DEG 間隙);EF L2 維持左端貼齊垂直直徑
const segAngles = (s: RingSegDef, isVh: boolean): [number, number] => {
  if (isVh) return [s.from, s.to];
  if (s.tier === 1) return [s.from + SEG_GAP_DEG, s.to - SEG_GAP_DEG];
  return visibleArcAngles(s.from, s.to);
};
// VH（round11 #main）：單層完整 360° 外環（5 狀態 + 左上缺口「員工名冊」），與中央總管頭像以 #38F2A6 連線
const VH_R_IN = HUB_R + 6;    // 164
const VH_R_OUT = HUB_R + 66;  // 224（60px 寬，確保「員工/名冊」四周留足內距不壓邊線）
const VH_RING_SEGS: readonly RingSegDef[] = [
  { zone: 'planning', zh: '規劃',   tier: 2, from: -28, to: 28,  rIn: VH_R_IN, rOut: VH_R_OUT },
  { zone: 'auth',     zh: '待授權', tier: 1, from: 32,  to: 80,  rIn: VH_R_IN, rOut: VH_R_OUT },
  { zone: 'standby',  zh: '待命',   tier: 2, from: 84,  to: 140, rIn: VH_R_IN, rOut: VH_R_OUT },
  { zone: 'fault',    zh: '異常',   tier: 1, from: 144, to: 196, rIn: VH_R_IN, rOut: VH_R_OUT },
  { zone: 'active',   zh: '執行',   tier: 2, from: 200, to: 256, rIn: VH_R_IN, rOut: VH_R_OUT },
];
const rosterArcPath = (cx: number, cy: number, rIn: number, rOut: number, a0: number, a1: number) => {
  const o0 = polar(cx, cy, rOut, a0), o1 = polar(cx, cy, rOut, a1);
  const i1 = polar(cx, cy, rIn, a1), i0 = polar(cx, cy, rIn, a0);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${f(o0[0])},${f(o0[1])}A${f(rOut)} ${f(rOut)} 0 ${large} 1 ${f(o1[0])},${f(o1[1])}L${f(i1[0])},${f(i1[1])}A${f(rIn)} ${f(rIn)} 0 ${large} 0 ${f(i0[0])},${f(i0[1])}Z`;
};

interface ScrollHint { zone: RingZone; zh: string; count: number }

/** 可捲動的分組欄:上下箭頭覆蓋於邊緣(不改變內容高度、零跳動),數量為該方向尚未顯示的節點數。 */
function ScrollableZoneCol({
  colId,
  className = '',
  style,
  contentKey,
  children,
}: {
  colId: 'l1' | 'l2';
  className?: string;
  style: CSSProperties;
  contentKey: string;
  children: React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<{ up: number; dn: number }>({ up: 0, dn: 0 });
  const [hints, setHints] = useState<{ above: ScrollHint[]; below: ScrollHint[] }>({ above: [], below: [] });

  const update = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight <= el.clientHeight + 2) {
      targetRef.current = { up: 0, dn: 0 };
      setHints(prev => (prev.above.length || prev.below.length ? { above: [], below: [] } : prev));
      return;
    }
    const scRect = el.getBoundingClientRect();
    const k = el.clientHeight > 0 ? scRect.height / el.clientHeight : 1;
    const aboveMap = new Map<RingZone, { zh: string; count: number }>();
    const belowMap = new Map<RingZone, { zh: string; count: number }>();
    const order: RingZone[] = [];
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    let upTarget = Math.max(0, el.scrollTop - 58);
    let dnTarget: number | null = null;
    for (const sec of el.querySelectorAll<HTMLElement>('[data-sec-zone]:not([data-exiting="1"])')) {
      const z = sec.dataset.secZone as RingZone;
      const sg = RING_SEGS.find(x => x.zone === z);
      if (!sg) continue;
      if (!order.includes(z)) order.push(z);
      for (const row of sec.querySelectorAll<HTMLElement>('.rv2-row:not([data-exiting="1"])')) {
        const mc = Number(row.dataset.memberCount ?? 0);
        if (mc <= 0) continue;
        const rr = row.getBoundingClientRect();
        const rTop = (rr.top - scRect.top) / k;
        const rBot = (rr.bottom - scRect.top) / k;
        if (rTop < 26 && el.scrollTop > 2) {
          upTarget = Math.max(0, el.scrollTop + rTop - 28);
          const cur = aboveMap.get(z);
          if (cur) cur.count += mc;
          else aboveMap.set(z, { zh: sg.zh, count: mc });
        }
        if (rBot > el.clientHeight - 26 && el.scrollTop < maxScroll - 2) {
          if (dnTarget === null) dnTarget = Math.min(maxScroll, el.scrollTop + (rBot - el.clientHeight) + 32);
          const cur = belowMap.get(z);
          if (cur) cur.count += mc;
          else belowMap.set(z, { zh: sg.zh, count: mc });
        }
      }
    }
    targetRef.current = { up: upTarget, dn: dnTarget ?? Math.min(maxScroll, el.scrollTop + 58) };
    const above: ScrollHint[] = order.flatMap(z => { const v = aboveMap.get(z); return v ? [{ zone: z, ...v }] : []; });
    const below: ScrollHint[] = order.flatMap(z => { const v = belowMap.get(z); return v ? [{ zone: z, ...v }] : []; });
    setHints(prev => {
      const sig = (a: ScrollHint[]) => a.map(x => `${x.zone}:${x.count}`).join(',');
      if (sig(prev.above) === sig(above) && sig(prev.below) === sig(below)) return prev;
      return { above, below };
    });
  }, []);

  useLayoutEffect(() => {
    update();
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [contentKey, update]);

  const jumpBy = (dir: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const targetTop = dir === -1 ? targetRef.current.up : targetRef.current.dn;
    const step = Math.max(120, Math.round(el.clientHeight * 0.7));
    const fallback = Math.max(0, Math.min(maxScroll, el.scrollTop + dir * step));
    const nextTop = dir === -1 ? Math.min(targetTop, Math.max(0, el.scrollTop - 58)) : Math.max(targetTop, Math.min(maxScroll, el.scrollTop + 58));
    const top = Number.isFinite(nextTop) ? nextTop : fallback;
    el.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  const label = (arr: ScrollHint[]) => arr.map(h => `${h.zh} ${pad2(h.count)}`).join(' · ');
  const showUp = hints.above.length > 0;
  const showDn = hints.below.length > 0;
  const upText = showUp ? label(hints.above) : '';
  const dnText = showDn ? label(hints.below) : '';

  return (
    <div className={`rv2-col rv2-col-wrap rv2-col-${colId} ${showUp ? 'has-up' : ''} ${showDn ? 'has-dn' : ''} ${className}`.trim()} data-col={colId} style={style}>
      <button type="button" className={`rv2-scroll-ind is-top ${showUp ? 'show' : ''}`} data-scroll-ind={`${colId}-up`}
        disabled={!showUp} tabIndex={showUp ? 0 : -1} aria-hidden={!showUp}
        aria-label={showUp ? `往上捲動顯示:${upText}` : undefined}
        onClick={() => { if (showUp) jumpBy(-1); }}>
        <span aria-hidden="true">▲</span> {upText}
      </button>
      <div className="rv2-col-scroll" ref={scrollRef} onScroll={update}>
        {children}
      </div>
      <button type="button" className={`rv2-scroll-ind is-bot ${showDn ? 'show' : ''}`} data-scroll-ind={`${colId}-down`}
        disabled={!showDn} tabIndex={showDn ? 0 : -1} aria-hidden={!showDn}
        aria-label={showDn ? `往下捲動顯示:${dnText}` : undefined}
        onClick={() => { if (showDn) jumpBy(1); }}>
        <span aria-hidden="true">▼</span> {dnText}
      </button>
    </div>
  );
}
export function Ring({ agents, selectedId, avatars, chiefId, tagFilter = '', onTagFilter, order, canReorder = false, onReorder, links, meetings, roomId, onRoom, onSelect, onHover, onAddChief, onOpenRoster, usage, quota: quotaIn, meetingOnly = false, stageBaseline }: RingProps) {
  const [pack, setPack] = useState(getActiveThemePack);
  useEffect(() => subscribeThemePack(setPack), []);
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const [size, setSize] = useState({ w: 0, h: 0 });


  useLayoutEffect(() => {
    const el = host.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const byId = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);
  const explicitOrderRef = useRef(order);
  explicitOrderRef.current = order;
  const ordered = useMemo(() => orderAgents(agents, order), [agents, order]);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const tops = useMemo(() => ordered.filter(a => !a.parentId || !byId.has(a.parentId)), [ordered, byId]);
  const chief = tops.find(a => a.id === chiefId) ?? null;

  // 開會中的節點:從右側計數與模型分類清單中隱藏,但保留其在 order 裡的手動順序
  const meetingMemberIds = useMemo(() => {
    const s = new Set<string>();
    for (const r of meetings) for (const id of [r.hostId, ...r.participants.map(p => p.id)]) if (byId.has(id)) s.add(id);
    return s;
  }, [meetings, byId]);

  const zones = useMemo(() => {
    const z: Record<RingZone, AgentInfo[]> = { auth: [], active: [], planning: [], standby: [], fault: [] };
    for (const a of tops) {
      if (a === chief || meetingMemberIds.has(a.id)) continue;
      z[STATE_ZONE[a.state]].push(a);
    }
    return z;
  }, [tops, chief, meetingMemberIds]);

  const [now, setNow] = useState(Date.now());
  const ticking = agents.some(a => a.state === 'working' || a.state === 'planning' || a.state === 'awaiting');
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  const [pinnedZones, setPinnedZones] = useState<Set<RingZone>>(() => new Set());
  const [hoverZone, setHoverZone] = useState<RingZone | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [moreKey, setMoreKey] = useState<string | null>(null);
  const moreKeyRef = useRef<string | null>(null);
  moreKeyRef.current = moreKey;
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;
  const skipClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // 某區段變成 00 時自動收合
  useEffect(() => {
    setPinnedZones(prev => {
      let changed = false;
      const next = new Set(prev);
      for (const z of prev) if (zones[z].length === 0) { next.delete(z); changed = true; }
      return changed ? next : prev;
    });
  }, [zones]);

  const lastToggleRef = useRef<Map<RingZone, number>>(new Map());
  const toggleZone = useCallback((z: RingZone) => {
    if (zones[z].length === 0) return;
    const nowMs = performance.now();
    const prev = lastToggleRef.current.get(z) ?? -Infinity;
    if (nowMs - prev < 50) return;
    lastToggleRef.current.set(z, nowMs);
    setPinnedZones(cur => {
      const next = new Set(cur);
      if (next.has(z)) next.delete(z); else next.add(z);
      return next;
    });
  }, [zones]);

  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const prevDialogSelectedRef = useRef<string | null>(selectedId);
  const pinnedZonesRef = useRef<Set<RingZone>>(pinnedZones);
  pinnedZonesRef.current = pinnedZones;
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);

  // 關閉節點對話窗(selectedId 由非空變為 null)時,一併收合圓環展開區塊回到動態牆
  useEffect(() => {
    const prev = prevDialogSelectedRef.current;
    prevDialogSelectedRef.current = selectedId;
    if (prev !== null && selectedId === null) {
      setPinnedZones(cur => (cur.size ? new Set() : cur));
    }
  }, [selectedId]);

  // Esc 或點空白處收合展開區段(拖動、+N 浮層、輸入/組字與其他上層浮層/對話視窗皆優先,一次只收一層)
  useEffect(() => {
    const OVERLAY_SEL = '.dialog, .meeting-dialog, .vh-file-overlay, .vh-roster, .md-lightbox, [role="dialog"], [aria-modal="true"], .dash-full, .bd-full, .flow-panel, .flow-apply, .keys, .topbar-more.open, .topbar-pop, .sched-panel, .remote-hub, .voice-panel, .old-sessions, .review';
    const isTypingTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    const isScrollbarHit = (el: HTMLElement, x: number, y: number): boolean => {
      const r = el.getBoundingClientRect();
      const hasVBar = el.scrollHeight > el.clientHeight;
      const hasHBar = el.scrollWidth > el.clientWidth;
      if (hasVBar && x >= r.left + el.clientWidth && x <= r.right) return true;
      if (hasHBar && y >= r.top + el.clientHeight && y <= r.bottom) return true;
      return false;
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || e.isComposing) return;
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
      if (dragRef.current || moreKeyRef.current || selectedIdRef.current !== null) return;
      if (pinnedZonesRef.current.size === 0) return;
      if (document.querySelector(OVERLAY_SEL)) return;
      setPinnedZones(cur => (cur.size ? new Set() : cur));
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) { pointerDownRef.current = null; return; }
      pointerDownRef.current = { x: e.clientX, y: e.clientY };
    };
    const onClick = (e: globalThis.MouseEvent) => {
      if (pinnedZonesRef.current.size === 0) return;
      if (dragRef.current || moreKeyRef.current || selectedIdRef.current !== null) return;
      if (document.querySelector(OVERLAY_SEL)) return;
      const down = pointerDownRef.current;
      pointerDownRef.current = null;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      const hostEl = host.current;
      const target = e.target;
      if (!hostEl || !(target instanceof Element) || !hostEl.contains(target)) return;
      const isBlankCanvas = target === hostEl || target === canvasRef.current || target.classList.contains('ring-svg');
      const isBlankCol = target instanceof HTMLElement && target.classList.contains('rv2-col-scroll') && !isScrollbarHit(target, e.clientX, e.clientY);
      if (!isBlankCanvas && !isBlankCol) return;
      setPinnedZones(cur => (cur.size ? new Set() : cur));
    };
    window.addEventListener('keydown', onEsc);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('click', onClick);
    };
  }, []);

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const handleFeedSelect = useCallback((id: string) => onSelectRef.current(id), []);

  const closeMore = useCallback((restoreFocus = false) => {
    setMoreKey(prev => {
      if (restoreFocus && prev) {
        const btn = moreBtnRefs.current.get(prev);
        if (btn) window.requestAnimationFrame(() => btn.focus());
      }
      return null;
    });
  }, []);

  useEffect(() => () => { dragCleanupRef.current?.(); }, []);
  useEffect(() => { if (meetingOnly && moreKey) closeMore(false); }, [meetingOnly, moreKey, closeMore]);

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

  // 選取節點當下把所在區段加入 pinnedZones 一次;之後收合與否全由 pinnedZones 控制(不再每次重繪強制展開)
  const prevSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedId === prevSelectedIdRef.current) return;
    prevSelectedIdRef.current = selectedId;
    if (!selectedId) return;
    const a = byId.get(selectedId);
    if (!a || a === chief || meetingMemberIds.has(a.id) || !tops.includes(a)) return;
    const z = STATE_ZONE[a.state];
    if (zones[z].length > 0) {
      setPinnedZones(cur => (cur.has(z) ? cur : new Set(cur).add(z)));
    }
  }, [selectedId, byId, chief, meetingMemberIds, tops, zones]);

  const activeZones = useMemo(() => {
    const s = new Set<RingZone>();
    for (const z of pinnedZones) if (zones[z].length > 0) s.add(z);
    return s;
  }, [pinnedZones, zones]);

  // 區段收合退場狀態機：邏輯狀態(activeZones)立即更新(aria-pressed、篩選、圓環高亮)，
  // 退場中區段僅以 snapshot(pointer-events: none、aria-hidden)播放收回動效，
  // 每次重開或 Esc 都以遞增 token 取消舊計時器，避免快速連點卡住或殘留。
  const [exitingZones, setExitingZones] = useState<Map<RingZone, number>>(() => new Map());
  const exitingRowsRef = useRef<Map<RingZone, Row[]>>(new Map());
  const exitTimersRef = useRef<Map<RingZone, number>>(new Map());
  const exitGenRef = useRef(0);
  const enterGenRef = useRef<Map<RingZone, number>>(new Map());
  const prevActiveZonesRef = useRef<Set<RingZone>>(new Set());
  const liveRowsByZoneRef = useRef<Map<RingZone, Row[]>>(new Map());

  const cancelZoneExit = useCallback((z: RingZone) => {
    const t = exitTimersRef.current.get(z);
    if (t !== undefined) { window.clearTimeout(t); exitTimersRef.current.delete(z); }
    exitingRowsRef.current.delete(z);
    setExitingZones(prev => {
      if (!prev.has(z)) return prev;
      const next = new Map(prev);
      next.delete(z);
      return next;
    });
  }, []);

  const clearAllExits = useCallback(() => {
    for (const t of exitTimersRef.current.values()) window.clearTimeout(t);
    exitTimersRef.current.clear();
    exitingRowsRef.current.clear();
    setExitingZones(prev => (prev.size ? new Map() : prev));
  }, []);

  useEffect(() => clearAllExits, [clearAllExits]);

  useLayoutEffect(() => {
    if (meetingOnly) {
      prevActiveZonesRef.current = new Set();
      liveRowsByZoneRef.current.clear();
      clearAllExits();
      return;
    }
    const prev = prevActiveZonesRef.current;
    const reduced = prefersReducedMotion();
    const added: RingZone[] = [];
    const removed: RingZone[] = [];
    for (const z of activeZones) if (!prev.has(z)) added.push(z);
    for (const z of prev) if (!activeZones.has(z)) removed.push(z);
    prevActiveZonesRef.current = new Set(activeZones);

    for (const z of added) {
      enterGenRef.current.set(z, (enterGenRef.current.get(z) ?? 0) + 1);
      cancelZoneExit(z);
    }

    if (removed.length > 0) {
      for (const z of removed) {
        if (moreKeyRef.current && moreKeyRef.current.startsWith(`${z}|`)) closeMore(false);
        if (dragRef.current && dragRef.current.rowKey.startsWith(`${z}|`)) {
          dragCleanupRef.current?.();
          dragCleanupRef.current = null;
          dragRef.current = null;
          setDrag(null);
        }
        const snapRows = liveRowsByZoneRef.current.get(z) ?? [];
        if (snapRows.some(r => r.members.some(a => a.id === hoverId))) {
          setHoverId(null);
          onHover(null);
        }
        if (reduced || snapRows.length === 0) {
          liveRowsByZoneRef.current.delete(z);
          cancelZoneExit(z);
          continue;
        }
        liveRowsByZoneRef.current.delete(z);
        const prevT = exitTimersRef.current.get(z);
        if (prevT !== undefined) window.clearTimeout(prevT);
        const token = ++exitGenRef.current;
        exitingRowsRef.current.set(z, snapRows);
        setExitingZones(cur => new Map(cur).set(z, token));
        const t = window.setTimeout(() => {
          exitTimersRef.current.delete(z);
          setExitingZones(cur => {
            if (cur.get(z) !== token) return cur;
            exitingRowsRef.current.delete(z);
            const next = new Map(cur);
            next.delete(z);
            return next;
          });
        }, ZONE_EXIT_MS);
        exitTimersRef.current.set(z, t);
      }
    }
  }, [activeZones, meetingOnly, cancelZoneExit, clearAllExits, closeMore, hoverId, onHover]);

  const hasL1Open = activeZones.has('auth') || activeZones.has('fault');
  const hasL2Open = activeZones.has('planning') || activeZones.has('standby') || activeZones.has('active');
  const hasL1Exit = exitingZones.has('auth') || exitingZones.has('fault');
  const hasL2Exit = exitingZones.has('planning') || exitingZones.has('standby') || exitingZones.has('active');
  const renderL1Col = hasL1Open || hasL1Exit;
  void (hasL2Open || hasL2Exit);

  const { w, h } = size;
  const maxScale = !meetingOnly && stageBaseline ? computeTrayMaxScale(w, h, stageBaseline.w, stageBaseline.h) : 1;
  const layout = computeStageLayout(w, h, meetingOnly, hasL1Open, hasL2Open, maxScale);
  const { scale, lw, lh, l1Popover } = layout;
  const isVh = pack === 'vh';
  const activeSegs: readonly RingSegDef[] = isVh ? VH_RING_SEGS : RING_SEGS;
  // 左側「員工名冊」（EF 整圈左半外圓 L2_OUT、VH 六段圓環 VH_R_OUT）需要左側完整空間，動態牆可稍微收窄
  const cx = meetingOnly ? layout.cx : Math.max(layout.cx, (isVh ? VH_R_OUT : L2_OUT) + 18);
  const ringRightR = isVh ? VH_R_OUT : L2_OUT;
  const cy = layout.cy;

  // 分組與排序(使用者決定 1: 活躍/休眠兩層;同層內手動排過優先、未排過依最近互動)
  const rows: Row[] = useMemo(() => {
    if (meetingOnly) return [];
    const out: Row[] = [];
    for (const sg of RING_SEGS) {
      if (!activeZones.has(sg.zone)) continue;
      const byKey = new Map<string, Row>();
      for (const a of zones[sg.zone]) {
        const key = `${sg.zone}|${a.backend}|${a.model}`;
        if (!byKey.has(key)) {
          const r: Row = { key, zone: sg.zone, tier: sg.tier, backend: a.backend, model: a.model, members: [] };
          byKey.set(key, r);
          out.push(r);
        }
        byKey.get(key)!.members.push(a);
      }
      for (const r of byKey.values()) r.members = sortRowMembers(r.members, order);
    }
    return out;
  }, [meetingOnly, activeZones, zones, order]);

  // 保存各區段最新可見列，供收合瞬間建立退場快照
  useMemo(() => {
    const m = new Map<RingZone, Row[]>();
    for (const r of rows) {
      let arr = m.get(r.zone);
      if (!arr) { arr = []; m.set(r.zone, arr); }
      arr.push(r);
    }
    for (const [z, arr] of m) liveRowsByZoneRef.current.set(z, arr);
  }, [rows]);

  const rowsOfZone = (z: RingZone): { rows: Row[]; exiting: boolean } => {
    if (activeZones.has(z)) return { rows: rows.filter(r => r.zone === z), exiting: false };
    if (exitingZones.has(z)) return { rows: exitingRowsRef.current.get(z) ?? [], exiting: true };
    return { rows: [], exiting: false };
  };
  const authPack = rowsOfZone('auth');
  const faultPack = rowsOfZone('fault');
  const planningPack = rowsOfZone('planning');
  const standbyPack = rowsOfZone('standby');
  const activePack = rowsOfZone('active');
  const l1AuthRows = authPack.rows;
  const l1FaultRows = faultPack.rows;
  const l2Rows = useMemo(() => [...planningPack.rows, ...standbyPack.rows, ...activePack.rows], [planningPack.rows, standbyPack.rows, activePack.rows]);

  const rowSplits = useMemo(() => {
    const m = new Map<string, { vis: AgentInfo[]; rest: AgentInfo[] }>();
    for (const r of rows) m.set(r.key, splitRowMembers(r.members, ROW_MAX_V, selectedId));
    return m;
  }, [rows, selectedId]);

  const startDrag = useCallback((row: Row, vis: AgentInfo[], agent: AgentInfo, idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canReorder || row.zone !== 'standby' || agent.parentId || e.button !== 0) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const init: DragState = { rowKey: row.key, id: agent.id, startX, baseList: vis, previewList: vis, fromIdx: idx, dropIdx: idx, active: false };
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
        const next = dropExplicitOrder(explicitOrderRef.current, cur.previewList, cur.id);
        if (!sameOrder(explicitOrderRef.current, next)) onReorderRef.current?.(next);
      }
    };
    const onMove = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const dx = (ev.clientX - cur.startX) / scale;
      if (!cur.active && Math.abs(dx) < 6) return;
      const deltaIdx = Math.round(dx / ROW_STEP);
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
  }, [canReorder, onHover, scale]);

  // 開會區(PR2):綠環內只顯示總管參加的那一場會議;其他會議放綠環上方 MEETING 標籤
  const chiefMeeting = useMemo(() => {
    if (!chief) return null;
    return meetings.find(m => m.hostId === chief.id || m.participants.some(p => p.id === chief.id)) ?? null;
  }, [meetings, chief]);
  const otherMeetings = useMemo(() => meetings.filter(m => m !== chiefMeeting), [meetings, chiefMeeting]);

  const meetingNodes = useMemo(() => {
    if (!chiefMeeting || !chief) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const id of [chiefMeeting.hostId, ...chiefMeeting.participants.map(p => p.id)]) {
      if (id === chief.id || !byId.has(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return layoutMeetingNodes(ids, cx, cy);
  }, [chiefMeeting, chief, byId, cx, cy]);

  const meetingNodeById = useMemo(() => new Map(meetingNodes.map(n => [n.id, n])), [meetingNodes]);
  const meetingTags = useMemo(() => (
    [...(chiefMeeting ? [chiefMeeting] : []), ...otherMeetings].map(m => ({ m, isChief: m === chiefMeeting }))
  ), [chiefMeeting, otherMeetings]);

  // 彈性分欄(待授權→異常→規劃→待命→執行):左欄優先填滿,以不捲動為優先,放不下接到右欄;兩欄都滿才捲動
  const colPadY = Math.max(12, Math.min(36, Math.round(cy - L2_OUT + 14)));
  const colAvailH = Math.max(0, lh - colPadY * 2 - 18);
  const packMap = new Map<RingZone, { rows: Row[]; exiting: boolean }>([
    ['auth', authPack], ['fault', faultPack], ['planning', planningPack], ['standby', standbyPack], ['active', activePack],
  ]);
  const flowOrder = meetingOnly ? [] : (l1Popover ? ZONE_FLOW_ORDER.filter(z => z !== 'auth' && z !== 'fault') : ZONE_FLOW_ORDER);
  const packedSections = flowOrder
    .map(z => ({ zone: z, rowCount: packMap.get(z)!.rows.length }))
    .filter(s => s.rowCount > 0);
  const packed = packZoneRowColumns(packedSections, colAvailH);
  const showLeftCol = !meetingOnly && packed.left.length > 0;
  const showRightCol = !meetingOnly && packed.right.length > 0;
  const leftAllExiting = showLeftCol && packed.left.every(sl => packMap.get(sl.zone)!.exiting);
  const rightAllExiting = showRightCol && packed.right.every(sl => packMap.get(sl.zone)!.exiting);
  void (hasL1Open && !l1Popover);
  const col1Left = cx + ringRightR + CH_GAP;
  const availAfterCh = Math.max(COL_MIN_W, lw - col1Left - 16);
  const twoColsTight = showLeftCol && showRightCol && availAfterCh < 2 * 300 + COL_GAP + 220;
  const colW = showLeftCol && showRightCol
    ? Math.max(COL_MIN_W, Math.min(340, Math.floor((availAfterCh - COL_GAP - (twoColsTight ? 42 : 0)) / 2)))
    : Math.max(COL_MIN_W, Math.min(380, availAfterCh));
  const col2Left = showRightCol ? col1Left + colW + COL_GAP : col1Left;
  const colsRight = !showLeftCol && !showRightCol
    ? cx + ringRightR + 16
    : (showRightCol ? col2Left : col1Left) + colW;
  const feedGap = 16;
  const feedPadR = 12;
  const feedAvail = Math.max(0, lw - colsRight - feedGap - feedPadR);
  const feedCompact = feedAvail < 210;
  // 動態牆填滿清單右側到舞台右緣的整塊空白區(不限死 340px);寬度足夠時自動排 2 或 3 欄
  const feedW = feedAvail;
  const feedLeft = colsRight + feedGap;
  const zoneCounts: Record<RingZone, number> = {
    auth: zones.auth.length,
    fault: zones.fault.length,
    planning: zones.planning.length,
    standby: zones.standby.length,
    active: zones.active.length,
  };
  const leftKey = packed.left.map(sl => `${sl.zone}:${sl.start}-${sl.count}:${zoneCounts[sl.zone]}`).join('|') + `@${Math.round(colAvailH)}`;
  const rightKey = packed.right.map(sl => `${sl.zone}:${sl.start}-${sl.count}:${zoneCounts[sl.zone]}`).join('|') + `@${Math.round(colAvailH)}`;
  const feedTop = showLeftCol || showRightCol ? colPadY : 14;
  const [panelGlide, setPanelGlide] = useState(false);
  const prevColsKeyRef = useRef(`${showLeftCol ? 1 : 0}-${showRightCol ? 1 : 0}`);
  const glideTimerRef = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const key = `${showLeftCol ? 1 : 0}-${showRightCol ? 1 : 0}`;
    if (key === prevColsKeyRef.current) return;
    prevColsKeyRef.current = key;
    if (prefersReducedMotion()) return;
    setPanelGlide(true);
    window.clearTimeout(glideTimerRef.current);
    glideTimerRef.current = window.setTimeout(() => setPanelGlide(false), ZONE_GLIDE_MS);
  }, [showLeftCol, showRightCol]);
  useEffect(() => () => window.clearTimeout(glideTimerRef.current), []);

  const feedStyle = useMemo<CSSProperties>(() => ({ left: feedLeft, width: feedW, top: feedTop, bottom: 14 }), [feedLeft, feedW, feedTop]);


  const hover = (id: string, e: MouseEvent<HTMLElement>) => {
    const box = host.current?.getBoundingClientRect();
    const r = e.currentTarget.getBoundingClientRect();
    setHoverId(id);
    onHover({ id, x: r.right - (box?.left ?? 0) - 20, y: r.top - (box?.top ?? 0) + 18 });
  };
  const leave = () => { setHoverId(null); onHover(null); };

  const ready = w > 0 && h > 0;
  const calls = links.filter(l => l.active && l.kind === 'ask');
  void calls;
  void usageWindowsFor;
  // 額度扇區:開會時圓環內被會議縮圖佔用、只顯示會議時,改由右側收合列顯示
  const quotaOwn = useMemo(() => (quotaIn ? null : quotaGroups(usage ?? {})), [usage, quotaIn]);
  const quota = quotaIn ?? quotaOwn!;
  // 總管開會時扇區收到頭像底下(不卸載,散會時才能展開回來);開會室全版時才不畫
  const showQuota = !meetingOnly;

  const renderSection = (zone: RingZone, sectionRows: Row[], exiting = false, continued = false, totalZoneCount?: number) => {
    if (!sectionRows.length) return null;
    const sg = RING_SEGS.find(s => s.zone === zone)!;
    const sliceNodes = sectionRows.reduce((acc, r) => acc + r.members.length, 0);
    const count = continued ? sliceNodes : (exiting ? (totalZoneCount ?? sliceNodes) : zones[zone].length);
    const phaseKey = exiting ? `out-${exitingZones.get(zone) ?? 0}` : `in-${enterGenRef.current.get(zone) ?? 0}`;
    const totalRows = sectionRows.length;
    return (
      <section key={`${zone}-${continued ? 'cont' : 'main'}-${phaseKey}`} className={`rv2-sec z-${zone} ${exiting ? 'is-exiting' : 'is-entering'}`} data-sec-zone={zone} data-sec-part={continued ? 'cont' : 'main'} data-exiting={exiting ? '1' : undefined} aria-hidden={exiting || undefined}>
        <header className="rv2-sec-head">
          <b>{sg.zh}</b><span>{continued ? `· 續 ${pad2(count)}` : `· ${pad2(count)}`}</span>
        </header>
        {sectionRows.map((r, rIdx) => {
          const split = exiting ? splitRowMembers(r.members, ROW_MAX_V, null) : (rowSplits.get(r.key) ?? splitRowMembers(r.members, ROW_MAX_V, selectedId));
          const displayVis = !exiting && drag?.rowKey === r.key && drag.active ? drag.previewList : split.vis;
          const rowActive = !exiting && activeZones.has(r.zone);
          const rowDelayIdx = Math.min(rIdx, 4);
          const rowRevIdx = Math.min(totalRows - 1 - rIdx, 4);
          const visCount = displayVis.length;
          return (
            <div key={r.key} ref={exiting ? undefined : el => { rowRefs.current.set(r.key, el); }} className={`ring-row rv2-row ${rowActive ? 'on' : ''} ${exiting ? 'is-exiting' : 'is-entering'}`} data-row={r.key} data-zone={r.zone} data-member-count={r.members.length} data-exiting={exiting ? '1' : undefined} style={{ '--be': hex(backendColorNum(r.backend)), '--row-i': rowDelayIdx, '--row-rev': rowRevIdx } as CSSProperties}>
              {/* 單列順序: 模型分類文字 → 節點頭像(最左側為最近互動/手動序首) */}
              <span className="rr-label">
                <b>{backendLabel(r.backend)}</b>
                <span>{r.model || '預設模型'} · {r.members.length}</span>
              </span>
              <div className="rr-faces">
                {displayVis.map((a, i) => (
                  <button key={a.id} type="button"
                    tabIndex={exiting ? -1 : 0}
                    className={`rr-face s-${a.state} ${!exiting && a.id === selectedId ? 'on' : ''} ${!exiting && a.id === hoverId ? 'up' : ''} ${!exiting && canReorder && r.zone === 'standby' && !a.parentId ? 'draggable' : ''} ${!exiting && drag?.id === a.id ? 'dragging' : ''}`}
                    data-agent={a.id}
                    style={{ left: i * ROW_STEP, zIndex: !exiting && drag?.id === a.id ? 70 : !exiting && a.id === hoverId ? 60 : 30 - i, '--av-i': i, '--av-rev': Math.max(0, visCount - 1 - i) } as CSSProperties}
                    onPointerDown={exiting ? undefined : e => startDrag(r, split.vis, a, i, e)}
                    onClick={exiting ? undefined : () => { if (!skipClickRef.current) onSelect(a.id); }}
                    onMouseEnter={exiting ? undefined : e => hover(a.id, e)} onMouseLeave={exiting ? undefined : leave}
                    aria-label={`${a.name},${STATE_LABEL[a.state]}。打開對話視窗`} aria-current={!exiting && a.id === selectedId ? 'true' : undefined}>
                    <span className="rr-disc">
                      <AvatarInner agent={a} avatars={avatars} />
                      {a.queued.length > 0 && <i className="rn-queue">{a.queued.length}</i>}
                    </span>
                  </button>
                ))}
                {!exiting && drag?.rowKey === r.key && drag.active && (
                  <span className="rr-drop-line" aria-hidden style={{ left: drag.dropIdx * ROW_STEP + (drag.dropIdx > drag.fromIdx ? ROW_AV + 2 : -4) }} />
                )}
                {split.rest.length > 0 && (
                  <button type="button" tabIndex={exiting ? -1 : 0} ref={exiting ? undefined : el => { moreBtnRefs.current.set(r.key, el); }} className="rr-more"
                    style={{ left: ROW_AV + (split.vis.length - 1) * ROW_STEP - 2, '--av-i': visCount, '--av-rev': 0 } as CSSProperties}
                    aria-expanded={!exiting && moreKey === r.key}
                    aria-label={`顯示 ${backendLabel(r.backend)} ${r.model || '預設模型'} 另外 ${split.rest.length} 個節點`}
                    onClick={exiting ? undefined : e => { e.stopPropagation(); setMoreKey(k => (k === r.key ? null : r.key)); }}>+{split.rest.length}</button>
                )}
              </div>
            </div>
          );
        })}
      </section>
    );
  };

  // +N 浮層位置:固定開在該列右側
  const morePopover = (() => {
    if (!moreKey) return null;
    const r = rows.find(x => x.key === moreKey);
    const split = r ? rowSplits.get(r.key) : undefined;
    if (!r || !split || !split.rest.length) return null;
    const rowEl = rowRefs.current.get(r.key);
    const canvas = canvasRef.current;
    let left = col2Left + colW + 8;
    let top = 60;
    if (rowEl && canvas) {
      const rr = rowEl.getBoundingClientRect();
      const cr = canvas.getBoundingClientRect();
      const rowRight = (rr.right - cr.left) / scale;
      const rowTop = (rr.top - cr.top) / scale;
      const popW = 240;
      left = Math.min(lw - popW - 8, rowRight + 8);
      top = Math.max(16, Math.min(lh - 220, rowTop));
    }
    return (
      <div className="board-more rv2-more-pop" ref={moreRef} style={{ left, top, width: 240, maxHeight: Math.max(120, Math.min(340, lh - top - 16)) }} role="dialog" aria-label={`${backendLabel(r.backend)} ${r.model || '預設模型'} 的其他節點`}>
        <div className="bm-head">
          <b>{backendLabel(r.backend)}</b><span>另外 {split.rest.length} 個</span>
          <button type="button" className="ghost" aria-label="關閉清單" onClick={() => closeMore(true)}>×</button>
        </div>
        <div className="bm-list">
          {split.rest.map(a => (
            <div key={a.id} className="bm-item">
              <button type="button" className={`bm-row s-${a.state}`} onClick={() => { closeMore(false); onSelect(a.id); }}>
                <i style={{ background: hex(backendColorNum(a.backend)) }} />
                <span className="bm-name">{a.parentId ? '↳ ' : ''}{a.name}</span>
                <span className="bm-state">{a.detail || STATE_LABEL[a.state]}</span>
              </button>
              {canReorder && !a.parentId && (
                <button type="button" className="ghost bm-front" onClick={() => {
                  const next = promoteExplicitOrder(order, a.id);
                  if (!sameOrder(order, next)) onReorder?.(next);
                  if (split.rest.length <= 1) closeMore(true);
                }} aria-label={`把「${a.name}」移到最前面`}>⤒</button>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  })();

  return (
    <div className={`ring ring-v2 ${meetingOnly ? 'meeting-only' : ''} ${l1Popover ? 'l1-popover' : ''}`} ref={host} data-scale={scale.toFixed(3)} data-l1-popover={l1Popover ? '1' : '0'}>
      {ready && (
        <div className="ring-v2-canvas" ref={canvasRef} style={{ width: lw, height: lh, transform: `scale(${scale})` }}>
          <svg className="ring-svg" width={lw} height={lh} viewBox={`0 0 ${lw} ${lh}`} aria-hidden>

            {isVh && (
              <g className="ring-vh-occlusion" aria-hidden="true">
                <circle cx={cx} cy={cy} r={meetingOnly ? HUB_R + 4 : VH_R_OUT + 6} fill="var(--bg)" />
              </g>
            )}
            {!meetingOnly && !isVh && <circle className="ring-orbit" cx={cx} cy={cy} r={ORBIT_R} />}
            {!meetingOnly && isVh && <circle className="ring-vh-guide" cx={cx} cy={cy} r={HUB_R + 4} fill="none" stroke="var(--line-soft)" strokeWidth="1" />}

            {/* 總管綠環(與頭像間距 102px = 3× 基準) */}
            <g className="ring-v2-hub-wrap" transform={`translate(${f(cx)},${f(cy)})`}>
              <HubRing radius={HUB_R} />
            </g>

            {/* 總管參加的會議連線 */}
            {chiefMeeting && chief && (() => {
              const allIds = [chief.id, ...meetingNodes.map(n => n.id)];
              const posOf = (id: string) => id === chief.id ? { x: cx, y: cy } : meetingNodeById.get(id);
              const lines: React.ReactElement[] = [];
              for (let i = 0; i < allIds.length; i++) for (let j = i + 1; j < allIds.length; j++) {
                const aId = allIds[i], bId = allIds[j];
                const p = posOf(aId), q = posOf(bId);
                if (!p || !q) continue;
                const fromHost = aId === chiefMeeting.hostId || bId === chiefMeeting.hostId;
                const speaking = !!chiefMeeting.speakerId && (aId === chiefMeeting.speakerId || bId === chiefMeeting.speakerId) && fromHost;
                lines.push(<line key={`${aId}-${bId}`} className={`ring-meet ${fromHost ? 'host' : ''} ${speaking ? 'speaking' : ''}`} x1={f(p.x)} y1={f(p.y)} x2={f(q.x)} y2={f(q.y)} />);
              }
              return <g className="ring-meeting-lines">{lines}</g>;
            })()}

            {/* 雙層右半圓(點擊綁在整條 path.ring-plate;文字與鍵盤按鈕皆 pointer-events:none) */}
            {!meetingOnly && activeSegs.map((s: RingSegDef, i: number) => {
              const n = zones[s.zone].length;
              const selected = activeZones.has(s.zone);
              const hovered = hoverZone === s.zone && n > 0;
              const alert = (s.zone === 'auth' || s.zone === 'fault') && n > 0;
              const [a0, a1] = segAngles(s, isVh);
              const [tx, ty] = polar(cx, cy, (s.rIn + s.rOut) / 2, (a0 + a1) / 2);
              const zhY = s.tier === 1 ? -6.5 : -8.5;
              const nY = s.tier === 1 ? 6.5 : 8.5;
              return (
                <g key={s.zone} className={`ring-seg ring-seg-t${s.tier} z-${s.zone} ${n ? 'has' : ''} ${alert ? 'alert' : ''} ${hovered ? 'hovered' : ''} ${selected ? 'selected' : ''}`} style={{ '--i': i } as CSSProperties} data-zone={s.zone} data-tier={s.tier} data-count={n}>
                  <path className={`ring-plate ${n > 0 ? 'clickable' : ''}`} d={rosterArcPath(cx, cy, s.rIn, s.rOut, a0, a1)}
                    data-zone-plate={s.zone}
                    onMouseEnter={() => { if (n > 0) setHoverZone(s.zone); }}
                    onMouseLeave={() => setHoverZone(cur => (cur === s.zone ? null : cur))}
                    onClick={() => toggleZone(s.zone)} />
                  <g className="ring-label" data-zone-label={s.zone} transform={`translate(${f(tx)},${f(ty)})`}>
                    <text className="ring-zh" x={0} y={zhY} textAnchor="middle" dominantBaseline="central">{s.zh}</text>
                    <text className="ring-n" x={0} y={nY} textAnchor="middle" dominantBaseline="central">{pad2(n)}</text>
                  </g>
                </g>
              );
            })}


            {!meetingOnly && <>
              <circle className="ring-ref-l1" cx={cx} cy={cy} r={L1_OUT} data-rin={L1_IN} data-rout={L1_OUT} fill="none" stroke="none" />
              <circle className="ring-ref-l2" cx={cx} cy={cy} r={L2_OUT} data-rin={L2_IN} data-rout={L2_OUT} fill="none" stroke="none" />
            </>}
          </svg>

          {showQuota && <QuotaRing groups={quota} cx={cx} cy={cy} folded={!!chiefMeeting} />}

          {/* 互動層置於 QuotaRing 與 pointer-events:none 的 .ring-svg 之上，確保滑鼠真實點擊永遠可命中「員工名冊」 */}
          {!meetingOnly && onOpenRoster && (() => {
            // VH: 維持六段圓環左上缺口 (260°–328°)；EF: 整圈左半外圓 (181.6°–358.4°, L2_IN..L2_OUT)
            const a0 = isVh ? 260 : 180 + SEG_GAP_DEG;
            const a1 = isVh ? 328 : 360 - SEG_GAP_DEG;
            const mid = (a0 + a1) / 2;
            const rIn = isVh ? VH_R_IN : L2_IN;
            const rOut = isVh ? VH_R_OUT : L2_OUT;
            const [tx, ty] = polar(cx, cy, (rIn + rOut) / 2, mid);
            const d = rosterArcPath(cx, cy, rIn, rOut, a0, a1);
            return (
              <svg className={`ring-roster-layer ${isVh ? 'is-vh' : 'is-ef'}`} width={lw} height={lh} viewBox={`0 0 ${lw} ${lh}`}>
                <g className="ring-roster-btn" role="button" tabIndex={0} aria-label="員工名冊" data-ring-roster="1"
                  onClick={onOpenRoster}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenRoster(); } }}>
                  <path className="rr-arc" d={d} />
                  <text className="rr-txt" x={f(tx)} y={f(ty)} textAnchor="middle" dominantBaseline="central">
                    <tspan x={f(tx)} dy="-0.62em">員工</tspan>
                    <tspan x={f(tx)} dy="1.28em">名冊</tspan>
                  </text>
                </g>
              </svg>
            );
          })()}

          {/* 總管頭像;名稱與狀態改在 hover 卡片裡 */}
          {chief ? (
            <ChiefCoreV2 agent={chief} speaking={chiefMeeting?.speakerId === chief.id} isHost={chiefMeeting?.hostId === chief.id}
              selected={chief.id === selectedId} avatars={avatars} now={now}
              cx={cx} cy={cy} onSelect={onSelect} onHover={hover} onLeave={leave} />
          ) : (
            // 空狀態和 ChiefCoreV2 共用 .ring-core-v2-wrap 的定位(以圓心為準置中),按鈕本身不再自行定位
            <div className="ring-core-v2-wrap is-empty" style={{ left: cx, top: cy }}>
              <button type="button" className="ring-core-v2 empty" style={{ width: CHIEF_FACE_D, height: CHIEF_FACE_D }} onClick={onAddChief} title="指定總管:接收你交代的事,判斷交給哪個節點,再分派出去">
                <em>COMMAND</em><b>+ 指定總管</b>
              </button>
            </div>
          )}

          {/* 總管參加的會議縮圖 */}
          {chiefMeeting && meetingNodes.map(mn => {
            const a = byId.get(mn.id);
            if (!a) return null;
            const isHost = chiefMeeting.hostId === a.id;
            const speaking = chiefMeeting.speakerId === a.id;
            const d = mn.r * 2;
            return (
              <div key={`mn-${a.id}`} className={`ring-meet-node s-${a.state} ${isHost ? 'is-host' : ''} ${speaking ? 'speaking' : ''} ${a.id === selectedId ? 'on' : ''}`}
                style={{ left: f(mn.x), top: f(mn.y), width: d, height: d, '--be': hex(backendColorNum(a.backend)) } as CSSProperties}
                data-agent={a.id} data-meeting-ring={mn.ring} data-meeting-r={mn.r} data-meeting-host={isHost ? '1' : '0'}>
                <button type="button" className="rn-face" onClick={() => onSelect(a.id)} onMouseEnter={e => hover(a.id, e)} onMouseLeave={leave}
                  aria-label={`${a.name}${isHost ? '(主持人)' : ''},${STATE_LABEL[a.state]}。打開對話視窗`}>
                  <AvatarInner agent={a} avatars={avatars} />
                </button>
                {!meetingOnly && mn.r >= 18 && <span className="rmn-name">{a.name}</span>}
              </div>
            );
          })}

          {/* 雙層右半圓的鍵盤聚焦按鈕(pointer-events:none,不阻擋扇形滑鼠點擊;Enter/Space 仍可切換) */}
          {!meetingOnly && activeSegs.map((s: RingSegDef) => {
            const n = zones[s.zone].length;
            const disabled = n === 0;
            const pressed = activeZones.has(s.zone);
            const [a0, a1] = segAngles(s, isVh);
            const [bx, by] = polar(cx, cy, (s.rIn + s.rOut) / 2, (a0 + a1) / 2);
            return (
              <button key={`btn-${s.zone}`} type="button"
                className={`ring-seg-btn z-${s.zone} ${pressed ? 'on' : ''}`}
                style={{ left: bx, top: by }}
                data-zone-btn={s.zone}
                aria-pressed={pressed}
                aria-disabled={disabled ? 'true' : undefined}
                aria-label={`${s.zh}，${n} 個節點${disabled ? '，目前沒有節點' : pressed ? '，已展開' : '，點擊展開'}`}
                onClick={() => toggleZone(s.zone)} />
            );
          })}

          {/* 會議室標籤(置於綠環左上象限 x <= cx-12,完全避開右側兩層半圓與引線;垂直堆疊保證間距不重疊) */}
          {!meetingOnly && meetingTags.length > 0 && (
            <div className="ring-room-stack-v2" style={{ left: Math.max(12, cx - 12), top: Math.max(14, cy - HUB_R - 14), maxWidth: Math.max(120, cx - 22) }}>
              {meetingTags.map(({ m, isChief }) => (
                <button key={m.id} type="button" className={`ring-room ring-room-v2 ${isChief ? 'is-chief' : 'is-other'} ${m.id === roomId ? 'on' : ''}`}
                  data-meeting-tag={m.id} data-meeting-chief={isChief ? '1' : '0'}
                  onClick={() => onRoom(m.id)} title={`旁聽會議「${m.topic}」`}>
                  <em>MEETING</em><b>{m.topic}</b><span>{m.round > 0 ? `第 ${m.round} / ${m.rounds} 輪` : '開場'}</span>
                </button>
              ))}
            </div>
          )}

          {/* 彈性左欄(優先填滿待授權→異常→規劃→待命→執行,不捲動優先) */}
          {showLeftCol && (
            <ScrollableZoneCol colId="l1"
              className={`${panelGlide ? 'is-gliding' : ''} ${leftAllExiting ? 'is-exiting' : ''}`.trim()}
              style={{ left: col1Left, width: colW, top: colPadY, bottom: colPadY }}
              contentKey={leftKey}>
              {packed.left.map((sl: ZoneSlice) => {
                const pack = packMap.get(sl.zone)!;
                return renderSection(sl.zone, pack.rows.slice(sl.start, sl.start + sl.count), pack.exiting, sl.continued, pack.rows.reduce((acc, r) => acc + r.members.length, 0));
              })}
            </ScrollableZoneCol>
          )}

          {/* 極窄視窗(寬度不足縮到 0.75):L1 改成浮層 */}
          {!meetingOnly && l1Popover && renderL1Col && (
            <div className={`rv2-l1-pop ${!hasL1Open ? 'is-exiting' : ''}`} data-col="l1-popover" style={{ left: col1Left, top: colPadY, width: Math.min(300, Math.max(220, lw - col1Left - 12)), maxHeight: lh - colPadY * 2 }}>
              <button type="button" className="ghost rv2-pop-close" aria-label="關閉第一層清單" onClick={() => setPinnedZones(prev => { const n = new Set(prev); n.delete('auth'); n.delete('fault'); return n; })}>×</button>
              {renderSection('auth', l1AuthRows, authPack.exiting)}
              {renderSection('fault', l1FaultRows, faultPack.exiting)}
            </div>
          )}

          {/* 彈性右欄(左欄放不下時自動接續) */}
          {showRightCol && (
            <ScrollableZoneCol colId="l2"
              className={`${panelGlide ? 'is-gliding' : ''} ${rightAllExiting ? 'is-exiting' : ''}`.trim()}
              style={{ left: col2Left, width: colW, top: colPadY, bottom: colPadY }}
              contentKey={rightKey}>
              {packed.right.map((sl: ZoneSlice) => {
                const pack = packMap.get(sl.zone)!;
                return renderSection(sl.zone, pack.rows.slice(sl.start, sl.start + sl.count), pack.exiting, sl.continued, pack.rows.reduce((acc, r) => acc + r.members.length, 0));
              })}
            </ScrollableZoneCol>
          )}

          {/* 右側空白區:動態牆(PR-E3),寬度不足雙欄齊開時收成右側切換鈕 */}
          {!meetingOnly && (
            <ActivityFeed
              agents={agents}
              activeZones={activeZones}
              selectedId={selectedId}
              hoverId={hoverId}
              avatars={avatars}
              onSelect={handleFeedSelect}
              chiefId={chiefId}
              tagFilter={tagFilter}
              onTagFilter={onTagFilter}
              compact={feedCompact}
              glide={panelGlide}
              style={feedStyle}
            />
          )}

          {morePopover}
        </div>
      )}
    </div>
  );
}

function AvatarInner({ agent: a, avatars }: { agent: AgentInfo; avatars: boolean }) {
  const avatar = useAvatar(a.character, avatars);
  return avatar ? <img src={avatar} alt="" draggable={false} decoding="async" /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>;
}

const arcD = (r: number, a0: number, a1: number) => {
  const p = (a: number) => [r * Math.sin(a * Math.PI / 180), -r * Math.cos(a * Math.PI / 180)].map(v => +v.toFixed(2));
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M${x0} ${y0}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};
const HUB_OUTER = [0, 90, 180, 270].map(c => arcD(HUB_R, c + 8, c + 82)).join('');
const HUB_INNER = arcD(HUB_R - 14, -58, 52) + arcD(HUB_R - 20, -36, 18);

function HubRing({ radius }: { radius: number }) {
  // 菱形縮至 6x6 並略微內移(r = radius - 2),與 L1_IN 內側切角保持約 3.76px 可視間隙(仍對齊 x = cx / y = cy)
  const diaR = radius - 2;
  return (
    <g className="rc-hub-v2" data-hub-r={radius}>
      <circle className="hub-thin" cx={0} cy={0} r={radius - 6} />
      <path className="hub-outer" d={HUB_OUTER} />
      <path className="hub-inner" d={HUB_INNER} />
      {[0, 90, 180, 270].map(a => (
        <rect key={a} className="hub-dia" x={-3} y={-diaR - 3} width={6} height={6} transform={`rotate(${a}) rotate(45 0 ${-diaR})`} />
      ))}
    </g>
  );
}

function ChiefCoreV2({ agent: a, speaking, isHost, selected, avatars, now, cx, cy, onSelect, onHover, onLeave }: {
  agent: AgentInfo; speaking: boolean; isHost?: boolean; selected: boolean; avatars: boolean; now: number;
  cx: number; cy: number;
  onSelect: (id: string) => void; onHover: (id: string, e: MouseEvent<HTMLElement>) => void; onLeave: () => void;
}) {
  const avatar = useAvatar(a.character, avatars);
  void now;
  return (
    <div className={`ring-core-v2-wrap s-${a.state} ${isHost ? 'is-host' : ''} ${speaking ? 'speaking' : ''} ${selected ? 'on' : ''}`} style={{ left: cx, top: cy }} data-agent={a.id} data-meeting-host={isHost ? '1' : '0'}>
      <button type="button" className="ring-core-v2" style={{ width: CHIEF_FACE_D, height: CHIEF_FACE_D }}
        onClick={() => onSelect(a.id)} onMouseEnter={e => onHover(a.id, e)} onMouseLeave={onLeave}
        aria-label={`總管 ${a.name},${STATE_LABEL[a.state]}。打開對話視窗`}>
        <span className="rc-face-v2" style={{ borderColor: hex(backendColorNum(a.backend)) }}>
          {avatar ? <img src={avatar} alt="" draggable={false} decoding="async" /> : <b>{[...a.name.trim()][0]?.toUpperCase() ?? '?'}</b>}
        </span>
      </button>
    </div>
  );
}
