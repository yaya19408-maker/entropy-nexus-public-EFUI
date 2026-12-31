import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import logo from './assets/boot-logo.png';
import slogan from './assets/boot-slogan.png';
import terrainVideo from './assets/boot-terrain.mp4';
import towerImg from './assets/boot-tower.png';
import rigsImg from './assets/boot-rigs.png';
import pipiImg from './assets/boot-pipi.png';
import parrotImg from './assets/boot-parrot.png';
import rabbitOnWhiteImg from './assets/boot-rabbit-on-white.png';
import rabbitOnBlackImg from './assets/boot-rabbit-on-black.png';
import { enter, startLoading, stopLoading } from './bootSound';
import { TerrainLines } from './TerrainLines';
import { VhBoot } from './VhBoot';
import { AqBoot } from './AqBoot';
import { getActiveThemePack } from './theme-pack';

/** 開頭動畫(視覺.txt 規格):
 *  0.0s 黑/白畫面;地形等高線(WebGL2,畫不出來時改播地形影片)1.2s 淡入;四角框線 0.6s 淡入
 *  0.2s 中繼塔(Gemini_Generated_Image_2346eeddf42276a2.jpeg 去背圖)升起 1.7s,主桅穿過 ENTROPY|NEXUS 空格、位於字標前
 *  1.75s 兩側設備升起 1.1s
 *  0.0~2.4s 左緣 5px 進度線 22 段不規則跳動至 100%,左下百分比同步標 LOADING
 *  2.5s 到 100% 換成 READY,讀條音效淡出,整個畫面 1.1s 推進到 103.5%
 *  2.9s 黃色掃光橫掃字標 0.55s,淡淡黃色掃描線閃過,左緣亮細黃線
 *  3.4s 黃幕左→右掃滿畫面 0.56s(並播放 cassette 一次),黃幕上字標為黑色
 *  4.0s 停 0.3s -> 4.3s 整片 0.7s 淡出,黑色字標微放大 -> 5.0s 結束
 *  點一下或按任一鍵直接跳到淡出。 */
const STEPS = [0, 4, 9, 13, 18, 23, 31, 38, 43, 50, 55, 62, 65, 71, 75, 82, 88, 92, 96, 98, 99, 100];
const STEP_TIMES = [0, 99, 217, 311, 470, 569, 678, 827, 916, 1030, 1134, 1307, 1401, 1520, 1624, 1782, 1876, 1985, 2109, 2213, 2302, 2400];

const KEY = 'nexus.booted';
const LOGO_ORIG_W = 2400;
const LOGO_ORIG_H = 199;
// boot-logo.png 實際墨跡範圍:ENTROPY 0..1201,空格 1202..1326,NEXUS+EN 1327..2399
const LOGO_LEFT_W = 1202;
const LOGO_RIGHT_X = 1326;
const LOGO_RIGHT_W = LOGO_ORIG_W - LOGO_RIGHT_X;
// ENTROPY 的 Y 右側是斜邊,視覺上比右側垂直的 N 離天線桿更遠;往右微調 0.26 倍字高讓中段空隙視覺平衡,同時確保 Y 上緣不碰塔
const LOGO_Y_OPTICAL_NUDGE = 0.26;
// NEXUS 半邊往左收:字的上緣到塔的空隙原本明顯比 Y 那側寬
const LOGO_N_OPTICAL_NUDGE = 0.10;
const TOWER_ORIG_W = 1138;
const TOWER_ORIG_H = 1266;
const TOWER_RATIO = 1138 / 1266;
const TOWER_MAST_FRAC = 0.5703;
const PIPI_RATIO = 217 / 280;
const PIPI_ANCHOR_X = 942;
const PIPI_ANCHOR_Y = 1095;
// boot-logo.png(2400×199)上緣水平線:E(NEXUS) x=1515..1650,頂邊在 y=3
const LOGO_FLAT_TOP_Y = 3;
// boot-parrot.png:374×360;爪底在圖高 94.9%、爪子中心在圖寬 30.2%(尾巴垂到爪子下方)
const PARROT_RATIO = 374 / 360;
const PARROT_FOOT_Y = 0.949;
const PARROT_FOOT_X = 0.302;
const PARROT_HEIGHT_SCALE = 0.5;
const PARROT_ANCHOR_X = 1582;

// 兔子放在右側實心方塊裡(boot-logo.png 座標 x=2203..2400、y=3..197)。圖已含「EN」壓到兔子處的反色
const EN_SQUARE = { x: 2203, y: 3, w: 197, h: 194 };

const BOOT_ANIMALS = ['pipi', 'parrot', 'rabbit'] as const;
type BootAnimal = (typeof BOOT_ANIMALS)[number];

/** 每次開場出現 1 到 3 隻(數量各三分之一,哪幾隻隨機)。 */
function pickBootAnimals(): BootAnimal[] {
  if (import.meta.env.MODE === 'test' || import.meta.env.DEV) {
    try {
      const v = (new URLSearchParams(location.search).get('animal') ?? '').split(',');
      const forced = BOOT_ANIMALS.filter(x => v.includes(x));
      if (forced.length) return forced;
    } catch { /* 測試參數無效時改回隨機 */ }
  }
  const pool: BootAnimal[] = [...BOOT_ANIMALS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 1 + Math.floor(Math.random() * BOOT_ANIMALS.length));
}

function getPipiHeightFrac(): number {
  try {
    const v = new URLSearchParams(location.search).get('pipi');
    if (v === '12') return 0.12;
    if (v === '8') return 0.08;
  } catch { /* 預設 8% */ }
  return 0.08;
}
// boot-tower.png(1138×1266,主桅 x=649)依高度比例量測到的左右半寬(原圖 px)
const TOWER_PROFILE: readonly [number, number, number][] = [
  [0.0, 45, 45], [0.20, 62, 61], [0.25, 66, 66], [0.30, 71, 69],
  [0.35, 75, 73], [0.40, 85, 79], [0.45, 94, 90], [0.50, 112, 110],
  [0.55, 128, 142], [0.60, 184, 158],
];

function towerHalfWidths(fracTop: number, fracBot: number): [number, number] {
  let maxL = 62;
  let maxR = 61;
  for (let i = 0; i < TOWER_PROFILE.length; i++) {
    const [f, l, r] = TOWER_PROFILE[i];
    if (f >= fracTop - 0.04 && f <= fracBot + 0.04) {
      if (l > maxL) maxL = l;
      if (r > maxR) maxR = r;
    }
  }
  for (const q of [fracTop, fracBot]) {
    if (q <= 0 || q >= 0.60) continue;
    for (let i = 1; i < TOWER_PROFILE.length; i++) {
      const [f0, l0, r0] = TOWER_PROFILE[i - 1];
      const [f1, l1, r1] = TOWER_PROFILE[i];
      if (q >= f0 && q <= f1) {
        const t = (q - f0) / (f1 - f0);
        maxL = Math.max(maxL, l0 + (l1 - l0) * t);
        maxR = Math.max(maxR, r0 + (r1 - r0) * t);
        break;
      }
    }
  }
  return [maxL, maxR];
}
const RIGS_ORIG_W = 2560;
const RIGS_ORIG_H = 733;
const RIGS_MAST_FRAC = 1275 / 2560;

type Phase = 'wait' | 'load' | 'ready' | 'scan' | 'wipe' | 'out' | 'done';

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
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return vp;
};

/** 四角框線:16:9 透明極簡介面框線圖層(深色白線+黃斜紋 #F5DF00;淺色黑線+灰斜紋) */
function Frame({ w, h }: { w: number; h: number }) {
  const m = 36;
  const cx = w / 2;
  const ticks = (x: number, y: number, n: number, dir: number) =>
    Array.from({ length: n }, (_, i) => <path key={`t${x}-${i}`} d={`M${x + i * 13} ${y}v${dir * (i % 5 === 0 ? 11 : 5)}`} />);
  const hatch = (x: number, y: number, n: number, wd = 12, ht = 10) =>
    Array.from({ length: n }, (_, i) => (
      <path key={`h${x}-${y}-${i}`} className="bf-hatch"
        d={`M${x + i * (wd + 6)} ${y + ht}L${x + i * (wd + 6) + ht} ${y}H${x + i * (wd + 6) + ht + wd}L${x + i * (wd + 6) + wd} ${y + ht}Z`} />
    ));
  const cross = (x: number, y: number, s = 7) => <path key={`c${x}-${y}`} d={`M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}`} />;
  const plus = (x: number, y: number, s = 8) => <path key={`p${x}-${y}`} d={`M${x - s} ${y}H${x + s}M${x} ${y - s}V${y + s}`} />;

  return (
    <svg className="boot-frame" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <g className="bf-line">
        <path d={`M${m} ${h * 0.24}V${m}H${m + 190}`} />
        <path d={`M${w - m - 300} ${m}H${w - m}V${h * 0.24}`} />
        <path d={`M${m} ${h * 0.76}V${h - m}H${m + 320}`} />
        <path d={`M${w - m - 170} ${h - m}H${w - m}V${h * 0.76}`} />
        {plus(m, h * 0.27)}{plus(m, h * 0.73)}{plus(w - m, h * 0.27)}{plus(w - m, h * 0.73)}
        {cross(w - m - 336, m)}{cross(m + 352, h - m)}
        {ticks(cx - 190, m - 4, 30, 1)}{ticks(cx - 175, h - m + 4, 28, -1)}
        <path d={`M${cx - 190} ${m - 4}H${cx + 187}M${cx - 175} ${h - m + 4}H${cx + 176}`} className="bf-faint" />
        <path d={`M${cx - 200} ${m + 18}l5 -8l5 8z`} />
        <path d={`M${w - m - 70} ${m + 26}h42v42h-42zM${w - m - 70} ${m + 68}l42 -42`} />
      </g>
      <g>{hatch(m + 210, m - 5, 4, 10, 10)}{hatch(m + 36, m + 42, 9)}{hatch(w - m - 250, h - m - 70, 10)}{hatch(w - m - 120, h - m - 6, 4, 10, 10)}</g>
      <g className="bf-code-tag">
        <rect x={w - m - 298} y={h - m - 22} width={156} height={18} />
        <text className="bf-code" x={w - m - 290} y={h - m - 9}>EN-SYS · 0001 · BOOT</text>
      </g>
    </svg>
  );
}

export const Boot = memo(function Boot({ onDone, onRevealReady }: { onDone: () => void; onRevealReady?: () => void }) {
  if (getActiveThemePack() === 'vh') return <VhBoot onDone={onDone} onRevealReady={onRevealReady} />;
  if (getActiveThemePack() === 'aq') return <AqBoot onDone={onDone} onRevealReady={onRevealReady} />;
  return <EfBoot onDone={onDone} onRevealReady={onRevealReady} />;
});

function EfBoot({ onDone, onRevealReady }: { onDone: () => void; onRevealReady?: () => void }) {
  const { w, h } = useViewport();
  const [phase, setPhase] = useState<Phase>('wait');
  const [animals] = useState<BootAnimal[]>(pickBootAnimals);
  const [noGl, setNoGl] = useState(false);
  const failGl = useCallback(() => setNoGl(true), []);
  const [covered, setCovered] = useState(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const skippedRef = useRef(false);
  const revealedRef = useRef(false);
  const bootRootRef = useRef<HTMLDivElement>(null);
  const pctTextRef = useRef<HTMLElement>(null);

  const reveal = useCallback(() => {
    if (revealedRef.current) return;
    revealedRef.current = true;
    onRevealReady?.();
  }, [onRevealReady]);

  const skip = useCallback(() => {
    if (skippedRef.current) return;
    skippedRef.current = true;
    reveal();
    const timers = timersRef.current;
    timers.forEach(clearTimeout);
    timers.length = 0;
    stopLoading(0.1);
    setPhase(p => (p === 'out' || p === 'done' ? p : 'out'));
    timers.push(setTimeout(() => setPhase('done'), 700));
  }, [reveal]);

  useEffect(() => {
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 無法寫入就每次都播 */ }
    const timers = timersRef.current;
    startLoading(() => {
      if (skippedRef.current) return;
      setPhase('load');
      for (let idx = 1; idx < STEPS.length; idx++) {
        const val = STEPS[idx];
        timers.push(setTimeout(() => {
          if (bootRootRef.current) bootRootRef.current.style.setProperty('--p', String(val / 100));
          if (pctTextRef.current) pctTextRef.current.textContent = val + '%';
        }, STEP_TIMES[idx]));
      }
      timers.push(setTimeout(() => { setPhase('ready'); stopLoading(0.25); reveal(); }, 2500));
      timers.push(setTimeout(() => setPhase('scan'), 2900));
      timers.push(setTimeout(() => { setPhase('wipe'); enter(); }, 3400));
      // 黃幕(0.56s)蓋滿後地形看不到了,停掉繪圖;按鍵跳過時計時器已清掉,會畫到淡出結束
      timers.push(setTimeout(() => setCovered(true), 4000));
      timers.push(setTimeout(() => { skippedRef.current = true; setPhase('out'); }, 4300));
      timers.push(setTimeout(() => setPhase('done'), 5000));
    });

    addEventListener('keydown', skip);
    return () => {
      timers.forEach(clearTimeout);
      timers.length = 0;
      removeEventListener('keydown', skip);
      stopLoading(0.1);
      reveal();
    };
  }, [skip, reveal]);

  useEffect(() => {
    if (phase === 'done') onDone();
  }, [phase, onDone]);

  const tx = w / 2;
  const th = h * 0.96;
  const tw = th * TOWER_RATIO;
  const scale = th / TOWER_ORIG_H;
  const rw = RIGS_ORIG_W * scale;
  const rh = RIGS_ORIG_H * scale;
  // 中繼塔底在 1.10 * h,頂在 1.10 * h - th;字標置中於 0.50 * h
  const towerTop = h * 1.1 - th;
  const pad = Math.min(Math.max(16, h * 0.028), w * 0.032);
  const sloganRight = 5 + h * 0.38 * (110 / 1600);
  const edgeZoomed = w / 2 - (w / 2 - (sloganRight + 18)) / 1.035;
  const edge = Math.max(Math.min(Math.max(20, w * 0.04), 80), edgeZoomed);
  const lhIdeal = Math.min(h * 0.125, 160);
  let k = lhIdeal / LOGO_ORIG_H;
  let gapL = 0;
  let gapR = 0;
  // 兩輪收斂:依字標實際佔用的塔高範圍算左右半寬,避免任何視窗比例壓字
  for (let pass = 0; pass < 2; pass++) {
    const lhEst = LOGO_ORIG_H * k;
    const fTop = Math.max(0, Math.min(0.6, (h * 0.5 - lhEst / 2 - towerTop) / th));
    const fBot = Math.max(0, Math.min(0.6, (h * 0.5 + lhEst / 2 - towerTop) / th));
    const [halfL, halfR] = towerHalfWidths(fTop, fBot);
    gapL = halfL * scale + pad;
    gapR = halfR * scale + pad;
    const kMaxL = Math.max(0.08, (tx - gapL - edge) / LOGO_LEFT_W);
    const kMaxR = Math.max(0.08, (w - tx - gapR - edge) / LOGO_RIGHT_W);
    k = Math.min(lhIdeal / LOGO_ORIG_H, kMaxL, kMaxR);
  }
  const lh = LOGO_ORIG_H * k;
  const logoTop = h / 2 - lh / 2;
  const leftW = LOGO_LEFT_W * k;
  const rightW = LOGO_RIGHT_W * k;
  const leftX = tx - gapL - leftW + lh * LOGO_Y_OPTICAL_NUDGE;
  const rightX = tx + gapR - lh * LOGO_N_OPTICAL_NUDGE;
  const fullMaskW = LOGO_ORIG_W * k;
  const leftStyle: CSSProperties = {
    left: leftX, top: logoTop, width: leftW, height: lh,
    WebkitMaskImage: `url(${logo})`, maskImage: `url(${logo})`,
    WebkitMaskSize: `${fullMaskW}px ${lh}px`, maskSize: `${fullMaskW}px ${lh}px`,
    WebkitMaskPosition: '0px 0px', maskPosition: '0px 0px',
  };
  const rightStyle: CSSProperties = {
    left: rightX, top: logoTop, width: rightW, height: lh,
    WebkitMaskImage: `url(${logo})`, maskImage: `url(${logo})`,
    WebkitMaskSize: `${fullMaskW}px ${lh}px`, maskSize: `${fullMaskW}px ${lh}px`,
    WebkitMaskPosition: `${-LOGO_RIGHT_X * k}px 0px`, maskPosition: `${-LOGO_RIGHT_X * k}px 0px`,
  };
  const wordmark = (
    <div className="boot-logo-group">
      <div className="boot-logo-part l" style={leftStyle} />
      <div className="boot-logo-part r" style={rightStyle} />
    </div>
  );
  const glintLeft = leftX;
  const glintWidth = (rightX + rightW) - leftX;
  const pipiFrac = getPipiHeightFrac();
  const ph = h * pipiFrac;
  const pw = ph * PIPI_RATIO;
  const pipiLeft = tx + (PIPI_ANCHOR_X - TOWER_ORIG_W * TOWER_MAST_FRAC) * scale - pw / 2;
  const pipiBottom = (1 - PIPI_ANCHOR_Y / TOWER_ORIG_H) * th - h * 0.1;
  const logoFlatTop = logoTop + LOGO_FLAT_TOP_Y * k;
  const parH = ph * PARROT_HEIGHT_SCALE;
  const parW = parH * PARROT_RATIO;
  const parrotLeft = rightX + (PARROT_ANCHOR_X - LOGO_RIGHT_X) * k - parW * PARROT_FOOT_X;
  const parrotTop = logoFlatTop - parH * PARROT_FOOT_Y;

  return (
    <div ref={bootRootRef} className={`boot b-${phase}`} style={{ '--p': 0 } as CSSProperties} onClick={skip} aria-hidden>
      <div className="boot-scene">
        {noGl
          ? <video className="boot-terrain" src={terrainVideo} autoPlay muted loop playsInline disablePictureInPicture />
          : <TerrainLines className="boot-terrain" stopped={covered} onFail={failGl} />}
        <div className="boot-word">{wordmark}</div>
        <img className="boot-rigs" src={rigsImg} alt="" style={{ width: rw, height: rh, left: tx - rw * RIGS_MAST_FRAC }} />
        <img className="boot-tower" src={towerImg} alt="" style={{ width: tw, height: th, left: tx - tw * TOWER_MAST_FRAC }} />
        {animals.includes('pipi') && (
          <div className="boot-pipi-wrap" style={{ width: pw, height: ph, left: pipiLeft, bottom: pipiBottom }}>
            <i className="boot-pipi-shadow" />
            <img className="boot-pipi" src={pipiImg} alt="" />
          </div>
        )}
        {animals.includes('parrot') && (
          <div className="boot-logo-animal is-parrot" data-boot-animal="parrot" style={{ width: parW, height: parH, left: parrotLeft, top: parrotTop }}>
            <i className="boot-logo-animal-shadow" />
            <img className="boot-parrot" src={parrotImg} alt="" />
          </div>
        )}
        {animals.includes('rabbit') && (
          <div className="boot-rabbit" data-boot-animal="rabbit" style={{ width: EN_SQUARE.w * k, height: EN_SQUARE.h * k, left: rightX + (EN_SQUARE.x - LOGO_RIGHT_X) * k, top: logoTop + EN_SQUARE.y * k }}>
            <img className="on-white" src={rabbitOnWhiteImg} alt="" />
            <img className="on-black" src={rabbitOnBlackImg} alt="" />
          </div>
        )}
        <div className="boot-glint" style={{ top: `calc(50% + ${lh * 0.02}px)`, left: glintLeft, width: glintWidth }} />
      </div>
      <Frame w={w} h={h} />
      <div className="boot-scanlines" />
      <div className="boot-bar"><i /></div>
      <div className="boot-slogan" style={{ WebkitMaskImage: `url(${slogan})`, maskImage: `url(${slogan})` } as CSSProperties} />
      <div className="boot-pct"><b ref={pctTextRef}>0%</b><em>{phase === 'wait' || phase === 'load' ? 'LOADING' : 'READY'}</em></div>
      <div className="boot-wipe">{wordmark}</div>
    </div>
  );
}
