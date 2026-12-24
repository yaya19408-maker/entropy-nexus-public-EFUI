// 驗證三托盤收合狀態跨重啟記憶（搭配同一個 NEXUS_DATA_DIR）
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };
  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1920,1080';
    await wait(700);
    const shell = document.querySelector('.shell');
    check(shell?.dataset.trayTop === 'shut', '重啟後總覽維持收合', `top=${shell?.dataset.trayTop}`);
    check(shell?.dataset.traySide === 'shut', '重啟後右側欄維持收合', `side=${shell?.dataset.traySide}`);
    check(shell?.dataset.trayLog === 'shut', '重啟後紀錄列維持收合', `log=${shell?.dataset.trayLog}`);
    const sc = Number(document.querySelector('.ring-v2')?.dataset.scale ?? 0);
    check(sc >= 1.18, '重啟後三塊全收合立即保持放大比例', `scale=${sc}`);
    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
