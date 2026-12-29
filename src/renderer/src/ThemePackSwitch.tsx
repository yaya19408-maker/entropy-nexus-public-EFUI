import { useEffect, useRef, useState } from 'react';
import { applyThemePack, getActiveThemePack, subscribeThemePack, type ThemePack } from './theme-pack';
import { runCharRainThemeSwitch, runYellowSweepTransition } from './vh-boot-transition';

/**
 * 設定面板（齒輪）內的視覺主題切換器：
 * - 與右上角深淺色開關同款膠囊 toggle（圓滑鈕），軌道為 EF 黃（#F5DF00）→ VH 綠（#38F2A6）漸層
 * - 無左右文字標籤、無標題列右側目前值；切換後顯示「確定套用」才會生效並播放轉場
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
    cancelRef.current = target === 'vh'
      ? runCharRainThemeSwitch(doApply, onDone, m => {
          console.info(`[vh-tx] worst=${m.worstMs}ms riseWorst=${m.riseWorstMs}ms revealWorst=${m.revealWorstMs}ms postCommit=${m.postCommitMs}ms avg=${m.avgMs}ms commit=${m.commitMs}ms frames=${m.frames}`);
        })
      : runYellowSweepTransition(doApply, onDone);
  };

  return (
    <div className="tp-switch-box" data-theme-pack-switch="1">
      <div className="tp-switch-row">
        <button
          type="button"
          role="switch"
          aria-checked={draft === 'vh'}
          aria-label="切換介面主題"
          className={`tp-track ${draft === 'vh' ? 'is-vh' : 'is-ef'}`}
          disabled={busy}
          onClick={() => setDraft(d => (d === 'ef' ? 'vh' : 'ef'))}
        >
          <span className="tp-thumb" aria-hidden="true" />
        </button>
      </div>
      {dirty && (
        <div className="tp-confirm-row">
          <span className="tp-pending">待切換為 {draft === 'vh' ? 'Vectorheart（VH）' : 'Endfield（EF）'}</span>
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
