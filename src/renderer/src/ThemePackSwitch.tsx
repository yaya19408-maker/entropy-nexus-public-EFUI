import { useEffect, useRef, useState } from 'react';
import { applyThemePack, getActiveThemePack, subscribeThemePack, type ThemePack } from './theme-pack';
import { runCharRainThemeSwitch, runYellowSweepTransition } from './vh-boot-transition';

/**
 * 設定面板（齒輪）內的視覺主題切換器：
 * - 軌道為 EF 黃（#F5DF00）→ VH 綠（#38F2A6）漸層
 * - 切換後先保留為待套用草稿，並顯示「確定套用」按鈕；按下才會真正切換
 *   - EF → VH：由下往上的字元雨轉場（失敗退回 VH 方柱備援畫面）
 *   - VH → EF：現行黃幕左→右掃掠轉場（失敗退回 EF 黃底備援畫面）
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
      ? runCharRainThemeSwitch(doApply, onDone)
      : runYellowSweepTransition(doApply, onDone);
  };

  return (
    <div className="tp-switch-box" data-theme-pack-switch="1">
      <div className="tp-switch-row">
        <span className={`tp-lbl ${draft === 'ef' ? 'on' : ''}`}>EF 黃</span>
        <button
          type="button"
          role="switch"
          aria-checked={draft === 'vh'}
          aria-label="切換介面主題：EF（黃）或 VH（綠）"
          className={`tp-track ${draft === 'vh' ? 'is-vh' : 'is-ef'}`}
          disabled={busy}
          onClick={() => setDraft(d => (d === 'ef' ? 'vh' : 'ef'))}
        >
          <span className="tp-thumb" aria-hidden="true" />
        </button>
        <span className={`tp-lbl ${draft === 'vh' ? 'on' : ''}`}>VH 綠</span>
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
