import { useCallback, useEffect, useRef, useState } from 'react';
import { refillCheck, refillText, type QuotaGroup, type QuotaKey, type RefillMemo } from './quota';

export interface RefillToast { id: number; key: QuotaKey; text: string }

const SHOW_MS = 8000;


/**
 * 5 小時額度從未滿變成補滿時發一則通知;判斷與去重在 quota.ts 的 refillCheck(有單元測試)。
 * 啟動時本來就滿的、還沒有讀數的不通知;同一個重置週期只通知一次。
 */
export function useQuotaRefill(groups: QuotaGroup[]) {
  const memo = useRef<Partial<Record<QuotaKey, RefillMemo>>>({});
  const seq = useRef(0);
  const [toasts, setToasts] = useState<RefillToast[]>([]);
  const timers = useRef(new Map<number, number>());
  const dismiss = useCallback((id: number) => {
    setToasts(t => t.filter(x => x.id !== id));
    const tm = timers.current.get(id);
    if (tm) { window.clearTimeout(tm); timers.current.delete(id); }
  }, []);
  useEffect(() => {
    const r = refillCheck(memo.current, groups, Date.now());
    memo.current = r.memo;
    const fresh: RefillToast[] = r.keys.map(k => ({ id: ++seq.current, key: k, text: refillText(groups.find(g => g.key === k)!) }));
    if (!fresh.length) return;
    setToasts(t => [...t.filter(x => !fresh.some(f => f.key === x.key)), ...fresh].slice(-4));
    for (const f of fresh) timers.current.set(f.id, window.setTimeout(() => dismiss(f.id), SHOW_MS));
  }, [groups, dismiss]);
  useEffect(() => () => { for (const tm of timers.current.values()) window.clearTimeout(tm); }, []);
  return { toasts, dismiss };
}

export function QuotaToast({ toasts, onDismiss }: { toasts: RefillToast[]; onDismiss: (id: number) => void }) {
  if (!toasts.length) return null;
  return (
    <div className="quota-toasts" role="status" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={`quota-toast q-${t.key}`}>
          <i className="qt-mark" aria-hidden />
          <span className="qt-tag">QUOTA</span>
          <span className="qt-text">{t.text}</span>
          <button type="button" className="ghost qt-close" onClick={() => onDismiss(t.id)} aria-label="關閉通知">✕</button>
        </div>
      ))}
    </div>
  );
}
