/** 地形等高線:用固定種子的平滑雜訊場跑 marching squares,輸出一條 SVG path(開頭動畫與主面板背景共用)。 */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** 幾層不同尺度的平滑雜訊疊起來,0~1 */
export function noiseField(cols: number, rows: number, seed = 7): number[][] {
  const r = rng(seed);
  const octave = (cell: number) => {
    const gw = Math.ceil(cols / cell) + 2, gh = Math.ceil(rows / cell) + 2;
    const g = Array.from({ length: gh }, () => Array.from({ length: gw }, r));
    const sm = (t: number) => t * t * (3 - 2 * t);
    return (x: number, y: number) => {
      const fx = x / cell, fy = y / cell, ix = Math.floor(fx), iy = Math.floor(fy), tx = sm(fx - ix), ty = sm(fy - iy);
      const a = g[iy][ix] + (g[iy][ix + 1] - g[iy][ix]) * tx;
      const b = g[iy + 1][ix] + (g[iy + 1][ix + 1] - g[iy + 1][ix]) * tx;
      return a + (b - a) * ty;
    };
  };
  const o1 = octave(34), o2 = octave(17), o3 = octave(8);
  return Array.from({ length: rows + 1 }, (_, y) => Array.from({ length: cols + 1 }, (_, x) => (o1(x, y) * 0.62 + o2(x, y) * 0.28 + o3(x, y) * 0.1)));
}

/** 等高線 path;cell 是每格的像素大小 */
export function contourPath(cols: number, rows: number, cell: number, levels = 11, seed = 7): string {
  const f = noiseField(cols, rows, seed);
  let min = Infinity, max = -Infinity;
  for (const row of f) for (const v of row) { if (v < min) min = v; if (v > max) max = v; }
  const out: string[] = [];
  const p = (n: number) => Math.round(n * 10) / 10;
  for (let l = 1; l <= levels; l++) {
    const t = min + ((max - min) * l) / (levels + 1);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const a = f[y][x], b = f[y][x + 1], c = f[y + 1][x + 1], d = f[y + 1][x];
      const k = (a > t ? 8 : 0) | (b > t ? 4 : 0) | (c > t ? 2 : 0) | (d > t ? 1 : 0);
      if (k === 0 || k === 15) continue;
      const lerp = (u: number, v: number) => (t - u) / (v - u);
      const T: [number, number] = [x + lerp(a, b), y], R: [number, number] = [x + 1, y + lerp(b, c)];
      const B: [number, number] = [x + lerp(d, c), y + 1], L: [number, number] = [x, y + lerp(a, d)];
      const segs: [number, number][][] = ({
        1: [[L, B]], 2: [[B, R]], 3: [[L, R]], 4: [[T, R]], 5: [[L, T], [B, R]], 6: [[T, B]], 7: [[L, T]],
        8: [[L, T]], 9: [[T, B]], 10: [[T, R], [L, B]], 11: [[T, R]], 12: [[L, R]], 13: [[B, R]], 14: [[L, B]],
      } as Record<number, [number, number][][]>)[k] ?? [];
      for (const [u, v] of segs) out.push(`M${p(u[0] * cell)} ${p(u[1] * cell)}L${p(v[0] * cell)} ${p(v[1] * cell)}`);
    }
  }
  return out.join('');
}
