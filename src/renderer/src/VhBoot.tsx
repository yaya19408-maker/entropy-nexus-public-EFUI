import { useCallback, useEffect, useRef, useState } from 'react';
import streamlineVideo from './assets/vh-boot-streamline.mp4';
import streamlinePoster from './assets/vh-boot-streamline-end.jpg';
import { createVhBootEngine, VH_BOOT_DUR, VH_BOOT_HOLD_END, VH_BOOT_STEPS, type VhBootEngine } from './vh-boot-engine';
import { buildRainCols, paintDomTextToSnapshot, renderRainFrame, type RainCol } from './vh-boot-transition';
import { prefersReducedMotion } from './theme-pack';

const IS_TEST_BOOT = import.meta.env.MODE === 'test' || import.meta.env.DEV;
const KEY = 'nexus.booted';
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const easeOutQuart = (t: number) => 1 - Math.pow(1 - clamp(t), 4);
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp(t), 5);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp(t), 3);
const easeInOutCubic = (t: number) => {
  t = clamp(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

/** 影片載入失敗時的深色備援背景（低透明度翠綠等高線＋技術方格） */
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
        <path d="M880 180 C 990 110, 1140 120, 1230 220 S 1260 410, 1120 460 S 880 420, 850 300 Z" />
        <path d="M930 210 C 1010 160, 1120 170, 1180 245 S 1200 380, 1100 415 S 925 385, 905 295 Z" />
      </g>
    </svg>
  );
}

/** 依 CSS object-fit: cover 幾何將影片或靜圖繪製到退場快照畫布。 */
function drawCoverMedia(
  ctx: CanvasRenderingContext2D,
  media: HTMLVideoElement | HTMLImageElement,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): void {
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
  const sRatio = sw / sh;
  const dRatio = dw / dh;
  let cx = 0;
  let cy = 0;
  let cw = sw;
  let ch = sh;
  if (dRatio > sRatio) {
    ch = sw / dRatio;
    cy = (sh - ch) / 2;
  } else {
    cw = sh * dRatio;
    cx = sw - cw; // 對齊 CSS object-position: right center，非 16:9 時保留右側主緞帶
  }
  ctx.drawImage(media, cx, cy, cw, ch, 0, 0, dw, dh);
}

/**
 * VH（Vectorheart）開場動畫：
 * - 深色模式：播放已去除浮水印與燒入文字的參考流線玻璃影片（vh-boot-streamline.mp4，0.0–2.875s，無音軌），
 *   上方疊加銳利直角品牌字標、進度條與 0%–100% READY（零圓角、零陰影），定格 450ms 後
 *   於 180ms 內淡出 READY，再以既有字元雨退場銜接主控台畫面。
 * - 淺色模式：規格書未定義，維持既有 v1.14.0 版面（保留 % 光暈、快照與無白底條修正）。
 */
export function VhBoot({ onDone }: { onDone: () => void }) {
  const isLightInit = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  const [streamline] = useState(!isLightInit);

  const hostRef = useRef<HTMLElement>(null);
  const vidRef = useRef<HTMLVideoElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const txCanvasRef = useRef<HTMLCanvasElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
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
  const [vidErr, setVidErr] = useState(false);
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

    const vid = vidRef.current;
    const liveCv = glCanvasRef.current;
    let legacyEngine: VhBootEngine | null = null;
    let glFailed = false;
    let vidFailed = false;
    let vidEnded = false;

    if (!streamline) {
      if (liveCv) {
        try {
          legacyEngine = createVhBootEngine(liveCv);
        } catch {
          glFailed = true;
          setNoGl(true);
        }
      } else {
        glFailed = true;
        setNoGl(true);
      }
    }

    const disposeLegacy = () => {
      try { legacyEngine?.dispose(); } catch { /* noop */ }
      legacyEngine = null;
    };

    const disposeVideo = () => {
      if (!vid) return;
      try {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      } catch { /* noop */ }
    };

    const onLost = () => {
      glFailed = true;
      setNoGl(true);
      disposeLegacy();
    };
    liveCv?.addEventListener('webglcontextlost', onLost);

    const onVidError = () => {
      vidFailed = true;
      setVidErr(true);
    };
    const onVidEnded = () => {
      vidEnded = true;
    };
    if (streamline && vid) {
      vid.addEventListener('error', onVidError);
      vid.addEventListener('ended', onVidEnded);
      vid.muted = true;
      vid.currentTime = 0;
      void vid.play().catch(() => {
        /* 某些無頭環境暫緩自動播放時由時間軸備援推進 */
      });
    }

    let snapCanvas: HTMLCanvasElement | null = null;
    let rainCols: RainCol[] | null = null;
    let snapDpr = 1;
    let fontsReady = false;
    void (document.fonts?.ready ?? Promise.resolve()).then(() => { fontsReady = true; }).catch(() => { fontsReady = true; });
    const fontWaitCap = window.setTimeout(() => { fontsReady = true; }, 250);

    // 預載靜態末幀備援圖供退場快照使用（避免影片未解碼完成時快照全黑）
    let posterImg: HTMLImageElement | null = null;
    if (streamline) {
      const img = new Image();
      img.src = streamlinePoster;
      posterImg = img;
    }

    // 淺色舊版暖機首幀
    if (!streamline && !glFailed) {
      try {
        legacyEngine?.render(0, 0, document.documentElement.dataset.theme === 'light' ? 1 : 0, true);
      } catch {
        glFailed = true;
        setNoGl(true);
      }
    }

    let raf = 0;
    let alive = true;
    let elapsed = 0;
    let lastNow = performance.now();
    let settled = false;
    let holdTimer: number | null = null;
    startRef.current = lastNow;

    const finish = () => {
      if (!alive) return;
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (holdTimer !== null) { window.clearTimeout(holdTimer); holdTimer = null; }
      window.removeEventListener('keydown', onKey);
      liveCv?.removeEventListener('webglcontextlost', onLost);
      if (vid) {
        vid.removeEventListener('error', onVidError);
        vid.removeEventListener('ended', onVidEnded);
      }
      if (IS_TEST_BOOT) {
        delete (window as unknown as { __VH_BOOT_SEEK__?: unknown }).__VH_BOOT_SEEK__;
      }
      disposeLegacy();
      disposeVideo();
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
        sctx.fillStyle = '#0f1216';
        sctx.fillRect(0, 0, w, h);
        if (!vidFailed && vid && vid.readyState >= 2 && vid.videoWidth > 0) {
          drawCoverMedia(sctx, vid, vid.videoWidth, vid.videoHeight, w, h);
        } else if (posterImg && posterImg.complete && posterImg.naturalWidth > 0) {
          drawCoverMedia(sctx, posterImg, posterImg.naturalWidth, posterImg.naturalHeight, w, h);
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
      paintDomTextToSnapshot(sctx, content, dpr);
      snapCanvas = snap;
      rainCols = buildRainCols(Math.ceil(w / Math.round(12 * dpr)), 2026101);
    };

    const SL_VIDEO_MS = 2875;   // 與去除浮水印後的參考影片時長 1:1 對齊
    const SL_HOLD_MS = 725;     // 100% READY 靜態定格時間（總長 2875+725 = 3600ms，符合 3.6–3.8s 結論）
    const SL_EXIT_START = SL_VIDEO_MS + SL_HOLD_MS;
    const SL_EXIT_DUR = 920;
    let seekLocked = false;

    const applyStreamlineUi = (tMs: number, forceReady = false) => {
      const pPct = clamp(tMs / SL_VIDEO_MS);
      // 第一段（0–1.7s）：先長左色條、直排標語與玻璃緞帶
      const fE = easeOutCubic(clamp(tMs / 420));
      if (edgeRef.current) edgeRef.current.style.transform = `scaleY(${fE})`;
      if (sloganRef.current) sloganRef.current.style.opacity = String(clamp((tMs - 140) / 360));

      const pctVal = (forceReady || pPct >= 1) ? 100 : Math.min(99, Math.round(pPct * 100));
      const ready = pctVal >= 100;
      if (pctRef.current) pctRef.current.textContent = String(pctVal);
      if (lblRef.current) lblRef.current.style.opacity = ready ? '1' : '0';
      if (progFillRef.current) progFillRef.current.style.transform = `scaleX(${pPct})`;

      // 第二段（約 1.7s 後）：進場左下 EN / ENTROPY NEXUS 品牌與略過提示
      const brandIn = easeOutCubic(clamp((tMs - 1700) / 460));
      if (chipRef.current) chipRef.current.style.transform = `translateY(${(1 - brandIn) * 115}%)`;
      const l1In = easeOutQuint(clamp((tMs - 1820) / 500));
      const l2In = easeOutQuint(clamp((tMs - 1940) / 500));
      if (line1Ref.current) line1Ref.current.style.transform = `translateY(${(1 - l1In) * 108}%)`;
      if (line2Ref.current) line2Ref.current.style.transform = `translateY(${(1 - l2In) * 108}%)`;
      if (skipRef.current) skipRef.current.style.opacity = String(clamp((tMs - 2160) / 400));
      return ready;
    };

    // 測試專用定點 seek 鎖（僅 test/dev 模式啟用，正式建置整段移除），確保逐格比對圖零 IPC 時間差
    if (IS_TEST_BOOT && streamline && vid) {
      const wAny = window as unknown as { __VH_BOOT_SEEK__?: (sec: number) => Promise<number> };
      wAny.__VH_BOOT_SEEK__ = async (sec: number) => {
        seekLocked = true;
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (holdTimer !== null) { window.clearTimeout(holdTimer); holdTimer = null; }
        vid.pause();
        const target = clamp(sec, 0, SL_VIDEO_MS / 1000);
        await new Promise<void>(resolve => {
          let done = false;
          const finishSeek = () => { if (!done) { done = true; vid.removeEventListener('seeked', finishSeek); resolve(); } };
          vid.addEventListener('seeked', finishSeek);
          vid.currentTime = target;
          window.setTimeout(finishSeek, 300);
        });
        applyStreamlineUi(target * 1000, target >= SL_VIDEO_MS / 1000 - 0.02);
        return vid.currentTime;
      };
    }

    const tickStreamline = (now: number) => {
      if (!alive || seekLocked) return;
      if (skippedRef.current) { finish(); return; }
      const dt = Math.min(80, Math.max(0, now - lastNow));
      lastNow = now;
      elapsed += dt;

      const vidMs = (!vidFailed && vid && Number.isFinite(vid.currentTime) && vid.currentTime > 0)
        ? vid.currentTime * 1000
        : elapsed;
      const tMs = vidEnded ? SL_VIDEO_MS : Math.max(elapsed, vidMs);
      const ready = applyStreamlineUi(tMs, vidEnded);

      if (!ready) {
        raf = requestAnimationFrame(tickStreamline);
        return;
      }

      if (!settled) {
        settled = true;
        if (vid && !vid.paused) vid.pause();
        if (holdTimer !== null) window.clearTimeout(holdTimer);
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          if (!alive || skippedRef.current || seekLocked) { if (!seekLocked) finish(); return; }
          elapsed = SL_EXIT_START;
          lastNow = performance.now();
          raf = requestAnimationFrame(tickStreamlineExit);
        }, SL_HOLD_MS);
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
      // 前 180ms：先淡出右上角 100% READY，避免與綠色字元雨疊影
      const readyFade = 1 - clamp(exitEl / 180);
      if (meterRef.current) meterRef.current.style.opacity = String(readyFade);
      if (vid && exitEl < 180) {
        const shift = clamp(exitEl / 320);
        vid.style.transform = `translate3d(${(shift * 24).toFixed(1)}px, 0, 0)`;
      }
      if (exitEl < 180) {
        raf = requestAnimationFrame(tickStreamlineExit);
        return;
      }

      if (!fontsReady && exitEl < 420) {
        raf = requestAnimationFrame(tickStreamlineExit);
        return;
      }

      ensureSnapshot();
      if (vid) vid.style.visibility = 'hidden';
      if (contentRef.current) contentRef.current.style.visibility = 'hidden';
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
      window.removeEventListener('keydown', onKey);
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      window.clearTimeout(fontWaitCap);
      liveCv?.removeEventListener('webglcontextlost', onLost);
      if (vid) {
        vid.removeEventListener('error', onVidError);
        vid.removeEventListener('ended', onVidEnded);
      }
      if (IS_TEST_BOOT) {
        delete (window as unknown as { __VH_BOOT_SEEK__?: unknown }).__VH_BOOT_SEEK__;
      }
      disposeLegacy();
      disposeVideo();
      snapCanvas = null;
      rainCols = null;
    };
  }, [skip, streamline]);

  if (streamline) {
    return (
      <section ref={hostRef} className={`vh-boot is-streamline ${vidErr ? 'no-vid' : ''}`} onClick={skip} aria-label="開場動畫">
        {vidErr && (
          <div className="vh-sl-bg" style={{ opacity: 1 }} aria-hidden="true">
            <ContourSvg />
          </div>
        )}
        {!vidErr && (
          <video
            ref={vidRef}
            className="vh-sl-video"
            src={streamlineVideo}
            muted
            playsInline
            autoPlay
            preload="auto"
            aria-hidden="true"
          />
        )}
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
