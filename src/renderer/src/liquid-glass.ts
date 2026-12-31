/**
 * AQ 主題的 Liquid Glass 折射效果。
 *
 * 做法參考 childrentime/liquid-glass 的說明：
 * 1. 用圓角矩形的有向距離場（SDF）描述玻璃形狀；
 * 2. 越靠近邊緣，像素越往玻璃內側取樣（smoothStep 平滑過渡）；
 * 3. 把每個像素的位移編碼成顏色（R＝水平、G＝垂直），畫在 canvas 上變成位移貼圖；
 * 4. 位移貼圖交給 SVG feDisplacementMap，再用 backdrop-filter: url(#…) 套到背景上。
 * 另外把 R、G、B 三個通道用略為不同的位移量各做一次，疊出很淡的色散。
 *
 * 只有 Chromium（Electron、Chrome、Edge）支援 backdrop-filter 裡的 SVG 濾鏡；
 * 其他瀏覽器不動，元素維持 CSS 原本的毛玻璃。
 * 位移貼圖以 data: 網址交給 feImage；主視窗沒有設 CSP，不需要放寬任何規則。
 */

const NS = 'http://www.w3.org/2000/svg';
const PAD = 4;

export interface GlassOptions {
  /** 邊緣折射帶寬度（px） */
  band?: number;
  /** 折射強度倍率 */
  strength?: number;
  /** 色散：G、B 通道相對 R 多出的位移比例，0 表示不做色散 */
  dispersion?: number;
  /** 折射之後接的 CSS 濾鏡，例如 'blur(8px) saturate(160%)' */
  after?: string;
}

export interface GlassTarget {
  selector: string;
  options?: GlassOptions;
}

const smooth = (t: number): number => {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return k * k * (3 - 2 * k);
};

function roundedRectSdf(x: number, y: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(x) - hw + r;
  const qy = Math.abs(y) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

interface MapResult { url: string; max: number }

/** 產生位移貼圖。為了省時間，貼圖用元素一半的解析度計算，feImage 會拉伸回原尺寸。 */
function buildMap(w: number, h: number, r: number, band: number): MapResult | null {
  const step = 2;
  const W = Math.max(2, Math.round(w / step));
  const H = Math.max(2, Math.round(h / step));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(W, H);
  const data = img.data;
  const hw = w / 2;
  const hh = h / 2;
  const dx = new Float32Array(W * H);
  const dy = new Float32Array(W * H);
  const e = 0.75;
  let max = 0;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = (i + 0.5) * step - hw;
      const y = (j + 0.5) * step - hh;
      const d = roundedRectSdf(x, y, hw, hh, r);
      const t = smooth(-d / band);
      const a = (1 - t) * (1 - t);
      const gx = roundedRectSdf(x + e, y, hw, hh, r) - roundedRectSdf(x - e, y, hw, hh, r);
      const gy = roundedRectSdf(x, y + e, hw, hh, r) - roundedRectSdf(x, y - e, hw, hh, r);
      const gl = Math.hypot(gx, gy) || 1;
      const vx = (-gx / gl) * a * band;
      const vy = (-gy / gl) * a * band;
      const p = j * W + i;
      dx[p] = vx;
      dy[p] = vy;
      max = Math.max(max, Math.abs(vx), Math.abs(vy));
    }
  }
  if (!max) max = 1;
  for (let q = 0; q < W * H; q++) {
    data[q * 4] = Math.round((dx[q] / max * 0.5 + 0.5) * 255);
    data[q * 4 + 1] = Math.round((dy[q] / max * 0.5 + 0.5) * 255);
    data[q * 4 + 2] = 128;
    data[q * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return { url: canvas.toDataURL(), max };
}

export function liquidGlassSupported(): boolean {
  if (typeof navigator === 'undefined' || typeof CSS === 'undefined') return false;
  const ua = navigator.userAgent;
  if (!/Chrome\/|Chromium|Edg\//.test(ua) || /Firefox/.test(ua)) return false;
  return CSS.supports('backdrop-filter', 'blur(1px)');
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const k of Object.keys(attrs)) el.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(el);
  return el;
}

const CHANNELS: Array<[string, string, number]> = [
  ['R', '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', 0],
  ['G', '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', 1],
  ['B', '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', 2],
];

/**
 * 在 root 底下找出符合 targets 的元素，套上 Liquid Glass；DOM 或尺寸改變時自動重算。
 * 回傳的函式會拆掉所有監聽、濾鏡與行內樣式。
 */
export function startLiquidGlass(root: HTMLElement, targets: GlassTarget[]): () => void {
  if (!liquidGlassSupported()) return () => { /* 不支援時不做事 */ };
  const host = svgEl('svg', { width: 0, height: 0, 'aria-hidden': 'true', focusable: 'false' });
  host.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;pointer-events:none';
  document.body.appendChild(host);
  const cache = new Map<string, string>();
  const touched = new Set<HTMLElement>();
  (window as unknown as { __aqGlass?: () => { touched: number; filters: number } }).__aqGlass = () => ({ touched: touched.size, filters: cache.size });
  const observed = new WeakSet<Element>();
  let serial = 0;
  let raf = 0;
  let timer = 0;
  let alive = true;

  const filterFor = (w: number, h: number, r: number, o: Required<GlassOptions>): string | null => {
    const band = Math.max(4, Math.min(o.band, h / 2, w / 2));
    const key = `${w}x${h}r${r}b${band}s${o.strength}d${o.dispersion}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const map = buildMap(w, h, r, band);
    if (!map) return null;
    const id = `aq-lg-${++serial}`;
    const scale = 2 * map.max * o.strength;
    // 濾鏡範圍往外多留 PAD，外圈填中性灰（不位移）：元素尺寸帶小數或剛變動、還沒換新濾鏡時，邊緣那一列不會被裁掉而閃爍
    const f = svgEl('filter', { id, x: -PAD, y: -PAD, width: w + PAD * 2, height: h + PAD * 2, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, host);
    svgEl('feFlood', { 'flood-color': 'rgb(128,128,128)', 'flood-opacity': 1, result: 'flat' }, f);
    svgEl('feImage', { href: map.url, x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'img' }, f);
    const merge = svgEl('feMerge', { result: 'map' }, f);
    svgEl('feMergeNode', { in: 'flat' }, merge);
    svgEl('feMergeNode', { in: 'img' }, merge);
    if (o.dispersion > 0) {
      for (const [ch, matrix, k] of CHANNELS) {
        svgEl('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: scale * (1 + k * o.dispersion), xChannelSelector: 'R', yChannelSelector: 'G', result: `d${ch}` }, f);
        svgEl('feColorMatrix', { in: `d${ch}`, type: 'matrix', values: matrix, result: `c${ch}` }, f);
      }
      svgEl('feBlend', { in: 'cR', in2: 'cG', mode: 'screen', result: 'rg' }, f);
      svgEl('feBlend', { in: 'rg', in2: 'cB', mode: 'screen' }, f);
    } else {
      svgEl('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale, xChannelSelector: 'R', yChannelSelector: 'G' }, f);
    }
    // 尺寸變化很頻繁時（拖拉視窗）只留最近的濾鏡
    if (cache.size > 80) {
      const first = cache.keys().next().value as string;
      const old = cache.get(first);
      cache.delete(first);
      if (old) host.querySelector(`#${old}`)?.remove();
    }
    cache.set(key, id);
    return id;
  };

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedule()) : null;

  const apply = () => {
    raf = 0;
    if (!alive) return;
    // 已經移出畫面的面板：放掉參照與尺寸監聽，長時間使用時不累積
    touched.forEach(el => { if (!el.isConnected) { touched.delete(el); ro?.unobserve(el); } });
    for (const t of targets) {
      const o: Required<GlassOptions> = { band: 22, strength: 1, dispersion: 0.05, after: 'blur(10px) saturate(165%)', ...t.options };
      const list = root.querySelectorAll<HTMLElement>(t.selector);
      list.forEach(el => {
        const w = Math.round(el.offsetWidth);
        const h = Math.round(el.offsetHeight);
        if (w < 8 || h < 8) return;
        if (ro && !observed.has(el)) { ro.observe(el); observed.add(el); }
        const cs = getComputedStyle(el);
        const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2);
        const id = filterFor(w, h, r, o);
        if (!id) return;
        const value = `url(#${id}) ${o.after}`;
        if (el.dataset.aqLg !== value) {
          el.dataset.aqLg = value;
          el.style.setProperty('backdrop-filter', value);
          el.style.setProperty('-webkit-backdrop-filter', value);
        }
        touched.add(el);
      });
    }
  };

  function schedule() {
    if (!alive || raf || timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      raf = requestAnimationFrame(apply);
    }, 120);
  }

  const mo = new MutationObserver(() => schedule());
  mo.observe(root, { childList: true, subtree: true });
  ro?.observe(root);
  window.addEventListener('resize', schedule);
  raf = requestAnimationFrame(apply);

  return () => {
    alive = false;
    if (raf) cancelAnimationFrame(raf);
    if (timer) window.clearTimeout(timer);
    mo.disconnect();
    ro?.disconnect();
    window.removeEventListener('resize', schedule);
    touched.forEach(el => {
      el.style.removeProperty('backdrop-filter');
      el.style.removeProperty('-webkit-backdrop-filter');
      delete el.dataset.aqLg;
    });
    touched.clear();
    cache.clear();
    host.remove();
    delete (window as unknown as { __aqGlass?: unknown }).__aqGlass;
  };
}
