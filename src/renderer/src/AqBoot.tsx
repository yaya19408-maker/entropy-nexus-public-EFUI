import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import darkVideo from './assets/aq-boot-dark.mp4';
import lightVideo from './assets/aq-boot-light.mp4';
import { prefersReducedMotion } from './theme-pack';

const KEY = 'nexus.booted';
/** 影片原始尺寸與片中水晶球的位置（佔影片高度的比例） */
const VID_W = 1920;
const VID_H = 1080;
const ORB_Y = 0.38;
const ORB_D = 0.278;
/** 片中水晶球成形並停穩的時間（秒） */
const ORB_SETTLED = 2.02;
/** 影片沒有推進時，最多等多久就直接進字樣彈出 */
const DROP_FALLBACK_MS = 3000;
/** 字樣彈出後多久顯示 READY、多久收回 */
const READY_AFTER = 1350;
const OUT_AFTER = 1500;
/** 收回後：水晶球飛到頂列 0.85 秒，再彈出 EN 0.7 秒 */
const DONE_AFTER_OUT = 1650;

type Phase = 'play' | 'drop' | 'ready' | 'out';

const useViewport = () => {
  const [vp, setVp] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setVp({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return vp;
};

/** 開頭音效關閉（nexus.bootSound=0，與 EF 開頭同一個開關）或提示音關閉（nexus.muted=1）時不出聲。 */
export function aqBootSilent(): boolean {
  try { return localStorage.getItem('nexus.bootSound') === '0' || localStorage.getItem('nexus.muted') === '1'; } catch { return false; }
}

/** 玻璃清響：三個正弦泛音，一次性。 */
function chime(): void {
  if (aqBootSilent()) return;
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const t = ac.currentTime;
    ([[1568, 0.05], [2349, 0.03], [3136, 0.016]] as const).forEach(([f, g], i) => {
      const o = ac.createOscillator();
      const v = ac.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      v.gain.setValueAtTime(0, t);
      v.gain.linearRampToValueAtTime(g, t + 0.008);
      v.gain.exponentialRampToValueAtTime(0.0001, t + 0.36 + i * 0.02);
      o.connect(v);
      v.connect(ac.destination);
      o.start(t);
      o.stop(t + 0.42);
    });
    const dbg = window as unknown as { __nexusAqChimes?: number };
    dbg.__nexusAqChimes = (dbg.__nexusAqChimes ?? 0) + 1;
    window.setTimeout(() => { void ac.close().catch(() => undefined); }, 700);
  } catch { /* 沒有音訊裝置就略過 */ }
}

/** 頂列水晶球的位置；找不到時用預設值。 */
function brandOrbRect(): { x: number; y: number; d: number } {
  const el = document.querySelector('.shell .brand .brand-aq-orb');
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, d: r.width };
  }
  return { x: 32, y: 28, d: 36 };
}

/**
 * AQ（Aqua）開場動畫：
 * - 播放 Blender 算的入場影片（深淺各一支），玻璃緞帶收束成水晶球
 * - 水晶球停穩後，ENTROPY NEXUS 從球心原地彈出（液體聚成一團，鼓起後彈開成字、甩出水珠）
 * - 進度到 100% 後畫面淡出，水晶球縮到頂列左上角，球裡再彈出 EN
 * 點一下或按任一鍵直接收回。系統設定減少動態時直接略過。
 */
export function AqBoot({ onDone, onRevealReady }: { onDone: () => void; onRevealReady?: () => void }) {
  const [isLight] = useState(() => document.documentElement.dataset.theme === 'light');
  const { w, h } = useViewport();
  const [phase, setPhase] = useState<Phase>('play');
  const [pct, setPct] = useState(0);
  const [target, setTarget] = useState<{ x: number; y: number; d: number } | null>(null);
  const vidRef = useRef<HTMLVideoElement>(null);
  const timers = useRef<number[]>([]);
  const phaseRef = useRef<Phase>('play');
  phaseRef.current = phase;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const revealRef = useRef(onRevealReady);
  revealRef.current = onRevealReady;

  const goOut = useCallback(() => {
    if (phaseRef.current === 'out') return;
    timers.current.forEach(t => window.clearTimeout(t));
    timers.current = [];
    setPct(100);
    setTarget(brandOrbRect());
    setPhase('out');
    revealRef.current?.();
    timers.current.push(window.setTimeout(() => doneRef.current(), DONE_AFTER_OUT));
  }, []);

  useEffect(() => {
    try { sessionStorage.setItem(KEY, '1'); } catch { /* 寫入失敗不影響播映 */ }
    if (prefersReducedMotion()) {
      revealRef.current?.();
      doneRef.current();
      return;
    }
    // 開場期間先藏起頂列的水晶球，等飛過去的那顆彈出 EN 後再換回來
    document.documentElement.classList.add('aq-booting');
    const t0 = performance.now();
    let raf = 0;
    let dropped = false;
    const iv = window.setInterval(() => {
      const k = Math.max(0, Math.min(1, (performance.now() - t0 - 200) / 3300));
      setPct(p => (p >= 100 ? p : Math.min(99, Math.round((1 - Math.pow(1 - k, 2)) * 100))));
    }, 50);
    const fire = () => {
      if (dropped) return;
      dropped = true;
      setPhase('drop');
      timers.current.push(window.setTimeout(chime, 560));
      timers.current.push(window.setTimeout(() => { window.clearInterval(iv); setPct(100); setPhase('ready'); }, READY_AFTER));
      timers.current.push(window.setTimeout(goOut, OUT_AFTER));
    };
    const watch = () => {
      if (dropped) return;
      const v = vidRef.current;
      if ((v && v.currentTime >= ORB_SETTLED) || performance.now() - t0 > DROP_FALLBACK_MS) { fire(); return; }
      raf = requestAnimationFrame(watch);
    };
    raf = requestAnimationFrame(watch);
    const v = vidRef.current;
    if (v) {
      v.muted = true;
      void v.play().catch(() => { /* 自動播放被擋時由備援計時推進 */ });
    }
    const onKey = () => goOut();
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(iv);
      timers.current.forEach(t => window.clearTimeout(t));
      timers.current = [];
      window.removeEventListener('keydown', onKey);
      document.documentElement.classList.remove('aq-booting');
    };
  }, [goOut]);

  // 影片以 cover 鋪滿視窗時，片中水晶球的實際位置
  const scale = Math.max(w / VID_W, h / VID_H);
  const vidH = VID_H * scale;
  const offY = (h - vidH) / 2;
  const orb = { x: w / 2, y: offY + ORB_Y * vidH, d: ORB_D * vidH };
  const out = phase === 'out';
  const showWord = phase !== 'play';
  const orbStyle: CSSProperties = out && target
    ? { left: target.x, top: target.y, width: target.d, height: target.d, opacity: 1 }
    : { left: orb.x, top: orb.y, width: orb.d, height: orb.d, opacity: phase === 'play' || phase === 'drop' ? 0 : 1 };
  const wordSize = Math.max(14, orb.d * 0.104);

  return (
    <div className={`aq-boot ${isLight ? 'is-light' : 'is-dark'} is-${phase}`} onClick={goOut} role="presentation">
      <svg className="aq-boot-defs" width="0" height="0" aria-hidden="true" focusable="false">
        <filter id="aqBootGoo" x="-20%" y="-50%" width="140%" height="200%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="3.5" result="b" />
          <feColorMatrix in="b" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="g" />
          <feComposite in="SourceGraphic" in2="g" operator="atop" />
        </filter>
        <filter id="aqBootGoo2" x="-20%" y="-20%" width="140%" height="140%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="1.6" result="b" />
          <feColorMatrix in="b" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 16 -6" result="g" />
          <feComposite in="SourceGraphic" in2="g" operator="atop" />
        </filter>
      </svg>
      <div className="aq-boot-stage">
        <video ref={vidRef} className="aq-boot-video" src={isLight ? lightVideo : darkVideo} autoPlay muted playsInline preload="auto" disablePictureInPicture aria-hidden="true" />
        <div className="aq-boot-skip">點一下或按任一鍵略過</div>
      </div>
      <div className="aq-boot-orb aq-orb" style={orbStyle} aria-hidden="true" />
      <div className="aq-boot-words">
        {showWord && (
          <>
            <div className="aq-boot-goo" aria-hidden="true">
              <div className="aq-boot-anchor" style={{ left: orb.x, top: orb.y }}>
                <span className="aq-boot-core" style={{ width: orb.d * 0.25, height: orb.d * 0.13 }} />
                {[[-0.54, -0.22], [0.5, -0.29], [-0.43, 0.29], [0.58, 0.18]].map(([sx, sy], i) => (
                  <span key={i} className="aq-boot-bead" style={{ '--sx': `${sx * orb.d}px`, '--sy': `${sy * orb.d}px`, width: orb.d * 0.04, height: orb.d * 0.04 } as CSSProperties} />
                ))}
                <div className="aq-boot-word is-goo" style={{ fontSize: wordSize, letterSpacing: wordSize * 0.33, paddingLeft: wordSize * 0.33 }}>ENTROPY<br />NEXUS</div>
              </div>
            </div>
            <div className="aq-boot-anchor" style={{ left: orb.x, top: orb.y }}>
              <div className="aq-boot-word is-crisp" style={{ fontSize: wordSize, letterSpacing: wordSize * 0.33, paddingLeft: wordSize * 0.33 }} aria-label="Entropy Nexus">ENTROPY<br />NEXUS</div>
            </div>
            <div className="aq-boot-meter" style={{ left: orb.x, top: orb.y + orb.d / 2 + 28 }}>
              <div className="aq-boot-track"><i style={{ width: `${pct}%` }} /></div>
              <div className="aq-boot-label"><span>{phase === 'drop' ? 'LOADING' : 'READY'}</span><span>{pct}%</span></div>
            </div>
          </>
        )}
      </div>
      {out && target && (
        <div className="aq-boot-en" style={{ left: target.x, top: target.y }} aria-hidden="true">
          <div className="aq-boot-en-goo"><span className="aq-boot-en-core" /><span className="aq-boot-en-t is-goo">EN</span></div>
          <span className="aq-boot-en-t is-crisp">EN</span>
        </div>
      )}
    </div>
  );
}
