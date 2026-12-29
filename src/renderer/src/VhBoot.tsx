import { useCallback, useEffect, useRef, useState } from 'react';
import darkVideo from './assets/vh-boot-streamline.mp4';
import darkPoster from './assets/vh-boot-streamline-end.jpg';
import lightVideo from './assets/vh-boot-streamline-light.mp4';
import lightPoster from './assets/vh-boot-streamline-light-end.jpg';
import { buildRainCols, paintDomTextToSnapshot, renderRainFrame, type RainCol } from './vh-boot-transition';
import { prefersReducedMotion } from './theme-pack';

const IS_TEST_BOOT = import.meta.env.MODE === 'test' || import.meta.env.DEV;
const KEY = 'nexus.booted';
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp(t), 5);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp(t), 3);

/** 影片載入失敗時的備援背景（低透明度翠綠等高線＋技術方格） */
function ContourSvg({ isLight }: { isLight: boolean }) {
  const gridStroke = isLight ? 'rgba(26,30,29,0.08)' : 'rgba(255,255,255,0.045)';
  const crossStroke = isLight ? 'rgba(26,30,29,0.28)' : 'rgba(255,255,255,0.22)';
  const lineStroke = isLight ? 'rgba(15,138,60,0.18)' : 'rgba(45,168,132,0.16)';
  return (
    <svg className="vh-sl-contour" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id={isLight ? 'vhSlGridL' : 'vhSlGridD'} width="96" height="96" patternUnits="userSpaceOnUse">
          <path d="M96 0H0V96" fill="none" stroke={gridStroke} strokeWidth="1" />
          <path d="M91 0H101M0 91V101" fill="none" stroke={crossStroke} strokeWidth="1" />
          <path d="M-5 0H5M0 -5V5" fill="none" stroke={crossStroke} strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="1440" height="900" fill={`url(#${isLight ? 'vhSlGridL' : 'vhSlGridD'})`} />
      <g fill="none" stroke={lineStroke} strokeWidth="1.2">
        <path d="M-40 620 C 160 540, 260 360, 440 340 S 760 440, 960 320 S 1260 120, 1480 180" />
        <path d="M-40 680 C 180 600, 300 420, 480 390 S 800 500, 1000 370 S 1290 190, 1480 240" />
        <path d="M-40 740 C 200 660, 340 480, 520 440 S 840 560, 1040 420 S 1320 260, 1480 310" />
        <path d="M880 180 C 990 110, 1140 120, 1230 220 S 1260 410, 1120 460 S 880 420, 850 300 Z" />
        <path d="M930 210 C 1010 160, 1120 170, 1180 245 S 1200 380, 1100 415 S 925 385, 905 295 Z" />
      </g>
    </svg>
  );
}

/** 依 CSS object-fit: cover; object-position: right center 幾何繪製影片或靜圖到退場快照。 */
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
    cx = sw - cw;
  }
  ctx.drawImage(media, cx, cy, cw, ch, 0, 0, dw, dh);
}

/**
 * VH（Vectorheart）開場動畫（深色／淺色統一）：
 * - 深色：vh-boot-streamline.mp4（#0f1216 底，白／酸黃綠字）
 * - 淺色：vh-boot-streamline-light.mp4（#EBF0EE 底，深墨／萊姆綠字）
 * 兩者皆移除原片浮水印與燒入文字，播放 0–2.875s 緞帶後兩段式進場即時 UI（總長 3.6s），
 * 退場前 180ms 淡出右上角 100% READY，銜接字元雨退場；已不再使用舊尖刺 WebGL 引擎。
 */
export function VhBoot({ onDone }: { onDone: () => void }) {
  const isLightInit = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  const [isLight] = useState(isLightInit);
  const videoSrc = isLight ? lightVideo : darkVideo;
  const posterSrc = isLight ? lightPoster : darkPoster;
  const bgHex = isLight ? '#EBF0EE' : '#0f1216';

  const hostRef = useRef<HTMLElement>(null);
  const vidRef = useRef<HTMLVideoElement>(null);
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
  const progFillRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<HTMLDivElement>(null);

  const [vidErr, setVidErr] = useState(false);
  const skippedRef = useRef(false);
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
    let vidFailed = false;
    let vidEnded = false;

    const disposeVideo = () => {
      if (!vid) return;
      try {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      } catch { /* noop */ }
    };

    const onVidError = () => {
      vidFailed = true;
      setVidErr(true);
    };
    const onVidEnded = () => {
      vidEnded = true;
    };
    if (vid) {
      vid.addEventListener('error', onVidError);
      vid.addEventListener('ended', onVidEnded);
      vid.muted = true;
      vid.currentTime = 0;
      void vid.play().catch(() => { /* 無頭環境自動播放暫緩時由時間軸備援推進 */ });
    }

    let snapCanvas: HTMLCanvasElement | null = null;
    let rainCols: RainCol[] | null = null;
    let snapDpr = 1;
    let fontsReady = false;
    void (document.fonts?.ready ?? Promise.resolve()).then(() => { fontsReady = true; }).catch(() => { fontsReady = true; });
    const fontWaitCap = window.setTimeout(() => { fontsReady = true; }, 250);

    // 預載末幀靜圖作為退場快照備援
    const posterImg = new Image();
    posterImg.src = posterSrc;

    let raf = 0;
    let alive = true;
    let elapsed = 0;
    let lastNow = performance.now();
    let settled = false;
    let holdTimer: number | null = null;

    const finish = () => {
      if (!alive) return;
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (holdTimer !== null) { window.clearTimeout(holdTimer); holdTimer = null; }
      window.removeEventListener('keydown', onKey);
      if (vid) {
        vid.removeEventListener('error', onVidError);
        vid.removeEventListener('ended', onVidEnded);
      }
      if (IS_TEST_BOOT) {
        delete (window as unknown as { __VH_BOOT_SEEK__?: unknown }).__VH_BOOT_SEEK__;
      }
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

      sctx.fillStyle = bgHex;
      sctx.fillRect(0, 0, w, h);
      if (!vidFailed && vid && vid.readyState >= 2 && vid.videoWidth > 0) {
        drawCoverMedia(sctx, vid, vid.videoWidth, vid.videoHeight, w, h);
      } else if (posterImg.complete && posterImg.naturalWidth > 0) {
        drawCoverMedia(sctx, posterImg, posterImg.naturalWidth, posterImg.naturalHeight, w, h);
      }
      paintDomTextToSnapshot(sctx, content, dpr);
      snapCanvas = snap;
      rainCols = buildRainCols(Math.ceil(w / Math.round(12 * dpr)), 2026101);
    };

    const SL_VIDEO_MS = 2875;   // 與去除浮水印後的參考影片時長 1:1 對齊
    const SL_HOLD_MS = 725;     // 100% READY 靜態定格（總長 3600ms）
    const SL_EXIT_START = SL_VIDEO_MS + SL_HOLD_MS;
    const SL_EXIT_DUR = 920;
    let seekLocked = false;

    const applyStreamlineUi = (tMs: number, forceReady = false) => {
      const pPct = clamp(tMs / SL_VIDEO_MS);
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

    if (IS_TEST_BOOT && vid) {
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

    const tick = (now: number) => {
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
        raf = requestAnimationFrame(tick);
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
          raf = requestAnimationFrame(tickExit);
        }, SL_HOLD_MS);
        return;
      }
    };

    const tickExit = (now: number) => {
      if (!alive) return;
      if (skippedRef.current) { finish(); return; }
      const dt = Math.min(80, Math.max(0, now - lastNow));
      lastNow = now;
      elapsed += dt;

      const exitEl = elapsed - SL_EXIT_START;
      const readyFade = 1 - clamp(exitEl / 180);
      if (meterRef.current) meterRef.current.style.opacity = String(readyFade);
      if (vid && exitEl < 180) {
        const shift = clamp(exitEl / 320);
        vid.style.transform = `translate3d(${(shift * 24).toFixed(1)}px, 0, 0)`;
      }
      if (exitEl < 180) {
        raf = requestAnimationFrame(tickExit);
        return;
      }
      if (!fontsReady && exitEl < 420) {
        raf = requestAnimationFrame(tickExit);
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
          renderRainFrame(ctx, txCv.width, txCv.height, rainCols, snapDpr, q, isLight, Math.floor((exitEl - 180) / 50), snapCanvas);
        }
      }

      if (exitEl >= SL_EXIT_DUR) { finish(); return; }
      raf = requestAnimationFrame(tickExit);
    };

    const onKey = () => skip();
    window.addEventListener('keydown', onKey);
    raf = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('keydown', onKey);
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      window.clearTimeout(fontWaitCap);
      if (vid) {
        vid.removeEventListener('error', onVidError);
        vid.removeEventListener('ended', onVidEnded);
      }
      if (IS_TEST_BOOT) {
        delete (window as unknown as { __VH_BOOT_SEEK__?: unknown }).__VH_BOOT_SEEK__;
      }
      disposeVideo();
      snapCanvas = null;
      rainCols = null;
    };
  }, [skip, isLight, bgHex, posterSrc]);

  return (
    <section
      ref={hostRef}
      className={`vh-boot is-streamline ${isLight ? 'is-light' : 'is-dark'} ${vidErr ? 'no-vid' : ''}`}
      onClick={skip}
      aria-label="開場動畫"
    >
      {vidErr && (
        <div className="vh-sl-bg" style={{ opacity: 1, background: bgHex }} aria-hidden="true">
          <ContourSvg isLight={isLight} />
        </div>
      )}
      {!vidErr && (
        <video
          ref={vidRef}
          className="vh-sl-video"
          src={videoSrc}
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
