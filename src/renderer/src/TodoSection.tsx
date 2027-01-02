import { useEffect, useState } from 'react';
import type { AgentInfo } from '../../shared/types';
import type { TodoStateView } from '../../shared/todo';

interface TodoSectionProps {
  agents: AgentInfo[];
  onSelectAgent: (id: string) => void;
}

/**
 * 「待你處理」區（第一版）：
 * 集中三種事項：
 * 1) 節點等使用者授權／回答（點一下直接跳去該節點對話處理）
 * 2) 外部回報「需要你:」段落的 [決定] 項目（可劃掉並記住）
 * 3) 外部回報「需要你:」段落的 [轉交:名稱] 項目（一鍵複製全文、可劃掉並記住）
 */
export function TodoSection({ agents, onSelectAgent }: TodoSectionProps) {
  const [state, setState] = useState<TodoStateView>({ items: [], done: {} });
  const [open, setOpen] = useState(true);
  const [showDone, setShowDone] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.nexus.getTodos?.().then(v => { if (alive && v) setState(v); }).catch(() => { /* 舊版或遠端可略過 */ });
    const off = window.nexus.onUpdate(u => {
      if (u.todos) setState(u.todos);
    });
    return () => { alive = false; off(); };
  }, []);

  const waitingAgents = agents.filter(a => !a.parentId && (a.pendingApproval || a.pendingQuestion || a.state === 'awaiting'));
  const openItems = state.items.filter(it => !state.done[it.id]);
  const doneItems = state.items.filter(it => !!state.done[it.id]);
  const totalOpen = waitingAgents.length + openItems.length;

  const toggleDone = async (id: string, nextDone: boolean) => {
    try {
      const updated = await window.nexus.setTodoDone?.(id, nextDone);
      if (updated) setState(updated);
    } catch { /* 唯讀遠端不可改 */ }
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } finally { ta.remove(); }
    }
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(cur => (cur === id ? null : cur)), 1600);
  };

  // 完全沒有待辦也沒有已劃掉項目時只留精簡收合列
  const visibleItems = showDone ? [...openItems, ...doneItems] : openItems;

  return (
    <section className={`todo-sec ${totalOpen > 0 ? 'has-open' : ''}`} data-todo-section="1" aria-label="待你處理">
      <button type="button" className="todo-head" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span className="todo-title">待你處理</span>
        <span className={`todo-badge ${totalOpen > 0 ? 'on' : ''}`} data-todo-count={totalOpen}>{totalOpen}</span>
        <span className="todo-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>

      {open && (
        <div className="todo-body">
          {waitingAgents.length === 0 && visibleItems.length === 0 ? (
            <p className="todo-empty">目前沒有需要處理的事項。</p>
          ) : (
            <ul className="todo-list">
              {waitingAgents.map(a => {
                const label = a.pendingApproval ? '待授權' : a.pendingQuestion ? '待回答' : '等待確認';
                const detail = a.pendingApproval?.summary || a.pendingQuestion?.questions?.[0]?.question || a.detail || '';
                return (
                  <li key={`wait:${a.id}`} className="todo-item todo-wait" data-todo-wait={a.id}>
                    <button type="button" className="todo-jump" onClick={() => onSelectAgent(a.id)}>
                      <span className="todo-tag wait">{label}</span>
                      <span className="todo-name">{a.name}</span>
                      {detail && <span className="todo-detail">{detail}</span>}
                    </button>
                  </li>
                );
              })}

              {visibleItems.map(it => {
                const isDone = !!state.done[it.id];
                const isHandoff = it.kind === 'handoff';
                return (
                  <li key={it.id} className={`todo-item ${isDone ? 'done' : ''}`} data-todo-item={it.id} data-todo-kind={it.kind}>
                    <div className="todo-row">
                      <label className="todo-check">
                        <input
                          type="checkbox"
                          checked={isDone}
                          onChange={e => void toggleDone(it.id, e.target.checked)}
                          aria-label={isDone ? '取消劃掉' : '標記已處理'}
                        />
                        <span className={`todo-tag ${isHandoff ? 'handoff' : 'decision'}`}>
                          {isHandoff ? `轉交:${it.target || '未指定'}` : '決定'}
                        </span>
                      </label>
                      <span className="todo-src">{it.source}</span>
                      {isHandoff && (
                        <button
                          type="button"
                          className="ghost todo-copy"
                          onClick={() => void copyText(it.id, it.text)}
                        >
                          {copiedId === it.id ? '已複製' : '複製'}
                        </button>
                      )}
                    </div>
                    <div className={`todo-text ${isDone ? 'struck' : ''}`}>{it.text}</div>
                  </li>
                );
              })}
            </ul>
          )}

          {doneItems.length > 0 && (
            <button type="button" className="ghost todo-toggle-done" onClick={() => setShowDone(v => !v)}>
              {showDone ? '隱藏已劃掉' : `顯示已劃掉 (${doneItems.length})`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
