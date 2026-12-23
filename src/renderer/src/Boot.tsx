import { useEffect, useState, type CSSProperties } from 'react';
import logo from './assets/boot-logo.png';

/** 開頭動畫:每次開啟只播一次(重新整理畫面不再播)。左緣黃線往下長、百分比跟著線頭走,
 *  到 100% 後黃色從左擦滿畫面,字標由白轉黑,再整片淡出露出主控。點一下或按任一鍵直接淡出。
 *  驗收測試(網址帶 noboot)與「減少動態效果」時不播。 */
const STEPS = [8, 23, 31, 43, 56, 62, 65, 75, 88, 92, 97, 99, 99, 100];
const TICK = 125;
const KEY = 'nexus.booted';

type Phase = 'load' | 'ready' | 'wipe' | 'hold' | 'out' | 'done';

export function shouldBoot(): boolean {
  try {
    if (new URLSearchParams(location.search).has('noboot')) return false;
    if (sessionStorage.getItem(KEY)) return false;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch { return false; }
  return true;
}

export function Boot({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0);
  const [phase, setPhase] = useState<Phase>('load');
  useEffect(() => { try { sessionStorage.setItem(KEY, '1'); } catch { /* 無法寫入就每次都播 */ } }, []);
  useEffect(() => {
    if (phase !== 'load') return;
    if (i < STEPS.length - 1) { const t = setTimeout(() => setI(i + 1), TICK); return () => clearTimeout(t); }
    const t = setTimeout(() => setPhase('ready'), 60); return () => clearTimeout(t);
  }, [i, phase]);
  useEffect(() => {
    const next: Partial<Record<Phase, [Phase, number]>> = { ready: ['wipe', 420], wipe: ['hold', 520], hold: ['out', 380], out: ['done', 700] };
    const n = next[phase];
    if (!n) { if (phase === 'done') onDone(); return; }
    const t = setTimeout(() => setPhase(n[0]), n[1]);
    return () => clearTimeout(t);
  }, [phase, onDone]);
  useEffect(() => {
    const skip = () => setPhase(p => (p === 'out' || p === 'done' ? p : 'out'));
    addEventListener('keydown', skip); return () => removeEventListener('keydown', skip);
  }, []);
  const p = STEPS[i];
  const mark = { WebkitMaskImage: `url(${logo})`, maskImage: `url(${logo})` } as CSSProperties;
  return (
    <div className={`boot b-${phase}`} style={{ '--p': p / 100 } as CSSProperties} onClick={() => setPhase(ph => (ph === 'out' || ph === 'done' ? ph : 'out'))} aria-hidden>
      <div className="boot-bar"><i /></div>
      <div className="boot-pct"><b>{p}%</b><em>{phase === 'load' ? 'LOADING' : 'READY'}</em></div>
      <div className="boot-logo" style={mark} />
      <div className="boot-wipe"><div className="boot-logo" style={mark} /></div>
    </div>
  );
}
