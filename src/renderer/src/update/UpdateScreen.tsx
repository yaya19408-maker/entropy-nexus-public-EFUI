import { useEffect, useRef, useState, type CSSProperties } from 'react';
import terrainVideo from '../assets/boot-terrain.mp4';
import towerImg from './machines-tower.png';
import leftImg from './machines-left.png';
import rightImg from './machines-right.png';
import emblem from './emblem.svg';
import wordEntropy from './word-entropy.svg';
import wordNexus from './word-nexus.svg';
import { updatePercent, updateStageList, type UpdateInfo, type UpdateState } from '../../../shared/update';
import { getActiveThemePack, type ThemePack } from '../theme-pack';
import { VhUpdateScreen } from './VhUpdateScreen';
import { AqUpdateScreen } from './AqUpdateScreen';
import './update.css';

/** 更新畫面專用的機械圖,由 tools/make-update-machines.py 從開場素材補修而來;數字都是圖內的像素 */
const TOWER = { w: 1150, h: 1266, mast: 647.5, /** 字的高度那一段,塔身的半寬 */ half: 77, /** 底座右緣 */ right: 1141 };
const LEFT = { w: 748, h: 660 }, RIGHT = { w: 980, h: 710 };
/** 底座下緣高低不平,沉進進度條下面的比例 */
const TOWER_SINK = 0.041;
/** 地形影片長度(秒)。依系統時間對齊播放位置,兩個程序交接時畫面才不會跳。 */
const TERRAIN_SECONDS = 9;
/** 字標的原始大小;標誌邊長是字高的 2 倍,圖內上下左右各有約 6.6% 留白 */
const ENTROPY_W = 541.21, NEXUS_W = 383.85, WORD_H = 83, EMBLEM = WORD_H * 2, EMBLEM_PAD = EMBLEM * 0.066, GAP = WORD_H * 0.42;

const useViewport = () => {
  const [vp, setVp] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setVp({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return vp;
};

export interface UpdateScreenProps {
  state: UpdateState;
  info: UpdateInfo;
  /** enter:接在提示視窗的黃幕之後,機械升起;still:直接是定格(程序交接用);leave:黃幕掃出,露出新版。 */
  motion: 'enter' | 'still' | 'leave';
  themePack?: ThemePack;
  onReady?: () => void;
}

export function UpdateScreen({ state, info, motion, themePack, onReady }: UpdateScreenProps) {
  const activePack = themePack ?? getActiveThemePack();
  const { w, h } = useViewport();
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const ready = useRef(onReady);
  ready.current = onReady;

  // 圖、字型、影片定位都完成並真的畫過一次,才通知可以顯示視窗
  useEffect(() => {
    let live = true;
    const v = video.current;
    const synced = new Promise<void>(res => {
      if (!v) return res();
      const seek = () => {
        v.addEventListener('seeked', () => res(), { once: true });
        v.currentTime = (Date.now() / 1000) % TERRAIN_SECONDS;
        void v.play().catch(() => undefined);
      };
      if (v.readyState >= 1) seek(); else v.addEventListener('loadedmetadata', seek, { once: true });
      v.addEventListener('error', () => res(), { once: true });
      setTimeout(res, 1500);
    });
    const imgs = [...(root.current?.querySelectorAll('img') ?? [])].map(i => i.decode().catch(() => undefined));
    const fonts = Promise.all(['700 40px "EN Num"', '700 16px "EN Sans"', '500 14px "EN Sans"'].map(f => document.fonts.load(f, '0新').catch(() => undefined)));
    void Promise.all([synced, fonts, ...imgs]).then(() => requestAnimationFrame(() => requestAnimationFrame(() => { if (live) ready.current?.(); })));
    return () => { live = false; };
  }, []);

  const targetPct = updatePercent(state);
  const bad = state.phase === 'rollback' || state.phase === 'restored';
  // 平滑內插進度值:單調遞增不倒退;失敗／還原時停留在當下進度,絕不倒跳(如 33%→16%)
  const [shownPct, setShownPct] = useState<number>(targetPct);
  const shownRef = useRef(shownPct);
  const targetRef = useRef(targetPct);
  targetRef.current = targetPct;
  const phaseRef = useRef(state.phase);
  phaseRef.current = state.phase;

  const prevPhaseRef = useRef(state.phase);
  useEffect(() => {
    const wasBad = prevPhaseRef.current === 'restored' || prevPhaseRef.current === 'rollback';
    prevPhaseRef.current = state.phase;
    // ???(????? running 0%)????????,?????????? 32%
    if (wasBad && state.phase === 'running' && targetRef.current === 0) {
      shownRef.current = 0;
      setShownPct(0);
    }
    if (bad) {
      // 失敗／還原時保持已前進到的百分比,不倒退
      const keep = shownRef.current > 0 ? shownRef.current : targetRef.current;
      shownRef.current = keep;
      setShownPct(keep);
      return;
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const next = phaseRef.current === 'done' ? 100 : Math.max(shownRef.current, targetRef.current);
      shownRef.current = next;
      setShownPct(next);
      return;
    }
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const goal = targetRef.current;
      const cur = shownRef.current;
      const nextGoal = phaseRef.current === 'done' ? 100 : Math.max(cur, goal);
      const diff = nextGoal - cur;
      if (Math.abs(diff) < 0.08) {
        if (cur !== nextGoal) {
          shownRef.current = nextGoal;
          setShownPct(nextGoal);
        }
        return;
      }
      const maxSpeed = phaseRef.current === 'done' ? 90 : 48;
      const step = Math.min(diff, Math.max(dt * 12, diff * Math.min(1, dt * 7)), dt * maxSpeed);
      const next = Math.min(nextGoal, cur + step);
      shownRef.current = next;
      setShownPct(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [targetPct, state.phase, bad]);

  const pct = Math.round(shownPct);
  const barRatio = Math.max(0, Math.min(1, shownPct / 100));
  const waitingAtStart = state.phase === 'running' && targetPct === 0 && (state.stage === 'verify' || state.stage === 'download');
  const ground = Math.round(h * 0.82);
  // 和開場動畫一樣,主塔立在 ENTROPY 與 NEXUS 中間;標誌在 ENTROPY 左邊,整組水平置中
  const th = h * 0.625;
  const ts = th / TOWER.h;
  const mark = EMBLEM - 2 * EMBLEM_PAD;
  const slot = 2 * (TOWER.half * ts + h * 0.028);
  const row = Math.min(w * 0.7, h * 1.3);
  const k = (row - slot) / (mark + GAP + ENTROPY_W + NEXUS_W);
  const rowLeft = (w - row) / 2;
  const entropyLeft = rowLeft + (mark + GAP) * k;
  const tx = entropyLeft + ENTROPY_W * k + slot / 2;
  const rowMid = h * 0.415;
  const wordTop = rowMid - (WORD_H * k) / 2;
  // 兩側機械:視窗較窄時跟著縮小,不和主塔重疊
  const rs = Math.min(h * 0.00049, (w - tx - (TOWER.right - TOWER.mast) * ts - h * 0.012) / RIGHT.w);
  const stages = updateStageList(state.remote || state.stage === 'download');
  const stageTitle = state.phase === 'done'
    ? '更新完成'
    : state.phase === 'rollback'
      ? '更新沒有完成,正在還原'
      : state.phase === 'restored'
        ? (state.errorStage === 'download' ? '下載沒有完成，可稍後重試' : '已還原成原本的版本')
        : waitingAtStart
          ? (state.stage === 'download' ? '正在連線下載' : '準備核對新版')
          : stages.find(x => x.id === state.stage)?.label;

  if (activePack === 'vh') return <VhUpdateScreen state={state} info={info} pct={pct} stageTitle={stageTitle} bad={bad} motion={motion} onReady={onReady} />;
  if (activePack === 'aq') return <AqUpdateScreen state={state} info={info} pct={pct} stageTitle={stageTitle} bad={bad} motion={motion} onReady={onReady} />;
  return (
    <div ref={root} className={`upd upd-${motion} ${bad ? 'bad' : ''} ${state.phase === 'restored' ? 'restored' : ''} ${waitingAtStart ? 'is-starting' : ''}`} style={{ '--p': barRatio, '--ground': `${ground}px` } as CSSProperties}
      role="dialog" aria-label="Entropy Nexus 更新">
      <video ref={video} className="upd-terrain" src={terrainVideo} muted loop playsInline disablePictureInPicture />
      <div className="upd-machines" style={{ height: ground }} aria-hidden>
        <img className="upd-side l" src={leftImg} alt="" style={{ width: LEFT.w * rs, height: LEFT.h * rs }} />
        <img className="upd-side r" src={rightImg} alt="" style={{ width: RIGHT.w * rs, height: RIGHT.h * rs }} />
        <img className="upd-tower" src={towerImg} alt="" style={{ width: TOWER.w * ts, height: th, left: tx - TOWER.mast * ts, bottom: -th * TOWER_SINK }} />
      </div>
      <img className="upd-emblem" src={emblem} alt="" style={{ width: EMBLEM * k, height: EMBLEM * k, left: rowLeft - EMBLEM_PAD * k, top: rowMid - (EMBLEM * k) / 2 }} />
      <img className="upd-word e" src={wordEntropy} alt="ENTROPY" style={{ width: ENTROPY_W * k, height: WORD_H * k, left: entropyLeft, top: wordTop }} />
      <img className="upd-word n" src={wordNexus} alt="NEXUS" style={{ width: NEXUS_W * k, height: WORD_H * k, left: tx + slot / 2, top: wordTop }} />

      <div className="upd-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i /></div>
      <div className="upd-foot" style={{ top: ground + 14 }}>
        {state.phase !== 'restored' && <div className="upd-pct"><b>{pct}</b><span>%</span></div>}
        <strong className="upd-now" aria-live="polite">{stageTitle}</strong>
        <p className="upd-ver">版本 {info.version}<span>目前<b>{info.fromLabel}</b></span><em>→</em><span>新版<b>{info.toLabel}</b></span></p>
      </div>
    </div>
  );
}
