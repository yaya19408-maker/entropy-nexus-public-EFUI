/** 開頭動畫的音效(使用者提供的三個音檔,放在 assets/):
 *  1. 讀條底音:bombtest(已剪除開頭 0.6s 弱音段,剩約 5.4s,音量 0.5,到 100% 時淡出)
 *  2. 讀條質感:Geiger 計數器(原檔 00:05~00:10,5 秒無縫循環,與 1 同時播放)
 *  3. 進場:cassette 插入聲(黃幕開始掃時播放一次,不到 1 秒)
 *  模組載入時即建立 Audio 並預載(僅在會播開頭動畫且未靜音時),
 *  並等 bomb 觸發 playing(附 2500ms 逾時與靜音/拒播/錯誤兜底,依實測冷啟動 1905ms 設定)
 *  後才通知 Boot.tsx 啟動畫面動畫與讀條計時。
 *  localStorage 'nexus.bootSound' 設成 '0' 就不出聲。 */
import bombUrl from './assets/boot-load-bomb.mp3';
import geigerUrl from './assets/boot-load-geiger.mp3';
import cassetteUrl from './assets/boot-enter-cassette.mp3';

const muted = () => { try { return localStorage.getItem('nexus.bootSound') === '0'; } catch { return false; } };
const willBoot = () => {
  try {
    if (new URLSearchParams(location.search).has('noboot')) return false;
    if (sessionStorage.getItem('nexus.booted')) return false;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch { return false; }
  return true;
};

const make = (src: string, volume: number, loop = false) => {
  const a = new Audio(src);
  a.preload = 'auto';
  a.volume = volume;
  a.loop = loop;
  a.load();
  return a;
};

let bomb: HTMLAudioElement | null = null;
let geiger: HTMLAudioElement | null = null;
let cassette: HTMLAudioElement | null = null;
let loadingActive = false;
let cleanupUnlock: (() => void) | null = null;
let cleanupReady: (() => void) | null = null;
let diagStartMs = 0;
let diagPlayRs = -1;
let diagPlayingMs: number | null = null;

// 模組載入當下即開始預載(利用 document.fonts.load 等空檔)
if (typeof Audio !== 'undefined' && willBoot() && !muted()) {
  bomb = make(bombUrl, 0.5);
  geiger = make(geigerUrl, 1, true);
  cassette = make(cassetteUrl, 1);
}

function clearUnlock() {
  cleanupUnlock?.();
  cleanupUnlock = null;
}

function clearReady() {
  cleanupReady?.();
  cleanupReady = null;
}

function armUnlock(pending: HTMLAudioElement[]) {
  if (cleanupUnlock || !loadingActive || !pending.length) return;
  const retry = () => {
    clearUnlock();
    if (!loadingActive || muted()) return;
    for (const a of pending) if (a.paused) void a.play().catch(() => undefined);
  };
  addEventListener('pointerdown', retry, { once: true });
  addEventListener('keydown', retry, { once: true });
  cleanupUnlock = () => {
    removeEventListener('pointerdown', retry);
    removeEventListener('keydown', retry);
  };
}

/** 讀條開始:bombtest 音量 0.5,Geiger 原音量無縫循環。
 *  onStarted 在 bomb 真正開始播放(playing)或靜音/失敗/逾時時呼叫一次。 */
export function startLoading(onStarted?: () => void) {
  clearUnlock();
  clearReady();
  let fired = false;
  const notify = () => {
    if (fired) return;
    fired = true;
    clearReady();
    onStarted?.();
  };
  if (muted()) { notify(); return; }
  loadingActive = true;
  if (!bomb) bomb = make(bombUrl, 0.5);
  else { bomb.volume = 0.5; if (bomb.currentTime !== 0) bomb.currentTime = 0; }
  if (!geiger) geiger = make(geigerUrl, 1, true);
  else { geiger.volume = 1; if (geiger.currentTime !== 0) geiger.currentTime = 0; }
  if (!cassette) cassette = make(cassetteUrl, 1);
  else { cassette.volume = 1; if (cassette.currentTime !== 0) cassette.currentTime = 0; }

  const b = bomb;
  diagStartMs = performance.now();
  diagPlayRs = b.readyState;
  diagPlayingMs = null;

  const fallback = setTimeout(notify, 2500);
  const onPlaying = () => { diagPlayingMs = Math.round(performance.now() - diagStartMs); notify(); };
  const onError = () => notify();
  b.addEventListener('playing', onPlaying, { once: true });
  b.addEventListener('error', onError, { once: true });
  cleanupReady = () => {
    clearTimeout(fallback);
    b.removeEventListener('playing', onPlaying);
    b.removeEventListener('error', onError);
  };

  const pair = [bomb, geiger];
  for (const a of pair) {
    void a.play().catch(err => {
      console.warn('[bootSound] 讀條音效無法自動播放:', err?.name || err);
      armUnlock(pair);
      if (a === b) notify();
    });
  }
}

const fadeOut = (a: HTMLAudioElement | null, sec: number) => {
  if (!a) return;
  const v0 = a.volume;
  const steps = Math.max(1, Math.round(sec * 30));
  let k = 0;
  const t = setInterval(() => {
    k++;
    a.volume = Math.max(0, v0 * (1 - k / steps));
    if (k >= steps) { clearInterval(t); a.pause(); }
  }, 1000 / 30);
};

/** 讀條結束:讀條音效淡出 */
export function stopLoading(fade = 0.25) {
  if (loadingActive) {
    console.info(`[bootSound] playReadyState=${diagPlayRs} playingMs=${diagPlayingMs ?? 'timeout'} stopBombCt=${(bomb?.currentTime ?? 0).toFixed(3)} stopGeigerCt=${(geiger?.currentTime ?? 0).toFixed(3)}`);
  }
  loadingActive = false;
  clearUnlock();
  clearReady();
  fadeOut(bomb, fade);
  fadeOut(geiger, fade);
}

/** 黃幕開始掃時:播放一次 cassette 插入聲 */
export function enter() {
  if (muted()) return;
  const c = cassette ?? (cassette = make(cassetteUrl, 1));
  if (c.currentTime !== 0) c.currentTime = 0;
  void c.play().catch(() => undefined);
}
