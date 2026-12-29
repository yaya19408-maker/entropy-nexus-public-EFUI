/*! @license
 * 字元雨退場概念參考自 React Bits「CursorGrid」微格消融構想
 * (https://github.com/DavidHDev/react-bits)，本檔案為獨立 2D Canvas 實作。
 * MIT + Commons Clause License Condition v1.0（見 src/renderer/src/react-bits-NOTICE.md）
 */
import { prefersReducedMotion } from './theme-pack';

const TX_CW_CSS = 12;
const TX_CH_CSS = 16;
const TX_GLYPHS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ<>{}[]=;';

/** 字元雨內部畫布寬度上限 1280px（與 720p 開場影片原生解析度對齊，1080p/HiDPI 可減少 2.25×~5× 填色量，再由 GPU 合成器平滑縮放）。 */
export function rainCanvasScale(vw = window.innerWidth): number {
  return Math.min(1, 1280 / Math.max(vw, 1));
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RainStream {
  speed: number;
  delay: number;
  tail: number;
  seed: number;
  headTint: number;
}
export interface RainCol {
  primary: RainStream;
  streams: RainStream[];
}

export function buildRainCols(cols: number, seed = 2026101): RainCol[] {
  const rng = makeRng(seed);
  const arr: RainCol[] = [];
  for (let c = 0; c < cols; c++) {
    const streams: RainStream[] = [{
      speed: 0.80 + rng() * 0.65,
      delay: rng() * 0.14,
      tail: 6 + Math.floor(rng() * 7),
      seed: Math.floor(rng() * 99991),
      headTint: rng() < 0.24 ? 1 : 0,
    }];
    if (rng() < 0.22) {
      streams.push({
        speed: 0.66 + rng() * 0.54,
        delay: 0.10 + rng() * 0.22,
        tail: 5 + Math.floor(rng() * 5),
        seed: Math.floor(rng() * 99991) + 417,
        headTint: 0,
      });
    }
    arr.push({ primary: streams[0], streams });
  }
  return arr;
}

interface GlyphAtlas {
  cv: HTMLCanvasElement;
  cw: number;
  ch: number;
  n: number;
  dpr: number;
  isLight: boolean;
}

let cachedAtlas: GlyphAtlas | null = null;

/** 預渲染字元圖集：row0=主色, row1=高亮頭字, row2=中段半透明, row3=尾段淡出（減少每字 globalAlpha 切換） */
export function ensureGlyphAtlas(dpr: number, isLight: boolean): GlyphAtlas {
  if (cachedAtlas && cachedAtlas.dpr === dpr && cachedAtlas.isLight === isLight) return cachedAtlas;
  const cw = Math.round(TX_CW_CSS * dpr);
  const ch = Math.round(TX_CH_CSS * dpr);
  const n = TX_GLYPHS.length;
  const cv = document.createElement('canvas');
  cv.width = cw * n;
  cv.height = ch * 4;
  const ctx = cv.getContext('2d')!;
  const fontPx = Math.max(10, Math.round(12.5 * dpr));
  ctx.font = `700 ${fontPx}px "Cascadia Mono", "Consolas", "MS Gothic", ui-monospace, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const rows: [string, number][] = isLight
    ? [
        ['#1A1E1D', 0.90],
        ['#0F8A3C', 0.95],
        ['#1A1E1D', 0.52],
        ['#1A1E1D', 0.22],
      ]
    : [
        ['#38F2A6', 0.92],
        ['#EBF0EE', 0.98],
        ['#38F2A6', 0.54],
        ['#38F2A6', 0.22],
      ];
  for (let r = 0; r < rows.length; r++) {
    ctx.fillStyle = rows[r][0];
    ctx.globalAlpha = rows[r][1];
    for (let i = 0; i < n; i++) {
      ctx.fillText(TX_GLYPHS[i], i * cw + cw * 0.5, r * ch + ch * 0.52);
    }
  }
  ctx.globalAlpha = 1;
  cachedAtlas = { cv, cw, ch, n, dpr, isLight };
  return cachedAtlas;
}

function applyTextTransform(txt: string, transform: string): string {
  if (transform === 'uppercase') return txt.toUpperCase();
  if (transform === 'lowercase') return txt.toLowerCase();
  return txt;
}

function applyCanvasFont(ctx: CanvasRenderingContext2D, cs: CSSStyleDeclaration): void {
  // Chromium Canvas2D 的 ctx.font 不接受百分比 font-stretch（如 "100%"），否則整句會靜默退回 10px sans-serif
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const c2 = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ('letterSpacing' in c2) {
    c2.letterSpacing = cs.letterSpacing && cs.letterSpacing !== 'normal' ? cs.letterSpacing : '0px';
  }
}

interface ParsedShadow {
  color: string;
  ox: number;
  oy: number;
  blur: number;
}

/** 解析 CSS text-shadow（含多層逗號分隔的 rgba(...) 光暈）供 Canvas2D 逐層重繪。 */
function parseTextShadows(raw: string): ParsedShadow[] {
  if (!raw || raw === 'none') return [];
  const parts: string[] = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(buf.trim());
      buf = '';
    } else buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());

  const out: ParsedShadow[] = [];
  for (const p of parts) {
    const colorMatch = p.match(/(rgba?\([^)]+\)|hsla?\([^)]+\)|#[0-9a-fA-F]+)/);
    const color = colorMatch ? colorMatch[1] : 'rgba(0,0,0,0.5)';
    const rest = colorMatch ? p.replace(colorMatch[1], '').trim() : p;
    const nums = rest.split(/\s+/).map(x => parseFloat(x) || 0);
    if (nums.length >= 2) {
      out.push({ color, ox: nums[0], oy: nums[1], blur: nums[2] ?? 0 });
    }
  }
  return out;
}

function drawTextWithShadow(
  sctx: CanvasRenderingContext2D,
  txt: string,
  x: number,
  y: number,
  shadows: ParsedShadow[],
): void {
  if (shadows.length > 0) {
    for (const sh of shadows) {
      sctx.save();
      sctx.shadowColor = sh.color;
      sctx.shadowOffsetX = sh.ox;
      sctx.shadowOffsetY = sh.oy;
      sctx.shadowBlur = sh.blur;
      sctx.fillText(txt, x, y);
      sctx.restore();
    }
  }
  sctx.fillText(txt, x, y);
}

/**
 * 像素級精準繪製 DOM 文字至快照畫布：
 * - 完整複製 fontStyle / fontWeight / fontSize / fontFamily / letterSpacing / textTransform
 * - 完整複製多層 textShadow（如淺色/深色 % 背後光暈）與 filter
 * - 尊重真實的 writing-mode 與 transform 旋轉矩陣
 */
export function paintDomTextToSnapshot(sctx: CanvasRenderingContext2D, root: ParentNode, dpr: number): void {
  const drawRectEl = (el: HTMLElement | null) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.001) return;
    const bg = cs.backgroundColor;
    if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return;
    sctx.save();
    sctx.scale(dpr, dpr);
    sctx.fillStyle = bg;
    sctx.globalAlpha = parseFloat(cs.opacity) || 1;
    if (cs.filter && cs.filter !== 'none') sctx.filter = cs.filter;
    const tr = cs.transform;
    if (tr && tr !== 'none') {
      const m = new DOMMatrixReadOnly(tr);
      const orig = cs.transformOrigin.split(' ');
      const ox = parseFloat(orig[0]) || r.width / 2;
      const oy = parseFloat(orig[1]) || r.height / 2;
      const w = el.offsetWidth || r.width;
      const h = el.offsetHeight || r.height;
      const baseX = r.left + r.width / 2 - ox;
      const baseY = r.top + r.height / 2 - oy;
      sctx.translate(baseX + ox, baseY + oy);
      sctx.transform(m.a, m.b, m.c, m.d, 0, 0);
      sctx.fillRect(-ox, -oy, w, h);
    } else {
      sctx.fillRect(r.left, r.top, r.width, r.height);
    }
    sctx.restore();
  };

  const drawTextEl = (el: HTMLElement | null) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.001) return;
    const raw = (el.textContent || '').trim();
    if (!raw) return;
    const txt = applyTextTransform(raw, cs.textTransform);
    const parentCs = el.parentElement ? getComputedStyle(el.parentElement) : null;
    const parentOpacity = parentCs ? (parseFloat(parentCs.opacity) || 1) : 1;
    const alpha = (parseFloat(cs.opacity) || 1) * parentOpacity;
    // 子元素（如 bootPct 的 span / small）常繼承父元素的 text-shadow
    const shadowRaw = cs.textShadow && cs.textShadow !== 'none'
      ? cs.textShadow
      : (parentCs?.textShadow && parentCs.textShadow !== 'none' ? parentCs.textShadow : '');
    const shadows = parseTextShadows(shadowRaw);
    const filterStr = cs.filter && cs.filter !== 'none'
      ? cs.filter
      : (parentCs?.filter && parentCs.filter !== 'none' ? parentCs.filter : 'none');

    sctx.save();
    sctx.scale(dpr, dpr);
    applyCanvasFont(sctx, cs);
    sctx.fillStyle = cs.color;
    sctx.globalAlpha = alpha;
    if (filterStr !== 'none') sctx.filter = filterStr;

    const wm = cs.writingMode || 'horizontal-tb';
    const isVertical = wm.startsWith('vertical') || wm.startsWith('sideways');
    const tr = cs.transform;
    const ls = cs.letterSpacing && cs.letterSpacing !== 'normal' ? parseFloat(cs.letterSpacing) || 0 : 0;

    if (isVertical || (tr && tr !== 'none' && Math.abs(new DOMMatrixReadOnly(tr).b) > 0.1)) {
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      sctx.translate(cx, cy);
      if (isVertical) {
        const rot = tr && tr !== 'none' && new DOMMatrixReadOnly(tr).a < -0.5 ? -Math.PI / 2 : Math.PI / 2;
        sctx.rotate(rot);
      } else if (tr && tr !== 'none') {
        const m = new DOMMatrixReadOnly(tr);
        sctx.transform(m.a, m.b, m.c, m.d, 0, 0);
      }
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';
      drawTextWithShadow(sctx, txt, ls * 0.5, 0, shadows);
      sctx.restore();
      return;
    }

    const range = document.createRange();
    range.selectNodeContents(el);
    const trRect = range.getBoundingClientRect();
    const box = trRect.width > 0 && trRect.height > 0 ? trRect : r;
    sctx.textBaseline = 'middle';
    if (cs.textAlign === 'right' || cs.textAlign === 'end') {
      sctx.textAlign = 'right';
      drawTextWithShadow(sctx, txt, box.right + ls, box.top + box.height * 0.5, shadows);
    } else if (cs.textAlign === 'center') {
      sctx.textAlign = 'center';
      drawTextWithShadow(sctx, txt, box.left + box.width * 0.5 + ls * 0.5, box.top + box.height * 0.5, shadows);
    } else {
      sctx.textAlign = 'left';
      drawTextWithShadow(sctx, txt, box.left, box.top + box.height * 0.5, shadows);
    }
    sctx.restore();
  };

  drawRectEl(root.querySelector<HTMLElement>('[data-snap="edge"]'));
  drawRectEl(root.querySelector<HTMLElement>('[data-snap="chip"]'));
  drawRectEl(root.querySelector<HTMLElement>('[data-snap="under"]'));
  root.querySelectorAll<HTMLElement>('[data-snap-text]').forEach(el => drawTextEl(el));
}

/** 繪製單幀字元雨退場：淺色模式絕不填白底條（直接以 clearRect 露出底層畫面）。 */
export function renderRainFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cols: RainCol[],
  dpr: number,
  q: number,
  isLight: boolean,
  mutStep: number,
  snap: HTMLCanvasElement | null,
  solidBg?: string,
): void {
  const atlas = ensureGlyphAtlas(dpr, isLight);
  const { cv: atlasCv, cw, ch, n } = atlas;
  const rows = Math.ceil(h / ch);
  ctx.clearRect(0, 0, w, h);

  // 先批次畫快照／純色遮幕（單一紋理狀態不穿插 clearRect），再統一繪製字元圖集以維持 GPU 批次合批
  if (snap) {
    for (let c = 0; c < cols.length; c++) {
      const p = cols[c].primary;
      const localQ = clamp((q - p.delay) / (1 - p.delay * 0.4), 0, 1.45);
      const frontRow = Math.floor(rows - localQ * p.speed * (rows + p.tail + 4));
      const keepH = Math.max(0, Math.min(h, frontRow * ch));
      if (keepH > 0) {
        const x = c * cw;
        ctx.drawImage(snap, x, 0, cw, keepH, x, 0, cw, keepH);
      }
    }
  } else if (solidBg) {
    ctx.fillStyle = solidBg;
    for (let c = 0; c < cols.length; c++) {
      const p = cols[c].primary;
      const localQ = clamp((q - p.delay) / (1 - p.delay * 0.4), 0, 1.45);
      const frontRow = Math.floor(rows - localQ * p.speed * (rows + p.tail + 4));
      const keepH = Math.max(0, Math.min(h, frontRow * ch));
      if (keepH > 0) ctx.fillRect(c * cw, 0, cw, keepH);
    }
  }

  for (let c = 0; c < cols.length; c++) {
    const col = cols[c];
    const x = c * cw;
    for (let s = 0; s < col.streams.length; s++) {
      const st = col.streams[s];
      const sq = clamp((q - st.delay) / (1 - st.delay * 0.4), 0, 1.5);
      const sFront = Math.floor(rows - sq * st.speed * (rows + st.tail + 4));
      if (sFront >= rows || sFront + st.tail <= 0) continue;
      for (let t = 0; t < st.tail; t++) {
        const r = sFront + t;
        if (r < 0 || r >= rows) continue;
        const hVal = Math.imul((st.seed + r * 37 + mutStep * 13) ^ 0x45d9f3b, 2654435761) >>> 0;
        const gIdx = hVal % n;
        const frac = t / st.tail;
        const rowIdx = t === 0 ? (st.headTint ? 1 : 0) : frac < 0.42 ? 0 : frac < 0.72 ? 2 : 3;
        ctx.drawImage(atlasCv, gIdx * cw, rowIdx * ch, cw, ch, x, r * ch, cw, ch);
      }
    }
  }
}

function showFallbackScreen(target: 'ef' | 'vh'): void {
  const el = document.createElement('div');
  el.className = target === 'vh' ? 'tp-fallback is-vh' : 'tp-fallback is-ef';
  el.innerHTML = `<div class="tp-fb-in"><strong>${target === 'vh' ? 'VECTORHEART' : 'ENDFIELD'}</strong><span>正在切換主題並重新套用…</span></div>`;
  document.body.appendChild(el);
  window.setTimeout(() => { try { el.remove(); } catch { /* noop */ } }, 900);
}

/**
 * EF → VH 切換轉場（硬體 GPU 最佳化版）：
 * - Canvas2D 使用 dpr=1 + 12×16 網格 + 預烘焙 4 階亮度圖集（零每字 globalAlpha 切換）
 * - 主題 commit 獨立放在兩幀純色遮幕的喘息間隔裡，絕不與重繪字元雨同幀打架
 */
export function runCharRainThemeSwitch(
  onCommit: () => void,
  onDone?: () => void,
  onMetrics?: (m: { worstMs: number; riseWorstMs: number; revealWorstMs: number; postCommitMs: number; avgMs: number; frames: number; commitMs: number }) => void,
): () => void {
  if (prefersReducedMotion()) {
    try { onCommit(); } catch { showFallbackScreen('vh'); }
    onDone?.();
    return () => {};
  }
  // 畫布內部寬度上限 1280px，大幅降低 1080p/HiDPI 填色與紋理上傳量，配合 12×16 圖集維持銳利字元雨且不卡頓
  const dpr = 1;
  const scale = rainCanvasScale(window.innerWidth);
  const w = Math.max(1, Math.round(window.innerWidth * scale));
  const h = Math.max(1, Math.round(window.innerHeight * scale));
  const isLight = document.documentElement.dataset.theme === 'light';
  const cv = document.createElement('canvas');
  cv.className = 'tp-tx-canvas is-rain';
  cv.setAttribute('aria-hidden', 'true');
  cv.width = w;
  cv.height = h;
  document.body.appendChild(cv);

  const ctx = cv.getContext('2d', { alpha: true });
  if (!ctx) {
    cv.remove();
    try { onCommit(); } catch { showFallbackScreen('vh'); }
    onDone?.();
    return () => {};
  }
  ctx.imageSmoothingEnabled = false;
  const atlas = ensureGlyphAtlas(dpr, isLight);
  const cols = buildRainCols(Math.ceil(w / atlas.cw), 20261229);
  const rows = Math.ceil(h / atlas.ch);
  const solidBg = isLight ? '#EBF0EE' : '#1A1E1D';

  const riseMs = 380;
  const revealMs = 420;
  const t0 = performance.now();
  let lastT = t0;
  let worstMs = 0;
  let riseWorstMs = 0;
  let revealWorstMs = 0;
  let postCommitMs = 0;
  let sumMs = 0;
  let frames = 0;
  let commitMs = 0;
  let settleFrames = 0;
  let phase: 'rise' | 'commit' | 'settle' | 'reveal' = 'rise';
  let revealStart = 0;
  let raf = 0;
  let alive = true;

  const finish = () => {
    if (!alive) return;
    alive = false;
    if (raf) cancelAnimationFrame(raf);
    cv.remove();
    if (phase !== 'reveal') {
      try { onCommit(); } catch { showFallbackScreen('vh'); }
    }
    const r = (v: number) => Math.round(v * 10) / 10;
    onMetrics?.({
      worstMs: r(worstMs),
      riseWorstMs: r(riseWorstMs),
      revealWorstMs: r(revealWorstMs),
      postCommitMs: r(postCommitMs),
      avgMs: r(sumMs / Math.max(1, frames)),
      frames,
      commitMs: r(commitMs),
    });
    onDone?.();
  };

  const tick = (now: number) => {
    if (!alive) return;
    const dt = now - lastT;
    lastT = now;
    if (frames > 0) {
      if (dt > worstMs) worstMs = dt;
      if (phase === 'rise' && dt > riseWorstMs) riseWorstMs = dt;
      if (phase === 'reveal' && now >= revealStart && dt > revealWorstMs) revealWorstMs = dt;
      sumMs += dt;
    }
    frames++;

    const mutStep = Math.floor((now - t0) / 56);
    if (phase === 'rise') {
      const q = clamp((now - t0) / riseMs, 0, 1);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = solidBg;
      for (let c = 0; c < cols.length; c++) {
        const col = cols[c];
        const x = c * atlas.cw;
        const p = col.primary;
        const localQ = clamp((q - p.delay * 0.5) / (1 - p.delay * 0.25), 0, 1.3);
        const frontRow = Math.floor(rows - localQ * p.speed * (rows + 4));
        const fillY = Math.max(0, Math.min(h, frontRow * atlas.ch));
        if (fillY < h) ctx.fillRect(x, fillY, atlas.cw, h - fillY);
        for (let s = 0; s < col.streams.length; s++) {
          const st = col.streams[s];
          const sFront = Math.floor(rows - clamp((q - st.delay * 0.4) / 0.85, 0, 1.35) * st.speed * (rows + 4));
          for (let t = 0; t < st.tail; t++) {
            const ri = Math.floor(sFront + t - st.tail * 0.35);
            if (ri < 0 || ri >= rows) continue;
            const hVal = Math.imul((st.seed + ri * 37 + mutStep * 13) ^ 0x45d9f3b, 2654435761) >>> 0;
            const gIdx = hVal % atlas.n;
            const rowIdx = t === 0 ? (st.headTint ? 1 : 0) : t / st.tail < 0.45 ? 0 : 2;
            ctx.drawImage(atlas.cv, gIdx * atlas.cw, rowIdx * atlas.ch, atlas.cw, atlas.ch, x, ri * atlas.ch, atlas.cw, atlas.ch);
          }
        }
      }
      if (q >= 1) {
        // 先填滿純色遮幕，下一幀只做主題 commit（不畫字元雨）避免卡幀
        ctx.fillStyle = solidBg;
        ctx.fillRect(0, 0, w, h);
        phase = 'commit';
      }
      raf = requestAnimationFrame(tick);
      return;
    }

    if (phase === 'commit') {
      const c0 = performance.now();
      try { onCommit(); } catch { showFallbackScreen('vh'); }
      commitMs = performance.now() - c0;
      phase = 'settle';
      settleFrames = 0;
      raf = requestAnimationFrame(tick);
      return;
    }

    if (phase === 'settle') {
      if (settleFrames === 0) postCommitMs = dt;
      settleFrames++;
      // 留在不透明純色遮幕內等 Chromium 完成樣式重算與重繪（2 幀），再啟動 reveal 字元雨
      if (settleFrames >= 2) {
        phase = 'reveal';
        revealStart = performance.now();
      }
      raf = requestAnimationFrame(tick);
      return;
    }

    const q = clamp((now - revealStart) / revealMs, 0, 1);
    renderRainFrame(ctx, w, h, cols, dpr, q, isLight, mutStep, null, solidBg);
    if (q >= 1) { finish(); return; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  return () => {
    alive = false;
    if (raf) cancelAnimationFrame(raf);
    cv.remove();
  };
}

/** VH → EF 切換轉場：沿用現行 EF 的 #F5DF00 黃幕左→右掃滿，切換主題後再往右掃出揭示 EF。 */
export function runYellowSweepTransition(onCommit: () => void, onDone?: () => void): () => void {
  if (prefersReducedMotion()) {
    try { onCommit(); } catch { showFallbackScreen('ef'); }
    onDone?.();
    return () => {};
  }
  const el = document.createElement('div');
  el.className = 'tp-tx-sweep';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = `<span class="tp-sweep-mark">ENDFIELD</span>`;
  document.body.appendChild(el);

  let committed = false;
  let t1 = 0;
  let t2 = 0;
  let alive = true;

  requestAnimationFrame(() => { if (alive) el.classList.add('is-in'); });
  t1 = window.setTimeout(() => {
    if (!alive) return;
    if (!committed) {
      committed = true;
      try { onCommit(); } catch { showFallbackScreen('ef'); }
    }
    el.classList.add('is-out');
  }, 440);
  t2 = window.setTimeout(() => {
    if (!alive) return;
    alive = false;
    el.remove();
    onDone?.();
  }, 940);

  return () => {
    alive = false;
    window.clearTimeout(t1);
    window.clearTimeout(t2);
    el.remove();
  };
}
