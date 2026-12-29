import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { STATE_LABEL, STATE_ZONE, type AgentInfo, type AgentState } from '../../shared/types';
import type { RingZone } from './ring-layout';
import { BACKEND_COLOR, hex } from './theme';
import { mergeFeedEntry, pickLatestMessage, type FeedEntry } from './feed-text';
import { projectChips, splitCardTags, tagMatches, tagProject } from '../../shared/node-tags';
import { slotForProject, syncProjectOrder } from './project-palette';

const avatarCache = new Map<string, string | null>();
function useFeedAvatar(character: string, on: boolean): string | null {
  const [url, setUrl] = useState<string | null>(() => (on && character ? avatarCache.get(character) ?? null : null));
  useEffect(() => {
    if (!on || !character) { setUrl(null); return; }
    if (avatarCache.has(character)) { setUrl(avatarCache.get(character) ?? null); return; }
    let alive = true;
    window.nexus.getAvatar(character).then(
      u => { avatarCache.set(character, u || null); if (alive) setUrl(u || null); },
      () => { avatarCache.set(character, null); },
    );
    return () => { alive = false; };
  }, [character, on]);
  return url;
}

export function relativeTime(ts: number, now: number): string {
  const diff = Math.max(0, Math.floor((now - ts) / 1000));
  if (diff < 10) return '剛剛';
  if (diff < 60) return `${diff} 秒前`;
  const m = Math.floor(diff / 60);
  if (m < 60) return `${m} 分鐘前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小時前`;
  const d = Math.floor(h / 24);
  return `${d} 天前`;
}

export interface FeedItem {
  agent: AgentInfo;
  msg: string;
  codeOnly: boolean;
  isUser: boolean;
  /** 不是使用者打的指令時的送出者(白板通知、其他節點……),顯示在訊息前面取代「你:」。 */
  sender?: string;
  ts: number;
}

/** 由 FeedEntry 與節點資訊算出動態牆卡片的顯示內容(主面板與對話左側共用同一規則)。 */
export function buildFeedItem(agent: AgentInfo, entry: FeedEntry | undefined): FeedItem {
  const msg = entry?.text || '尚無對話';
  const codeOnly = !entry || entry.codeOnly;
  const fromOther = !!entry && !entry.codeOnly && !entry.isAgent && !!entry.sender;
  const isUser = !!entry && !entry.codeOnly && !entry.isAgent && !fromOther;
  const ts = entry?.ts ?? agent.stateSince ?? agent.createdAt;
  return { agent, msg, codeOnly, isUser, ...(fromOther ? { sender: entry!.sender } : {}), ts };
}

function shouldReplaceEntry(cur: FeedEntry | undefined, next: FeedEntry): boolean {
  if (!cur) return true;
  // 與 onUpdate 採同一規則:較新的真實對話勝出(不論 user/agent),不被較舊或(僅程式碼)覆蓋
  if (!cur.codeOnly && next.codeOnly) return false;
  if (!cur.codeOnly && (cur.ts > next.ts || (cur.ts === next.ts && (cur.isAgent || !next.isAgent)))) return false;
  if (cur.codeOnly && next.codeOnly && cur.ts > next.ts) return false;
  return true;
}

// 模組級記憶體快取:讓對話視窗左側的動態牆在開啟第 0 影格就擁有與主面板相同的最後對話與時間戳,不閃「尚無對話」。
const sharedFeedEntries: Record<string, FeedEntry> = {};

/**
 * 共用動態牆資料 hook:初次讀取 window.nexus.getHistory(id) 並訂閱 onUpdate,
 * 供主面板 ActivityFeed 與對話左側 DialogRail 共用同一套 feed-text.ts 規則與記憶體快取。
 */
export function useFeedEntries(agents: AgentInfo[]): Record<string, FeedEntry> {
  const [entries, setEntries] = useState<Record<string, FeedEntry>>(() => {
    const init: Record<string, FeedEntry> = {};
    for (const a of agents) {
      const cached = sharedFeedEntries[a.id];
      if (cached) init[a.id] = cached;
    }
    return init;
  });
  const fetchedRef = useRef<Set<string>>(new Set());
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const liveIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const pendingBatchRef = useRef<Record<string, FeedEntry>>({});
  const flushTimerRef = useRef<number | null>(null);
  const flushBatch = useRef(() => {
    if (flushTimerRef.current !== null) { window.clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    const keys = Object.keys(pendingBatchRef.current);
    if (!keys.length || !mountedRef.current) return;
    const copy = pendingBatchRef.current;
    pendingBatchRef.current = {};
    setEntries(prev => {
      let next: Record<string, FeedEntry> | null = null;
      for (const [id, entry] of Object.entries(copy)) {
        if (!liveIdsRef.current.has(id)) continue;
        if (!shouldReplaceEntry(prev[id], entry)) continue;
        if (!next) next = { ...prev };
        next[id] = entry;
      }
      return next ?? prev;
    });
  }).current;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (flushTimerRef.current !== null) { window.clearTimeout(flushTimerRef.current); flushTimerRef.current = null; }
    };
  }, []);

  // 初次讀取現有節點的最後一則對話訊息(getHistory),並批次合併狀態提交以減少多節點冷啟動連環重繪。
  // 依賴僅保留 agentIdsKey,並用 mountedRef/liveIdsRef 取代每輪 cleanup cancel,
  // 確保新增其他節點或狀態更新不會取消 in-flight 請求、也不會讓 id 卡死在 fetchedRef。
  const agentIdsKey = useMemo(() => agents.map(a => a.id).sort().join(','), [agents]);
  useEffect(() => {
    const curAgents = agentsRef.current;
    const liveIds = new Set(curAgents.map(a => a.id));
    liveIdsRef.current = liveIds;
    for (const id of [...fetchedRef.current]) if (!liveIds.has(id)) fetchedRef.current.delete(id);
    for (const id of Object.keys(sharedFeedEntries)) if (!liveIds.has(id)) delete sharedFeedEntries[id];
    const toFetch = curAgents.filter(a => !fetchedRef.current.has(a.id));
    let remaining = toFetch.length;
    for (const a of toFetch) {
      const id = a.id;
      fetchedRef.current.add(id);
      void window.nexus.getHistory(id).then(hist => {
        if (!mountedRef.current || !liveIdsRef.current.has(id)) { fetchedRef.current.delete(id); return; }
        const latest = pickLatestMessage(hist);
        if (!latest) return;
        if (shouldReplaceEntry(sharedFeedEntries[id], latest)) sharedFeedEntries[id] = latest;
        if (shouldReplaceEntry(pendingBatchRef.current[id], latest)) pendingBatchRef.current[id] = latest;
      }).catch(() => {
        fetchedRef.current.delete(id);
      }).finally(() => {
        remaining--;
        if (remaining <= 0) flushBatch();
        else if (flushTimerRef.current === null) flushTimerRef.current = window.setTimeout(flushBatch, 80);
      });
    }
  }, [agentIdsKey, flushBatch]);

  // 訂閱即時事件(onUpdate),與初次讀取共用 mergeFeedEntry,只更新變動的單一節點,不重新呼叫 getHistory
  useEffect(() => {
    return window.nexus.onUpdate(u => {
      const e = u.event;
      if (!e || e.type !== 'message') return;
      const mergedShared = mergeFeedEntry(sharedFeedEntries[e.agentId], e);
      if (mergedShared) sharedFeedEntries[e.agentId] = mergedShared;
      setEntries(prev => {
        const cur = prev[e.agentId];
        const next = mergeFeedEntry(cur, e);
        if (!next || next === cur) return prev;
        return { ...prev, [e.agentId]: next };
      });
    });
  }, []);

  return entries;
}

/** 每 intervalMs 更新一次目前時間,供動態牆相對時間使用。 */
export function useRelativeNow(intervalMs = 15000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

/**
 * 六種狀態的自繪幾何 SVG 圖示(放在頭像右下角,取代狀態文字)。
 * idle=實心綠點, planning=文件, working=扳手, sleeping=zzz, error/lost=空心紅圈, awaiting=黃色驚嘆號。
 * SVG 使用 14×14 與加粗筆畫,確保 1280×720(縮放 ~0.75)時實際線寬仍 ≥ 1.2px。
 */
export const FeedStatusIcon = memo(function FeedStatusIcon({ state }: { state: AgentState }) {
  const kind = state === 'lost' ? 'error' : state;
  return (
    <span className={`rv2-fstat st-${kind}`} data-status-icon={kind} aria-hidden>
      {kind === 'idle' && (
        <svg viewBox="0 0 14 14" width="14" height="14">
          <circle cx="7" cy="7" r="4.8" fill="currentColor" />
        </svg>
      )}
      {kind === 'planning' && (
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="square">
          <path d="M2.6 1.8h5.4l3.4 3.4v7h-8.8z" />
          <path d="M8 1.8v3.4h3.4" />
          <path d="M4.8 7.8h4.4M4.8 10.1h2.8" />
        </svg>
      )}
      {kind === 'working' && (
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="square" strokeLinejoin="miter">
          <path d="M9.1 2a3.2 3.2 0 0 0-3.7 4.6L2.2 9.8l2 2 3.2-3.2a3.2 3.2 0 0 0 4.6-3.7L9.9 7 7 4.1z" />
        </svg>
      )}
      {kind === 'sleeping' && (
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="square" strokeLinejoin="miter">
          <path d="M1.8 8.6h4.2L1.8 12h4.2" />
          <path d="M6.2 4.2h4.2L6.2 7.8h4.2" />
          <path d="M9.5 1.6h2.9L9.5 3.9h2.9" />
        </svg>
      )}
      {kind === 'error' && (
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none">
          <circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="2.1" />
        </svg>
      )}
      {kind === 'awaiting' && (
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none">
          <path d="M7 2v5.4" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" />
          <rect x="5.7" y="9.5" width="2.6" height="2.6" fill="currentColor" />
        </svg>
      )}
    </span>
  );
});

export const FeedAvatar = memo(function FeedAvatar({ agent, avatars }: { agent: AgentInfo; avatars: boolean }) {
  const url = useFeedAvatar(agent.character, avatars);
  return (
    <span className="rv2-feed-av" style={{ '--be': hex(BACKEND_COLOR[agent.backend]) } as CSSProperties}>
      <span className="rv2-feed-disc">
        {url ? <img src={url} alt="" draggable={false} loading="lazy" decoding="async" /> : <b>{[...agent.name.trim()][0]?.toUpperCase() ?? '?'}</b>}
      </span>
      <FeedStatusIcon state={agent.state} />
    </span>
  );
});

export interface FeedCardProps {
  agent: AgentInfo;
  msg: string;
  codeOnly: boolean;
  isUser: boolean;
  sender?: string;
  ts: number;
  now: number;
  avatars: boolean;
  selected?: boolean;
  linked?: boolean;
  onSelect: (id: string) => void;
  className?: string;
  chief?: boolean;
  /** 不顯示節點標籤(主面板動態牆裡的總管)。 */
  hideTags?: boolean;
  filterProject?: string;
  projectOrder?: readonly string[];
  sub?: boolean;
  ariaCurrent?: boolean;
}

/**
 * 共用動態牆卡片元件(主面板 ActivityFeed 與對話左側 DialogRail 共用)。
 * 內容維持:頭像、右下角狀態圖示、名稱、最後一則對話(≤2 行)、相對時間,不放狀態文字。
 */
/** 依容器可用寬度盡量顯示完整的多個標籤,放不下才把剩餘折成 +N。 */
function CardTags({ tags, filterProject = '', projectOrder }: { tags: string[]; filterProject?: string; projectOrder?: readonly string[] }) {
  const { colored: items, overflowCount } = useMemo(() => splitCardTags(tags, filterProject, projectOrder), [tags, filterProject, projectOrder]);
  const key = `${items.map(i => `${i.full}\0${i.label}`).join('\n')}#${overflowCount}#${(projectOrder ?? []).join(',')}`;
  const boxRef = useRef<HTMLSpanElement>(null);
  const measRef = useRef<HTMLSpanElement>(null);
  const [fitCount, setFitCount] = useState(items.length);

  useLayoutEffect(() => {
    if (!items.length) { setFitCount(0); return; }
    const box = boxRef.current;
    const meas = measRef.current;
    if (!box || !meas) return;
    const compute = () => {
      const avail = box.clientWidth;
      if (avail <= 0) { setFitCount(items.length); return; }
      const chips = [...meas.querySelectorAll<HTMLElement>('.rv2-tag-m')];
      const moreEl = meas.querySelector<HTMLElement>('.rv2-tag-more-m');
      const gap = 4;
      const moreW = (moreEl?.offsetWidth ?? 26) + gap;
      let used = 0;
      let fit = 0;
      for (let i = 0; i < chips.length; i++) {
        const w = chips[i].offsetWidth;
        const need = i === 0 ? w : used + gap + w;
        const reserve = i < chips.length - 1 || overflowCount > 0 ? moreW : 0;
        if (need + reserve <= avail) { used = need; fit = i + 1; }
        else break;
      }
      setFitCount(Math.max(1, fit));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(box);
    return () => ro.disconnect();
  }, [key, items.length, overflowCount]);

  if (!items.length && overflowCount === 0) return null;
  const shown = items.slice(0, Math.min(fitCount, items.length));
  const hidden = (items.length - shown.length) + overflowCount;
  return (
    <span className="rv2-feed-tags-wrap" ref={boxRef} title={`標籤:${tags.join('、')}`} data-feed-tag={(items[0]?.full ?? tags[0])}>
      {shown.map(it => (
        <span key={it.full} className={`rv2-feed-tag tag-p-${slotForProject(it.project, projectOrder)}`}>
          <i className="rv2-feed-tag-text">{it.label}</i>
        </span>
      ))}
      {hidden > 0 && <em className="rv2-feed-tag-more">+{hidden}</em>}
      {items.length > 0 && (
        <span className="rv2-feed-tags-meas" ref={measRef} aria-hidden="true">
          {items.map(it => (
            <span key={it.full} className={`rv2-feed-tag rv2-tag-m tag-p-${slotForProject(it.project, projectOrder)}`}>
              <i className="rv2-feed-tag-text">{it.label}</i>
            </span>
          ))}
          <em className="rv2-feed-tag-more rv2-tag-more-m">+{items.length + overflowCount}</em>
        </span>
      )}
    </span>
  );
}

export const FeedCard = memo(function FeedCard({
  agent: a, msg, codeOnly, isUser, sender, ts, now, avatars, selected = false, linked = false, onSelect, className = '', chief = false, hideTags = false, filterProject = '', projectOrder, sub = false, ariaCurrent = false,
}: FeedCardProps) {
  const showTags = !chief && !hideTags && !!a.tags?.length;
  const cls = `rv2-feed-card s-${a.state} ${selected ? 'on' : ''} ${linked ? 'linked' : ''} ${chief ? 'is-chief' : ''} ${sub ? 'is-sub' : ''} ${className}`.trim();
  const rel = relativeTime(ts, now);
  return (
    <button type="button"
      className={cls}
      role="listitem"
      data-feed-agent={a.id}
      data-feed-ts={ts}
      data-feed-role={codeOnly ? 'none' : (isUser ? 'user' : sender ? 'system' : 'agent')}
      data-rail-chief={chief ? '1' : undefined}
      data-rail-sub={sub ? '1' : undefined}
      data-rail-parent={sub && a.parentId ? a.parentId : undefined}
      aria-current={ariaCurrent ? 'true' : undefined}
      title={`${a.name}，${STATE_LABEL[a.state]}`}
      onClick={() => onSelect(a.id)}
      aria-label={`${a.name}，${showTags ? `${a.tags!.join('、')}，` : ''}${STATE_LABEL[a.state]}，${rel}：${isUser ? '你說:' : sender ? `${sender}:` : ''}${msg}`}>
      <FeedAvatar agent={a} avatars={avatars} />
      <span className="rv2-feed-body">
        {chief && <i className="df-chief-tag">COMMAND</i>}
        <span className="rv2-feed-top">
          <b className="rv2-feed-name">{a.name}</b>
          {showTags && <CardTags tags={a.tags!} filterProject={filterProject} projectOrder={projectOrder} />}
          <time className="rv2-feed-time" dateTime={new Date(ts).toISOString()}>{rel}</time>
        </span>
        <span className={`rv2-feed-msg ${codeOnly ? 'is-code-only' : ''}`}>
          {isUser && <em className="rv2-feed-you">你:</em>}
          {sender && <em className="rv2-feed-you is-sender">{sender}:</em>}
          {msg}
        </span>
      </span>
    </button>
  );
});

export interface ActivityFeedProps {
  /** 標籤篩選(專案簡稱或完整標籤);空字串不篩。總管卡片一律保留。 */
  tagFilter?: string;
  onTagFilter?: (tag: string) => void;
  /** 總管節點:它的標籤不顯示(標籤跟著節點,解除總管後才顯示)。 */
  chiefId?: string | null;
  agents: AgentInfo[];
  activeZones: Set<RingZone>;
  selectedId: string | null;
  hoverId: string | null;
  avatars: boolean;
  onSelect: (id: string) => void;
  style?: CSSProperties;
  compact?: boolean;
  glide?: boolean;
}

function sameFeedZones(a: Set<RingZone>, b: Set<RingZone>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const z of a) if (!b.has(z)) return false;
  return true;
}

function sameFeedAgents(a: AgentInfo[], b: AgentInfo[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.state !== y.state ||
      x.detail !== y.detail ||
      x.character !== y.character ||
      x.backend !== y.backend ||
      x.parentId !== y.parentId ||
      x.stateSince !== y.stateSince ||
      x.createdAt !== y.createdAt ||
      (x.tags ?? []).join('\n') !== (y.tags ?? []).join('\n')
    ) return false;
  }
  return true;
}

function sameStyle(a?: CSSProperties, b?: CSSProperties): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.bottom === b.bottom;
}

function areFeedPropsEqual(prev: ActivityFeedProps, next: ActivityFeedProps): boolean {
  return (
    prev.selectedId === next.selectedId &&
    prev.hoverId === next.hoverId &&
    prev.avatars === next.avatars &&
    prev.compact === next.compact &&
    prev.glide === next.glide &&
    prev.onSelect === next.onSelect &&
    prev.chiefId === next.chiefId &&
    prev.tagFilter === next.tagFilter &&
    prev.onTagFilter === next.onTagFilter &&
    sameStyle(prev.style, next.style) &&
    sameFeedZones(prev.activeZones, next.activeZones) &&
    sameFeedAgents(prev.agents, next.agents)
  );
}

/**
 * 右側空白區的社群貼文式動態牆(PR-E3)。
 * 每張卡片只保留:頭像、右下角狀態圖示、節點名稱、最後一則對話訊息(不含程式碼,最多 2 行)、相對時間。
 * 資料來源:既有的 window.nexus.getHistory(id) 與 window.nexus.onUpdate(不新增 IPC 或後端)。
 */
export const ActivityFeed = memo(function ActivityFeed({ agents, activeZones, selectedId, hoverId, avatars, onSelect, style, compact = false, glide = false, chiefId = null, tagFilter = '', onTagFilter }: ActivityFeedProps) {
  const entries = useFeedEntries(agents);
  const now = useRelativeNow(15000);
  const drawerRef = useRef<HTMLElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  // 非 compact 時關閉抽屜狀態
  useEffect(() => { if (!compact && drawerOpen) setDrawerOpen(false); }, [compact, drawerOpen]);

  // compact 浮出抽屜開著時:Esc 先關抽屜;點抽屜外部也會關閉抽屜(不收合圓環)
  useEffect(() => {
    if (!compact || !drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDrawerOpen(false); }
    };
    const onDown = (e: PointerEvent) => {
      const el = drawerRef.current;
      const target = e.target as Node | null;
      if (el && target && !el.contains(target)) setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [compact, drawerOpen]);

  const byId = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);
  const items = useMemo(() => {
    const tops = agents.filter(a => !a.parentId || !byId.has(a.parentId));
    const zoned = activeZones.size > 0
      ? tops.filter(a => activeZones.has(STATE_ZONE[a.state]))
      : tops;
    const filtered = tagFilter ? zoned.filter(a => a.id === chiefId || tagMatches(a, tagFilter, byId)) : zoned;
    return filtered.map(a => buildFeedItem(a, entries[a.id]))
      .sort((x, y) => y.ts - x.ts || x.agent.name.localeCompare(y.agent.name));
  }, [agents, byId, activeZones, entries, tagFilter, chiefId]);
  const chips = useMemo(() => projectChips(agents, chiefId), [agents, chiefId]);
  const projectOrder = useMemo(() => syncProjectOrder(agents, chiefId), [agents, chiefId]);
  const topChips = useMemo(() => chips.slice(0, 3), [chips]);
  const moreChips = useMemo(() => chips.slice(3), [chips]);
  const activeInMore = moreChips.find(c => c.key === tagFilter);
  useEffect(() => { if (!moreChips.length && moreOpen) setMoreOpen(false); }, [moreChips.length, moreOpen]);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMoreOpen(false); } };
    const onDown = (e: PointerEvent) => {
      const el = moreWrapRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) setMoreOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [moreOpen]);
  const filterProject = tagFilter ? tagProject(tagFilter) : '';

  const handleCardSelect = (id: string) => {
    onSelect(id);
    if (compact) setDrawerOpen(false);
  };

  const panelBody = (
    <>
      <header className="rv2-feed-head">
        <em>FEED</em><b>動態牆</b>
        {compact && drawerOpen && (
          <button type="button" className="ghost rv2-feed-close" onClick={() => setDrawerOpen(false)} aria-label="關閉動態牆">✕</button>
        )}
      </header>
      {onTagFilter && chips.length > 0 && (
        <div className="rv2-feed-tags" role="toolbar" aria-label="依標籤篩選">
          {topChips.map(c => (
            <button key={c.key} type="button" className={`rv2-tag-chip is-project tag-p-${slotForProject(c.key, projectOrder)} ${tagFilter === c.key ? 'on' : ''}`} data-tag-chip={c.key} aria-pressed={tagFilter === c.key}
              title={`只看專案「${c.key}」的節點與任務(${c.count} 個節點);再按一次取消`} onClick={() => onTagFilter(tagFilter === c.key ? '' : c.key)}>
              {c.label}<i>{c.count}</i>
            </button>
          ))}
          {moreChips.length > 0 && (
            <div className="rv2-tag-more-wrap" ref={moreWrapRef}>
              <button type="button" className={`rv2-tag-chip is-more ${moreOpen || activeInMore ? 'on' : ''}`}
                data-tag-more="1" aria-expanded={moreOpen} aria-haspopup="menu"
                title={activeInMore ? `目前選中「${activeInMore.label}」;點開切換其他 ${moreChips.length} 個專案` : `展開其餘 ${moreChips.length} 個專案`}
                onClick={() => setMoreOpen(v => !v)}>
                +{moreChips.length}{activeInMore ? ` · ${activeInMore.label}` : ''}
              </button>
              {moreOpen && (
                <div className="rv2-tag-more-pop" role="menu" aria-label="更多專案">
                  {moreChips.map(c => (
                    <button key={c.key} type="button" role="menuitem"
                      className={`rv2-tag-more-item ${tagFilter === c.key ? 'on' : ''}`}
                      data-tag-chip={c.key}
                      onClick={() => { onTagFilter(tagFilter === c.key ? '' : c.key); setMoreOpen(false); }}>
                      <span>{c.label}</span><i>{c.count}</i>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {tagFilter && <button type="button" className="rv2-tag-chip is-clear" onClick={() => { onTagFilter(''); setMoreOpen(false); }} title="清除標籤篩選">清除</button>}
        </div>
      )}
      <div className="rv2-feed-list" role="list">
        {items.length === 0 ? (
          <div className="rv2-feed-empty" role="status">
            {agents.length === 0 ? '尚無節點動態' : tagFilter ? '沒有符合這個標籤的節點' : '此區段目前沒有節點'}
          </div>
        ) : items.map(it => (
          <FeedCard
            key={it.agent.id}
            agent={it.agent}
            msg={it.msg}
            codeOnly={it.codeOnly}
            isUser={it.isUser}
            sender={it.sender}
            hideTags={it.agent.id === chiefId}
            filterProject={filterProject}
            projectOrder={projectOrder}
            ts={it.ts}
            now={now}
            avatars={avatars}
            selected={it.agent.id === selectedId}
            linked={it.agent.id === hoverId}
            onSelect={handleCardSelect}
          />
        ))}
      </div>
    </>
  );

  if (compact && !drawerOpen) {
    return (
      <button type="button" className="rv2-feed-toggle" data-feed-toggle="1"
        onClick={() => setDrawerOpen(true)}
        aria-label="展開節點動態牆" aria-expanded="false">
        <span>動態牆</span>
      </button>
    );
  }

  return (
    <aside ref={drawerRef} className={`rv2-feed ${compact ? 'is-drawer' : ''} ${glide && !compact ? 'is-gliding' : ''}`} style={compact ? undefined : style}
      role="region" aria-label="節點動態牆" data-feed="1" data-feed-filtered={activeZones.size > 0 ? '1' : '0'}>
      {panelBody}
    </aside>
  );
}, areFeedPropsEqual);
