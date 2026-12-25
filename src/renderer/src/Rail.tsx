import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentInfo } from '../../shared/types';
import { buildFeedItem, FeedCard, useFeedEntries, useRelativeNow, type FeedItem } from './ActivityFeed';
import { syncProjectOrder } from './project-palette';

export interface DialogFeedOrigin {
  mode: 'push' | 'slide';
  left: number;
  top: number;
  width: number;
  height: number;
  stageW: number;
}

const MECH_EASE = 'cubic-bezier(0.7, 0, 0.2, 1)';
const OPEN_MS = 360;
const CLOSE_MS = 240;
const CLICK_FREEZE_MS = 750;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function measureFeedOrigin(stageEl: Element | null, fallbackRailW: number): DialogFeedOrigin {
  const stageRect = stageEl?.getBoundingClientRect();
  const stageW = stageRect?.width ?? 0;
  const stageH = stageRect?.height ?? 0;
  const feedEl = stageEl?.querySelector('.rv2-feed:not(.is-drawer)') as HTMLElement | null;
  const fr = feedEl?.getBoundingClientRect();
  if (stageRect && fr && fr.width >= 100 && fr.height > 0) {
    return {
      mode: 'push',
      left: Math.max(0, fr.left - stageRect.left),
      top: Math.max(0, fr.top - stageRect.top),
      width: Math.min(fr.width, stageW),
      height: fr.height,
      stageW,
    };
  }
  return { mode: 'slide', left: Math.max(0, stageW - fallbackRailW), top: 0, width: fallbackRailW, height: stageH, stageW };
}

function currentTranslateX(el: HTMLElement | null): number {
  if (!el) return 0;
  const t = getComputedStyle(el).transform;
  if (!t || t === 'none') return 0;
  try {
    return new DOMMatrixReadOnly(t).m41;
  } catch {
    return 0;
  }
}

interface OrderedRow {
  item: FeedItem;
  sub: boolean;
  chief: boolean;
}

function sortItemsByLatest(items: FeedItem[]): FeedItem[] {
  return [...items].sort((x, y) => y.ts - x.ts || x.agent.name.localeCompare(y.agent.name));
}

function computeDesiredOrder(
  agents: AgentInfo[],
  chiefId: string | null,
  itemMap: Map<string, FeedItem>,
): { orderIds: string[]; meta: Map<string, { sub: boolean; chief: boolean }> } {
  const byId = new Map(agents.map(a => [a.id, a]));
  const tops = agents.filter(a => !a.parentId || !byId.has(a.parentId));
  const chief = chiefId ? tops.find(a => a.id === chiefId) ?? null : null;
  const restTops = sortItemsByLatest(tops.filter(a => a !== chief).map(a => itemMap.get(a.id)!)).map(it => it.agent);
  const childrenByParent = new Map<string, FeedItem[]>();
  for (const a of agents) {
    // 子代理還可以再開子代理:一律掛到最上層的節點底下,不然第三層以後不會出現在清單
    let top = a;
    for (let i = 0; top.parentId && byId.has(top.parentId) && i < 8; i++) top = byId.get(top.parentId)!;
    if (top !== a) {
      const list = childrenByParent.get(top.id) ?? [];
      list.push(itemMap.get(a.id)!);
      childrenByParent.set(top.id, list);
    }
  }
  const orderIds: string[] = [];
  const meta = new Map<string, { sub: boolean; chief: boolean }>();
  for (const parent of chief ? [chief, ...restTops] : restTops) {
    orderIds.push(parent.id);
    meta.set(parent.id, { sub: false, chief: parent.id === chiefId });
    const subs = childrenByParent.get(parent.id);
    if (subs) {
      for (const s of sortItemsByLatest(subs)) {
        orderIds.push(s.agent.id);
        meta.set(s.agent.id, { sub: true, chief: false });
      }
    }
  }
  return { orderIds, meta };
}

function reconcileFrozenOrder(frozen: string[], desired: string[]): string[] {
  const desiredSet = new Set(desired);
  const kept = frozen.filter(id => desiredSet.has(id));
  const keptSet = new Set(kept);
  for (const id of desired) if (!keptSet.has(id)) kept.push(id);
  return kept;
}

/**
 * 對話視窗左側的動態牆(原 DialogRail 節點列改版):
 * - 重用 ActivityFeed 的 FeedCard、FeedStatusIcon 與 feed-text.ts 規則,不放狀態文字。
 * - 總管排第一,其餘依最新訊息排序;子節點緊跟上層並標示從屬關係。
 * - 指標停留或點擊當下凍結排序,避免新訊息到達時卡片跳走導致點錯人。
 * - 開啟對話時從主面板右側動態牆位置被對話視窗往左推就定位;若為抽屜/隱藏則從右滑入;關閉反向退回。
 */
export function DialogRail({ agents, order: _order, chiefId, selectedId, avatars, closing, origin = null, onSelect }: {
  agents: AgentInfo[];
  order: string[];
  chiefId: string | null;
  selectedId: string;
  avatars: boolean;
  closing: boolean;
  origin?: DialogFeedOrigin | null;
  onSelect: (id: string) => void;
}) {
  void _order;
  const entries = useFeedEntries(agents);
  const now = useRelativeNow(15000);

  const navRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const railAnimRef = useRef<Animation | null>(null);
  const dlgAnimRef = useRef<Animation | null>(null);
  const prevClosingRef = useRef(closing);
  const mountedAnimRef = useRef(false);
  const [animPhase, setAnimPhase] = useState<'opening' | 'closing' | 'idle'>('idle');
  const [animMode, setAnimMode] = useState<'push' | 'slide'>(origin?.mode ?? 'slide');

  // ===== 排序與點擊防跳動 =====
  const [hovered, setHovered] = useState(false);
  const [clickFrozen, setClickFrozen] = useState(false);
  const freezeTimerRef = useRef<number | undefined>(undefined);
  const isFrozen = hovered || clickFrozen;

  const engageClickFreeze = useCallback(() => {
    setClickFrozen(true);
    window.clearTimeout(freezeTimerRef.current);
    freezeTimerRef.current = window.setTimeout(() => setClickFrozen(false), CLICK_FREEZE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(freezeTimerRef.current), []);

  const itemMap = useMemo(() => {
    const m = new Map<string, FeedItem>();
    for (const a of agents) m.set(a.id, buildFeedItem(a, entries[a.id]));
    return m;
  }, [agents, entries]);

  const { orderIds: desiredOrder, meta } = useMemo(
    () => computeDesiredOrder(agents, chiefId, itemMap),
    [agents, chiefId, itemMap],
  );

  const [displayOrder, setDisplayOrder] = useState<string[]>(desiredOrder);
  const displayOrderRef = useRef<string[]>(displayOrder);
  displayOrderRef.current = displayOrder;

  useEffect(() => {
    if (!isFrozen) {
      const cur = displayOrderRef.current;
      if (cur.length !== desiredOrder.length || cur.some((id, i) => id !== desiredOrder[i])) {
        setDisplayOrder(desiredOrder);
      }
      return;
    }
    const next = reconcileFrozenOrder(displayOrderRef.current, desiredOrder);
    const cur = displayOrderRef.current;
    if (cur.length !== next.length || cur.some((id, i) => id !== next[i])) {
      setDisplayOrder(next);
    }
  }, [desiredOrder, isFrozen]);

  const rows: OrderedRow[] = useMemo(() => {
    const out: OrderedRow[] = [];
    for (const id of displayOrder) {
      const item = itemMap.get(id);
      if (!item) continue;
      const m = meta.get(id) ?? { sub: false, chief: false };
      out.push({ item, sub: m.sub, chief: m.chief });
    }
    return out;
  }, [displayOrder, itemMap, meta]);

  // ===== 進場／退場推移動效(WAAPI,避免 mid-flight 按 Esc 或連點卡住)=====
  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    if (mountedAnimRef.current) return;
    mountedAnimRef.current = true;
    if (prefersReducedMotion()) {
      setAnimMode(origin?.mode ?? 'slide');
      setAnimPhase('idle');
      return;
    }
    const stageEl = el.closest('.stage');
    const dlgEl = stageEl?.querySelector<HTMLElement>('.dialog:not(.meeting-dialog)') ?? null;
    const railRect = el.getBoundingClientRect();
    const targetW = railRect.width;
    const orig = origin ?? measureFeedOrigin(stageEl, targetW);
    setAnimMode(orig.mode);
    setAnimPhase('opening');
    if (stageEl) stageEl.classList.add('df-animating');

    // 純 GPU transform 推移(遵守 endfield-ui 動效原則:不動 width 等布局屬性,零逐格重排,無縫貼合對話視窗左緣)
    const fromX = Math.round(Math.max(0, orig.stageW - targetW));
    railAnimRef.current?.cancel();
    dlgAnimRef.current?.cancel();
    const keyframes = orig.mode === 'push'
      ? [
          { transform: `translate3d(${fromX}px, 0, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ]
      : [
          { transform: `translate3d(${fromX}px, 0, 0)`, opacity: 0.78 },
          { transform: 'translate3d(0, 0, 0)', opacity: 1 },
        ];
    const anim = el.animate(keyframes, { duration: OPEN_MS, easing: MECH_EASE, fill: 'both' });
    railAnimRef.current = anim;
    if (dlgEl) {
      const dAnim = dlgEl.animate(
        [
          { transform: 'translate3d(100%, 0, 0)' },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: OPEN_MS, easing: MECH_EASE, fill: 'both' },
      );
      dlgAnimRef.current = dAnim;
      dAnim.onfinish = () => {
        if (dlgAnimRef.current === dAnim) {
          dAnim.cancel();
          dlgAnimRef.current = null;
        }
      };
    }
    anim.onfinish = () => {
      if (railAnimRef.current === anim) {
        anim.cancel();
        railAnimRef.current = null;
        setAnimPhase('idle');
        if (stageEl) stageEl.classList.remove('df-animating');
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const prev = prevClosingRef.current;
    prevClosingRef.current = closing;
    if (prev === closing) return;

    const stageEl = el.closest('.stage');
    const dlgEl = stageEl?.querySelector<HTMLElement>('.dialog:not(.meeting-dialog)') ?? null;
    if (prefersReducedMotion()) {
      railAnimRef.current?.cancel(); railAnimRef.current = null;
      dlgAnimRef.current?.cancel(); dlgAnimRef.current = null;
      stageEl?.classList.remove('df-animating');
      setAnimPhase('idle');
      return;
    }

    const stageRect = stageEl?.getBoundingClientRect();
    const curX = currentTranslateX(el);
    const curDlgX = currentTranslateX(dlgEl);

    railAnimRef.current?.cancel(); railAnimRef.current = null;
    dlgAnimRef.current?.cancel(); dlgAnimRef.current = null;

    const targetRailW = el.getBoundingClientRect().width;
    const dest = measureFeedOrigin(stageEl, targetRailW);
    const toX = Math.round(Math.max(0, (stageRect?.width ?? dest.stageW) - targetRailW));
    if (stageEl) stageEl.classList.add('df-animating');

    if (closing) {
      setAnimMode(dest.mode);
      setAnimPhase('closing');
      const rAnim = el.animate(
        dest.mode === 'push'
          ? [
              { transform: `translate3d(${Math.round(curX)}px, 0, 0)` },
              { transform: `translate3d(${toX}px, 0, 0)` },
            ]
          : [
              { transform: `translate3d(${Math.round(curX)}px, 0, 0)`, opacity: 1 },
              { transform: `translate3d(${toX}px, 0, 0)`, opacity: 0.78 },
            ],
        { duration: CLOSE_MS, easing: MECH_EASE, fill: 'forwards' },
      );
      railAnimRef.current = rAnim;
      if (dlgEl) {
        const dAnim = dlgEl.animate(
          [
            { transform: `translate3d(${Math.round(curDlgX)}px, 0, 0)` },
            { transform: 'translate3d(100%, 0, 0)' },
          ],
          { duration: CLOSE_MS, easing: MECH_EASE, fill: 'forwards' },
        );
        dlgAnimRef.current = dAnim;
      }
    } else {
      // 關閉途中重新開啟／切換節點:從當下位置滑回定位
      setAnimPhase('opening');
      const rAnim = el.animate(
        [
          { transform: `translate3d(${Math.round(curX)}px, 0, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: CLOSE_MS, easing: MECH_EASE, fill: 'both' },
      );
      railAnimRef.current = rAnim;
      rAnim.onfinish = () => {
        if (railAnimRef.current === rAnim) {
          rAnim.cancel();
          railAnimRef.current = null;
          setAnimPhase('idle');
          stageEl?.classList.remove('df-animating');
        }
      };
      if (dlgEl) {
        const dAnim = dlgEl.animate(
          [
            { transform: `translate3d(${Math.round(curDlgX)}px, 0, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: CLOSE_MS, easing: MECH_EASE, fill: 'both' },
        );
        dlgAnimRef.current = dAnim;
        dAnim.onfinish = () => {
          if (dlgAnimRef.current === dAnim) {
            dAnim.cancel();
            dlgAnimRef.current = null;
          }
        };
      }
    }
  }, [closing]);

  useEffect(() => {
    const el = navRef.current;
    return () => {
      railAnimRef.current?.cancel(); railAnimRef.current = null;
      dlgAnimRef.current?.cancel(); dlgAnimRef.current = null;
      el?.closest('.stage')?.classList.remove('df-animating');
    };
  }, []);

  // ===== 捲動與切換後捲進可見範圍 =====
  const [edge, setEdge] = useState({ up: false, down: false });
  const measure = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setEdge({ up: el.scrollTop > 2, down: el.scrollTop + el.clientHeight < el.scrollHeight - 2 });
  }, []);
  useEffect(() => {
    measure();
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rows.length, measure]);

  useEffect(() => {
    const list = listRef.current;
    const card = list?.querySelector<HTMLElement>('.rv2-feed-card.on');
    if (!list || !card) return;
    const cTop = card.offsetTop;
    const cBot = cTop + card.offsetHeight;
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (cTop < list.scrollTop) list.scrollTo({ top: Math.max(0, cTop - 4), behavior });
    else if (cBot > list.scrollTop + list.clientHeight) list.scrollTo({ top: cBot - list.clientHeight + 4, behavior });
  }, [selectedId]);

  const page = (dir: 1 | -1) => listRef.current?.scrollBy({ top: dir * 3 * 84, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  const projectOrder = useMemo(() => syncProjectOrder(agents, chiefId), [agents, chiefId]);

  const handleCardSelect = useCallback((id: string) => {
    engageClickFreeze();
    onSelect(id);
  }, [engageClickFreeze, onSelect]);

  return (
    <nav
      ref={navRef}
      className={`dlg-rail df-rail ${closing ? 'closing' : ''} ${animPhase === 'opening' ? 'df-opening' : ''}`}
      aria-label="切換節點的對話"
      data-df-mode={animMode}
      data-df-anim={animPhase}
      data-order-frozen={isFrozen ? '1' : '0'}
      data-rail-count={rows.length}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDownCapture={engageClickFreeze}
    >
      <div className="rail-head"><em>NODES</em><b>{String(rows.length).padStart(2, '0')}</b></div>
      <button type="button" className="rail-step up" disabled={!edge.up} onClick={() => page(-1)} aria-label="往上捲">▲</button>
      <div className="rail-list df-list" ref={listRef} role="list" onScroll={measure}>
        {rows.map(({ item, sub, chief }) => (
          <FeedCard
            key={item.agent.id}
            agent={item.agent}
            msg={item.msg}
            codeOnly={item.codeOnly}
            isUser={item.isUser}
            sender={item.sender}
            ts={item.ts}
            now={now}
            avatars={avatars}
            selected={item.agent.id === selectedId}
            ariaCurrent={item.agent.id === selectedId}
            chief={chief}
            projectOrder={projectOrder}
            sub={sub}
            onSelect={handleCardSelect}
            className="df-card"
          />
        ))}
      </div>
      <button type="button" className="rail-step down" disabled={!edge.down} onClick={() => page(1)} aria-label="往下捲">▼</button>
    </nav>
  );
}
