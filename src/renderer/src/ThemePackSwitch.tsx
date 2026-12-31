import { useEffect, useRef, useState } from 'react';
import { applyThemePack, getActiveThemePack, subscribeThemePack, type ThemePack } from './theme-pack';
import { runCharRainThemeSwitch, runYellowSweepTransition } from './vh-boot-transition';
import { runAqGlassTransition } from './aq-motion';

const PACKS: Array<{ id: ThemePack; short: string; full: string }> = [
  { id: 'ef', short: 'EF 黃', full: 'Endfield（EF）' },
  { id: 'vh', short: 'VH 綠', full: 'Vectorheart（VH）' },
  { id: 'aq', short: 'AQ 藍', full: 'Aqua（AQ）' },
];

/**
 * 設定面板（齒輪）內的視覺主題切換器：EF、VH、AQ 三選一的膠囊。
 * 選好後顯示「確定套用」才會生效並播放各主題的轉場。
 */
export function ThemePackSwitch() {
  const [applied, setApplied] = useState<ThemePack>(getActiveThemePack);
  const [draft, setDraft] = useState<ThemePack>(getActiveThemePack);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const unsub = subscribeThemePack(p => {
      setApplied(p);
      setDraft(p);
    });
    return () => {
      unsub();
      cancelRef.current?.();
      cancelRef.current = null;
    };
  }, []);

  const dirty = draft !== applied;

  const commit = () => {
    if (!dirty || busy) return;
    const target = draft;
    setBusy(true);
    const doApply = () => applyThemePack(target, true);
    const onDone = () => {
      cancelRef.current = null;
      setBusy(false);
    };
    if (target === 'vh') {
      cancelRef.current = runCharRainThemeSwitch(doApply, onDone, m => {
        console.info(`[vh-tx] worst=${m.worstMs}ms riseWorst=${m.riseWorstMs}ms revealWorst=${m.revealWorstMs}ms postCommit=${m.postCommitMs}ms avg=${m.avgMs}ms commit=${m.commitMs}ms frames=${m.frames}`);
      });
    } else if (target === 'aq') {
      cancelRef.current = runAqGlassTransition(doApply, onDone);
    } else {
      cancelRef.current = runYellowSweepTransition(doApply, onDone);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (busy || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    e.preventDefault();
    const i = PACKS.findIndex(p => p.id === draft);
    const next = PACKS[(i + (e.key === 'ArrowRight' ? 1 : PACKS.length - 1)) % PACKS.length].id;
    setDraft(next);
    (e.currentTarget.querySelector(`[data-pack='${next}']`) as HTMLButtonElement | null)?.focus();
  };

  const draftName = PACKS.find(p => p.id === draft)?.full ?? '';

  return (
    <div className="tp-switch-box" data-theme-pack-switch="1">
      <div className="tp-switch-row">
        <div className="tp-seg" role="radiogroup" aria-label="切換介面主題" onKeyDown={onKeyDown}>
          {PACKS.map(p => (
            <button
              key={p.id}
              type="button"
              role="radio"
              data-pack={p.id}
              aria-checked={draft === p.id}
              tabIndex={draft === p.id ? 0 : -1}
              disabled={busy}
              onClick={() => setDraft(p.id)}
            >
              {p.short}
            </button>
          ))}
        </div>
      </div>
      {dirty && (
        <div className="tp-confirm-row" data-pending={draft}>
          <span className="tp-pending">待切換為 {draftName}</span>
          <div className="tp-actions">
            <button type="button" className="ghost tp-cancel" disabled={busy} onClick={() => setDraft(applied)}>取消</button>
            <button type="button" className="tp-apply" disabled={busy} onClick={commit}>
              {busy ? '套用中…' : '確定套用'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
