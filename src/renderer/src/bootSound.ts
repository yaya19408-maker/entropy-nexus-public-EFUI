/** 開頭動畫的音效:全部用 Web Audio 現場合成(不帶音檔)。
 *  relay:讀條每跳一格的繼電器滴答;confirm:到 100% 的確認提示音;thump:黃幕掃場的低頻切換音。
 *  localStorage 'nexus.bootSound' 設成 '0' 就不出聲;瀏覽器擋自動播放時安靜略過。 */
let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function ac(): AudioContext | null {
  try {
    if (localStorage.getItem('nexus.bootSound') === '0') return null;
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain(); master.gain.value = 0.32; master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}

function noise(c: AudioContext, sec: number): AudioBuffer {
  const b = c.createBuffer(1, Math.ceil(c.sampleRate * sec), c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
  return b;
}

function click(c: AudioContext, t: number, freq: number, gain: number, len = 0.012) {
  const src = c.createBufferSource(); src.buffer = noise(c, len);
  const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = 6;
  const g = c.createGain(); g.gain.value = gain;
  src.connect(bp).connect(g).connect(master!); src.start(t);
}

/** 繼電器:吸合的「滴」加上半拍後彈回的「答」 */
export function relay(strength = 1) {
  const c = ac(); if (!c) return;
  const t = c.currentTime + 0.005;
  const f = 2600 + Math.random() * 500;
  click(c, t, f, 0.9 * strength);
  click(c, t + 0.004, 900, 0.5 * strength, 0.02);
  click(c, t + 0.045 + Math.random() * 0.015, f * 0.82, 0.45 * strength);
}

/** 確認提示音:兩聲上行短音 */
export function confirm() {
  const c = ac(); if (!c) return;
  const t = c.currentTime + 0.01;
  [[1046.5, 0], [1568, 0.09]].forEach(([fq, dt]) => {
    const o = c.createOscillator(); o.type = 'square'; o.frequency.value = fq;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t + dt); g.gain.linearRampToValueAtTime(0.16, t + dt + 0.006); g.gain.exponentialRampToValueAtTime(0.0008, t + dt + 0.14);
    o.connect(lp).connect(g).connect(master!); o.start(t + dt); o.stop(t + dt + 0.16);
  });
}

/** 低頻切換音:下滑的正弦波加一段濾過的雜訊 */
export function thump() {
  const c = ac(); if (!c) return;
  const t = c.currentTime + 0.01;
  const o = c.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.42);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
  o.connect(g).connect(master!); o.start(t); o.stop(t + 0.6);
  const src = c.createBufferSource(); src.buffer = noise(c, 0.5);
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1800, t); lp.frequency.exponentialRampToValueAtTime(200, t + 0.45);
  const g2 = c.createGain(); g2.gain.value = 0.35;
  src.connect(lp).connect(g2).connect(master!); src.start(t);
}
