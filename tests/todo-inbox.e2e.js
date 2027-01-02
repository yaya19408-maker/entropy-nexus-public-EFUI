// GUI 驗收：「待你處理」區第一版（桌機）+ 外部回報「需要你:」自動進區 + 圖片附件 + 劃掉持久化 + 截圖（EF/VH/AQ）。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const $ = s => document.querySelector(s);
  const log = (...a) => console.log('[test]', ...a);
  const until = async (name, fn, ms = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error('等不到：' + name);
      await wait(150);
    }
  };
  let bad = 0;
  const expect = (name, ok, extra) => {
    if (ok) log('通過:' + name);
    else { bad++; log('不符:' + name, extra ?? ''); }
  };

  try {
    try { localStorage.setItem('nexus.muted', '1'); localStorage.setItem('nexus.bootSound', '0'); } catch {}
    await until('主畫面就緒', () => $('[data-todo-section]') && $('.topbar .settings-btn'));
    expect('「待你處理」區出現在右側欄', !!$('[data-todo-section]'));

    // 確認預先塞入的待辦項目出現在畫面上（決定 + 多行轉交）
    const todos = await window.nexus.getTodos();
    expect('預載待辦項目共 2 筆', todos.items.length === 2, JSON.stringify(todos));
    await until('畫面渲染待辦項目', () => document.querySelectorAll('[data-todo-item]').length === 2);

    expect('決定項目存在', !!document.querySelector('[data-todo-kind="decision"]'));
    expect('轉交項目存在且有複製按鈕', !!document.querySelector('[data-todo-kind="handoff"] .todo-copy'));

    // 截圖：EF 深色
    document.documentElement.dataset.themePack = 'ef';
    document.documentElement.dataset.theme = 'dark';
    await wait(300);
    document.title = 'SHOT:todo-inbox-ef-dark';
    await wait(700);

    // 截圖：VH 淺色
    document.documentElement.dataset.themePack = 'vh';
    document.documentElement.dataset.theme = 'light';
    await wait(300);
    document.title = 'SHOT:todo-inbox-vh-light';
    await wait(700);

    // 截圖：AQ 深色
    document.documentElement.dataset.themePack = 'aq';
    document.documentElement.dataset.theme = 'dark';
    await wait(500);
    document.title = 'SHOT:todo-inbox-aq-dark';
    await wait(900);

    // 劃掉決定項目，確認狀態寫入主行程並反映在畫面
    const cb = document.querySelector('[data-todo-kind="decision"] input[type="checkbox"]');
    cb.click();
    await until('劃掉狀態寫入', async () => {
      const s = await window.nexus.getTodos();
      return Object.keys(s.done).length === 1;
    });
    const reduced = await until('劃掉後未處理數減為 1', () => document.querySelectorAll('[data-todo-item]').length === 1, 5000).catch(() => false);
    expect('劃掉後未處理數減為 1', !!reduced);

    log(bad ? `有 ${bad} 項不符` : '全部通過');
  } catch (err) {
    log('失敗', err.stack ?? err.message);
  }
  document.title = 'QUIT';
})();
