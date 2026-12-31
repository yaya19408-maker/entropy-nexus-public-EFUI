/*! @license
 * 名冊資料夾前蓋傾斜互動概念參考自 React Bits「Folder」
 * (https://github.com/DavidHDev/react-bits)，本檔案為獨立實作。
 * MIT + Commons Clause License Condition v1.0（見 src/renderer/src/react-bits-NOTICE.md）
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { BACKEND_LABEL, STATE_LABEL, type AgentInfo } from '../../shared/types';
import { isVhPack, prefersReducedMotion } from './theme-pack';
import { prefetchDialogHistory } from './Dialog';
import { AvatarBadge } from './AvatarBadge';
import {
  buildRosterViews,
  computeWaterfallLayout,
  groupAgents,
  groupSiblingsOf,
  nextRosterEscAction,
  visibleCapForWidth,
  type RosterFolder,
} from './roster-logic';

export { groupSiblingsOf };

const EXPANDED_KEY = 'nexus.roster.expandedIdle';
const COLLAPSED_KEY = 'nexus.roster.collapsedIdle';

function readIdSet(key: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeIdSet(key: string, s: Set<string>): void {
  try {
    if (s.size) sessionStorage.setItem(key, JSON.stringify([...s]));
    else sessionStorage.removeItem(key);
  } catch { /* sessionStorage 不可用時只留記憶體 */ }
}

/** 角色卡顯示的人設文字（讀取既有 window.nexus.getPersona，無則顯示簡要說明）。 */
function summarizePersona(raw: string | null | undefined, agent: AgentInfo): string {
  const txt = (raw ?? '').trim();
  if (txt) {
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    return lines.slice(0, 5).join('\n');
  }
  const roleDesc = (agent.tags ?? []).length > 0 ? `職責：${(agent.tags ?? []).join('、')}` : '尚未設定人設文字';
  return `${roleDesc}\n工作目錄：${agent.cwd || '（未指定）'}`;
}

export interface RosterCardState {
  folderId: string;
  folderLabel: string;
  agent: AgentInfo;
  persona: string;
  stage: 'extract' | 'card';
}

interface OverflowAnchor {
  folderId: string;
  style: CSSProperties;
}

/**
 * 整疊資料夾名冊（EF 黃 / VH 綠雙主題共用）：
 * - 專案 > 5 時自動將全員 sleeping 的閒置專案折成 28px 虛線條（手動展開/收合記於 sessionStorage）
 * - 依寬度限制單排成員數（1280: 4 / 1440: 5 / 1920: 7），超出以 +N 浮層籤匣展開
 * - 顯示全名（ellipsis + title）
 * - 頂端搜尋即時比對名稱/標籤/後台/模型，命中自動展開閒置夾與 +N 成員
 * - Esc 優先序：角色卡 → +N 浮層籤匣 → 清空搜尋（焦點留搜尋欄）→ 關閉名冊
 */
export function RosterModal({
  agents,
  chiefId,
  pausedCard = null,
  dialogOpen = false,
  onClearPaused,
  onOpenDialog,
  onClose,
}: {
  agents: AgentInfo[];
  chiefId: string | null;
  pausedCard?: { agentId: string; persona?: string } | null;
  dialogOpen?: boolean;
  onClearPaused?: () => void;
  onOpenDialog: (agentId: string, siblings: AgentInfo[], persona: string) => void;
  onClose: () => void;
}) {
  const vhMode = isVhPack();
  const folders = useMemo(() => groupAgents(agents, chiefId), [agents, chiefId]);
  const [pulling, setPulling] = useState<RosterCardState | null>(null);
  const [accOpenIds, setAccOpenIds] = useState<Set<string>>(() => new Set());
  const [accShowAllIds, setAccShowAllIds] = useState<Set<string>>(() => new Set());
  const accTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [query, setQuery] = useState('');
  const [manualExpanded, setManualExpanded] = useState<Set<string>>(() => readIdSet(EXPANDED_KEY));
  const [manualCollapsed, setManualCollapsed] = useState<Set<string>>(() => readIdSet(COLLAPSED_KEY));
  const [winSize, setWinSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [overflow, setOverflow] = useState<OverflowAnchor | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const overflowBtnRefs = useRef(new Map<string, HTMLButtonElement>());
  const overflowPopRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // React Bits Folder 進場轉場：資料夾翻開＋卡片依序升起（約 0.4s，遵守 prefers-reduced-motion）
  const [entered, setEntered] = useState(() => Boolean(pausedCard) || prefersReducedMotion());
  const [entering, setEntering] = useState(() => !pausedCard && !prefersReducedMotion());
  useEffect(() => {
    if (entered) return;
    let r1 = 0;
    let r2 = 0;
    r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, [entered]);
  useEffect(() => {
    if (!entering) return;
    const t = window.setTimeout(() => setEntering(false), 480);
    return () => window.clearTimeout(t);
  }, [entering]);

  const timer1 = useRef<number | null>(null);
  const timer2 = useRef<number | null>(null);
  const personaCache = useRef(new Map<string, string>());

  const clearTimers = () => {
    if (timer1.current !== null) { window.clearTimeout(timer1.current); timer1.current = null; }
    if (timer2.current !== null) { window.clearTimeout(timer2.current); timer2.current = null; }
  };

  const cap = visibleCapForWidth(winSize.w);
  const views = useMemo(
    () => buildRosterViews(folders, query, cap, manualExpanded, manualCollapsed),
    [folders, query, cap, manualExpanded, manualCollapsed],
  );

  // 搜尋結果變更或 +N 被清空時自動關掉浮層籤匣
  useEffect(() => {
    if (!overflow) return;
    const v = views.find(x => x.folder.id === overflow.folderId);
    if (!v || v.collapsed || v.overflowMembers.length === 0) setOverflow(null);
  }, [views, overflow]);

  const computeOverflowStyle = useCallback((btn: HTMLElement): CSSProperties => {
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(540, vw - 24);
    let left = r.right - width;
    if (left < 12) left = 12;
    if (left + width > vw - 12) left = vw - 12 - width;
    const spaceBelow = vh - r.bottom - 12;
    const spaceAbove = r.top - 64;
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
    return openUp
      ? { left, bottom: vh - r.top + 6, width }
      : { left, top: r.bottom + 6, width };
  }, []);

  useLayoutEffect(() => {
    if (!overflow) return;
    const reposition = () => {
      const btn = overflowBtnRefs.current.get(overflow.folderId);
      if (btn) setOverflow(cur => (cur ? { ...cur, style: computeOverflowStyle(btn) } : null));
    };
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [overflow?.folderId, computeOverflowStyle]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!overflow) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      const btn = overflowBtnRefs.current.get(overflow.folderId);
      if (overflowPopRef.current?.contains(t) || btn?.contains(t)) return;
      setOverflow(null);
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [overflow]);

  // 若對話窗按「翻回角色卡」，停在該成員的角色卡上
  useEffect(() => {
    if (!pausedCard) return;
    clearTimers();
    const a = agents.find(x => x.id === pausedCard.agentId);
    if (!a) return;
    const f = folders.find(x => x.members.some(m => m.id === a.id));
    setOverflow(null);
    setPulling({
      folderId: f?.id ?? 'GENERAL',
      folderLabel: f?.label ?? '節點',
      agent: a,
      persona: pausedCard.persona ?? personaCache.current.get(a.character) ?? summarizePersona(null, a),
      stage: 'card',
    });
  }, [pausedCard, agents, folders]);

  useEffect(() => {
    if (dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const action = nextRosterEscAction({
        hasPulling: Boolean(pulling),
        hasOverflow: Boolean(overflow),
        hasQuery: query.length > 0,
      });
      if (action === 'close-card') {
        clearTimers();
        setPulling(null);
        onClearPaused?.();
      } else if (action === 'close-overflow') {
        setOverflow(null);
      } else if (action === 'clear-search') {
        setQuery('');
        searchRef.current?.focus();
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dialogOpen, pulling, overflow, query, onClose, onClearPaused]);

  useEffect(() => () => clearTimers(), []);

  const toggleIdleFolder = (folderId: string, currentlyCollapsed: boolean) => {
    setOverflow(null);
    if (currentlyCollapsed) {
      setManualExpanded(prev => {
        const next = new Set(prev); next.add(folderId); writeIdSet(EXPANDED_KEY, next); return next;
      });
      setManualCollapsed(prev => {
        if (!prev.has(folderId)) return prev;
        const next = new Set(prev); next.delete(folderId); writeIdSet(COLLAPSED_KEY, next); return next;
      });
    } else {
      setManualCollapsed(prev => {
        const next = new Set(prev); next.add(folderId); writeIdSet(COLLAPSED_KEY, next); return next;
      });
      setManualExpanded(prev => {
        if (!prev.has(folderId)) return prev;
        const next = new Set(prev); next.delete(folderId); writeIdSet(EXPANDED_KEY, next); return next;
      });
    }
  };

  const loadPersona = async (a: AgentInfo): Promise<string> => {
    if (!a.character) return summarizePersona(null, a);
    if (personaCache.current.has(a.character)) return personaCache.current.get(a.character)!;
    try {
      const raw = await window.nexus?.getPersona?.(a.character);
      const txt = summarizePersona(typeof raw === 'string' ? raw : raw?.text, a);
      personaCache.current.set(a.character, txt);
      return txt;
    } catch {
      return summarizePersona(null, a);
    }
  };

  const openMember = (folder: RosterFolder, agent: AgentInfo) => {
    clearTimers();
    setOverflow(null);
    onClearPaused?.();
    void prefetchDialogHistory(agent.id).catch(() => { /* 開窗時再重抓 */ });
    const sibs = folder.members.length >= 2 ? folder.members : agents.slice(0, 8);
    const initialPersona = agent.character && personaCache.current.has(agent.character)
      ? personaCache.current.get(agent.character)!
      : summarizePersona(null, agent);

    if (prefersReducedMotion()) {
      void loadPersona(agent).then(p => onOpenDialog(agent.id, sibs, p));
      return;
    }

    setPulling({ folderId: folder.id, folderLabel: folder.label, agent, persona: initialPersona, stage: 'extract' });

    let latestPersona = initialPersona;
    void loadPersona(agent).then(p => {
      latestPersona = p;
      setPulling(cur => (cur && cur.agent.id === agent.id ? { ...cur, persona: p } : cur));
    });

    // Stage 1: 抽出角色卡（0..340ms）→ Stage 2: 角色卡居中短停（340..760ms）→ 自動翻開成對話窗
    timer1.current = window.setTimeout(() => {
      setPulling(cur => (cur && cur.agent.id === agent.id ? { ...cur, stage: 'card' } : cur));
    }, 340);
    timer2.current = window.setTimeout(() => {
      setPulling(null);
      onOpenDialog(agent.id, sibs, latestPersona);
    }, 760);
  };

  const openFromCard = () => {
    if (!pulling) return;
    clearTimers();
    const f = folders.find(x => x.id === pulling.folderId);
    const sibs = f && f.members.length >= 2 ? f.members : agents.slice(0, 8);
    const { agent, persona } = pulling;
    setPulling(null);
    onClearPaused?.();
    onOpenDialog(agent.id, sibs, persona);
  };

  const backToRoster = () => {
    clearTimers();
    setPulling(null);
    onClearPaused?.();
  };

  const toggleOverflow = (folderId: string) => {
    if (overflow?.folderId === folderId) { setOverflow(null); return; }
    const btn = overflowBtnRefs.current.get(folderId);
    if (!btn) return;
    setOverflow({ folderId, style: computeOverflowStyle(btn) });
  };

  const openCount = views.filter(v => !v.collapsed).length;
  const maxIdx = Math.max(1, views.length - 1);
  const availH = Math.max(460, winSize.h - 170);
  const collapsedCount = views.length - openCount;
  const stepPx = Math.min(52, Math.max(38, Math.floor((availH - collapsedCount * 34) / Math.max(1, openCount))));
  const { tops, totalH } = computeWaterfallLayout(views, stepPx);
  const pullIdx = pulling ? views.findIndex(v => v.folder.id === pulling.folderId) : -1;
  const overflowView = overflow ? views.find(v => v.folder.id === overflow.folderId) ?? null : null;
  const searching = query.trim().length > 0;
  const matchedTotal = views.reduce((sum, v) => sum + v.matchedCount, 0);

  return (
    <section
      className={`vh-roster ${entered ? 'is-open' : 'is-opening'} ${entering ? 'is-entering' : ''} ${dialogOpen ? 'behind-dialog' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="員工名冊"
      data-vh-stage={pulling ? pulling.stage : 'idle'}
    >
      <header className="vh-ros-head">
        <div className="vh-ros-title">
          <span className="vh-ros-bar" aria-hidden="true" />
          <h2>員工名冊</h2>
          <span className="vh-ros-count">
            {searching ? `${matchedTotal} / ${agents.length} 符合` : `${agents.length} 個節點 · ${folders.length} 層分類`}
          </span>
        </div>

        <div className="vh-ros-search-wrap">
          <input
            ref={searchRef}
            type="text"
            className="vh-ros-search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜尋名稱、專案、標籤、後台…"
            aria-label="搜尋員工名冊"
          />
          {query && (
            <button
              type="button"
              className="vh-ros-search-clear"
              aria-label="清除搜尋"
              onClick={() => { setQuery(''); searchRef.current?.focus(); }}
            >✕</button>
          )}
        </div>

        <button type="button" className="vh-ros-close" onClick={onClose} aria-label="關閉名冊">關閉 ✕</button>
      </header>

      <div className={`vh-ros-stage ${vhMode ? 'is-accordion' : ''} ${!vhMode && views.length <= 3 ? 'few-folders' : ''}`}>
        {views.length === 0 ? (
          <div className="vh-ros-empty" role="status">
            找不到符合「{query.trim()}」的節點
            <button type="button" className="vh-ros-empty-btn" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>清除搜尋</button>
          </div>
        ) : vhMode ? (
          (() => {
            const narrow = winSize.w <= 1080;
            const accCap = narrow ? 3 : winSize.w >= 1440 ? 5 : 4;
            const slots = narrow
              ? [0, 12, 24, 36, 48, 56, 4, 16, 28, 40, 50, 58]
              : [0, 14, 28, 42, 56, 70, 5, 19, 33, 47, 61, 74];
            const openCountAcc = searching ? views.length : views.filter(v => accOpenIds.has(v.folder.id)).length;
            const toggleAcc = (id: string) => {
              setAccOpenIds(prev => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              });
            };
            const onAccKey = (e: ReactKeyboardEvent<HTMLButtonElement>, idx: number) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                accTabRefs.current[Math.min(views.length - 1, idx + 1)]?.focus();
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                accTabRefs.current[Math.max(0, idx - 1)]?.focus();
              } else if (e.key === 'Home') {
                e.preventDefault();
                accTabRefs.current[0]?.focus();
              } else if (e.key === 'End') {
                e.preventDefault();
                accTabRefs.current[views.length - 1]?.focus();
              }
            };
            return (
              <section className={`vh-acc-shell ${pulling ? 'has-pull' : ''}`} aria-label="風琴式文件夾名冊">
                <div className="vh-acc-flap">
                  <span className="vh-acc-flap-tag is-accent">ENTROPY NEXUS</span>
                  <span className="vh-acc-flap-tag">{folders.length} PROJECTS / {agents.length} NODES</span>
                </div>
                <div className="vh-acc-body">
                  <div className="vh-acc-pleat is-left" aria-hidden="true" />
                  <div className="vh-acc-stack">
                    {views.map((v, idx) => {
                      const f = v.folder;
                      const isOpen = searching ? true : accOpenIds.has(f.id);
                      const isShowAll = searching ? true : accShowAllIds.has(f.id);
                      const activeCnt = f.members.filter(m => m.state !== 'sleeping').length;
                      const isActive = activeCnt > 0;
                      const slotPct = slots[idx % slots.length];
                      const list = searching ? f.members.filter(m => v.visibleMembers.some(vm => vm.id === m.id) || v.overflowMembers.some(om => om.id === m.id)) : f.members;
                      const visible = isShowAll ? list : list.slice(0, accCap);
                      const hiddenCnt = list.length - visible.length;
                      return (
                        <div
                          key={f.id}
                          className={`vh-acc-leaf ${f.isChief ? 'is-chief' : ''} ${isActive ? 'is-active' : 'is-idle'} ${isOpen ? 'is-open' : ''}`}
                          data-folder={f.id}
                          data-collapsed={isOpen ? '0' : '1'}
                          style={{ zIndex: isOpen ? 10 + idx : idx + 1 }}
                        >
                          <div className="vh-acc-rail">
                            <button
                              ref={el => { accTabRefs.current[idx] = el; }}
                              type="button"
                              className="vh-acc-tab"
                              style={{ '--tab-left': `${slotPct}%` } as CSSProperties}
                              aria-expanded={isOpen}
                              title={`${f.label}（${f.members.length} 位）`}
                              onClick={() => toggleAcc(f.id)}
                              onKeyDown={e => onAccKey(e, idx)}
                            >
                              <span className="vh-acc-dot" aria-hidden="true" />
                              <span className="vh-acc-name">{f.label}</span>
                              <span className="vh-acc-cnt">{searching ? `${v.matchedCount}/${f.members.length}` : f.members.length}</span>
                              <span className="vh-acc-chev" aria-hidden="true">{isOpen ? '▴' : '▾'}</span>
                            </button>
                            <span className="vh-acc-meta">
                              {isOpen ? `已展開 · ${list.length} 位` : activeCnt > 0 ? `${activeCnt} 位活躍` : '全休眠'}
                            </span>
                          </div>
                          <div className="vh-acc-panel-wrap">
                            <div className="vh-acc-panel-inner">
                              <div className="vh-acc-members">
                                {visible.map(a => (
                                  <button
                                    key={a.id}
                                    type="button"
                                    className={`vh-acc-card st-${a.state} ${pulling?.agent.id === a.id ? 'picked' : ''}`}
                                    onClick={() => openMember(f, a)}
                                    title={`${a.name} · ${BACKEND_LABEL[a.backend]}${a.model ? ` · ${a.model}` : ''} · ${STATE_LABEL[a.state]}`}
                                  >
                                    <span className="vh-acc-av">
                                      <AvatarBadge name={a.name} character={a.character} backend={a.backend} state={a.state} size={26} showState />
                                    </span>
                                    <span className="vh-acc-card-body">
                                      <span className="vh-acc-card-name">{a.name}</span>
                                      <span className="vh-acc-card-sub">{BACKEND_LABEL[a.backend]} · {STATE_LABEL[a.state]}</span>
                                    </span>
                                  </button>
                                ))}
                                {hiddenCnt > 0 && (
                                  <button
                                    type="button"
                                    className="vh-acc-more"
                                    onClick={() => setAccShowAllIds(prev => { const n = new Set(prev); n.add(f.id); return n; })}
                                  >
                                    +{hiddenCnt}
                                    <span>就地展開其餘成員</span>
                                  </button>
                                )}
                                {!searching && list.length > accCap && isShowAll && (
                                  <button
                                    type="button"
                                    className="vh-acc-more"
                                    onClick={() => setAccShowAllIds(prev => { const n = new Set(prev); n.delete(f.id); return n; })}
                                  >
                                    收合
                                    <span>回到前 {accCap} 位</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="vh-acc-pleat is-right" aria-hidden="true" />
                </div>
                <div className="vh-acc-front">
                  <div className="vh-acc-clasp" aria-hidden="true" />
                  <div className="vh-acc-front-meta">
                    <span>總計 <b>{folders.length}</b> 專案 · <b>{agents.length}</b> 節點</span>
                    <span>已展開 <b>{openCountAcc}</b> 層</span>
                  </div>
                </div>
                {pulling && (
                  <div className={`vh-extract-jacket stage-${pulling.stage}`} data-role-card="1" aria-live="polite">
                    <div className="vh-ej-head">
                      <span className="vh-ej-tab">{pulling.folderLabel}</span>
                      <span className="vh-ej-meta">{BACKEND_LABEL[pulling.agent.backend]} · {pulling.agent.model || '預設模型'}</span>
                    </div>
                    <div className="vh-ej-name">{pulling.agent.name}</div>
                    <div className="vh-ej-roles">
                      <span className="vh-ej-role is-state">{STATE_LABEL[pulling.agent.state]}</span>
                      {(pulling.agent.tags ?? []).slice(0, 4).map(t => (
                        <span key={t} className="vh-ej-role">{t}</span>
                      ))}
                    </div>
                    <div className="vh-ej-bio">{pulling.persona}</div>
                    {pulling.stage === 'card' && (
                      <div className="vh-ej-actions">
                        <button type="button" className="vh-ej-btn" onClick={backToRoster}>回名冊</button>
                        <button type="button" className="vh-ej-btn pri" onClick={openFromCard}>翻開對話</button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })()
        ) : (
          <div
            className={`vh-waterfall ${pulling ? 'has-pull' : ''}`}
            style={{ height: totalH + 46, '--wf-step': `${stepPx}px`, '--wf-max': String(maxIdx) } as CSSProperties}
          >
            {views.map((v, idx) => {
              const f = v.folder;
              const cls = pulling
                ? idx < pullIdx ? 'is-back' : idx === pullIdx ? 'is-active' : 'is-front'
                : '';
              const foldStyle = {
                '--idx': idx,
                top: `${tops[idx]}px`,
                zIndex: pulling && idx > pullIdx ? 36 + idx : idx + 1,
              } as CSSProperties;

              if (v.collapsed) {
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={`vh-wf-folder is-idle-collapsed ${cls}`}
                    style={foldStyle}
                    data-folder={f.id}
                    data-collapsed="1"
                    onClick={() => toggleIdleFolder(f.id, true)}
                    title={`展開閒置專案「${f.label}」（${f.members.length} 個休眠節點）`}
                  >
                    <span className="vh-wf-col-lip">
                      <span className="vh-wf-col-tab">
                        <span className="vh-wf-col-name">{f.label}</span>
                        <span className="vh-wf-col-count">{f.members.length}</span>
                      </span>
                      <span className="vh-wf-col-tag">閒置 · 全休眠</span>
                      <span className="vh-wf-col-chev" aria-hidden="true">▾ 展開</span>
                    </span>
                    <span className="vh-wf-col-front" aria-hidden="true" />
                  </button>
                );
              }

              return (
                <div
                  key={f.id}
                  className={`vh-wf-folder ${f.isChief ? 'is-chief' : ''} ${f.isIdleProject ? 'is-idle-open' : ''} ${cls}`}
                  style={foldStyle}
                  data-folder={f.id}
                  data-collapsed="0"
                >
                  <div className="vh-wf-tabs">
                    {f.isIdleProject && !f.isChief && !searching ? (
                      <button
                        type="button"
                        className="vh-wf-badge is-toggle"
                        onClick={() => toggleIdleFolder(f.id, false)}
                        title={`收合閒置專案「${f.label}」`}
                      >
                        <span className="vh-wf-badge-lbl">{f.label}</span>
                        <span>{f.members.length} ▴</span>
                      </button>
                    ) : (
                      <div className="vh-wf-badge" title={f.label}>
                        <span className="vh-wf-badge-lbl">{f.label}</span>
                        <span>{searching ? `${v.matchedCount}/${f.members.length}` : f.members.length}</span>
                      </div>
                    )}
                    {f.members.length === 0 && <span className="vh-wf-empty">目前無節點</span>}
                    {v.visibleMembers.map(a => (
                      <button
                        key={a.id}
                        type="button"
                        className={`vh-f-tab s-${a.state} ${pulling?.agent.id === a.id ? 'picked' : ''}`}
                        onClick={() => openMember(f, a)}
                        title={`${a.name} · ${BACKEND_LABEL[a.backend]}${a.model ? ` · ${a.model}` : ''} · ${STATE_LABEL[a.state]}`}
                      >
                        <span className="vh-f-dot" aria-hidden="true" />
                        <span className="vh-f-name">{a.name}</span>
                      </button>
                    ))}
                    {v.overflowMembers.length > 0 && (
                      <button
                        ref={el => {
                          if (el) overflowBtnRefs.current.set(f.id, el);
                          else overflowBtnRefs.current.delete(f.id);
                        }}
                        type="button"
                        className={`vh-f-more ${overflow?.folderId === f.id ? 'on' : ''}`}
                        aria-expanded={overflow?.folderId === f.id}
                        aria-label={`展開 ${f.label} 其餘 ${v.overflowMembers.length} 位成員`}
                        onClick={() => toggleOverflow(f.id)}
                      >
                        +{v.overflowMembers.length}
                      </button>
                    )}
                  </div>
                  <div className={`vh-wf-front ${pulling?.folderId === f.id ? 'is-tipped' : ''}`} />
                </div>
              );
            })}

            <div
              className="vh-wf-endplate"
              style={{ top: `${Math.max(0, totalH - 4)}px`, zIndex: views.length + 2 }}
              aria-hidden="true"
            >
              <span className="vh-wf-endplate-notch" />
            </div>

            {pulling && (
              <div className={`vh-extract-jacket stage-${pulling.stage}`} data-role-card="1" aria-live="polite">
                <div className="vh-ej-head">
                  <span className="vh-ej-tab">{pulling.folderLabel}</span>
                  <span className="vh-ej-meta">{BACKEND_LABEL[pulling.agent.backend]} · {pulling.agent.model || '預設模型'}</span>
                </div>
                <div className="vh-ej-name">{pulling.agent.name}</div>
                <div className="vh-ej-roles">
                  <span className="vh-ej-role is-state">{STATE_LABEL[pulling.agent.state]}</span>
                  {(pulling.agent.tags ?? []).slice(0, 4).map(t => (
                    <span key={t} className="vh-ej-role">{t}</span>
                  ))}
                </div>
                <div className="vh-ej-bio">{pulling.persona}</div>
                {pulling.stage === 'card' && (
                  <div className="vh-ej-actions">
                    <button type="button" className="vh-ej-btn" onClick={backToRoster}>回名冊</button>
                    <button type="button" className="vh-ej-btn pri" onClick={openFromCard}>翻開對話</button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {overflow && overflowView && createPortal(
        <div
          ref={overflowPopRef}
          className="vh-ros-overflow"
          style={overflow.style}
          role="dialog"
          aria-label={`${overflowView.folder.label} 全部成員`}
        >
          <div className="vh-ros-ov-head">
            <b>{overflowView.folder.label}</b>
            <span>共 {overflowView.folder.members.length} 位（顯示其餘 {overflowView.overflowMembers.length} 位）</span>
            <button type="button" className="vh-ros-ov-close" onClick={() => setOverflow(null)} aria-label="關閉浮層">✕</button>
          </div>
          <div className="vh-ros-ov-grid">
            {overflowView.overflowMembers.map(a => (
              <button
                key={a.id}
                type="button"
                className={`vh-ros-ov-item s-${a.state}`}
                onClick={() => openMember(overflowView.folder, a)}
                title={`${a.name} · ${BACKEND_LABEL[a.backend]}${a.model ? ` · ${a.model}` : ''} · ${STATE_LABEL[a.state]}`}
              >
                <AvatarBadge
                  name={a.name}
                  character={a.character}
                  backend={a.backend}
                  state={a.state}
                  size={24}
                  showState
                />
                <span className="vh-ros-ov-meta">
                  <span className="vh-ros-ov-name">{a.name}</span>
                  <span className="vh-ros-ov-sub">{BACKEND_LABEL[a.backend]} · {STATE_LABEL[a.state]}</span>
                </span>
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
