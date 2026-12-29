import { useCallback, useEffect, useRef, useState } from 'react';
import { createVhBootEngine, VH_BOOT_DUR, VH_BOOT_HOLD_END, VH_BOOT_STEPS, type VhBootEngine } from './vh-boot-engine';
import { createRibbonEngine, type RibbonEngine } from './vh-boot-ribbon-engine';
import { buildRainCols, paintDomTextToSnapshot, renderRainFrame, type RainCol } from './vh-boot-transition';
import { prefersReducedMotion } from './theme-pack';

const KEY = 'nexus.booted';
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const easeOutQuart = (t: number) => 1 - Math.pow(1 - clamp(t), 4);
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp(t), 5);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp(t), 3);
const easeInOutCubic = (t: number) => {
  t = clamp(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

/** 深色流線開場背景：低透明度翠綠等高線 SVG（零陰影、零外部圖檔） */
function ContourSvg() {
  return (
    <svg className="vh-sl-contour" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="vhSlGrid" width="96" height="96" patternUnits="userSpaceOnUse">
          <path d="M96 0H0V96" fill="none" stroke="rgba(255,255,255,0.045)" strokeWidth="1" />
          <path d="M91 0H101M0 91V101" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
          <path d="M-5 0H5M0 -5V5" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="1440" height="900" fill="url(#vhSlGrid)" />
      <g fill="none" stroke="rgba(45, 168, 132, 0.16)" strokeWidth="1.2">
        <path d="M-40 620 C 160 540, 260 360, 440 340 S 760 440, 960 320 S 1260 120, 1480 180" />
        <path d="M-40 680 C 180 600, 300 420, 480 390 S 800 500, 1000 370 S 1290 190, 1480 240" />
        <path d="M-40 740 C 200 660, 340 480, 520 440 S 840 560, 1040 420 S 1320 260, 1480 310" />
        <path d="M-40 800 C 220 720, 380 540, 560 490 S 880 620, 1080 470 S 1350 330, 1480 380" />
        <path d="M220 -40 C 310 140, 520 180, 660 120 S 940 -10, 1180 60" />
        <path d="M300 -40 C 390 120, 570 150, 710 90 S 980 -30, 1240 40" />
        <path d="M480 940 C 640 790, 860 760, 1080 820 S 1340 680, 1490 640" />
        <path d="M560 940 C 710 830, 900 810, 1120 860 S 1370 740, 1490 710" />
        <path d="M880 180 C 990 110, 1140 120, 1230 220 S 1260 410, 1120 460 S 880 420, 850 300 Z" />
        <path d="M930 210 C 1010 160, 1120 170, 1180 245 S 1200 380, 1100 415 S 925 385, 905 295 Z" />
        <path d="M980 245 C 1030 210, 1095 220, 1135 268 S 1145 350, 1085 370 S 975 350, 965 295 Z" />
      </g>
    </svg>
  );
}

/** 將深色流線開場 WebGL 緞帶以與 CSS 相同的左側漸層遮罩繪入快照畫布 */
function drawMaskedRibbonToSnapshot(
  sctx: CanvasRenderingContext2D,
  ribbonCv: HTMLCanvasElement,
  w: number,
  h: number,
): void {
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const octx = off.getContext('2d');
  if (!octx) return;
  octx.drawImage(ribbonCv, 0, 0, w, h);
  octx.globalCompositeOperation = 'destination-in';
  const grad = octx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0.0, 'rgba(0,0,0,0)');
  grad.addColorStop(0.22, 'rgba(0,0,0,0)');
  grad.addColorStop(0.36, 'rgba(0,0,0,0.35)');
  grad.addColorStop(0.52, 'rgba(0,0,0,1)');
  grad.addColorStop(1.0, 'rgba(0,0,0,1)');
  octx.fillStyle = grad;
  octx.fillRect(0, 0, w, h);
  sctx.drawImage(off, 0, 0);
}

/** 在深色流線快照底層補上技術方格與十字準星 */
function drawStreamlineBackdrop(sctx: CanvasRenderingContext2D, w: number, h: number, dpr: number): void {
  sctx.fillStyle = '#111415';
  sctx.fillRect(0, 0, w, h);
  const step = Math.round(96 * dpr);
  sctx.strokeStyle = 'rgba(255,255,255,0.045)';
  sctx.lineWidth = Math.max(1, dpr * 0.8);
  sctx.beginPath();
  for (let x = 0; x <= w; x += step) { sctx.moveTo(x + 0.5, 0); sctx.lineTo(x + 0.5, h); }
  for (let y = 0; y <= h; y += step) { sctx.moveTo(0, y + 0.5); sctx.lineTo(w, y + 0.5); }
  sctx.stroke();

  const arm = Math.round(4.5 * dpr);
  sctx.strokeStyle = 'rgba(255,255,255,0.22)';
  sctx.beginPath();
  for (let x = step; x < w; x += step) {
    for (let y = step; y < h; y += step) {
      sctx.moveTo(x - arm, y + 0.5); sctx.lineTo(x + arm, y + 0.5);
      sctx.moveTo(x + 0.5, y - arm); sctx.lineTo(x + 0.5, y + arm);
    }
  }
  sctx.stroke();
}

/**
 * VH（Vectorheart）開場動畫：
 * - 深色模式：依 splash_streamline_spec.md 重做（#111415 網格十字準星等高線 + WebGL2 動態流線玻璃緞帶
 *   + 零圓角零陰影 + 100% READY 停幀停止 rAF + 退場 180ms 內淡出 READY 銜接字元雨）
 * - 淺色模式：規格書未定義，維持既有 v1.14.0 版面（保留 % 光暈、快照與無白底條修正）
 */
export function VhBoot({ onDone }: { onDone: () => void }) {
  const isLightInit = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  const [streamline] = useState(!isLightInit);

  const hostRef = useRef<HTMLElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const txCanvasRef = useRef<HTMLCanvasElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const edgeRef = useRef<HTMLDivElement>(null);
  const sloganRef = useRef<HTMLDivElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const lblRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  const line1Ref = useRef<HTMLElement>(null);
  const line2Ref = useRef<HTMLElement>(null);
  const underRef = useRef<HTMLDivElement>(null);
  const progFillRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<HTMLDivElement>(null);

  const [noGl, setNoGl] = useState(false);
  const skippedRef = useRef(false);
  const startRef = useRef(0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const skip = useCallback(() => {
    if (skippedRef.current) return;
    skippedRef.current = true;
  }, []);

  useEffect(() => {
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 寫入失敗不影響播映 */ }

    if (prefersReducedMotion()) {
      doneRef.current();
      return;
    }

    const liveCv = glCanvasRef.current;
    let legacyEngine: VhBootEngine | null = null;
    let ribbonEngine: RibbonEngine | null = null;
    let glFailed = false;

    if (liveCv) {
      try {
        if (streamline) ribbonEngine = createRibbonEngine(liveCv);
        else legacyEngine = createVhBootEngine(liveCv);
      } catch {
        glFailed = true;
        setNoGl(true);
      }
    } else {
      glFailed = true;
      setNoGl(true);
    }

    const disposeEngines = () => {
      try { ribbonEngine?.dispose(); } catch { /* noop */ }
      try { legacyEngine?.dispose(); } catch { /* noop */ }
      ribbonEngine = null;
      legacyEngine = null;
    };

    const onLost = () => {
      glFailed = true;
      setNoGl(true);
      disposeEngines();
    };
    liveCv?.addEventListener('webglcontextlost', onLost);

    let snapCanvas: HTMLCanvasElement | null = null;
    let rainCols: RainCol[] | null = null;
    let snapDpr = 1;
    let fontsReady = false;
    void (document.fonts?.ready ?? Promise.resolve()).then(() => { fontsReady = true; }).catch(() => { fontsReady = true; });
    const fontWaitCap = window.setTimeout(() => { fontsReady = true; }, 250);

    // 暖機首幀
    if (!glFailed) {
      try {
        if (streamline) ribbonEngine?.render(0, true);
        else legacyEngine?.render(0, 0, document.documentElement.dataset.theme === 'light' ? 1 : 0, true);
      } catch {
        glFailed = true;
        setNoGl(true);
      }
    }

    const onResize = () => {
      if (streamline && ribbonEngine && !glFailed) {
        ribbonEngine.render(ribbonLastP, true);
      }
    };
    window.addEventListener('resize', onResize);

    let raf = 0;
    let alive = true;
    let elapsed = 0;
    let lastNow = performance.now();
    let ribbonSettled = false;
    let ribbonLastP = 0;
    let holdTimer: number | null = null;
    startRef.current = lastNow;

    const finish = () => {
      if (!alive) return;
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (holdTimer !== null) { window.clearTimeout(holdTimer); holdTimer = null; }
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      liveCv?.removeEventListener('webglcontextlost', onLost);
      disposeEngines();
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
      if (streamline) {
        drawStreamlineBackdrop(sctx, w, h, dpr);
        if (!glFailed && ribbonEngine && liveCv && liveCv.width > 0 && liveCv.height > 0) {
          ribbonEngine.render(1.0, false);
          drawMaskedRibbonToSnapshot(sctx, liveCv, w, h);
        }
      } else {
        if (!glFailed && legacyEngine && liveCv && liveCv.width > 0 && liveCv.height > 0) {
          legacyEngine.render(VH_BOOT_HOLD_END, 1.0, isLight ? 1 : 0, true);
          sctx.drawImage(liveCv, 0, 0, w, h);
        } else {
          sctx.fillStyle = isLight ? '#F6F8F7' : '#141817';
          sctx.fillRect(0, 0, w, h);
        }
      }
      // 完整複製 live DOM 的 fontStyle/weight/letterSpacing/textTransform、多層 textShadow 光暈與旋轉矩陣
      paintDomTextToSnapshot(sctx, content, dpr);
      snapCanvas = snap;
      rainCols = buildRainCols(Math.ceil(w / Math.round(12 * dpr)), 2026101);
    };

    const SL_RIBBON_END = 1900; // spec §5: 1900ms 緞帶定格停止 rAF
    const SL_EXIT_START = 2400; // spec §5: 2400ms 進入代碼雨退場
    const SL_EXIT_DUR = 920;

    const tickStreamline = (now: number) => {
      if (!alive) return;
      if (skippedRef.current) { finish(); return; }
      const dt = Math.min(80, Math.max(0, now - lastNow));
      lastNow = now;
      elapsed += dt;

      // 階段 1：框架展開 (0–350ms)
      const fE = easeOutCubic(clamp(elapsed / 350));
      if (gridRef.current) gridRef.current.style.opacity = String(fE);
      if (edgeRef.current) edgeRef.current.style.transform = `scaleY(${fE})`;
      if (sloganRef.current) sloganRef.current.style.opacity = String(clamp((elapsed - 80) / 300));

      // 階段 2：緞帶生長與品牌進場 (200–1900ms)
      const pRib = clamp((elapsed - 160) / (SL_RIBBON_END - 160));
      const pPct = clamp(elapsed / SL_RIBBON_END);
      const pctVal = pPct >= 1 ? 100 : Math.min(99, Math.round(easeOutCubic(pPct) * 100));
      const ready = pctVal >= 100;

      if (pctRef.current) pctRef.current.textContent = String(pctVal);
      if (lblRef.current) lblRef.current.style.opacity = ready ? '1' : '0';
      if (progFillRef.current) progFillRef.current.style.transform = `scaleX(${easeOutCubic(pPct)})`;

      const brandIn = easeOutCubic(clamp((elapsed - 420) / 560));
      if (chipRef.current) chipRef.current.style.transform = `translateY(${(1 - brandIn) * 110}%)`;
      const l1In = easeOutQuint(clamp((elapsed - 480) / 560));
      const l2In = easeOutQuint(clamp((elapsed - 580) / 560));
      if (line1Ref.current) line1Ref.current.style.transform = `translateY(${(1 - l1In) * 108}%)`;
      if (line2Ref.current) line2Ref.current.style.transform = `translateY(${(1 - l2In) * 108}%)`;
      if (skipRef.current) skipRef.current.style.opacity = String(clamp((elapsed - 720) / 420));

      // 階段 2 → 3：抵達 1900ms 停幀，停止 WebGL 重繪並釋放 CPU/GPU 至 2400ms 退場
      if (elapsed < SL_RIBBON_END) {
        ribbonLastP = pRib;
        if (!glFailed && ribbonEngine) ribbonEngine.render(pRib, false);
        raf = requestAnimationFrame(tickStreamline);
        return;
      }

      if (!ribbonSettled) {
        ribbonSettled = true;
        ribbonLastP = 1;
        if (!glFailed && ribbonEngine) ribbonEngine.render(1, false);
        // spec §5 & §8: 100% READY 定格後立即停止 requestAnimationFrame！
        if (holdTimer !== null) window.clearTimeout(holdTimer);
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          if (!alive || skippedRef.current) { finish(); return; }
          elapsed = SL_EXIT_START;
          lastNow = performance.now();
          raf = requestAnimationFrame(tickStreamlineExit);
        }, Math.max(40, SL_EXIT_START - elapsed));
        return;
      }
    };

    const tickStreamlineExit = (now: number) => {
      if (!alive) return;
      if (skippedRef.current) { finish(); return; }
      const dt = Math.min(80, Math.max(0, now - lastNow));
      lastNow = now;
      elapsed += dt;

      const exitEl = elapsed - SL_EXIT_START;
      // 前 180ms：右上角 100% READY 淡出，避免亮白數字與綠色字元雨疊影；WebGL 右移 32px 淡出
      if (exitEl < 180 && !fontsReady) {
        // 等字體就緒同時做 fade
      }
      const readyFade = 1 - clamp(exitEl / 180);
      if (meterRef.current) meterRef.current.style.opacity = String(readyFade);
      if (liveCv) {
        const shift = clamp(exitEl / 320);
        liveCv.style.transform = `translate3d(${(shift * 32).toFixed(1)}px, 0, 0)`;
        liveCv.style.opacity = String(1 - shift);
      }

      if (exitEl < 180) {
        raf = requestAnimationFrame(tickStreamlineExit);
        return;
      }

      // 啟動既有代碼雨退場（此時 READY 已完全淡出，無疊影！）
      ensureSnapshot();
      if (liveCv) liveCv.style.visibility = 'hidden';
      if (contentRef.current) contentRef.current.style.visibility = 'hidden';
      if (gridRef.current) gridRef.current.style.visibility = 'hidden';
      if (hostRef.current) hostRef.current.style.background = 'transparent';

      const txCv = txCanvasRef.current;
      if (txCv && rainCols) {
        txCv.classList.add('on');
        const ctx = txCv.getContext('2d');
        if (ctx) {
          const q = clamp((exitEl - 180) / (SL_EXIT_DUR - 180), 0, 1);
          renderRainFrame(ctx, txCv.width, txCv.height, rainCols, snapDpr, q, false, Math.floor((exitEl - 180) / 50), snapCanvas);
        }
      }

      if (exitEl >= SL_EXIT_DUR) { finish(); return; }
      raf = requestAnimationFrame(tickStreamlineExit);
    };

    const tickLegacy = (now: number) => {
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
        if (!glFailed && legacyEngine) legacyEngine.render(Math.min(elapsed, VH_BOOT_HOLD_END), pSmooth, isLight ? 1 : 0, true);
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
      raf = requestAnimationFrame(tickLegacy);
    };

    const onKey = () => skip();
    window.addEventListener('keydown', onKey);
    raf = requestAnimationFrame(streamline ? tickStreamline : tickLegacy);

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      window.clearTimeout(fontWaitCap);
      liveCv?.removeEventListener('webglcontextlost', onLost);
      disposeEngines();
      snapCanvas = null;
      rainCols = null;
    };
  }, [skip, streamline]);

  if (streamline) {
    return (
      <section ref={hostRef} className={`vh-boot is-streamline ${noGl ? 'no-gl' : ''}`} onClick={skip} aria-label="開場動畫">
        <div ref={gridRef} className="vh-sl-bg" aria-hidden="true">
          <ContourSvg />
        </div>
        {!noGl && <canvas ref={glCanvasRef} className="vh-boot-gl vh-sl-ribbon" />}
        {noGl && <div className="vh-sl-fallback" aria-hidden="true" />}
        <div ref={contentRef} className="vh-boot-content">
          <div ref={edgeRef} className="vh-sl-edge" data-snap="edge" />
          <div ref={sloganRef} className="vh-sl-slogan" data-snap-text="slogan">THE CODE MUST GROW</div>
          <div ref={meterRef} className="vh-sl-meter">
            <div className="vh-sl-pct"><span ref={pctRef}>0</span><small>%</small></div>
            <div ref={lblRef} className="vh-sl-ready">READY</div>
          </div>
          <div className="vh-sl-brand">
            <div className="vh-boot-chip-mask">
              <span ref={chipRef} className="vh-sl-chip" data-snap="chip" data-snap-text="chip">EN</span>
            </div>
            <div className="vh-sl-word">
              <span className="vh-mask"><i ref={line1Ref} className="vh-sl-l1" data-snap-text="l1">ENTROPY</i></span>
              <span className="vh-mask"><i ref={line2Ref} className="vh-sl-l2" data-snap-text="l2">NEXUS</i></span>
            </div>
            <div className="vh-sl-prog-track" data-snap="under">
              <div ref={progFillRef} className="vh-sl-prog-fill" />
            </div>
            <div ref={skipRef} className="vh-sl-skip">點一下或按任一鍵略過</div>
          </div>
        </div>
        <canvas ref={txCanvasRef} className="vh-boot-tx" />
      </section>
    );
  }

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
        <div className="vh-boot-skip">點一下或按任一鍵略過</div>
      </div>
      <canvas ref={txCanvasRef} className="vh-boot-tx" />
    </section>
  );
}
