import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { BACKEND_LABEL, STATE_LABEL, type AgentInfo } from '../../shared/types';
import { AvatarBadge } from './AvatarBadge';

export interface NodePickerOption {
  id: string;
  name: string;
  agent?: AgentInfo;
  group?: string;
  meta?: string;
  badge?: string;
  disabled?: boolean;
  title?: string;
}

export interface NodePickerProps {
  value: string;
  onChange: (id: string) => void;
  options: NodePickerOption[];
  placeholder?: string;
  emptyOptionLabel?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  className?: string;
  triggerClassName?: string;
  searchThreshold?: number;
  dataAttrs?: Record<string, string | undefined>;
}

const VIEW_PAD = 8;

function matchesOption(opt: NodePickerOption, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const terms = q.split(/\s+/).filter(Boolean);
  const a = opt.agent;
  const hay = [
    opt.name,
    opt.group ?? '',
    opt.meta ?? '',
    opt.badge ?? '',
    a?.backend ?? '',
    a ? BACKEND_LABEL[a.backend] ?? '' : '',
    a?.model ?? '',
    ...(a?.tags ?? []),
  ].join(' ').toLowerCase();
  return terms.every(t => hay.includes(t));
}

/**
 * 共用節點下拉選單（頭像＋全名＋狀態點）：
 * - 彈出清單以 createPortal 掛載於 document.body，避免被側欄／白板 overflow 裁切。
 * - 選項超過 searchThreshold（預設 8）時自動顯示選單內搜尋框。
 * - 支援完整 ARIA combobox / listbox / option 與鍵盤導覽（↑↓、Home、End、Enter、Esc 不穿透關閉外層面板）。
 */
export function NodePicker({
  value,
  onChange,
  options,
  placeholder = '選擇節點…',
  emptyOptionLabel,
  disabled = false,
  title,
  ariaLabel,
  className = '',
  triggerClassName = '',
  searchThreshold = 8,
  dataAttrs,
}: NodePickerProps) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const optRefs = useRef(new Map<string, HTMLDivElement>());

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(-1);
  const [pos, setPos] = useState<CSSProperties>({});

  const selected = useMemo(
    () => (value ? options.find(o => o.id === value) ?? null : null),
    [value, options],
  );

  const showSearch = options.length > searchThreshold;

  const flatEntries = useMemo(() => {
    const out: NodePickerOption[] = [];
    if (emptyOptionLabel !== undefined && !query.trim()) {
      out.push({ id: '', name: emptyOptionLabel });
    }
    for (const o of options) {
      if (matchesOption(o, query)) out.push(o);
    }
    return out;
  }, [options, emptyOptionLabel, query]);

  const reposition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(r.width, 240), vw - VIEW_PAD * 2);
    const spaceBelow = vh - r.bottom - VIEW_PAD;
    const spaceAbove = r.top - VIEW_PAD;
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxH = Math.max(120, Math.min(310, (openUp ? spaceAbove : spaceBelow) - 6));

    let left = r.left;
    if (left + width > vw - VIEW_PAD) left = vw - VIEW_PAD - width;
    if (left < VIEW_PAD) left = VIEW_PAD;

    setPos(
      openUp
        ? { left, bottom: vh - r.top + 4, width, maxHeight: maxH }
        : { left, top: r.bottom + 4, width, maxHeight: maxH },
    );
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const onScrollOrResize = (e?: Event) => {
      if (e?.type === 'scroll' && popRef.current && e.target instanceof Node && popRef.current.contains(e.target)) {
        return;
      }
      reposition();
    };
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (query && document.activeElement === searchRef.current) {
        setQuery('');
        return;
      }
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onEsc, true);
    };
  }, [open, query]);

  useEffect(() => {
    if (!open) { setQuery(''); return; }
    const idx = flatEntries.findIndex(o => o.id === value && !o.disabled);
    if (idx >= 0) setActiveIdx(idx);
    else setActiveIdx(flatEntries.findIndex(o => !o.disabled));
    if (showSearch) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    if (activeIdx >= 0 && activeIdx < flatEntries.length) {
      const key = flatEntries[activeIdx].id || '__empty__';
      optRefs.current.get(key)?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIdx, open, flatEntries]);

  const selectOption = (opt: NodePickerOption) => {
    if (opt.disabled) return;
    onChange(opt.id);
    setOpen(false);
    setQuery('');
    triggerRef.current?.focus();
  };

  const moveActive = (delta: number) => {
    if (!flatEntries.length) return;
    let next = activeIdx;
    for (let step = 0; step < flatEntries.length; step++) {
      next = (next + delta + flatEntries.length) % flatEntries.length;
      if (!flatEntries[next].disabled) {
        setActiveIdx(next);
        return;
      }
    }
  };

  const jumpEdge = (toEnd: boolean) => {
    if (!flatEntries.length) return;
    const indices = flatEntries.map((_, i) => i);
    if (toEnd) indices.reverse();
    const hit = indices.find(i => !flatEntries[i].disabled);
    if (hit !== undefined) setActiveIdx(hit);
  };

  const handleKeyDown = (e: ReactKeyboardEvent) => {
    if (disabled) return;
    if (e.key === 'Escape') {
      if (!open) return;
      e.preventDefault();
      e.stopPropagation();
      if (query && document.activeElement === searchRef.current) {
        setQuery('');
        return;
      }
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); moveActive(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
    else if (e.key === 'Home') { e.preventDefault(); jumpEdge(false); }
    else if (e.key === 'End') { e.preventDefault(); jumpEdge(true); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const target = flatEntries[activeIdx];
      if (target && !target.disabled) selectOption(target);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const activeOpt = open && activeIdx >= 0 && activeIdx < flatEntries.length ? flatEntries[activeIdx] : null;
  const activeDomId = activeOpt ? `${baseId}-opt-${activeIdx}` : undefined;

  let lastGroup = '__none__';

  return (
    <span className={`np-wrap ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeDomId}
        aria-label={ariaLabel}
        className={`np-trigger ${open ? 'is-open' : ''} ${!selected ? 'is-empty' : ''} ${triggerClassName}`}
        disabled={disabled}
        title={title ?? selected?.title ?? selected?.name}
        onClick={() => { if (!disabled) setOpen(v => !v); }}
        onKeyDown={handleKeyDown}
        {...dataAttrs}
      >
        {selected?.agent ? (
          <AvatarBadge
            name={selected.name}
            character={selected.agent.character}
            backend={selected.agent.backend}
            state={selected.agent.state}
            size={20}
            showState
          />
        ) : (
          <span className="np-tri-ph" aria-hidden="true" />
        )}
        <span className="np-tri-label">
          {selected ? selected.name : placeholder}
        </span>
        {selected?.badge && <span className="np-tri-badge">{selected.badge}</span>}
        <span className="np-caret" aria-hidden="true">▾</span>
      </button>

      {open && createPortal(
        <div
          ref={popRef}
          className="np-popover"
          style={pos}
          onClick={e => e.stopPropagation()}
          onKeyDown={handleKeyDown}
        >
          {showSearch && (
            <div className="np-search-wrap">
              <input
                ref={searchRef}
                type="text"
                className="np-search"
                value={query}
                onChange={e => { setQuery(e.target.value); setActiveIdx(0); }}
                placeholder="搜尋節點…"
                aria-label="搜尋節點"
              />
              {query && (
                <button
                  type="button"
                  className="np-search-clear"
                  aria-label="清除搜尋"
                  onClick={() => { setQuery(''); searchRef.current?.focus(); }}
                >✕</button>
              )}
            </div>
          )}
          <div id={listId} role="listbox" className="np-list" aria-label={ariaLabel ?? placeholder}>
            {flatEntries.length === 0 && (
              <div className="np-empty">找不到符合的節點</div>
            )}
            {flatEntries.map((opt, idx) => {
              const showGroup = Boolean(opt.group) && opt.group !== lastGroup;
              if (opt.group) lastGroup = opt.group;
              else if (idx === 0) lastGroup = '__none__';

              const isSel = opt.id === value && (opt.id !== '' || value === '');
              const isAct = idx === activeIdx;
              const isEmptyOpt = opt.id === '';
              const a = opt.agent;
              const meta = opt.meta ?? (a ? `${BACKEND_LABEL[a.backend]}${a.model ? ` · ${a.model}` : ''}` : '');

              return (
                <div key={opt.id || '__empty__'}>
                  {showGroup && (
                    <div className="np-group" role="presentation">{opt.group}</div>
                  )}
                  <div
                    ref={el => {
                      const key = opt.id || '__empty__';
                      if (el) optRefs.current.set(key, el);
                      else optRefs.current.delete(key);
                    }}
                    id={`${baseId}-opt-${idx}`}
                    role="option"
                    aria-selected={isSel}
                    aria-disabled={opt.disabled || undefined}
                    className={`np-opt ${isSel ? 'is-sel' : ''} ${isAct ? 'is-active' : ''} ${isEmptyOpt ? 'is-empty-opt' : ''} ${opt.disabled ? 'is-dis' : ''}`}
                    title={opt.title ?? (a ? `${opt.name} · ${meta} · ${STATE_LABEL[a.state]}` : opt.name)}
                    onMouseEnter={() => { if (!opt.disabled) setActiveIdx(idx); }}
                    onMouseDown={e => { e.preventDefault(); selectOption(opt); }}
                  >
                    {!isEmptyOpt && (
                      <AvatarBadge
                        name={opt.name}
                        character={a?.character}
                        backend={a?.backend}
                        state={a?.state}
                        size={24}
                        showState={Boolean(a)}
                      />
                    )}
                    <span className="np-opt-body">
                      <span className="np-opt-name">{opt.name}</span>
                      {meta && <span className="np-opt-meta">{meta}</span>}
                    </span>
                    {opt.badge && <span className="np-opt-badge">{opt.badge}</span>}
                    {a && !opt.badge && (
                      <span className={`np-opt-state s-${a.state}`}>{STATE_LABEL[a.state]}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}
