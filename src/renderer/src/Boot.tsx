import { useEffect, useRef, useState, type CSSProperties } from 'react';
import logo from './assets/boot-logo.png';
import slogan from './assets/boot-slogan.png';
import terrainVideo from './assets/boot-terrain.mp4';
import { enter, startLoading, stopLoading } from './bootSound';

/** 開頭動畫:每次開啟只播一次(記在 sessionStorage,重新整理畫面不再播)。
 *  深色:黑底上波動的線框地形,白色的塔從下方升起、穿過 ENTROPY 與 NEXUS 之間的空格,字標是黑字白邊;
 *  四角是細線準星括號與斜紋刻度,左緣是進度線,旁邊直書 THE CODE MUST GROW,百分比固定在左下角。
 *  讀條時播 bombtest 與 Geiger 計數器(bootSound.ts);到 100% READY 時畫面微幅推進、一道掃光橫過字標,
 *  接著黃幕從左掃滿畫面並播 cassette 插入聲,再整片淡出露出主控。淺色主題顏色反過來。
 *  點一下或按任一鍵直接淡出。驗收測試(網址帶 noboot)與「減少動態效果」時不播。 */
const STEPS = [0, 4, 9, 13, 18, 23, 31, 38, 43, 50, 55, 62, 65, 71, 75, 82, 88, 92, 96, 98, 99, 100];
const TICK = 105;
const KEY = 'nexus.booted';
/** 字標圖裡 ENTROPY 與 NEXUS 之間空格的中心(佔整張寬度的比例)與寬度 */
const GAP_X = 0.5269, GAP_W = 0.052;
const LOGO_RATIO = 2400 / 199;

type Phase = 'load' | 'ready' | 'scan' | 'wipe' | 'hold' | 'out' | 'done';

export function shouldBoot(): boolean {
  try {
    if (new URLSearchParams(location.search).has('noboot')) return false;
    if (sessionStorage.getItem(KEY)) return false;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch { return false; }
  return true;
}

const useViewport = () => {
  const [vp, setVp] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setVp({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on); return () => removeEventListener('resize', on);
  }, []);
  return vp;
};

/** 線框地形:使用者用 Higgsfield 做的循環影片(已去掉音軌、補好循環接縫、放大到 1280×720)。淺色主題用 CSS 反轉成白底 */
function Terrain() {
  return <video className="boot-terrain" src={terrainVideo} autoPlay muted loop playsInline disablePictureInPicture />;
}

/** 兩側較矮的設備:中繼塔定位後才升起 */
function SideRigs({ style }: { style: CSSProperties }) {
  return (
    <svg className="boot-rigs" viewBox="0 0 1600 400" preserveAspectRatio="xMidYMax meet" style={style} aria-hidden>
      <defs>
        <linearGradient id="rig-y" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff07a" /><stop offset="0.45" stopColor="#f5df00" /><stop offset="1" stopColor="#9c8700" /></linearGradient>
      </defs>
      <g className="rig">
        {/* 左:天線桿、兩座儲槽、管線台 */}
        <path d="M188 400V128H196V112H212V128H220V400Z" /><path d="M172 116H236V122H172Z" /><path d="M204 112L300 60" className="rig-cable" />
        <path d="M60 400V300L74 286H150L164 300V400Z" /><path d="M74 300H150V378H74Z" className="rig-face" />
        <path d="M250 400V322H262V300H330V322H342V400Z" /><path d="M268 326H324V384H268Z" className="rig-face" />
        <path d="M0 400V364H48V352H128V364H176V400Z" />
        {/* 右:斜翼桅杆、控制櫃、細桿 */}
        <path d="M1278 400V150L1290 120H1302L1314 150V400Z" /><path d="M1296 168L1244 92L1252 88L1302 158Z" /><path d="M1296 168L1360 110L1366 116L1302 176Z" />
        <path d="M1350 400V318H1446V400Z" /><path d="M1362 330H1434V388H1362Z" className="rig-face" />
        <path d="M1494 400V160H1502V400Z" /><path d="M1480 166H1516V172H1480Z" /><path d="M1498 160L1400 118" className="rig-cable" />
        <path d="M1180 400V372H1600V400Z" /><path d="M1150 400V384H1190V400Z" />
      </g>
    </svg>
  );
}

/** 原創的塔(黃色,保留線條與明暗):A 字支架與活塞、底座、筆直的主桅,中段束環,頂端三片導流翼與往兩側拉出的電纜 */
function Tower({ style }: { style: CSSProperties }) {
  return (
    <svg className="boot-tower" viewBox="0 0 400 1000" style={style} aria-hidden>
      <defs>
        <linearGradient id="tw-y" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff27e" /><stop offset="0.42" stopColor="#f5df00" /><stop offset="0.58" stopColor="#d9c400" /><stop offset="1" stopColor="#8f7c00" /></linearGradient>
      </defs>
      <g className="tw-cable">
        <path d="M200 112L-900 760" /><path d="M200 112L1300 820" /><path d="M200 140L-700 980" /><path d="M200 140L1150 1000" />
      </g>
      {[
        // 底座:長平台、墊台、兩側的錨座
        'M24 1000V972H376V1000Z', 'M64 972L80 950H320L336 972Z', 'M30 972V956H62V972Z', 'M338 972V956H370V972Z',
        // A 字支架與交叉斜撐
        'M92 950L170 640H190L122 950Z', 'M308 950L230 640H210L278 950Z',
        'M120 890L276 772L281 779L125 897Z', 'M280 890L124 772L119 779L275 897Z',
        // 活塞
        'M140 950L178 730H188L152 950Z', 'M260 950L222 730H212L248 950Z',
        // 下段束環(兩層)
        'M146 668H254V650H246V606H238V592H162V606H154V650H146Z',
        // 中段束環
        'M164 354H236V340H228V326H172V340H164Z',
        // 頂冠
        'M188 128L192 100H208L212 128Z',
      ].map(d => <path key={d} className="tw-body" d={d} />)}
      <path className="tw-body" fillRule="evenodd" d="M183 592V150L190 128H210L217 150V592Z M197 560V178H203V560Z M197 312V200H203V312Z" />
      <g className="tw-blade">
        <path d="M200 104L58 30L64 24L204 98Z" /><path d="M200 104L322 8L330 14L204 108Z" /><path d="M202 108L374 74L376 82L204 114Z" />
      </g>
    </svg>
  );
}

/** 四角細線準星括號、斜紋刻度與尺規 */
function Frame({ w, h }: { w: number; h: number }) {
  const m = 26;
  const ticks = (x0: number, y: number, n: number, dir: 1 | -1) => Array.from({ length: n }, (_, i) => {
    const x = x0 + i * 13; const big = i % 5 === 0;
    return <path key={`${x0}-${y}-${i}`} d={`M${x} ${y}V${y + dir * (big ? 12 : 6)}`} />;
  });
  const hatch = (x: number, y: number, n: number, wd = 12, ht = 10) => Array.from({ length: n }, (_, i) => (
    <path key={`h${x}-${y}-${i}`} className="bf-hatch" d={`M${x + i * (wd + 6)} ${y + ht}L${x + i * (wd + 6) + ht} ${y}H${x + i * (wd + 6) + ht + wd}L${x + i * (wd + 6) + wd} ${y + ht}Z`} />
  ));
  const cross = (x: number, y: number, s = 7) => <path key={`c${x}-${y}`} d={`M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}`} />;
  const plus = (x: number, y: number, s = 8) => <path key={`p${x}-${y}`} d={`M${x - s} ${y}H${x + s}M${x} ${y - s}V${y + s}`} />;
  const cx = w / 2;
  return (
    <svg className="boot-frame" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <g className="bf-line">
        {/* 四角括號 */}
        <path d={`M${m} ${h * 0.3}V${m}H${m + 190}`} /><path d={`M${w - m - 300} ${m}H${w - m}V${h * 0.3}`} />
        <path d={`M${m} ${h * 0.7}V${h - m}H${m + 320}`} /><path d={`M${w - m - 170} ${h - m}H${w - m}V${h * 0.7}`} />
        {plus(m, h * 0.34)}{plus(m, h * 0.66)}{plus(w - m, h * 0.34)}{plus(w - m, h * 0.66)}
        {cross(w - m - 336, m)}{cross(m + 352, h - m)}
        {/* 上下中央的尺規 */}
        {ticks(cx - 190, m - 4, 30, 1)}{ticks(cx - 175, h - m + 4, 28, -1)}
        <path d={`M${cx - 190} ${m - 4}H${cx + 187}M${cx - 175} ${h - m + 4}H${cx + 176}`} className="bf-faint" />
        <path d={`M${cx - 200} ${m + 18}l5 -8l5 8z`} />
        {/* 右上的小方框 */}
        <path d={`M${w - m - 70} ${m + 26}h42v42h-42zM${w - m - 70} ${m + 68}l42 -42`} />
      </g>
      <g>{hatch(m + 210, m - 5, 4, 10, 10)}{hatch(m + 44, m + 52, 9)}{hatch(w - m - 250, h - m - 70, 10)}{hatch(w - m - 120, h - m - 6, 4, 10, 10)}</g>
      <text className="bf-code" x={w - m - 290} y={h - m - 2}>EN-SYS · 0001 · BOOT</text>
      <path className="bf-star" d={`M${w - m - 150} ${h - m - 150}q4 26 26 30q-22 4 -26 30q-4 -26 -26 -30q22 -4 26 -30z`} />
    </svg>
  );
}

export function Boot({ onDone }: { onDone: () => void }) {
  const { w, h } = useViewport();
  const [i, setI] = useState(0);
  const [phase, setPhase] = useState<Phase>('load');
  useEffect(() => { try { sessionStorage.setItem(KEY, '1'); } catch { /* 無法寫入就每次都播 */ } startLoading(); return () => stopLoading(0.1); }, []);
  useEffect(() => {
    if (phase !== 'load') return;
    if (i < STEPS.length - 1) {
      const t = setTimeout(() => setI(i + 1), TICK + (i % 5 === 2 ? 70 : 0));
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => { setPhase('ready'); stopLoading(); }, 120); return () => clearTimeout(t);
  }, [i, phase]);
  useEffect(() => {
    const next: Partial<Record<Phase, [Phase, number]>> = { ready: ['scan', 360], scan: ['wipe', 560], wipe: ['hold', 560], hold: ['out', 320], out: ['done', 720] };
    const n = next[phase];
    if (!n) { if (phase === 'done') onDone(); return; }
    const t = setTimeout(() => { setPhase(n[0]); if (n[0] === 'wipe') enter(); }, n[1]);
    return () => clearTimeout(t);
  }, [phase, onDone]);
  useEffect(() => {
    const skip = () => { stopLoading(0.1); setPhase(p => (p === 'out' || p === 'done' ? p : 'out')); };
    addEventListener('keydown', skip); return () => removeEventListener('keydown', skip);
  }, []);

  // 字標:盡量放大,左右各留 120px,高度不超過畫面 70%
  const lw = Math.min(w - 240, h * 0.7 * LOGO_RATIO);
  const lh = lw / LOGO_RATIO;
  // 塔:主桅寬 34 單位,要窄於字標空格的六成;高度最多畫面的 95%,底座貼著畫面下緣
  const s = Math.max(0.3, Math.min((h * 0.95) / 1000, (0.6 * GAP_W * lw) / 34));
  const tx = w / 2 + (GAP_X - 0.5) * lw;
  const towerStyle = { width: 400 * s, height: 1000 * s, left: tx - 200 * s } as CSSProperties;
  const mark = { WebkitMaskImage: `url(${logo})`, maskImage: `url(${logo})`, width: lw, height: lh } as CSSProperties;
  const p = STEPS[i];
  const done = phase !== 'load';
  return (
    <div className={`boot b-${phase}`} style={{ '--p': p / 100 } as CSSProperties} onClick={() => { stopLoading(0.1); setPhase(ph => (ph === 'out' || ph === 'done' ? ph : 'out')); }} aria-hidden>
      <div className="boot-scene">
        <Terrain />
        <div className="boot-word"><div className="boot-logo" style={mark} /></div>
        <SideRigs style={{ width: Math.min(w * 0.84, h * 1.5) }} />
        <Tower style={towerStyle} />
        <div className="boot-glint" style={{ top: `calc(50% + ${lh * 0.02}px)`, width: lw, marginLeft: -lw / 2 }} />
      </div>
      <Frame w={w} h={h} />
      <div className="boot-scanlines" />
      <div className="boot-bar"><i /></div>
      <div className="boot-slogan" style={{ WebkitMaskImage: `url(${slogan})`, maskImage: `url(${slogan})` } as CSSProperties} />
      <div className="boot-pct"><b>{p}%</b><em>{done ? 'READY' : 'LOADING'}</em></div>
      <div className="boot-wipe"><div className="boot-logo" style={mark} /></div>
    </div>
  );
}
