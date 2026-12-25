import type { CSSProperties } from 'react';
import { QUOTA_LOW, hhmm, pctText, type QuotaGroup, type QuotaKey } from './quota';

/**
 * 總管頭像與綠環之間的四個額度扇區(左上 Antigravity Gemini、右上 Claude Code、右下 Codex、左下 Antigravity Claude/GPT)。
 * 外框固定;填色用粗弧線的 stroke-dasharray 表示剩餘量,弧長(面積)與剩餘成正比,額度用掉時沿圓弧往起點後退。
 * 只有進場與數值改變時各跑一次過場,沒有無限循環的動畫。
 */
export const QUOTA_R_IN = 72;
export const QUOTA_R_OUT = 130;
const R_MID = (QUOTA_R_IN + QUOTA_R_OUT) / 2;
const BAND = QUOTA_R_OUT - QUOTA_R_IN;
const GAP = 5;

/** 每格從靠近垂直軸的一端開始填,往水平軸方向延伸;dir 1 為順時針 */
const SECTOR: Record<QuotaKey, { from: number; dir: 1 | -1 }> = {
  'agy-gemini': { from: 360 - GAP, dir: -1 }, // 左上:從頂端往左
  claude: { from: GAP, dir: 1 },              // 右上:從頂端往右
  codex: { from: 180 - GAP, dir: -1 },        // 右下:從底端往右
  'agy-other': { from: 180 + GAP, dir: 1 },   // 左下:從底端往左
};
const SPAN = 90 - GAP * 2;

const pt = (r: number, a: number) => [r * Math.sin(a * Math.PI / 180), -r * Math.cos(a * Math.PI / 180)].map(v => +v.toFixed(2));
/** 從 a0 沿 dir 方向畫 span 度的圓弧 */
const arc = (r: number, a0: number, dir: 1 | -1, span: number) => {
  const [x0, y0] = pt(r, a0), [x1, y1] = pt(r, a0 + dir * span);
  return `M${x0} ${y0}A${r} ${r} 0 0 ${dir === 1 ? 1 : 0} ${x1} ${y1}`;
};
/** 固定外框:環形扇區的封閉路徑 */
const frame = (a0: number, dir: 1 | -1) => {
  const a1 = a0 + dir * SPAN;
  const [ox0, oy0] = pt(QUOTA_R_OUT, a0), [ox1, oy1] = pt(QUOTA_R_OUT, a1);
  const [ix1, iy1] = pt(QUOTA_R_IN, a1), [ix0, iy0] = pt(QUOTA_R_IN, a0);
  const sw = dir === 1 ? 1 : 0;
  return `M${ox0} ${oy0}A${QUOTA_R_OUT} ${QUOTA_R_OUT} 0 0 ${sw} ${ox1} ${oy1}L${ix1} ${iy1}A${QUOTA_R_IN} ${QUOTA_R_IN} 0 0 ${1 - sw} ${ix0} ${iy0}Z`;
};

function tip(g: QuotaGroup): string {
  if (g.remaining === null) return `${g.name}:還沒有 5 小時額度的讀數`;
  const lines = [`${g.name} · 5 小時額度剩餘 ${Math.round(g.remaining * 100)}%`];
  lines.push(g.resetsAt ? `${hhmm(g.resetsAt)} 重置` : '下次使用後起算');
  if (g.weeklyOut) lines.push('每週額度已用盡');
  else if (g.weeklyRemaining !== null) lines.push(`每週額度剩餘 ${Math.round(g.weeklyRemaining * 100)}%`);
  return lines.join('\n');
}

export function QuotaRing({ groups, cx, cy }: { groups: QuotaGroup[]; cx: number; cy: number }) {
  const size = QUOTA_R_OUT * 2 + 8;
  return (
    <svg className="quota-ring" width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
      style={{ left: cx - size / 2, top: cy - size / 2 }} role="group" aria-label="各家 5 小時額度">
      <defs>
        <pattern id="q-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="7" className="q-hatch-line" />
        </pattern>
      </defs>
      {groups.map(g => {
        const s = SECTOR[g.key];
        const mid = s.from + s.dir * SPAN / 2;
        const [tx, ty] = pt(R_MID, mid);
        const empty = g.remaining === null;
        const low = !empty && g.remaining! < QUOTA_LOW;
        const fillD = arc(R_MID, s.from, s.dir, SPAN);
        const style = { '--q': g.remaining ?? 0 } as CSSProperties;
        return (
          <g key={g.key} className={`q-sec q-${g.key} ${empty ? 'empty' : ''} ${low ? 'low' : ''} ${g.weeklyOut ? 'week-out' : ''}`} style={style}
            role="img" aria-label={tip(g).replace(/\n/g, ',')}>
            <title>{tip(g)}</title>
            <path className="q-frame" d={frame(s.from, s.dir)} />
            {!empty && <path className="q-fill" d={fillD} pathLength={1} strokeWidth={BAND - 4} style={{ strokeDasharray: `${g.remaining} 1` }} />}
            {low && <path className="q-hatch" d={fillD} pathLength={1} strokeWidth={BAND - 4} stroke="url(#q-hatch)" style={{ strokeDasharray: `${g.remaining} 1` }} />}
            <text className="q-name" x={tx} y={ty - 15} textAnchor="middle">{g.short}</text>
            {g.weeklyOut
              ? <text className="q-week" x={tx} y={ty + 5} textAnchor="middle">週額度用盡</text>
              : <text className="q-pct" x={tx} y={ty + 7} textAnchor="middle">{pctText(g.remaining)}{empty ? '' : <tspan className="q-unit">%</tspan>}</text>}
            <text className="q-reset" x={tx} y={ty + 21} textAnchor="middle">{empty ? '未讀取' : g.resetsAt ? `${hhmm(g.resetsAt)} 重置` : '使用後起算'}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** 右側收合列:開會或打開對話、圓環內看不到額度時,改用四條直條加數字顯示(顏色、順序和圓環相同)。 */
export function TrayQuota({ groups }: { groups: QuotaGroup[] }) {
  return (
    <div className="tray-quota" role="group" aria-label="各家 5 小時額度">
      {groups.map(g => {
        const empty = g.remaining === null;
        return (
          <span key={g.key} className={`tq q-${g.key} ${empty ? 'empty' : ''} ${!empty && g.remaining! < QUOTA_LOW ? 'low' : ''} ${g.weeklyOut ? 'week-out' : ''}`} title={tip(g)}>
            <i className="tq-bar"><i style={{ '--q': g.remaining ?? 0 } as CSSProperties} /></i>
            <b>{g.weeklyOut ? '週' : pctText(g.remaining)}</b>
          </span>
        );
      })}
    </div>
  );
}
