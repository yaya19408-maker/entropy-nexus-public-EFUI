import { useCallback, useEffect, useRef, useState } from 'react';
import { hhmm, type QuotaGroup, type QuotaKey } from './quota';

export interface RefillToast { id: number; key: QuotaKey; text: string }

const FULL = 0.999;
const SHOW_MS = 8000;

/** 補滿的通知文字;還不知道下次重置時間(或時間已過)時寫「下次使用後起算」 */
export function refillText(g: QuotaGroup, nowSec = Date.now() / 1000): string {
  const next = g.resetsAt && g.resetsAt > nowSec ? `下次重置 ${hhmm(g.resetsAt)}` : '下次使用後起算';
  return `${g.name} 5 小時額度已補滿 · ${next}`;
}

/**
 * 5 小時額度從未滿變成補滿時發一則通知。
 * 啟動時本來就滿的、還沒有讀數的不通知;同一次補滿只通知一次,要等額度再用掉一些之後才會再通知。
 */
export function useQuotaRefill(groups: QuotaGroup[]) {
  const prev = useRef<Partial<Record<QuotaKey, number | null>>>({});
  const seq = useRef(0);
  const [toasts, setToasts] = useState<RefillToast[]>([]);
  const timers = useRef(new Map<number, number>());
  const dismiss = useCallback((id: number) => {
    setToasts(t => t.filter(x => x.id !== id));
    const tm = timers.current.get(id);
    if (tm) { window.clearTimeout(tm); timers.current.delete(id); }
  }, []);
  useEffect(() => {
    const fresh: RefillToast[] = [];
    for (const g of groups) {
      const before = prev.current[g.key];
      if (before !== undefined && before !== null && g.remaining !== null && before < FULL && g.remaining >= FULL) {
        fresh.push({ id: ++seq.current, key: g.key, text: refillText(g) });
      }
      prev.current[g.key] = g.remaining;
    }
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
