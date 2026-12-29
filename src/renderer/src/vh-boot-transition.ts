/*! @license
 * 字元雨退場概念參考自 React Bits「CursorGrid」微格消融構想
 * (https://github.com/DavidHDev/react-bits)，本檔案為獨立 2D Canvas 實作。
 * MIT + Commons Clause License Condition v1.0（見 src/renderer/src/react-bits-NOTICE.md）
 */
import { prefersReducedMotion } from './theme-pack';

const TX_CW_CSS = 10;
const TX_CH_CSS = 14;
const TX_GLYPHS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ<>{}[]=;';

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
      speed: 0.78 + rng() * 0.68,
      delay: rng() * 0.14,
      tail: 10 + Math.floor(rng() * 14),
      seed: Math.floor(rng() * 99991),
      headTint: rng() < 0.22 ? 1 : 0,
    }];
    if (rng() < 0.55) {
      streams.push({
        speed: 0.62 + rng() * 0.58,
        delay: 0.08 + rng() * 0.24,
        tail: 8 + Math.floor(rng() * 12),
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

export function ensureGlyphAtlas(dpr: number, isLight: boolean): GlyphAtlas {
  if (cachedAtlas && cachedAtlas.dpr === dpr && cachedAtlas.isLight === isLight) return cachedAtlas;
  const cw = Math.round(TX_CW_CSS * dpr);
  const ch = Math.round(TX_CH_CSS * dpr);
  const n = TX_GLYPHS.length;
  const cv = document.createElement('canvas');
  cv.width = cw * n;
  cv.height = ch * 2;
  const ctx = cv.getContext('2d')!;
  const fontPx = Math.max(9, Math.round(12 * dpr));
  ctx.font = `700 ${fontPx}px "Cascadia Mono", "Consolas", "MS Gothic", ui-monospace, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const row0 = isLight ? '#1A1E1D' : '#38F2A6';
  const row1 = isLight ? '#1A1E1D' : '#EBF0EE';
  for (let i = 0; i < n; i++) {
    const cx = i * cw + cw * 0.5;
    ctx.fillStyle = row0;
    ctx.fillText(TX_GLYPHS[i], cx, ch * 0.52);
    ctx.fillStyle = row1;
    ctx.fillText(TX_GLYPHS[i], cx, ch * 1.52);
  }
  cachedAtlas = { cv, cw, ch, n, dpr, isLight };
  return cachedAtlas;
}

function applyTextTransform(txt: string, transform: string): string {
  if (transform === 'uppercase') return txt.toUpperCase();
  if (transform === 'lowercase') return txt.toLowerCase();
  return txt;
}

function applyCanvasFont(ctx: CanvasRenderingContext2D, cs: CSSStyleDeclaration): void {
  // Chromium Canvas2D 的 ctx.font 不接受百分比 font-stretch（如 "100%"），否則整句會失效退回 10px sans-serif
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const c2 = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ('letterSpacing' in c2) {
    c2.letterSpacing = cs.letterSpacing && cs.letterSpacing !== 'normal' ? cs.letterSpacing : '0px';
  }
}

/**
 * 像素級精準繪製 DOM 文字至快照畫布（修正 round11 中 THE CODE MUST GROW 換字型／字距／位置跳動問題）：
 * - 完整複製 fontStyle / fontWeight / fontStretch / fontSize / fontFamily / letterSpacing / textTransform
 * - 尊重真實的 CSS transform 矩陣（含 rotate(-90deg)、skewX(-10deg)）與 writing-mode: vertical-rl / sideways-lr
 * - 使用 DOM Range 量測文字實際字框位置，避免用外層容器寬高推算導致基線與字距偏移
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
    const tr = cs.transform;
    if (tr && tr !== 'none') {
      const m = new DOMMatrixReadOnly(tr);
      // 保留實際偏移／斜切／縮放（以元素中心為原點或依 CSS transformOrigin）
      const orig = cs.transformOrigin.split(' ');
      const ox = parseFloat(orig[0]) || r.width / 2;
      const oy = parseFloat(orig[1]) || r.height / 2;
      const w = el.offsetWidth || r.width;
      const h = el.offsetHeight || r.height;
      // 計算未變形時的左上角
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
    const parentOpacity = el.parentElement ? (parseFloat(getComputedStyle(el.parentElement).opacity) || 1) : 1;
    const alpha = (parseFloat(cs.opacity) || 1) * parentOpacity;

    sctx.save();
    sctx.scale(dpr, dpr);
    applyCanvasFont(sctx, cs);
    sctx.fillStyle = cs.color;
    sctx.globalAlpha = alpha;

    const wm = cs.writingMode || 'horizontal-tb';
    const isVertical = wm.startsWith('vertical') || wm.startsWith('sideways');
    const tr = cs.transform;

    // 垂直文字（如左側邊緣 THE CODE MUST GROW）：依 Range 實際位置繪製並沿用真實 font & letterSpacing
    if (isVertical || (tr && tr !== 'none' && Math.abs(new DOMMatrixReadOnly(tr).b) > 0.1)) {
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      sctx.translate(cx, cy);
      if (isVertical) {
        // writing-mode: vertical-rl / vertical-lr 旋轉 +90deg；sideways-lr 或 transform: rotate(-90deg) 為 -90deg
        const rot = wm === 'sideways-lr' || (tr && tr !== 'none' && new DOMMatrixReadOnly(tr).b < 0)
          ? -Math.PI / 2
          : Math.PI / 2;
        sctx.rotate(rot);
      } else if (tr && tr !== 'none') {
        const m = new DOMMatrixReadOnly(tr);
        sctx.transform(m.a, m.b, m.c, m.d, 0, 0);
      }
      // 扣除 letterSpacing 尾端留白讓視覺中心與瀏覽器排版完全重合
      const ls = cs.letterSpacing && cs.letterSpacing !== 'normal' ? parseFloat(cs.letterSpacing) || 0 : 0;
      sctx.textAlign = 'center';
      sctx.textBaseline = 'middle';
      // Chromium Canvas2D 若設定 letterSpacing，fillText 會在最後一字後多留一個 letterSpacing，補回半個字距即可完全對齊
      sctx.fillText(txt, ls * 0.5, 0);
      sctx.restore();
      return;
    }

    // 一般水平文字：用 Range 量測精準字框，保留 fontStretch/letterSpacing/基線位置
    const range = document.createRange();
    range.selectNodeContents(el);
    const trRect = range.getBoundingClientRect();
    const box = trRect.width > 0 && trRect.height > 0 ? trRect : r;
    const ls = cs.letterSpacing && cs.letterSpacing !== 'normal' ? parseFloat(cs.letterSpacing) || 0 : 0;
    sctx.textBaseline = 'middle';
    if (cs.textAlign === 'right' || cs.textAlign === 'end') {
      sctx.textAlign = 'right';
      sctx.fillText(txt, box.right + ls, box.top + box.height * 0.5);
    } else if (cs.textAlign === 'center') {
      sctx.textAlign = 'center';
      sctx.fillText(txt, box.left + box.width * 0.5 + ls * 0.5, box.top + box.height * 0.5);
    } else {
      sctx.textAlign = 'left';
      sctx.fillText(txt, box.left, box.top + box.height * 0.5);
    }
    sctx.restore();
  };

  drawRectEl(root.querySelector<HTMLElement>('[data-snap="edge"]'));
  drawRectEl(root.querySelector<HTMLElement>('[data-snap="chip"]'));
  drawRectEl(root.querySelector<HTMLElement>('[data-snap="under"]'));

  root.querySelectorAll<HTMLElement>('[data-snap-text]').forEach(el => drawTextEl(el));
}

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

  for (let c = 0; c < cols.length; c++) {
    const col = cols[c];
    const x = c * cw;
    const p = col.primary;
    const localQ = clamp((q - p.delay) / (1 - p.delay * 0.4), 0, 1.45);
    const frontRow = Math.floor(rows - localQ * p.speed * (rows + p.tail + 4));

    const keepH = Math.max(0, Math.min(h, frontRow * ch));
    if (keepH > 0) {
      if (snap) ctx.drawImage(snap, x, 0, cw, keepH, x, 0, cw, keepH);
      else if (solidBg) {
        ctx.fillStyle = solidBg;
        ctx.fillRect(x, 0, cw, keepH);
      }
    }

    for (let s = 0; s < col.streams.length; s++) {
      const st = col.streams[s];
      const sq = clamp((q - st.delay) / (1 - st.delay * 0.4), 0, 1.5);
      const sFront = Math.floor(rows - sq * st.speed * (rows + st.tail + 4));
      for (let t = 0; t < st.tail; t++) {
        const r = sFront + t;
        if (r < 0 || r >= rows) continue;
        const y = r * ch;
        const fade = 1 - t / st.tail;
        const hVal = Math.imul((st.seed + r * 37 + mutStep * 13) ^ 0x45d9f3b, 2654435761) >>> 0;
        const gIdx = hVal % n;
        const isHead = t === 0;
        const rowOff = isHead && st.headTint ? ch : 0;
        ctx.globalAlpha = isHead ? 0.96 : fade * fade * (s === 0 ? 0.86 : 0.62);
        ctx.drawImage(atlasCv, gIdx * cw, rowOff, cw, ch, x, y, cw, ch);
      }
    }
    ctx.globalAlpha = 1;
  }
}

/** 失敗備援：若即時切換拋錯，顯示全螢幕備援畫面（VH 方柱或 EF 黃底）後強制重整套用。 */
function showFallbackScreen(target: 'ef' | 'vh'): void {
  const el = document.createElement('div');
  el.className = target === 'vh' ? 'tp-fallback is-vh' : 'tp-fallback is-ef';
  el.innerHTML = `<div class="tp-fb-in"><strong>${target === 'vh' ? 'VECTORHEART' : 'ENDFIELD'}</strong><span>正在切換主題並重新套用…</span></div>`;
  document.body.appendChild(el);
  window.setTimeout(() => {
    try { el.remove(); } catch { /* noop */ }
  }, 900);
}

/**
 * EF → VH 切換轉場：由下往上的字元雨覆蓋整個視窗，於遮蔽峰值切換主題，再隨字元雨掃出露出 VH 畫面。
 * 回傳 cancel 函式確保 unmount 時停止 rAF 並清除畫布。
 */
export function runCharRainThemeSwitch(onCommit: () => void, onDone?: () => void): () => void {
  if (prefersReducedMotion()) {
    try { onCommit(); } catch { showFallbackScreen('vh'); }
    onDone?.();
    return () => {};
  }
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(window.innerWidth * dpr));
  const h = Math.max(1, Math.round(window.innerHeight * dpr));
  const isLight = document.documentElement.dataset.theme === 'light';
  const cv = document.createElement('canvas');
  cv.className = 'tp-tx-canvas is-rain';
  cv.setAttribute('aria-hidden', 'true');
  cv.width = w;
  cv.height = h;
  document.body.appendChild(cv);

  const ctx = cv.getContext('2d');
  if (!ctx) {
    cv.remove();
    try { onCommit(); } catch { showFallbackScreen('vh'); }
    onDone?.();
    return () => {};
  }
  const cw = Math.round(TX_CW_CSS * dpr);
  const cols = buildRainCols(Math.ceil(w / cw), 20261229);
  const solidBg = isLight ? '#EBF0EE' : '#1A1E1D';
  const riseMs = 460;
  const fallMs = 520;
  const totalMs = riseMs + fallMs;
  const t0 = performance.now();
  let committed = false;
  let raf = 0;
  let alive = true;

  const finish = () => {
    if (!alive) return;
    alive = false;
    if (raf) cancelAnimationFrame(raf);
    cv.remove();
    if (!committed) {
      committed = true;
      try { onCommit(); } catch { showFallbackScreen('vh'); }
    }
    onDone?.();
  };

  const tick = (now: number) => {
    if (!alive) return;
    const elapsed = now - t0;
    const mutStep = Math.floor(elapsed / 48);
    if (elapsed < riseMs) {
      // 階段一：不規則字元雨由下往上掃滿遮幕
      const q = clamp(elapsed / riseMs, 0, 1);
      ctx.clearRect(0, 0, w, h);
      const atlas = ensureGlyphAtlas(dpr, isLight);
      const rows = Math.ceil(h / atlas.ch);
      for (let c = 0; c < cols.length; c++) {
        const col = cols[c];
        const x = c * atlas.cw;
        const p = col.primary;
        const localQ = clamp((q - p.delay * 0.5) / (1 - p.delay * 0.25), 0, 1.3);
        const frontRow = Math.floor(rows - localQ * p.speed * (rows + 4));
        const fillY = Math.max(0, Math.min(h, frontRow * atlas.ch));
        if (fillY < h) {
          ctx.fillStyle = solidBg;
          ctx.fillRect(x, fillY, atlas.cw, h - fillY);
        }
        for (let s = 0; s < col.streams.length; s++) {
          const st = col.streams[s];
          const sFront = Math.floor(rows - clamp((q - st.delay * 0.4) / 0.85, 0, 1.35) * st.speed * (rows + 4));
          for (let t = 0; t < st.tail; t++) {
            const r = sFront + t - st.tail * 0.35;
            const ri = Math.floor(r);
            if (ri < 0 || ri >= rows) continue;
            const hVal = Math.imul((st.seed + ri * 37 + mutStep * 13) ^ 0x45d9f3b, 2654435761) >>> 0;
            const gIdx = hVal % atlas.n;
            const isHead = t === 0;
            ctx.globalAlpha = isHead ? 0.96 : (1 - t / st.tail) * 0.82;
            ctx.drawImage(atlas.cv, gIdx * atlas.cw, isHead && st.headTint ? atlas.ch : 0, atlas.cw, atlas.ch, x, ri * atlas.ch, atlas.cw, atlas.ch);
          }
        }
        ctx.globalAlpha = 1;
      }
    } else {
      if (!committed) {
        committed = true;
        try { onCommit(); } catch { showFallbackScreen('vh'); }
      }
      // 階段二：底層已是 VH，字元雨繼續往上掃走揭示 VH
      const q = clamp((elapsed - riseMs) / fallMs, 0, 1);
      renderRainFrame(ctx, w, h, cols, dpr, q, isLight, mutStep, null, solidBg);
    }
    if (elapsed >= totalMs) { finish(); return; }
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

  requestAnimationFrame(() => {
    if (!alive) return;
    el.classList.add('is-in');
  });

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
