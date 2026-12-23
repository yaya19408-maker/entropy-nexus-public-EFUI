import { useMemo } from 'react';
import { contourPath } from './contours';

/** 主面板底層:地形等高線(慢慢漂移)、角落的點陣與四芒星。只是背景,不接受滑鼠。 */
export function StageBackdrop() {
  const d = useMemo(() => contourPath(96, 60, 20, 12, 23), []);
  const dots = (cols: number, rows: number) => {
    const out: string[] = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if ((x * 7 + y * 13) % 5 !== 0 && x + y * 0.6 < cols * 0.9) out.push(`M${x * 7} ${y * 7}h2.4v2.4h-2.4z`);
    return out.join('');
  };
  const grid = useMemo(() => dots(16, 9), []);
  return (
    <div className="stage-terrain" aria-hidden>
      <svg className="st-contour" viewBox="0 0 1920 1200" preserveAspectRatio="xMidYMid slice"><path d={d} /></svg>
      <svg className="st-dots st-dots-a" width="112" height="63" viewBox="0 0 112 63"><path d={grid} /></svg>
      <svg className="st-dots st-dots-b" width="112" height="63" viewBox="0 0 112 63"><path d={grid} /></svg>
      <svg className="st-star" width="28" height="28" viewBox="0 0 28 28"><path d="M14 0q2 12 14 14q-12 2 -14 14q-2 -12 -14 -14q12 -2 14 -14z" /></svg>
    </div>
  );
}
