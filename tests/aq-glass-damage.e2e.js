// AQ 連續捲動掉幀:總覽看板的外投影原本畫在看板本身(有 backdrop-filter),投影把看板的合成範圍撐到底下的對話區;
// 對話一捲動,瀏覽器判定看板背後有變動,整塊重算背景模糊,再一路牽動頂列、右側欄、底部紀錄、左欄,每格重畫全畫面。
// 修法:看板只留內陰影,外投影改由 .ops::after 畫(和看板同一格、同樣邊距、同一段進場動畫)。
// 1. AQ 深淺色:看板沒有外投影;.ops::after 的位置、大小、圓角和看板相同,投影參數是原本那道;進場動畫和看板一致。
// 2. EF、VH:.ops::after 沒有投影(透明空盒),看板樣式不受影響。
// 3. 切換主題不會讓投影層的進場動畫重播(和看板保持同步)。
// 假資料模式,由 tests/aq-glass-damage.sh 啟動。測試不發出聲音。
(async () => {
  const log = (...a) => console.log('[test]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let bad = 0;
  const expect = (label, ok, detail = '') => { if (!ok) bad++; log(`${ok ? '通過' : '不符'}:${label}${detail ? ` → ${detail}` : ''}`); };
  try { localStorage.setItem('nexus.muted', '1'); localStorage.setItem('nexus.bootSound', '0'); } catch { /* 沒有 localStorage 就略過 */ }
  try { window.speechSynthesis.speak = () => {}; } catch { /* 沒有語音就略過 */ }
  HTMLMediaElement.prototype.play = function () { this.muted = true; this.volume = 0; return Promise.resolve(); };
  // box-shadow 計算值拆成一道道陰影;inset 的不算外投影
  const shadows = v => (v === 'none' ? [] : v.split(/,(?![^(]*\))/).map(s => s.trim()));
  const outer = v => shadows(v).filter(s => !/\binset\b/.test(s));
  const rect = b => [b.left, b.top, b.width, b.height].map(n => Math.round(n * 10) / 10).join(',');
  try {
    await wait(3000);
    const root = document.documentElement;
    const pack0 = root.dataset.themePack, theme0 = root.dataset.theme;
    const ops = document.querySelector('.ops');
    const dash = document.querySelector('.ops > .dash');
    expect('找到總覽看板', !!ops && !!dash);
    const anim = (el, pseudo) => document.getAnimations().find(a => a.animationName === 'ef-power' && a.effect && a.effect.target === el && (a.effect.pseudoElement || null) === pseudo);
    const a0 = anim(ops, '::after');
    for (const pack of ['ef', 'vh', 'aq']) for (const theme of ['dark', 'light']) {
      root.dataset.themePack = pack; root.dataset.theme = theme; await wait(400);
      const d = getComputedStyle(dash), p = getComputedStyle(ops, '::after');
      const tag = `${pack}/${theme}`;
      if (pack === 'aq') {
        expect(`${tag} 看板(有背景模糊)身上沒有外投影`, d.backdropFilter !== 'none' && outer(d.boxShadow).length === 0, d.boxShadow);
        expect(`${tag} 投影層是原本那道投影`, /0px 22px 44px -20px/.test(p.boxShadow) && outer(p.boxShadow).length === 1, p.boxShadow);
        // ::after 沒有 getBoundingClientRect:用 .ops 的位置加上計算出的 top/left 與寬高
        const ob = ops.getBoundingClientRect(), db = dash.getBoundingClientRect();
        const pb = { left: ob.left + parseFloat(p.left), top: ob.top + parseFloat(p.top), width: parseFloat(p.width), height: parseFloat(p.height) };
        expect(`${tag} 投影層和看板同位置同大小`, rect(pb) === rect(db), `${rect(pb)} / ${rect(db)}`);
        expect(`${tag} 投影層圓角和看板相同`, p.borderRadius === d.borderRadius, `${p.borderRadius} / ${d.borderRadius}`);
        expect(`${tag} 投影層不擋滑鼠`, p.pointerEvents === 'none');
      } else {
        expect(`${tag} 投影層沒有投影`, outer(p.boxShadow).length === 0, p.boxShadow);
      }
      expect(`${tag} 投影層和看板跑同一段進場動畫`, p.animationName === d.animationName && p.animationDuration === d.animationDuration && p.animationDelay === d.animationDelay, `${p.animationName} ${p.animationDuration} ${p.animationDelay} / ${d.animationName} ${d.animationDuration} ${d.animationDelay}`);
    }
    const a1 = anim(ops, '::after');
    expect('切換主題後投影層的進場動畫沒有重播', !!a0 && a0 === a1 && a1.playState === 'finished', a1 ? a1.playState : '找不到動畫');
    root.dataset.themePack = pack0; root.dataset.theme = theme0;
    log(bad ? `有 ${bad} 項不符` : '全部通過');
  } catch (err) {
    log('失敗', err.message);
  }
  document.title = 'QUIT';
})();
