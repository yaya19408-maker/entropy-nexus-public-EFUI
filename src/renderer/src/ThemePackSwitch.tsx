import { useEffect, useRef, useState } from 'react';
import { isBuiltinThemePack, type BuiltinThemePack, type ThemePackInfo, type ThemePackPreview } from '../../shared/theme-pack';
import {
  applyCustomThemePayload,
  applyThemePack,
  getActiveThemePack,
  isCustomThemePack,
  subscribeThemePack,
  type ThemePack,
} from './theme-pack';
import { runCharRainThemeSwitch, runYellowSweepTransition } from './vh-boot-transition';
import { runAqGlassTransition } from './aq-motion';

const PACKS: Array<{ id: BuiltinThemePack; short: string; full: string }> = [
  { id: 'ef', short: 'EF 黃', full: 'Endfield（EF）' },
  { id: 'vh', short: 'VH 綠', full: 'Vectorheart（VH）' },
  { id: 'aq', short: 'AQ 藍', full: 'Aqua（AQ）' },
];

const cleanErr = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const fmtKb = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(2)} MB`);

/**
 * 設定面板（齒輪）內的視覺主題切換器：
 * - 上半：內建三套主題（EF、VH、AQ）膠囊切換。
 * - 下半：社群主題包（第一期，只在桌面版出現）— 匯入預覽、確認匯入、套用、移除、隨時回到 EF。
 */
export function ThemePackSwitch() {
  const [applied, setApplied] = useState<ThemePack>(getActiveThemePack);
  const [draft, setDraft] = useState<BuiltinThemePack>(() => (isBuiltinThemePack(applied) ? applied : 'ef'));
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  // 社群主題包狀態
  const hasPackApi = typeof window !== 'undefined' && typeof window.nexus?.themePackList === 'function';
  const [extItems, setExtItems] = useState<ThemePackInfo[]>([]);
  const [extErrors, setExtErrors] = useState<string[]>([]);
  const [extMsg, setExtMsg] = useState('');
  const [extErr, setExtErr] = useState('');
  const [extBusy, setExtBusy] = useState(false);
  const [preview, setPreview] = useState<ThemePackPreview | null>(null);

  useEffect(() => {
    const unsub = subscribeThemePack(p => {
      setApplied(p);
      setDraft(isBuiltinThemePack(p) ? p : 'ef');
    });
    return () => {
      unsub();
      cancelRef.current?.();
      cancelRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!hasPackApi) return;
    let alive = true;
    void window.nexus.themePackList?.().then(res => {
      if (!alive || !res) return;
      setExtItems(res.items);
      setExtErrors(res.errors);
    }).catch(e => { if (alive) setExtErr(cleanErr(e)); });
    return () => { alive = false; };
  }, [hasPackApi]);

  const dirty = isCustomThemePack(applied) ? true : draft !== applied;

  const commit = () => {
    if (!dirty || busy) return;
    const target = draft;
    setBusy(true);
    setExtErr('');
    setExtMsg('');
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

  const pickAndPreview = async () => {
    if (!hasPackApi || extBusy) return;
    setExtErr('');
    setExtMsg('');
    setPreview(null);
    try {
      const folder = await window.nexus.themePackPickFolder?.();
      if (!folder) return;
      setExtBusy(true);
      const pv = await window.nexus.themePackPreview?.(folder);
      if (pv) setPreview(pv);
    } catch (e) {
      setExtErr(cleanErr(e));
    } finally {
      setExtBusy(false);
    }
  };

  const confirmImport = async () => {
    if (!preview || extBusy) return;
    setExtBusy(true);
    setExtErr('');
    setExtMsg('');
    try {
      const res = await window.nexus.themePackImport?.(preview.folder);
      if (res) {
        setExtItems(res.list.items);
        setExtErrors(res.list.errors);
        setExtMsg(`已匯入社群主題「${res.item.name}」。`);
        setPreview(null);
      }
    } catch (e) {
      setExtErr(cleanErr(e));
    } finally {
      setExtBusy(false);
    }
  };

  const applyExt = async (id: string) => {
    if (extBusy) return;
    setExtBusy(true);
    setExtErr('');
    setExtMsg('');
    try {
      const payload = await window.nexus.themePackRead?.(id);
      if (!payload) throw new Error(`無法載入主題包「${id}」，已保留目前主題。`);
      applyCustomThemePayload(payload, true);
      if (payload.warnings.length) {
        setExtMsg(`已套用「${payload.name}」（有 ${payload.warnings.length} 項提醒）。`);
      } else {
        setExtMsg(`已套用「${payload.name}」。`);
      }
    } catch (e) {
      setExtErr(cleanErr(e));
    } finally {
      setExtBusy(false);
    }
  };

  const removeExt = async (id: string, name: string) => {
    if (extBusy) return;
    setExtBusy(true);
    setExtErr('');
    setExtMsg('');
    try {
      const res = await window.nexus.themePackRemove?.(id);
      if (res) {
        setExtItems(res.list.items);
        setExtErrors(res.list.errors);
        setExtMsg(`已移除「${name}」（已移到 themes/已移除/ 留底）。`);
      }
    } catch (e) {
      setExtErr(cleanErr(e));
    } finally {
      setExtBusy(false);
    }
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
              aria-checked={!isCustomThemePack(applied) ? draft === p.id : draft === p.id}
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
            {!isCustomThemePack(applied) && (
              <button type="button" className="ghost tp-cancel" disabled={busy} onClick={() => setDraft(isBuiltinThemePack(applied) ? applied : 'ef')}>取消</button>
            )}
            <button type="button" className="tp-apply" disabled={busy} onClick={commit}>
              {busy ? '套用中…' : '確定套用'}
            </button>
          </div>
        </div>
      )}

      {hasPackApi && (
        <div className="tp-ext-box" data-theme-ext-panel="1">
          <div className="tp-ext-head">
            <span className="tp-ext-title">社群主題包（EF 版面）</span>
            <div className="tp-ext-head-actions">
              {isCustomThemePack(applied) && (
                <button type="button" className="ghost tp-ext-reset" disabled={busy || extBusy} onClick={() => applyThemePack('ef', true)}>
                  回到 EF
                </button>
              )}
              <button type="button" className="ghost tp-ext-import-btn" disabled={extBusy} onClick={() => void pickAndPreview()}>
                匯入主題包資料夾…
              </button>
            </div>
          </div>
          <p className="remote-note tp-ext-note">外部主題包只換配色與背景圖（沿用 EF 版面），不會執行任何程式、不放寬 CSP。請自行確認來源與授權。</p>

          {extErr && <p className="remote-note warn tp-ext-err" role="alert">{extErr}</p>}
          {extMsg && <p className="remote-note tp-ext-msg">{extMsg}</p>}
          {extErrors.length > 0 && (
            <p className="remote-note warn tp-ext-err">已略過 {extErrors.length} 個異常主題包：{extErrors[0]}</p>
          )}

          {preview && (
            <div className="tp-ext-preview" data-theme-preview={preview.manifest.id}>
              <div className="tp-ext-pv-head">
                <b>{preview.manifest.name}</b>
                <span className="tp-ext-badge">社群主題 · 預覽</span>
                {preview.replaces && <span className="tp-ext-warn-tag">將覆蓋同 ID 舊版</span>}
              </div>
              <div className="tp-ext-pv-meta">
                <span>ID：<code>{preview.manifest.id}</code></span>
                <span>版本：{preview.manifest.version}</span>
                <span>作者：{preview.manifest.author}</span>
                <span>授權：{preview.manifest.license}</span>
                <span>總大小：{fmtKb(preview.totalBytes)}</span>
                <span>深色變數：{Object.keys(preview.manifest.dark).length} 個</span>
                <span>淺色變數：{Object.keys(preview.manifest.light).length} 個</span>
              </div>
              {preview.backgroundDataUrl && (
                <div className="tp-ext-pv-bg">
                  <img src={preview.backgroundDataUrl} alt="背景圖預覽" />
                </div>
              )}
              {preview.manifest.assets.length > 0 && (
                <div className="tp-ext-pv-assets">
                  {preview.manifest.assets.map(a => (
                    <div key={a.path}>素材 <code>{a.path}</code> · 來源：{a.source} · 授權：{a.license}</div>
                  ))}
                </div>
              )}
              {preview.warnings.length > 0 && (
                <ul className="tp-ext-pv-warns">
                  {preview.warnings.slice(0, 6).map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              )}
              <p className="remote-note">確認後只會複製 theme.json 與驗證過的點陣圖片，忽略資料夾內其他檔案。</p>
              <div className="tp-actions">
                <button type="button" className="ghost tp-ext-pv-cancel" disabled={extBusy} onClick={() => setPreview(null)}>取消</button>
                <button type="button" className="tp-apply tp-ext-pv-confirm" disabled={extBusy} onClick={() => void confirmImport()}>確認匯入</button>
              </div>
            </div>
          )}

          {extItems.length === 0 ? (
            <p className="remote-note tp-ext-empty">尚未安裝社群主題包。</p>
          ) : (
            <div className="tp-ext-list">
              {extItems.map(item => {
                const active = applied === item.id;
                return (
                  <div key={item.id} className={`tp-ext-item ${active ? 'on' : ''}`} data-custom-item={item.id}>
                    <div className="tp-ext-info">
                      <div className="tp-ext-name-row">
                        <b>{item.name}</b>
                        <span className="tp-ext-badge">社群主題</span>
                        {active && <span className="tp-ext-active-tag">使用中</span>}
                      </div>
                      <div className="tp-ext-sub">
                        {item.author} · {item.license} · v{item.version}
                        {item.hasBackground ? ' · 含背景圖' : ''}
                      </div>
                    </div>
                    <div className="tp-ext-item-actions">
                      <button
                        type="button"
                        className={active ? 'ghost' : 'tp-apply'}
                        disabled={active || extBusy}
                        onClick={() => void applyExt(item.id)}
                      >
                        {active ? '已套用' : '套用'}
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={active || extBusy}
                        title={active ? '使用中的主題包不可移除，請先切回內建主題' : '移除主題包（會移到 themes/已移除/ 留底）'}
                        onClick={() => void removeExt(item.id, item.name)}
                      >
                        移除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
