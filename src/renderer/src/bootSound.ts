/** 開頭動畫的音效(使用者提供的三個音檔,放在 assets/):
 *  1. 讀條底音:bombtest(開頭 6 秒,音量 0.5,到 100% 時淡出)
 *  2. 讀條質感:Geiger 計數器(原檔 00:05~00:10,5 秒無縫循環,與 1 同時播放)
 *  3. 進場:cassette 插入聲(黃幕開始掃時播放一次,不到 1 秒)
 *  Electron 主程序已設定 autoplay-policy=no-user-gesture-required;
 *  若在嚴格瀏覽器環境仍被擋下,會在首次點擊/按鍵時補播仍在讀條的音軌。
 *  localStorage 'nexus.bootSound' 設成 '0' 就不出聲。 */
import bombUrl from './assets/boot-load-bomb.mp3';
import geigerUrl from './assets/boot-load-geiger.mp3';
import cassetteUrl from './assets/boot-enter-cassette.mp3';

const muted = () => { try { return localStorage.getItem('nexus.bootSound') === '0'; } catch { return false; } };
const make = (src: string, volume: number, loop = false) => {
  const a = new Audio(src);
  a.preload = 'auto';
  a.volume = volume;
  a.loop = loop;
  return a;
};

let bomb: HTMLAudioElement | null = null;
let geiger: HTMLAudioElement | null = null;
let cassette: HTMLAudioElement | null = null;
let loadingActive = false;
let cleanupUnlock: (() => void) | null = null;

function clearUnlock() {
  cleanupUnlock?.();
  cleanupUnlock = null;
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

/** 讀條開始:bombtest 音量 0.5,Geiger 原音量無縫循環 */
export function startLoading() {
  if (muted()) return;
  clearUnlock();
  loadingActive = true;
  bomb = make(bombUrl, 0.5);
  geiger = make(geigerUrl, 1, true);
  cassette = make(cassetteUrl, 1);
  const pair = [bomb, geiger];
  for (const a of pair) {
    void a.play().catch(err => {
      console.warn('[bootSound] 讀條音效無法自動播放:', err?.name || err);
      armUnlock(pair);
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
  loadingActive = false;
  clearUnlock();
  fadeOut(bomb, fade);
  fadeOut(geiger, fade);
  bomb = null;
  geiger = null;
}

/** 黃幕開始掃時:播放一次 cassette 插入聲 */
export function enter() {
  if (muted()) return;
  void (cassette ?? make(cassetteUrl, 1)).play().catch(() => undefined);
}
