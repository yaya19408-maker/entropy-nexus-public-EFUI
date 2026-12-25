import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { QUOTA_LOW, isAltPeriod, pctText, resetText, shortPeriod, type QuotaGroup, type QuotaKey } from './quota';
import { CHIEF_FACE_R } from './ring-layout';
import { HALF_GAP, QUOTA_R_IN, QUOTA_R_OUT, layoutText, type RowKey, type RowPlace } from './quota-geom';

export { QUOTA_R_IN, QUOTA_R_OUT };

/**
 * 總管頭像與中央環之間的四個額度扇區(左上 Antigravity Gemini、右上 Claude Code、右下 Codex、左下 Antigravity Claude/GPT)。
 * 造型跟圓環外圍的「規劃/待命/執行」區塊同一套:直線端點、1.5px 實線框、平面填色,沒有圓角、發光、漸層與半透明色塊。
 * - 填色是一塊實心的環形扇區,角度(面積)和 5 小時剩餘成正比,用掉的部分沿圓弧往起點後退。
 * - 字疊兩層:填色上的字用填色的反色,沒填到的地方用一般墨色(各自用 clipPath 裁切),不靠描邊。
 * - 低於 15% 在填色上加 45° 斜線;還沒有讀數時整格虛線框加斜線,不當成 0% 或 100%。
 * - 動效:進場組裝 360ms snap(每格晚 45ms)、數值改變時灌滿 450ms mech,各跑一次;減少動態效果時直接顯示。
 */
/** 四格都從各自逆時針那一端開始填,順時針延伸;消耗時填色往回退,補滿時順時針長回來 */
const SECTOR: Record<QuotaKey, { from: number; dir: 1 | -1 }> = {
  'agy-gemini': { from: 270, dir: 1 },
  claude: { from: 0, dir: 1 },
  codex: { from: 90, dir: 1 },
  'agy-other': { from: 180, dir: 1 },
};
const MID_DEG = 45;

const pt = (r: number, a: number) => [r * Math.sin(a * Math.PI / 180), -r * Math.cos(a * Math.PI / 180)].map(v => +v.toFixed(2));
/** 半徑 r 的圓與「離軸線 HALF_GAP 的平行線」交點對應的角度偏移 */
const edge = (r: number) => Math.asin(HALF_GAP / r) * 180 / Math.PI;
/**
 * 一格裡從 k0 到 k1(0 到 1)那一段的封閉路徑。外弧與內弧各自從平行線交點起算,
 * 所以整格(0 到 1)的兩端是一條垂直線與一條水平線;中間的分界是外弧點連到內弧點的直線。
 */
const partD = (from: number, dir: 1 | -1, k0: number, k1: number) => {
  const at = (r: number, k: number) => {
    const e = edge(r);
    return from + dir * (e + (90 - 2 * e) * k);
  };
  const [ox0, oy0] = pt(QUOTA_R_OUT, at(QUOTA_R_OUT, k0)), [ox1, oy1] = pt(QUOTA_R_OUT, at(QUOTA_R_OUT, k1));
  const [ix1, iy1] = pt(QUOTA_R_IN, at(QUOTA_R_IN, k1)), [ix0, iy0] = pt(QUOTA_R_IN, at(QUOTA_R_IN, k0));
  const sw = dir === 1 ? 1 : 0;
  return `M${ox0} ${oy0}A${QUOTA_R_OUT} ${QUOTA_R_OUT} 0 0 ${sw} ${ox1} ${oy1}L${ix1} ${iy1}A${QUOTA_R_IN} ${QUOTA_R_IN} 0 0 ${1 - sw} ${ix0} ${iy0}Z`;
};

const at = (p: RowPlace) => `translate(${p.x} ${p.y})${p.k < 1 ? ` scale(${p.k})` : ''}`;

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** cubic-bezier(0.7, 0, 0.2, 1) 的近似:慢起、硬停 */
const mech = (t: number) => {
  const p = Math.min(1, Math.max(0, t));
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
};

/** 填色與數字一起灌到新值(450ms mech,只在數值改變時跑一次;進場時從 0 開始) */
function useFill(target: number | null): number | null {
  const [v, setV] = useState<number | null>(target === null ? null : 0);
  const from = useRef(0);
  useEffect(() => {
    if (target === null) { setV(null); from.current = 0; return; }
    if (reduced()) { setV(target); from.current = target; return; }
    const start = performance.now(), a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = mech((t - start) / 450);
      const now = a + (target - a) * k;
      setV(now);
      from.current = now;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return v;
}

function details(g: QuotaGroup): string[] {
  if (g.remaining === null) return ['還沒有額度讀數'];
  const period = g.period ?? '5 小時'; const lines = [`${period}剩餘 ${Math.round(g.remaining * 100)}%`, resetText(g.resetsAt)];
  if (g.weeklyOut) lines.push('每週額度已用盡');
  else if (g.weeklyRemaining !== null && period !== '每週') lines.push(`每週剩餘 ${Math.round(g.weeklyRemaining * 100)}%`);
  return lines;
}

function Sector({ g, i, folded, onHover }: { g: QuotaGroup; i: number; folded: boolean; onHover: (k: QuotaKey | null) => void }) {
  const s = SECTOR[g.key];
  const shown = useFill(g.remaining);
  const empty = g.remaining === null;
  const low = !empty && g.remaining! < QUOTA_LOW;
  const [mx, my] = pt(QUOTA_R_IN + 1, s.from + s.dir * MID_DEG);
  const sx = Math.sign(mx), sy = Math.sign(my);
  const altPeriod = !empty && isAltPeriod(g) ? shortPeriod(g.period) : '';
  const eyebrow = altPeriod ? `${g.en} · ${altPeriod}` : g.en;
  const second = empty ? 'none' : g.weeklyOut ? 'week' : 'pct';
  // 先用估計寬度排版,掛上去後量實際的字寬(字型載入後再量一次)重排
  const meas = useRef<SVGGElement>(null);
  const [need, setNeed] = useState<Record<RowKey, number>>({ en: eyebrow.length * 7.4, pct: 64, none: 42, week: 76 });
  useLayoutEffect(() => {
    const run = () => {
      const m = meas.current;
      if (!m) return;
      const w = (c: string) => (m.querySelector(c) as SVGGraphicsElement | null)?.getBBox().width ?? 0;
      const wk = w('.q-week-t');
      const n = { en: w('.q-en'), pct: w('.q-pct'), none: w('.q-none'), week: wk > 0 ? Math.ceil(wk + 16) : 76 };
      if (n.en > 0) setNeed(p => (Math.abs(p.en - n.en) + Math.abs(p.pct - n.pct) + Math.abs(p.none - n.none) + Math.abs(p.week - n.week) > 0.5 ? n : p));
    };
    run();
    const fonts = document.fonts;
    void fonts?.ready.then(run);
    fonts?.addEventListener?.('loadingdone', run);
    return () => fonts?.removeEventListener?.('loadingdone', run);
  }, [eyebrow]);
  const lay = layoutText(sx, sy, need, second);
  const full = partD(s.from, s.dir, 0, 1);
  const k = Math.max(0, Math.min(1, shown ?? 0));
  const fillD = partD(s.from, s.dir, 0, k);
  const clip = `q-clip-${g.key}`;
  const words = (
    <>
      <text className={`q-en ${altPeriod ? 'has-period' : ''}`} transform={at(lay.en)} textAnchor="middle">{eyebrow}</text>
      {empty && <text className="q-none" transform={at(lay.none)} textAnchor="middle">未讀取</text>}
    </>
  );
  return (
    <g className={`q-sec q-${g.key} ${empty ? 'empty' : ''} ${low ? 'low' : ''} ${g.weeklyOut ? 'week-out' : ''}`} style={{ '--i': i } as CSSProperties}
      role="img" aria-label={`${g.name}:${details(g).join(',')}`} tabIndex={folded ? -1 : 0}
      onMouseEnter={() => onHover(g.key)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(g.key)} onBlur={() => onHover(null)}>
      <clipPath id={clip}><path d={fillD} /></clipPath>
      {/* 墨色那層裁掉填色範圍(大方框減去填色,evenodd),字超出扇區時也不會被切掉 */}
      <clipPath id={`${clip}-rest`}><path clipRule="evenodd" d={`M-400 -400H400V400H-400Z${fillD}`} /></clipPath>
      <path className="q-plate" d={full} />
      {!empty && <path className="q-fill" d={fillD} />}
      {(low || g.weeklyOut) && <path className="q-hatch" d={fillD} fill="url(#q-hatch-low)" />}
      {empty && <path className="q-hatch" d={full} fill="url(#q-hatch-empty)" />}
      <path className="q-frame" d={full} />
      <g className="qr-text" clipPath={empty ? undefined : `url(#${clip}-rest)`}>{words}</g>
      {!empty && <g className="qr-text on" clipPath={`url(#${clip})`}>{words}</g>}
      {!empty && !g.weeklyOut && (
        <text className="q-pct q-pct-fg" transform={at(lay.pct)} textAnchor="middle">{pctText(shown)}<tspan className="q-unit" dx={1}>%</tspan></text>
      )}
      {g.weeklyOut && (
        <g className="q-week" transform={at(lay.week)}>
          <rect x={-need.week / 2} y={-10} width={need.week} height={20} />
          <text x={0} y={0.5} textAnchor="middle" dominantBaseline="central">週額度用盡</text>
        </g>
      )}
      {/* 量字寬用(不顯示):百分比用最寬的「100%」量,數字變動時版面不會跟著跳 */}
      <g ref={meas} className="q-meas" aria-hidden="true">
        <text className={`q-en ${altPeriod ? 'has-period' : ''}`}>{eyebrow}</text>
        <text className="q-pct">100<tspan className="q-unit" dx={1}>%</tspan></text>
        <text className="q-none">未讀取</text>
        <g className="q-week"><text className="q-week-t">週額度用盡</text></g>
      </g>
    </g>
  );
}

/** 收起時縮到總管頭像的半徑,整組藏在頭像底下 */
const FOLD_SCALE = CHIEF_FACE_R / QUOTA_R_OUT;

/** folded:總管開會時扇區往總管頭像底下收起,散會後再展開(只用 transform,不重新掛載,數值與填色保留) */
export function QuotaRing({ groups, cx, cy, folded = false }: { groups: QuotaGroup[]; cx: number; cy: number; folded?: boolean }) {
  const size = QUOTA_R_OUT * 2 + 8;
  const [hover, setHover] = useState<QuotaKey | null>(null);
  useEffect(() => { if (folded) setHover(null); }, [folded]);
  const hg = folded ? null : groups.find(g => g.key === hover) ?? null;
  // 懸浮卡放不下時(圓環靠近版面左緣,.ring 會裁掉超出的部分)改到圓環另一側,再夾在版面內
  const cardRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = cardRef.current, box = el?.offsetParent as HTMLElement | null;
    if (!el || !box || !hg) return;
    const s = SECTOR[hg.key];
    const [ex, ey] = pt(QUOTA_R_OUT + 12, s.from + s.dir * MID_DEG);
    const W = box.clientWidth, H = box.clientHeight, w = el.offsetWidth, h = el.offsetHeight, PAD = 8;
    let left = ex < 0 ? cx + ex - w : cx + ex;
    if (left < PAD) left = cx + QUOTA_R_OUT + 12;
    if (left + w > W - PAD) left = Math.min(left, cx - QUOTA_R_OUT - 12 - w);
    left = Math.max(PAD, Math.min(W - w - PAD, left));
    const top = Math.max(PAD, Math.min(H - h - PAD, cy + ey - h / 2));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.transform = 'none';
    el.dataset.placed = left > cx ? 'r' : 'l';
  }, [hg, cx, cy]);
  // 懸浮卡貼在扇區外側:左半邊的扇區往左展開,右半邊往右
  const card = hg ? (() => {
    const s = SECTOR[hg.key];
    const [ex, ey] = pt(QUOTA_R_OUT + 12, s.from + s.dir * MID_DEG);
    return { left: cx + ex, top: cy + ey, side: ex < 0 ? 'l' : 'r', up: ey < 0 };
  })() : null;
  return (
    <>
      <svg className={`quota-ring ${folded ? 'folded' : ''}`} width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
        style={{ left: cx - size / 2, top: cy - size / 2, '--q-fold': FOLD_SCALE.toFixed(3) } as CSSProperties}
        role="group" aria-label="各家額度" aria-hidden={folded || undefined}>
        <defs>
          <pattern id="q-hatch-low" width="6.5" height="6.5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect x="0" y="0" width="1.5" height="6.5" className="q-hatch-low-line" />
          </pattern>
          <pattern id="q-hatch-empty" width="6.5" height="6.5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect x="0" y="0" width="1.5" height="6.5" className="q-hatch-empty-line" />
          </pattern>
        </defs>
        {groups.map((g, i) => (
          <g key={g.key} className="q-fold" style={{ '--i': i } as CSSProperties}>
            <Sector g={g} i={i} folded={folded} onHover={setHover} />
          </g>
        ))}
      </svg>
      {hg && card && (
        <div key={hg.key} ref={cardRef} className={`q-card q-${hg.key} side-${card.side} ${card.up ? 'up' : 'down'}`} style={{ left: card.left, top: card.top }} role="tooltip">
          <span className="q-card-en">{hg.en}{isAltPeriod(hg) ? ` · ${hg.period}` : ''}</span>
          <b className="q-card-name">{hg.name}</b>
          {details(hg).map(l => <span key={l} className="q-card-row">{l}</span>)}
        </div>
      )}
    </>
  );
}

/**
 * 右欄的額度:開會或打開對話、圓環內看不到額度時顯示(顏色、順序和圓環相同)。
 * 收合軌用四條直條加數字;wide 是右欄展開時放在欄頂的一排橫條,不隨任務清單捲動。
 */
export function TrayQuota({ groups, wide = false }: { groups: QuotaGroup[]; wide?: boolean }) {
  const anyAlt = groups.some(g => g.remaining !== null && isAltPeriod(g));
  return (
    <div className={`tray-quota ${wide ? 'wide' : ''} ${anyAlt ? 'has-period' : ''}`} role="group" aria-label="各家額度">
      {groups.map(g => {
        const empty = g.remaining === null;
        const pLabel = !empty && isAltPeriod(g) ? shortPeriod(g.period) : '';
        return (
          <span key={g.key} className={`tq q-${g.key} ${empty ? 'empty' : ''} ${!empty && g.remaining! < QUOTA_LOW ? 'low' : ''} ${g.weeklyOut ? 'week-out' : ''}`}
            role="img" aria-label={`:`} title={`\n`}>
            {wide && <em className="tq-en" aria-hidden="true">{g.short}</em>}
            {wide && anyAlt && <span className="tq-per-row" aria-hidden="true">{pLabel && <i className="tq-period">{pLabel}</i>}</span>}
            <i className="tq-bar"><i style={{ '--q': g.remaining ?? 0 } as CSSProperties} /></i>
            {!wide && pLabel && <i className="tq-period" aria-hidden="true">{pLabel}</i>}
            <b>{g.weeklyOut ? '週' : empty ? '—' : pctText(g.remaining)}</b>
          </span>
        );
      })}
    </div>
  );
}
