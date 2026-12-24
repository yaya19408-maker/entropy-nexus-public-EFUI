import { useCallback, useEffect, useRef, useState } from 'react';
import type { UpdateInfo } from '../../../shared/update';
import iconDark from './en-app-icon-dark.svg';
import iconLight from './en-app-icon-light.svg';
import './update-prompt.css';

export interface UpdatePromptProps {
  info: UpdateInfo;
  busy: string[];
  onLater: () => void;
  /** 選填：外部控制離場動畫（later = 快門收合；go = 黃幕掃入銜接 UpdateScreen） */
  leaving?: 'later' | 'go' | null;
}

const LATER_EXIT_MS = 190;

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 畫面正中央的程式內更新提示視窗（Endfield 工業戰術面板重設計版）。
 * - 「更新」按鈕保留 data-update-confirm 且不阻斷冒泡／預設行為，由 preload 監聽 isTrusted 點擊後啟動更新。
 * - 黃幕只由外部的 leaving='go' 啟動:主行程確認開始更新才會給,假的點擊不會讓畫面停在全黃。
 * - 預設焦點停在「稍後」，避免誤觸更新；支援 Tab 循環與 Esc 關閉（等同「稍後」）。
 * - 沒有節點在執行時（busy.length === 0），不顯示中斷提醒。
 */
export function UpdatePrompt({ info, busy, onLater, leaving = null }: UpdatePromptProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const laterRef = useRef<HTMLButtonElement>(null);
  const goRef = useRef<HTMLButtonElement>(null);
  const laterTimerRef = useRef<number | null>(null);
  const [localExit, setLocalExit] = useState<'later' | null>(null);
  const exitState = leaving ?? localExit;

  // 用 ref 讀最新的值,triggerLater 固定不變:否則每次重畫都會重跑下面的 effect,清掉關閉計時、並把焦點搶回「稍後」
  const latest = useRef({ onLater, exitState });
  latest.current = { onLater, exitState };
  const triggerLater = useCallback(() => {
    if (latest.current.exitState || laterTimerRef.current !== null) return;
    if (prefersReducedMotion()) {
      latest.current.onLater();
      return;
    }
    setLocalExit('later');
    laterTimerRef.current = window.setTimeout(() => latest.current.onLater(), LATER_EXIT_MS);
  }, []);

  useEffect(() => {
    laterRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        triggerLater();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = [laterRef.current, goRef.current].filter((el): el is HTMLButtonElement => !!el);
        if (focusables.length < 2) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (laterTimerRef.current !== null) window.clearTimeout(laterTimerRef.current);
    };
  }, [triggerLater]);

  const names = busy.length > 3 ? `${busy.slice(0, 3).join('、')} 等` : busy.join('、');
  const backClass = [
    'updp-back',
    exitState === 'later' ? 'is-later' : '',
    exitState === 'go' ? 'is-updating' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={backClass}>
      <div className="updp-frame" ref={frameRef}>
        {/* 四角戰術瞄準括號 */}
        <span className="updp-bracket tl" aria-hidden />
        <span className="updp-bracket tr" aria-hidden />
        <span className="updp-bracket bl" aria-hidden />
        <span className="updp-bracket br" aria-hidden />

        <section
          className="updp"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="updp-t"
          aria-describedby="updp-n"
        >
          {/* 左側遙測主軸：品牌標誌、大型 build 躍遷、刻度尺 */}
          <aside className="updp-spine">
            <svg className="updp-contour" viewBox="0 0 220 420" preserveAspectRatio="xMidYMid slice" fill="none">
              <polygon points="40,12 180,12 216,48 216,220 180,256 40,256 4,220 4,48" stroke="currentColor" strokeWidth="1" />
              <polygon points="58,42 162,42 192,72 192,198 162,228 58,228 28,198 28,72" stroke="currentColor" strokeWidth="1" />
              <polygon points="78,74 142,74 166,98 166,174 142,198 78,198 54,174 54,98" stroke="currentColor" strokeWidth="1" />
              <line x1="0" y1="292" x2="220" y2="292" stroke="currentColor" strokeWidth="1" strokeDasharray="3 5" />
              <line x1="110" y1="0" x2="110" y2="420" stroke="currentColor" strokeWidth="1" strokeDasharray="2 8" />
            </svg>
            <span className="updp-spine-lock" />

            <div className="updp-brand">
              <span className="updp-icon-box">
                <img className="updp-icon-dark" src={iconDark} alt="" draggable={false} />
                <img className="updp-icon-light" src={iconLight} alt="" draggable={false} />
              </span>
              <div className="updp-brand-txt">
                <b>ENTROPY</b>
                <span>NEXUS</span>
              </div>
            </div>

            <div className="updp-build">
              <span className="updp-ver-tag">v{info.version}</span>
              <span className="updp-build-tag">目前</span>
              <span className="updp-build-from">{info.fromLabel}</span>
              <span className="updp-build-arrow">
                <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M2 5l5 5 5-5" />
                </svg>
                <i />
              </span>
              <span className="updp-build-tag new">新版</span>
              <strong className="updp-build-to">{info.toLabel.split(' ').map(t => <span key={t}>{t}</span>)}</strong>
            </div>

            <div className="updp-ruler">
              <i className="maj" /><i /><i /><i /><i className="maj" />
              <i /><i /><i /><i /><i className="maj" />
              <i /><i /><i /><i /><i className="maj" />
            </div>
          </aside>

          {/* 右側主要內容與操作列 */}
          <div className="updp-main">
            <header className="updp-head">
              <div className="updp-eyebrow" aria-hidden>
                <span className="dot" />
                <span>EN-SYS // UPDATE</span>
                <span className="hatch" />
              </div>
              <h2 id="updp-t">目前有新版本，請點擊更新</h2>
            </header>

            <div className="updp-body">
              <div className="updp-sec-head">
                <h3>這次更新</h3>
                <i aria-hidden />
              </div>
              <ul id="updp-n" className="updp-notes">
                {info.notes.map((n, i) => (
                  <li key={`${i}-${n}`}>
                    <span className="idx" aria-hidden>{String(i + 1).padStart(2, '0')}</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            </div>

            {busy.length > 0 && (
              <div className="updp-warn-slot">
                <p className="updp-warn" role="status">
                  <svg className="updp-warn-ico" viewBox="0 0 18 18" fill="none" aria-hidden>
                    <polygon points="9,1.4 16.6,9 9,16.6 1.4,9" stroke="currentColor" strokeWidth="1.7" />
                    <path d="M9 5.3v4.4" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
                    <rect x="8" y="11.4" width="2" height="2" fill="currentColor" />
                  </svg>
                  <span className="updp-warn-txt">
                    <strong>更新會中斷 {busy.length} 個執行中的節點</strong>
                    <span>{names}（重開後可接續原對話）</span>
                  </span>
                </p>
              </div>
            )}

            <footer className="updp-foot">
              <button ref={laterRef} type="button" className="updp-later" onClick={triggerLater}>
                稍後
              </button>
              <button
                ref={goRef}
                type="button"
                className="updp-go"
                data-update-confirm
              >
                <span>更新</span>
                <svg className="updp-go-chev" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
                  <path d="M4.5 2.5L9.5 7l-5 4.5" />
                </svg>
              </button>
            </footer>
          </div>
        </section>
      </div>

      {/* 黃幕掃入層：點擊「更新」時由左向右掃滿，無縫銜接 UpdateScreen.tsx 的 #F5DF00 */}
      <div className="updp-curtain" aria-hidden />
    </div>
  );
}
