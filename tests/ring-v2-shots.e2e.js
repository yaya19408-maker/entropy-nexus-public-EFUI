// PR4 截圖矩陣: 1280×720、1920×1080、2560×1080 × 深色/淺色 + 開會中畫面 + 對話視窗基準比對圖
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = 'SHOT:' + name; await wait(300); };
  const setTheme = async th => {
    if (th === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    await wait(550);
  };
  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1920,1080';
    await wait(800);
    const cwd = window.__TEST_CWD__; if (!cwd) throw new Error('請用 NEXUS_TEST_CWD 指定暫存工作目錄');
    const snap0 = await window.nexus.getSnapshot();
    const chief = snap0.agents[0];
    await window.nexus.setChief(chief.id);

    // 建足量節點:L1 待授權(1)、L1 異常(1)、L2 待命(7 claude + 2 antigravity)
    for (let i = 1; i <= 7; i++) {
      await window.nexus.createAgent({ backend: 'claude', cwd, name: `待命-${String(i).padStart(2, '0')}`, character: '', model: '', permissionMode: 'auto' });
    }
    await window.nexus.createAgent({ backend: 'antigravity', cwd, name: 'AG-01', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.createAgent({ backend: 'antigravity', cwd, name: 'AG-02', character: '', model: '', permissionMode: 'auto' });
    const errA = await window.nexus.createAgent({ backend: 'codex', cwd, name: 'ERR-01', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.send(errA.id, '〔測試出錯〕');
    const authA = await window.nexus.createAgent({ backend: 'antigravity', cwd, name: 'AUTH-01', character: '', model: '', permissionMode: 'ask' });
    await window.nexus.send(authA.id, '〔測試授權〕');
    // 等待授權與異常都進入對應區段再點開,確保截圖同時展現 L1 上(待授權)、L1 下(異常)與 L2(待命)
    const t0 = Date.now();
    while (Date.now() < t0 + 10000) {
      const a = document.querySelector('[data-zone-btn="auth"]')?.getAttribute('aria-disabled') !== 'true';
      const f = document.querySelector('[data-zone-btn="fault"]')?.getAttribute('aria-disabled') !== 'true';
      if (a && f) break;
      await wait(150);
    }
    await wait(300);

    // 展開全部有節點的區段(L1 待授權 + 異常 + L2 待命)
    for (const z of ['auth', 'fault', 'standby']) {
      const b = document.querySelector(`[data-zone-btn="${z}"]`);
      if (b && b.getAttribute('aria-disabled') !== 'true' && b.getAttribute('aria-pressed') !== 'true') b.click();
    }
    await wait(450);

    // 三解析度 × 深淺主題
    for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1080]]) {
      document.title = `SIZE:${w},${h}`;
      await wait(650);
      for (const th of ['dark', 'light']) {
        await setTheme(th);
        await shot(`${th}-${w}x${h}`);
      }
    }

    // 開啟 +N 浮層(1920×1080 深色)
    document.title = 'SIZE:1920,1080';
    await setTheme('dark');
    await wait(450);
    document.querySelector('[data-row^="standby|claude|"] button.rr-more')?.click();
    await wait(300);
    await shot('dark-1920x1080-more');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(250);

    // 對話視窗比對圖(1280×720 深色)
    document.title = 'SIZE:1280,720';
    await wait(450);
    document.querySelector('[data-row^="standby|claude|"] .rr-face')?.click();
    await wait(500);
    await shot('dialog-compare-1280x720');
    console.log('[test] SHOTS DONE');
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
  } finally {
    document.title = 'QUIT';
  }
})();
