// PR4 截圖矩陣: 1280×720、1920×1080、2560×1080 × 深色/淺色 + 開會中畫面 + 對話視窗基準比對圖
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = 'SHOT:' + name; await wait(300); };
  let seq = 0;
  const realClickEl = async (el, pause = 220) => {
    const r = el.getBoundingClientRect();
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realClickZone = async (zone, pause = 220) => {
    const l1 = document.querySelector('.ring-ref-l1'), l2 = document.querySelector('.ring-ref-l2');
    const sc = Number(document.querySelector('.ring-v2').dataset.scale);
    const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
    const cx = Number(l2.getAttribute('cx')), cy = Number(l2.getAttribute('cy'));
    const defs = { auth:[Number(l1.dataset.rin),Number(l1.dataset.rout),0,90], fault:[Number(l1.dataset.rin),Number(l1.dataset.rout),90,180], planning:[Number(l2.dataset.rin),Number(l2.dataset.rout),0,44], standby:[Number(l2.dataset.rin),Number(l2.dataset.rout),44,136], active:[Number(l2.dataset.rin),Number(l2.dataset.rout),136,180] };
    const [r0,r1,a0,a1] = defs[zone], r = (r0+r1)/2, rad = (((a0+a1)/2)*Math.PI)/180;
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(cr.left + (cx + r * Math.sin(rad)) * sc), y: Math.round(cr.top + (cy - r * Math.cos(rad)) * sc), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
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
      if (b && b.getAttribute('aria-disabled') !== 'true' && b.getAttribute('aria-pressed') !== 'true') await realClickZone(z, 220);
    }
    await wait(350);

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
    await realClickEl(document.querySelector('[data-row^="standby|claude|"] button.rr-more'), 300);
    await shot('dark-1920x1080-more');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(250);

    // 對話視窗比對圖(1280×720 深色)
    document.title = 'SIZE:1280,720';
    await wait(450);
    await realClickEl(document.querySelector('[data-row^="standby|claude|"] .rr-face'), 500);
    await shot('dialog-compare-1280x720');
    console.log('[test] SHOTS DONE');
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
  } finally {
    document.title = 'QUIT';
  }
})();
