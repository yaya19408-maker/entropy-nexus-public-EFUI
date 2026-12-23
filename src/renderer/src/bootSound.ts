/** 開頭動畫的音效(使用者提供的三個音檔,放在 assets/):
 *  讀條時同時播 bombtest(開頭 6 秒,音量約 50%)與 Geiger 計數器(原檔 00:05~00:10,原音量,循環);
 *  讀完、準備切進主控時播 cassette 插入聲。
 *  localStorage 'nexus.bootSound' 設成 '0' 就不出聲;瀏覽器擋自動播放時安靜略過。 */
import bombUrl from './assets/boot-load-bomb.mp3';
import geigerUrl from './assets/boot-load-geiger.mp3';
import cassetteUrl from './assets/boot-enter-cassette.mp3';

// 用 <audio> 播放:主控從 file:// 載入,fetch 讀不到本機檔案,<audio> 可以
const muted = () => { try { return localStorage.getItem('nexus.bootSound') === '0'; } catch { return false; } };
const make = (src: string, volume: number, loop = false) => { const a = new Audio(src); a.preload = 'auto'; a.volume = volume; a.loop = loop; return a; };
let bomb: HTMLAudioElement | null = null, geiger: HTMLAudioElement | null = null, cassette: HTMLAudioElement | null = null;

/** 讀條開始:bombtest 音量 0.5,Geiger 原音量循環 */
export function startLoading() {
  if (muted()) return;
  bomb = make(bombUrl, 0.5); geiger = make(geigerUrl, 1, true); cassette = make(cassetteUrl, 1);
  for (const a of [bomb, geiger]) void a.play().catch(() => undefined);
}

const fadeOut = (a: HTMLAudioElement | null, sec: number) => {
  if (!a) return;
  const v0 = a.volume, steps = Math.max(1, Math.round(sec * 30));
  let k = 0;
  const t = setInterval(() => { k++; a.volume = Math.max(0, v0 * (1 - k / steps)); if (k >= steps) { clearInterval(t); a.pause(); } }, 1000 / 30);
};

/** 讀條結束:讀條音效淡出 */
export function stopLoading(fade = 0.25) {
  fadeOut(bomb, fade); fadeOut(geiger, fade); bomb = geiger = null;
}

/** 準備切進主控:cassette 插入聲 */
export function enter() {
  if (muted()) return;
  void (cassette ?? make(cassetteUrl, 1)).play().catch(() => undefined);
}
