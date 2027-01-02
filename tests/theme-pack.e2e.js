// GUI 驗收：可插拔主題包（第一期）— 從隔離 profile 的 themes/ 載入兩個示範包、切換深淺色、確認 CSS 變數與背景圖注入、切回 EF 並移除。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const $ = s => document.querySelector(s);
  const log = (...a) => console.log('[test]', ...a);
  const until = async (name, fn, ms = 15000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error('等不到：' + name);
      await wait(120);
    }
  };
  let bad = 0;
  const expect = (name, ok, extra) => {
    if (ok) log('通過:' + name);
    else { bad++; log('不符:' + name, extra ?? ''); }
  };

  try {
    try { localStorage.setItem('nexus.muted', '1'); localStorage.setItem('nexus.bootSound', '0'); } catch {}
    await until('主畫面就緒', () => $('.topbar .settings-btn'));

    // 1) 檢查主題包清單已載入兩個示範包
    const list = await window.nexus.themePackList();
    expect('清單含兩個示範包', list.items.map(i => i.id).join(',') === 'amber-slate,mist-harbor' && list.errors.length === 0, JSON.stringify(list));

    // 2) 打開設定 → 介面主題
    $('.topbar .settings-btn').click();
    await until('設定抽屜', () => $('.settings-drawer'));
    const secBtn = [...document.querySelectorAll('.settings-drawer button')].find(b => b.textContent?.includes('介面主題'));
    if (secBtn && !$('[data-theme-ext-panel]')) secBtn.click();
    await until('主題切換面板', () => $('[data-theme-ext-panel]'));
    await wait(300);

    expect('設定頁列出兩個社群主題', !!$('[data-custom-item="amber-slate"]') && !!$('[data-custom-item="mist-harbor"]'));
    expect('顯示社群主題標記', ($('[data-theme-ext-panel]')?.textContent ?? '').includes('社群主題'));
    expect('不放寬 CSP 且顯示免責說明', ($('[data-theme-ext-panel]')?.textContent ?? '').includes('不放寬 CSP'));

    // 3) 套用 amber-slate（深色）
    $('[data-custom-item="amber-slate"] button')?.click();
    await until('套用 amber-slate', () => document.documentElement.dataset.customTheme === 'amber-slate');
    await wait(350);
    const amberStyle = document.getElementById('nexus-theme-pack-vars')?.textContent ?? '';
    expect('amber-slate 保持 EF 版面並注入變數', document.documentElement.dataset.themePack === 'ef' && amberStyle.includes('--signal: #ffb020'), amberStyle.slice(0, 140));
    document.title = 'SHOT:theme-amber-dark';
    await wait(700);

    // 4) 套用 mist-harbor（深色，含背景圖）
    $('[data-custom-item="mist-harbor"] button')?.click();
    await until('套用 mist-harbor', () => document.documentElement.dataset.customTheme === 'mist-harbor');
    await wait(350);
    const mistStyle = document.getElementById('nexus-theme-pack-vars')?.textContent ?? '';
    expect('mist-harbor 注入背景圖 data URL', mistStyle.includes('--theme-bg-image: url("data:image/png;base64,'), mistStyle.slice(0, 160));
    document.title = 'SHOT:theme-mist-dark';
    await wait(700);

    // 5) 切到淺色模式（mist-harbor 淺色）
    document.documentElement.dataset.theme = 'light';
    await wait(350);
    expect('mist-harbor 淺色覆寫存在', mistStyle.includes('[data-theme="light"]'));
    document.title = 'SHOT:theme-mist-light';
    await wait(700);
    document.documentElement.dataset.theme = 'dark';

    // 6) 啟用中不可移除
    const rmBlocked = await window.nexus.themePackRemove('mist-harbor').then(() => false, () => true);
    expect('啟用中的主題包不可移除', rmBlocked);

    // 7) 回到 EF
    $('.tp-ext-reset')?.click();
    await until('回到 EF', () => !document.documentElement.dataset.customTheme && !document.getElementById('nexus-theme-pack-vars'));
    expect('回到 EF 後移除注入樣式', document.documentElement.dataset.themePack === 'ef' && !document.getElementById('nexus-theme-pack-vars'));

    // 8) 移除兩個示範包
    const r1 = await window.nexus.themePackRemove('amber-slate');
    const r2 = await window.nexus.themePackRemove('mist-harbor');
    expect('移除後清單清空', r1.removed && r2.removed && r2.list.items.length === 0);

    log(bad ? `有 ${bad} 項不符` : '全部通過');
  } catch (err) {
    log('失敗', err.stack ?? err.message);
  }
  document.title = 'QUIT';
})();
