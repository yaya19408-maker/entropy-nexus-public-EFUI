import { prefersReducedMotion } from './theme-pack';

/**
 * 切換到 AQ 主題的轉場：水霧淡入蓋住畫面，中間浮出水晶球，套用主題後再淡出。
 * 回傳的函式會立即收掉轉場（元件卸載時用）。
 */
export function runAqGlassTransition(onCommit: () => void, onDone: () => void): () => void {
  if (prefersReducedMotion()) {
    onCommit();
    onDone();
    return () => { /* 無轉場 */ };
  }
  const el = document.createElement('div');
  el.className = 'aq-tx';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<div class="aq-orb">EN</div>';
  document.body.appendChild(el);
  const timers: number[] = [];
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    timers.forEach(t => window.clearTimeout(t));
    el.remove();
    onDone();
  };
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('is-in')));
  timers.push(window.setTimeout(() => {
    try { onCommit(); } catch { /* 套用失敗也要收掉轉場 */ }
  }, 380));
  timers.push(window.setTimeout(() => el.classList.remove('is-in'), 700));
  timers.push(window.setTimeout(finish, 1100));
  return finish;
}
