import { useCallback, useEffect, useRef, useState } from 'react';
import { createVhBootEngine, VH_BOOT_DUR, VH_BOOT_HOLD_END, VH_BOOT_STEPS, type VhBootEngine } from './vh-boot-engine';
import { buildRainCols, paintDomTextToSnapshot, renderRainFrame, type RainCol } from './vh-boot-transition';
import { prefersReducedMotion } from './theme-pack';

const KEY = 'nexus.booted';
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const easeOutQuart = (t: number) => 1 - Math.pow(1 - clamp(t), 4);
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp(t), 5);
const easeInOutCubic = (t: number) => {
  t = clamp(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

/**
 * VH（Vectorheart）開場動畫：
 * - 右側非對稱 3D 幾何碎片（黃／萊姆／藍灰／墨）+ WebGL2 Topography 等高線地形
 * - 退場：由下往上的字元雨（退場前先等待 document.fonts.ready，並以真實計算樣式與矩陣繪製 DOM 文字快照，修正字型／字距／位置跳動）
 * - WebGL2 不可用時自動退回 CSS 等高線漸層背景，仍正常顯示文字、進度與字元雨退場
 */
export function VhBoot({ onDone }: { onDone: () => void }) {
  const hostRef = useRef<HTMLElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const txCanvasRef = useRef<HTMLCanvasElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const edgeRef = useRef<HTMLDivElement>(null);
  const sloganRef = useRef<HTMLDivElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const lblRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  const line1Ref = useRef<HTMLElement>(null);
  const line2Ref = useRef<HTMLElement>(null);
  const underRef = useRef<HTMLDivElement>(null);

  const [noGl, setNoGl] = useState(false);
  const skippedRef = useRef(false);
  const startRef = useRef(0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const skip = useCallback(() => {
    if (skippedRef.current) return;
    const now = performance.now();
    if (now - startRef.current < VH_BOOT_HOLD_END) {
      startRef.current = now - VH_BOOT_HOLD_END;
    } else {
      skippedRef.current = true;
    }
  }, []);

  useEffect(() => {
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 寫入失敗不影響播映 */ }

    if (prefersReducedMotion()) {
      doneRef.current();
      return;
    }

    let engine: VhBootEngine | null = null;
    let glFailed = false;
    const liveCv = glCanvasRef.current;
    if (liveCv) {
      try {
        engine = createVhBootEngine(liveCv);
      } catch {
        glFailed = true;
        setNoGl(true);
      }
    } else {
      glFailed = true;
      setNoGl(true);
    }

    const onLost = () => {
      glFailed = true;
      setNoGl(true);
      try { engine?.dispose(); } catch { /* noop */ }
      engine = null;
    };
    liveCv?.addEventListener('webglcontextlost', onLost);

    let snapCanvas: HTMLCanvasElement | null = null;
    let rainCols: RainCol[] | null = null;
    let snapDpr = 1;
    let fontsReady = false;
    void (document.fonts?.ready ?? Promise.resolve()).then(() => { fontsReady = true; }).catch(() => { fontsReady = true; });
    const fontWaitCap = window.setTimeout(() => { fontsReady = true; }, 250);

    if (engine && !glFailed) {
      try {
        const initLight = document.documentElement.dataset.theme === 'light' ? 1 : 0;
        engine.render(0, 0, initLight, true);
      } catch {
        glFailed = true;
        setNoGl(true);
      }
    }

    let raf = 0;
    let alive = true;
    // 在著色器編譯與首幀暖機後才開始計時，並限制單幀 dt，避免低階顯示卡或軟體繪圖跳過整個開場
    let elapsed = 0;
    let lastNow = performance.now();
    startRef.current = lastNow;

    const finish = () => {
      if (!alive) return;
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(fontWaitCap);
      liveCv?.removeEventListener('webglcontextlost', onLost);
      try { engine?.dispose(); } catch { /* noop */ }
      engine = null;
      snapCanvas = null;
      rainCols = null;
      doneRef.current();
    };

    const ensureSnapshot = () => {
      const txCv = txCanvasRef.current;
      const host = hostRef.current;
      const content = contentRef.current;
      if (!txCv || !host || !content) return;
      if (snapCanvas) return;

      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      snapDpr = dpr;
      const w = Math.max(1, Math.round(window.innerWidth * dpr));
      const h = Math.max(1, Math.round(window.innerHeight * dpr));
      txCv.width = w;
      txCv.height = h;

      const snap = document.createElement('canvas');
      snap.width = w;
      snap.height = h;
      const sctx = snap.getContext('2d');
      if (!sctx) return;

      const isLight = document.documentElement.dataset.theme === 'light';
      if (!glFailed && engine && liveCv && liveCv.width > 0 && liveCv.height > 0) {
        engine.render(VH_BOOT_HOLD_END, 1.0, isLight ? 1 : 0, true);
        sctx.drawImage(liveCv, 0, 0, w, h);
      } else {
        sctx.fillStyle = isLight ? '#F6F8F7' : '#141817';
        sctx.fillRect(0, 0, w, h);
      }
      // 完整複製 live DOM 的 fontStyle/weight/letterSpacing/textTransform、多層 textShadow 光暈與旋轉矩陣
      paintDomTextToSnapshot(sctx, content, dpr);
      snapCanvas = snap;
      rainCols = buildRainCols(Math.ceil(w / Math.round(12 * dpr)), 2026101);
    };

    const tick = (now: number) => {
      if (!alive) return;
      const dt = Math.min(80, Math.max(0, now - lastNow));
      lastNow = now;
      if (skippedRef.current) elapsed = VH_BOOT_DUR;
      else if (startRef.current <= lastNow - VH_BOOT_HOLD_END && elapsed < VH_BOOT_HOLD_END) elapsed = VH_BOOT_HOLD_END;
      else elapsed = Math.min(VH_BOOT_DUR, elapsed + dt);
      const isLight = document.documentElement.dataset.theme === 'light';
      const pSmooth = clamp((elapsed - 40) / 2060);
      const pTarget = pSmooth * 100;
      let pctVal = 0;
      for (const s of VH_BOOT_STEPS) { if (s <= pTarget + 0.001) pctVal = s; }
      if (pSmooth >= 1) pctVal = 100;
      const ready = pctVal >= 100;

      if (pctRef.current) pctRef.current.textContent = String(pctVal).padStart(2, '0');
      if (lblRef.current) {
        lblRef.current.textContent = ready ? 'READY' : 'LOADING';
        lblRef.current.classList.toggle('is-ready', ready);
      }
      if (edgeRef.current) edgeRef.current.style.transform = `scaleY(${easeOutQuart(clamp(elapsed / 520))})`;
      if (sloganRef.current) sloganRef.current.style.opacity = String(0.85 * clamp((elapsed - 120) / 360));
      const cE = easeOutQuint(clamp((elapsed - 1380) / 480));
      if (chipRef.current) chipRef.current.style.transform = `translateX(${(cE - 1) * 108}%)`;
      const l1E = easeOutQuint(clamp((elapsed - 1480) / 560));
      const l2E = easeOutQuint(clamp((elapsed - 1600) / 560));
      if (line1Ref.current) line1Ref.current.style.transform = `translateY(${(1 - l1E) * 108}%) skewX(${(1 - l1E) * -14}deg)`;
      if (line2Ref.current) line2Ref.current.style.transform = `translateY(${(1 - l2E) * 108}%) skewX(${(1 - l2E) * -14}deg)`;
      if (underRef.current) underRef.current.style.transform = `scaleX(${easeInOutCubic(clamp((elapsed - 1960) / 480))}) skewX(-10deg)`;

      const txCv = txCanvasRef.current;
      const content = contentRef.current;
      const host = hostRef.current;

      if (elapsed <= VH_BOOT_HOLD_END || (!fontsReady && elapsed < VH_BOOT_HOLD_END + 250)) {
        if (!glFailed && engine) engine.render(Math.min(elapsed, VH_BOOT_HOLD_END), pSmooth, isLight ? 1 : 0, true);
        if (txCv) txCv.classList.remove('on');
        if (liveCv) liveCv.style.visibility = 'visible';
        if (content) content.style.visibility = 'visible';
        if (host) host.style.background = '';
      } else {
        ensureSnapshot();
        if (liveCv) liveCv.style.visibility = 'hidden';
        if (content) content.style.visibility = 'hidden';
        if (host) host.style.background = 'transparent';
        if (txCv && rainCols) {
          txCv.classList.add('on');
          const ctx = txCv.getContext('2d');
          if (ctx) {
            const q = clamp((elapsed - VH_BOOT_HOLD_END) / (VH_BOOT_DUR - VH_BOOT_HOLD_END), 0, 1);
            renderRainFrame(ctx, txCv.width, txCv.height, rainCols, snapDpr, q, isLight, Math.floor((elapsed - VH_BOOT_HOLD_END) / 50), snapCanvas);
          }
        }
      }

      if (elapsed >= VH_BOOT_DUR) { finish(); return; }
      raf = requestAnimationFrame(tick);
    };

    const onKey = () => skip();
    window.addEventListener('keydown', onKey);
    raf = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('keydown', onKey);
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(fontWaitCap);
      liveCv?.removeEventListener('webglcontextlost', onLost);
      try { engine?.dispose(); } catch { /* noop */ }
      engine = null;
      snapCanvas = null;
      rainCols = null;
    };
  }, [skip]);

  return (
    <section ref={hostRef} className={`vh-boot ${noGl ? 'no-gl' : ''}`} onClick={skip} aria-label="開場動畫">
      {!noGl && <canvas ref={glCanvasRef} className="vh-boot-gl" />}
      {noGl && <div className="vh-boot-fb" aria-hidden="true" />}
      <div ref={contentRef} className="vh-boot-content">
        <div ref={edgeRef} className="vh-boot-edge-bar" data-snap="edge" />
        <div ref={sloganRef} className="vh-boot-slogan" data-snap-text="slogan">THE CODE MUST GROW</div>
        <div className="vh-boot-meter">
          <div className="vh-boot-pct">
            <span ref={pctRef} data-snap-text="pct">00</span>
            <small data-snap-text="unit">%</small>
          </div>
          <div ref={lblRef} className="vh-boot-lbl" data-snap-text="lbl">LOADING</div>
        </div>
        <div className="vh-boot-mark-wrap">
          <div className="vh-boot-chip-mask">
            <span ref={chipRef} className="vh-boot-chip" data-snap="chip" data-snap-text="chip">EN</span>
          </div>
          <div className="vh-boot-word">
            <span className="vh-mask"><i ref={line1Ref} data-snap-text="l1">ENTROPY</i></span>
            <span className="vh-mask vh-line2"><i ref={line2Ref} data-snap-text="l2">NEXUS</i></span>
          </div>
          <div ref={underRef} className="vh-boot-under" data-snap="under" />
        </div>
        <div className="vh-boot-skip" data-snap-text="skip">點一下或按任一鍵略過</div>
      </div>
      <canvas ref={txCanvasRef} className="vh-boot-tx" aria-hidden="true" />
    </section>
  );
}
