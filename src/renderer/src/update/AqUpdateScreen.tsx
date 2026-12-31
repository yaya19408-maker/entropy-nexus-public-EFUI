import { useEffect, useRef, useState } from 'react';
import darkVideo from '../assets/aq-update-dark.mp4';
import lightVideo from '../assets/aq-update-light.mp4';
import type { UpdateInfo, UpdateState } from '../../../shared/update';

/** 更新影片 101 格（0% 到 100% 各一格），30 fps */
const FPS = 30;

/**
 * AQ（Aqua）更新畫面：一支 Blender 算的玻璃爆發影片，依進度定格到對應的那一格；
 * 失敗或還原時畫面轉灰。資訊放在右下的玻璃卡。
 */
export function AqUpdateScreen({ state, info, pct, stageTitle, bad, motion, onReady }: {
  state: UpdateState;
  info: UpdateInfo;
  pct: number;
  stageTitle: string | undefined;
  bad: boolean;
  motion: 'enter' | 'still' | 'leave';
  onReady?: () => void;
}) {
  const [isLight] = useState(() => document.documentElement.dataset.theme === 'light');
  const vidRef = useRef<HTMLVideoElement>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const pctRef = useRef(pct);
  pctRef.current = pct;

  const seek = () => {
    const v = vidRef.current;
    if (!v || v.readyState < 1 || v.seeking) return;
    const t = Math.max(0, Math.min(100, pctRef.current)) / FPS + 0.5 / FPS;
    if (Math.abs(v.currentTime - t) > 0.012) {
      try { v.currentTime = t; } catch { /* 還沒載入完成，等 loadeddata 再定位 */ }
    }
  };

  useEffect(() => {
    const v = vidRef.current;
    let done = false;
    const ready = () => {
      if (done) return;
      done = true;
      requestAnimationFrame(() => requestAnimationFrame(() => readyRef.current?.()));
    };
    if (!v) { ready(); return; }
    v.pause();
    const onLoaded = () => { seek(); };
    const onSeeked = () => { ready(); seek(); };
    v.addEventListener('loadeddata', onLoaded);
    v.addEventListener('seeked', onSeeked);
    v.addEventListener('error', ready);
    const cap = window.setTimeout(ready, 1500);
    seek();
    return () => {
      window.clearTimeout(cap);
      v.removeEventListener('loadeddata', onLoaded);
      v.removeEventListener('seeked', onSeeked);
      v.removeEventListener('error', ready);
    };
  }, []);

  useEffect(() => { seek(); }, [pct]);

  const restored = state.phase === 'restored';
  return (
    <div className={`aq-upd aq-upd-${motion} ${isLight ? 'is-light' : 'is-dark'} ${bad ? 'bad' : ''} ${restored ? 'restored' : ''}`} role="dialog" aria-label="Entropy Nexus 更新">
      <video ref={vidRef} className="aq-upd-video" src={isLight ? lightVideo : darkVideo} muted playsInline preload="auto" disablePictureInPicture aria-hidden="true" />
      <div className="aq-upd-veil" aria-hidden="true" />
      <header className="aq-upd-top">
        <span className="aq-orb aq-upd-mark">EN</span>
        <span className="aq-upd-title">ENTROPY NEXUS</span>
      </header>
      <section className="aq-upd-card">
        <div className="aq-upd-row">
          {!restored && <div className="aq-upd-pct"><b>{pct}</b><small>%</small></div>}
          <strong className="aq-upd-step" aria-live="polite">{stageTitle}</strong>
        </div>
        <div className="aq-upd-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
        </div>
        <p className="aq-upd-ver">版本 {info.version}<span>目前 <b>{info.fromLabel}</b></span><em>→</em><span>新版 <b>{info.toLabel}</b></span></p>
      </section>
    </div>
  );
}
