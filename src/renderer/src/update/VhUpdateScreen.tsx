import { useEffect, useRef, useState } from 'react';
import { createVhUpdateEngine, type VhUpdateEngine } from '../vh-boot-engine';
import { prefersReducedMotion } from '../theme-pack';
import type { UpdateInfo, UpdateState } from '../../../shared/update';

/**
 * VH（Vectorheart）更新畫面：
 * - WebGL2 綠色立體透視方柱 + 定案 Glow Mode 1（柔光版，靜態 CSS 徑向漸層，零每影格模糊）
 * - WebGL2 不可用時自動退回純 CSS 漸層方柱背景
 * - 底部保留進度條與右側版本資訊（目前 → 新版）
 */
export function VhUpdateScreen({ state, info, pct, stageTitle, bad, motion, onReady }: {
  state: UpdateState;
  info: UpdateInfo;
  pct: number;
  stageTitle: string | undefined;
  bad: boolean;
  motion: 'enter' | 'still' | 'leave';
  onReady?: () => void;
}) {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const [noGl, setNoGl] = useState(false);

  useEffect(() => {
    const cv = cvRef.current;
    let engine: VhUpdateEngine | null = null;
    let failed = false;
    if (cv) {
      try {
        engine = createVhUpdateEngine(cv);
      } catch {
        failed = true;
        setNoGl(true);
      }
    } else {
      failed = true;
      setNoGl(true);
    }

    const onLost = () => {
      failed = true;
      setNoGl(true);
      try { engine?.dispose(); } catch { /* noop */ }
      engine = null;
    };
    cv?.addEventListener('webglcontextlost', onLost);

    if (!failed && engine) {
      engine.render(1200, 0.5);
    }
    const rafReady = requestAnimationFrame(() => requestAnimationFrame(() => readyRef.current?.()));

    if (failed || !engine || prefersReducedMotion()) {
      return () => {
        cancelAnimationFrame(rafReady);
        cv?.removeEventListener('webglcontextlost', onLost);
        try { engine?.dispose(); } catch { /* noop */ }
      };
    }

    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const elapsed = now - t0;
      const pulse = 0.5 + 0.5 * Math.sin(elapsed / 520);
      engine?.render(elapsed, pulse);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafReady);
      cancelAnimationFrame(raf);
      cv?.removeEventListener('webglcontextlost', onLost);
      try { engine?.dispose(); } catch { /* noop */ }
      engine = null;
    };
  }, []);

  return (
    <div
      className={`vh-upd upd upd-${motion} ${bad ? 'bad' : ''} ${state.phase === 'restored' ? 'restored' : ''}`}
      role="dialog"
      aria-label="Entropy Nexus 更新"
    >
      {!noGl && <canvas ref={cvRef} className="vh-upd-gl" />}
      {noGl && <div className="vh-upd-fb" aria-hidden="true" />}
      <div className="vh-upd-glow" aria-hidden="true" />
      <div className="vh-upd-scrim-top" aria-hidden="true" />
      <div className="vh-upd-scrim-bot" aria-hidden="true" />
      <header className="vh-upd-top">
        <span className="vh-upd-mark">EN</span>
        <span className="vh-upd-title">ENTROPY NEXUS</span>
      </header>
      <footer className="vh-upd-dock">
        <div className="vh-upd-row">
          <div className="vh-upd-pct-wrap">
            {state.phase !== 'restored' && <div className="vh-upd-pct"><b>{pct}</b><small>%</small></div>}
            <strong className="vh-upd-step" aria-live="polite">{stageTitle}</strong>
          </div>
          <p className="vh-upd-ver">版本 {info.version}<span>目前<b>{info.fromLabel}</b></span><em>→</em><span>新版<b>{info.toLabel}</b></span></p>
        </div>
        <div className="vh-upd-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="vh-upd-fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
        </div>
      </footer>
    </div>
  );
}
