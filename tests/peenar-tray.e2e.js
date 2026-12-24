// Peenar P-Tray e2e 驗收（全流程真實輸入 INPUT:|）：
// 1. 左上角 v1.1 LOGO（深底 EN 圖示 + ENTROPY NEXUS 純外框字標，深淺雙色、不撐高頂部列）
// 2. 三塊獨立可收合托盤（總覽／右側任務欄／下方紀錄）、重要數字常駐、新增節點/舊 session 收合後可用、
//    等比例連續縮放不跳動、動效期間與結束後點擊準確度、鍵盤操作、localStorage 記憶、深淺雙解析度截圖矩陣
// 3. 綠框節點清單收合動效（引線收回、頭像/文字退場、動態牆平滑補位）、快速連點/換區段/Esc 無殘留不卡住
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async (name, delay = 220) => { document.title = `SHOT:${name}`; await wait(delay); };
  const shotNow = name => { document.title = `SHOT:${name}`; };
  let seq = 0;
  const realClick = async (x, y, pause = 200) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realClickEl = async (el, pause = 240) => {
    if (!el) throw new Error('realClickEl target missing');
    const r = el.getBoundingClientRect();
    await realClick(r.left + r.width / 2, r.top + r.height / 2, pause);
  };
  const realKey = async (key, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const until = async (fn, ms = 10000, step = 60) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(step); }
    return null;
  };
  const polarPt = (zone, rFrac = 0.5, degFrac = 0.5) => {
    const l1 = document.querySelector('.ring-ref-l1');
    const l2 = document.querySelector('.ring-ref-l2');
    const sc = Number(document.querySelector('.ring-v2').dataset.scale);
    const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
    const cx = Number(l2.getAttribute('cx')), cy = Number(l2.getAttribute('cy'));
    const defs = {
      auth:     { rIn: Number(l1.dataset.rin), rOut: Number(l1.dataset.rout), from: 0,   to: 90 },
      fault:    { rIn: Number(l1.dataset.rin), rOut: Number(l1.dataset.rout), from: 90,  to: 180 },
      planning: { rIn: Number(l2.dataset.rin), rOut: Number(l2.dataset.rout), from: 0,   to: 44 },
      standby:  { rIn: Number(l2.dataset.rin), rOut: Number(l2.dataset.rout), from: 44,  to: 136 },
      active:   { rIn: Number(l2.dataset.rin), rOut: Number(l2.dataset.rout), from: 136, to: 180 },
    };
    const d = defs[zone];
    const r = d.rIn + (d.rOut - d.rIn) * rFrac;
    const deg = d.from + 4 + (d.to - d.from - 8) * degFrac;
    const rad = (deg * Math.PI) / 180;
    return { x: cr.left + (cx + r * Math.sin(rad)) * sc, y: cr.top + (cy - r * Math.cos(rad)) * sc };
  };
  const setTheme = async th => {
    if (th === 'light') document.documentElement.dataset.theme = 'light';
    else document.documentElement.dataset.theme = 'dark';
    await wait(520);
  };
  const toggleBtn = (tray) => {
    const sel = `[data-tray-toggle="${tray}"]`;
    return [...document.querySelectorAll(sel)].find(el => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.visibility !== 'hidden' && cs.display !== 'none' && r.width > 0 && r.height > 0;
    }) ?? document.querySelector(sel);
  };
  const scaleNow = () => Number(document.querySelector('.ring-v2')?.dataset.scale ?? 0);
  const pressedOf = z => document.querySelector(`[data-zone-btn="${z}"]`)?.getAttribute('aria-pressed');

  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  try {
    await window.nexus.setAutopilot(false);
    localStorage.removeItem('nexus.tray.top');
    localStorage.removeItem('nexus.tray.side');
    localStorage.removeItem('nexus.tray.log');
    localStorage.removeItem('nexus.tray.base');
    document.title = 'SIZE:1920,1080';
    await wait(900);

    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄');
    const snap0 = await window.nexus.getSnapshot();
    for (const a of snap0.agents) await window.nexus.removeAgent(a.id);
    await wait(300);

    const mk = (name, backend = 'claude', model = '') => window.nexus.createAgent({ backend, cwd, name, character: '', model, permissionMode: 'auto' });
    const chief = await mk('Chief-Tray', 'claude', 'opus');
    await window.nexus.setChief(chief.id);
    for (let i = 1; i <= 6; i++) await mk(`T-S${i}`, 'claude', 'sonnet');
    await mk('T-C1', 'codex', 'gpt-5');
    await mk('T-A1', 'antigravity', 'gemini-flash');
    await mk('T-A2', 'antigravity', 'gemini-pro');
    const errA = await mk('T-Err', 'codex', 'gpt-5');
    const waitA = await mk('T-Auth', 'claude', 'sonnet');
    await window.nexus.send(errA.id, '〔測試出錯〕');
    await window.nexus.send(waitA.id, '〔測試授權〕');
    await window.nexus.send(chief.id, '目前三個托盤已就緒，請確認狀態數字與動態牆欄數變化。');
    await until(() =>
      Number(document.querySelector('.ring-seg.z-fault')?.dataset.count) === 1 &&
      Number(document.querySelector('.ring-seg.z-auth')?.dataset.count) === 1, 15000);
    await wait(650);

    // ---- 1. 左上角 LOGO 驗收 ----
    const topbar = document.querySelector('.topbar');
    const brand = document.querySelector('.topbar .brand');
    const ico = document.querySelector('.brand-icon');
    const wm = document.querySelector('.brand-wordmark');
    const tbH = topbar.getBoundingClientRect().height;
    check(!!ico && !!wm && ico.tagName.toLowerCase() === 'svg' && wm.tagName.toLowerCase() === 'svg', 'LOGO 已換成 EN 圖示 + ENTROPY NEXUS SVG 外框');
    check(!brand.querySelector('.brand-mark') && !brand.querySelector('.brand-name'), '已移除舊版 .brand-mark / .brand-name 文字元素');
    check(tbH <= 56.5 && tbH >= 55, 'LOGO 未撐高頂部列（56px）', `topbarH=${tbH.toFixed(1)}`);
    check(brand.querySelectorAll('mask').length === 2, 'LOGO 保留 EN 圖示與字標兩個獨立 mask（無 ID 衝突）');
    await setTheme('dark');
    const wmDark = getComputedStyle(wm).color;
    await setTheme('light');
    const wmLight = getComputedStyle(wm).color;
    check(wmDark === 'rgb(237, 237, 237)' && wmLight === 'rgb(17, 17, 17)', 'LOGO 字標深色為淺字、淺色為黑字', `dark=${wmDark} light=${wmLight}`);

    // 全展開基準截圖（深／淺 × 1920／1280）
    await setTheme('dark');
    await realClick(polarPt('standby').x, polarPt('standby').y, 480);
    await shot('open-all-dark-1920');
    await setTheme('light');
    await shot('open-all-light-1920');

    // 先收起待命區段以量測無欄時 3 欄動態牆
    await realClick(polarPt('standby').x, polarPt('standby').y, 480);
    await setTheme('dark');
    const baseScale1920 = scaleNow();
    const baseDashH = document.querySelector('.ops > .dash').getBoundingClientRect().height;
    const baseSideW = document.querySelector('.sidebar').getBoundingClientRect().width;
    const baseLogH = document.querySelector('.ops > .log').getBoundingClientRect().height;
    check(baseScale1920 === 1, '1920×1080 全展開基準 scale = 1.000', `scale=${baseScale1920}`);

    // ---- 2a. 上方總覽托盤收合（含中段影格與連續縮放驗證） ----
    const topBtn = toggleBtn('top');
    check(topBtn?.getAttribute('aria-expanded') === 'true', '總覽托盤初始 aria-expanded=true');
    const topScales = [baseScale1920];
    await realClickEl(topBtn, 0);
    // 輪詢捕捉真實中段影格（避免機器忙碌時固定等待錯過過渡區間）
    const midTopH = await until(() => {
      const h = document.querySelector('.ops > .dash').getBoundingClientRect().height;
      return h < baseDashH - 24 && h > 42 ? h : null;
    }, 600, 16) ?? document.querySelector('.ops > .dash').getBoundingClientRect().height;
    topScales.push(scaleNow());
    shotNow('mid-top-collapse-dark-1920');
    await wait(650);
    const shutTopH = document.querySelector('.ops > .dash').getBoundingClientRect().height;
    const topShutScale = scaleNow();
    topScales.push(topShutScale);
    check(shutTopH <= 36 && shutTopH >= 24, '總覽收合後只留細把手', `open=${baseDashH.toFixed(1)} mid=${midTopH.toFixed(1)} shut=${shutTopH.toFixed(1)}`);
    check(midTopH > shutTopH + 6 && midTopH < baseDashH - 6, '總覽收合中段高度連續變化（無瞬跳）', `mid=${midTopH.toFixed(1)}`);
    check(topShutScale > baseScale1920 + 0.05, '總覽收合後舞台等比例放大', `${baseScale1920} -> ${topShutScale}`);
    check(toggleBtn('top')?.getAttribute('aria-expanded') === 'false', '總覽收合後 aria-expanded=false');
    check(document.querySelector('[data-tray-stat="waiting"] b')?.textContent === '1' && document.querySelector('[data-tray-stat="fault"] b')?.textContent === '1', '總覽收合把手保留等你處理=1、異常=1');
    check(document.querySelector('.sidebar').dataset.trayState === 'open' && document.querySelector('.ops > .log').dataset.trayState === 'open', '總覽收合不影響另外兩塊');
    await shot('tray-top-shut-dark-1920');
    await setTheme('light');
    await shot('tray-top-shut-light-1920');
    await setTheme('dark');
    // 總覽收合後點擊圓環準確度
    const topSbPt = polarPt('standby');
    const topHit = document.elementFromPoint(topSbPt.x, topSbPt.y);
    const topPre = pressedOf('standby');
    await realClick(topSbPt.x, topSbPt.y, 460);
    const topPost = pressedOf('standby');
    check(topPre === 'false' && topPost === 'true', '總覽收合後真實點擊待命扇形準確展開', `pre=${topPre} post=${topPost} pt=(${topSbPt.x.toFixed(0)},${topSbPt.y.toFixed(0)}) hit=${topHit?.tagName}.${topHit?.className?.baseVal ?? topHit?.className ?? ''} scale=${scaleNow()}`);
    await realClick(polarPt('standby').x, polarPt('standby').y, 460);
    // 展開回來
    await realClickEl(toggleBtn('top'), 480);
    check(toggleBtn('top')?.getAttribute('aria-expanded') === 'true', '總覽可再展開');

    // ---- 2b. 右側任務欄托盤收合（含快速操作：舊 session 與新增節點） ----
    await realClickEl(toggleBtn('side'), 0);
    const midSideW = await until(() => {
      const w = document.querySelector('.sidebar').getBoundingClientRect().width;
      return w < baseSideW - 80 && w > 80 ? w : null;
    }, 600, 16) ?? document.querySelector('.sidebar').getBoundingClientRect().width;
    shotNow('mid-side-collapse-dark-1920');
    await wait(650);
    const shutSideW = document.querySelector('.sidebar').getBoundingClientRect().width;
    const sideShutScale = scaleNow();
    check(shutSideW <= 42 && shutSideW >= 32, '右側欄收合後只留細軌道', `open=${baseSideW.toFixed(1)} mid=${midSideW.toFixed(1)} shut=${shutSideW.toFixed(1)}`);
    check(midSideW > shutSideW + 20 && midSideW < baseSideW - 20, '右側欄收合中段寬度連續變化', `mid=${midSideW.toFixed(1)}`);
    check(sideShutScale > 1.03, '右側欄收合後舞台等比例放大', `1.000 -> ${sideShutScale}`);
    check(!!document.querySelector('[data-tray-side-stat="tasks"]'), '右側收合軌道保留任務數統計');
    await shot('tray-side-shut-dark-1920');
    await setTheme('light');
    await shot('tray-side-shut-light-1920');
    await setTheme('dark');
    // 測試收合後「開啟舊 session」
    await realClickEl(document.querySelector('[data-tray-action="old-sessions"]'), 320);
    check(!!document.querySelector('.review.oldsessions'), '右側欄收合時可點「開啟舊 session」');
    await realKey('Escape', 260);
    check(!document.querySelector('.review.oldsessions'), '按 Esc 關閉舊 session');
    // 測試收合後「+ 新增節點」自動展開並開表單
    await realClickEl(document.querySelector('[data-tray-action="add-node"]'), 480);
    check(document.querySelector('.sidebar').dataset.trayState === 'open' && !!document.querySelector('.addform'), '右側欄收合時點「+ 新增節點」自動展開並開表單');
    await realClickEl([...document.querySelectorAll('.addform-actions button')].find(b => b.textContent?.includes('取消')), 280);

    // ---- 2c. 下方紀錄托盤收合 ----
    await realClickEl(toggleBtn('log'), 480);
    const shutLogH = document.querySelector('.ops > .log').getBoundingClientRect().height;
    const logShutScale = scaleNow();
    check(shutLogH <= 32 && shutLogH >= 22, '下方紀錄收合後只留細把手', `open=${baseLogH.toFixed(1)} shut=${shutLogH.toFixed(1)}`);
    check(logShutScale > 1.04, '下方紀錄收合後舞台等比例放大', `1.000 -> ${logShutScale}`);
    check(!!document.querySelector('.tray-log-preview'), '下方紀錄收合後仍顯示最新紀錄摘要');
    await shot('tray-log-shut-dark-1920');
    await setTheme('light');
    await shot('tray-log-shut-light-1920');
    await setTheme('dark');

    // ---- 2d. 三塊全部收合（1920×1080 與 1280×720） ----
    await realClickEl(toggleBtn('top'), 60);
    await realClickEl(toggleBtn('side'), 750);
    const allShutScale1920 = scaleNow();
    const feedW1920AllShut = document.querySelector('.rv2-feed').getBoundingClientRect().width / allShutScale1920;
    const feedCols1920 = getComputedStyle(document.querySelector('.rv2-feed-list')).gridTemplateColumns.split(' ').length;
    check(allShutScale1920 >= 1.18, '1920×1080 三塊全收合舞台顯著放大', `scale=${allShutScale1920}`);
    check(feedCols1920 === 3, '1920×1080 三塊全收合動態牆擴展為 3 欄', `feedW=${feedW1920AllShut.toFixed(1)} cols=${feedCols1920}`);
    check(localStorage.getItem('nexus.tray.top') === '0' && localStorage.getItem('nexus.tray.side') === '0' && localStorage.getItem('nexus.tray.log') === '0', 'localStorage 已記住三塊收合狀態');
    await shot('tray-all-shut-dark-1920');
    await setTheme('light');
    await shot('tray-all-shut-light-1920');
    await setTheme('dark');
    // 全收合狀態真實點擊圓環 + 點頭像開對話
    const allSbPt = polarPt('standby');
    const allHit = document.elementFromPoint(allSbPt.x, allSbPt.y);
    let sawAllClick = '';
    const spyAll = ev => { sawAllClick = ev.target?.tagName + '.' + (ev.target?.className?.baseVal ?? ev.target?.className ?? ''); };
    window.addEventListener('click', spyAll, true);
    await realClick(allSbPt.x, allSbPt.y, 460);
    window.removeEventListener('click', spyAll, true);
    check(pressedOf('standby') === 'true', '三塊全收合後點擊待命區段準確展開', `pt=(${allSbPt.x.toFixed(0)},${allSbPt.y.toFixed(0)}) hit=${allHit?.tagName}.${allHit?.className?.baseVal ?? allHit?.className ?? ''} clicked=${sawAllClick || 'NONE'} scale=${scaleNow()} pressed=${pressedOf('standby')}`);
    const faceEl = document.querySelector('.ring-row[data-zone="standby"] .rr-face');
    if (faceEl) {
      const faceR = faceEl.getBoundingClientRect();
      await realClick(faceR.left + faceR.width / 2, faceR.top + faceR.height / 2, 340);
      check(!!document.querySelector('.dialog'), '三塊全收合後點擊頭像準確開啟對話');
      await realKey('Escape', 340);
      await realClick(polarPt('standby').x, polarPt('standby').y, 460);
    } else {
      check(false, '三塊全收合後點擊頭像準確開啟對話', 'no .rr-face');
    }

    // 動效進行中點擊圓環準確度（邊展開總覽邊點待命區段）
    await realClickEl(toggleBtn('top'), 0);
    await wait(90);
    const midPt = polarPt('standby');
    await realClick(midPt.x, midPt.y, 420);
    check(pressedOf('standby') === 'true', '托盤展開動效進行中點擊待命區段仍準確', `midPt=(${midPt.x.toFixed(0)},${midPt.y.toFixed(0)})`);
    await realClick(polarPt('standby').x, polarPt('standby').y, 460);
    // 鍵盤操作托盤把手（Enter 切換）
    const topBtnKb = toggleBtn('top');
    topBtnKb.focus();
    await realKey('Enter', 460);
    check(document.querySelector('.ops > .dash').dataset.trayState === 'shut', '鍵盤 Enter 可收合總覽托盤');
    const topBtnKb2 = toggleBtn('top');
    topBtnKb2.focus();
    await realKey('Enter', 460);
    check(document.querySelector('.ops > .dash').dataset.trayState === 'open', '鍵盤 Enter 可展開總覽托盤');

    // ---- 1280×720 矩陣截圖與縮放檢查 ----
    await realClickEl(toggleBtn('side'), 440);
    await realClickEl(toggleBtn('log'), 440);
    document.title = 'SIZE:1280,720';
    await wait(650);
    const openScale1280 = scaleNow();
    await setTheme('dark');
    await shot('open-all-dark-1280');
    await setTheme('light');
    await shot('open-all-light-1280');
    await setTheme('dark');
    await realClickEl(toggleBtn('top'), 680);
    await shot('tray-top-shut-dark-1280');
    await setTheme('light');
    await shot('tray-top-shut-light-1280');
    await setTheme('dark');
    await realClickEl(toggleBtn('top'), 650);
    await realClickEl(toggleBtn('side'), 680);
    await shot('tray-side-shut-dark-1280');
    await setTheme('light');
    await shot('tray-side-shut-light-1280');
    await setTheme('dark');
    await realClickEl(toggleBtn('side'), 650);
    await realClickEl(toggleBtn('log'), 680);
    await shot('tray-log-shut-dark-1280');
    await setTheme('light');
    await shot('tray-log-shut-light-1280');
    await setTheme('dark');
    await realClickEl(toggleBtn('top'), 60);
    await realClickEl(toggleBtn('side'), 720);
    const allShutScale1280 = scaleNow();
    check(allShutScale1280 > openScale1280 + 0.15, '1280×720 三塊全收合顯著等比例放大', `${openScale1280} -> ${allShutScale1280}`);
    await shot('tray-all-shut-dark-1280');
    await setTheme('light');
    await shot('tray-all-shut-light-1280');
    // 復原為全開 + 深色 + 1920×1080 測第 3 項綠框動效
    await setTheme('dark');
    await realClickEl(toggleBtn('top'), 80);
    await realClickEl(toggleBtn('side'), 80);
    await realClickEl(toggleBtn('log'), 80);
    document.title = 'SIZE:1920,1080';
    await wait(750);

    // ---- 3. 綠框節點清單收合動效與壓力測試 ----
    await realClick(polarPt('standby').x, polarPt('standby').y, 500);
    const feedLeftOpen = document.querySelector('.rv2-feed').getBoundingClientRect().left;
    check(pressedOf('standby') === 'true' && document.querySelectorAll('.rv2-sec[data-sec-zone="standby"]').length === 1, '綠框待命清單展開完成');
    // 觸發收合並馬上捕捉中段狀態與影格
    await realClick(polarPt('standby').x, polarPt('standby').y, 0);
    await wait(70);
    const exitingSec = document.querySelector('.rv2-sec[data-sec-zone="standby"][data-exiting="1"]');
    const exitingLeads = document.querySelectorAll('.rv2-lead[data-exiting="1"]').length;
    const feedGliding = document.querySelector('.rv2-feed').classList.contains('is-gliding');
    shotNow('mid-list-collapse-dark-1920');
    check(pressedOf('standby') === 'false', '清單收合瞬間 aria-pressed 立即變為 false');
    check(!!exitingSec && getComputedStyle(exitingSec).pointerEvents === 'none', '清單收合中段保留退場節點且不可點擊');
    check(exitingLeads > 0, '清單收合中段保留退場引線以播放收回動效', `exitingLeads=${exitingLeads}`);
    check(feedGliding, '清單收合時動態牆啟用平滑補位 gliding');
    await wait(110);
    shotNow('mid-list-collapse-2-dark-1920');
    await wait(380);
    const feedLeftClosed = document.querySelector('.rv2-feed').getBoundingClientRect().left;
    check(document.querySelectorAll('[data-exiting="1"]').length === 0 && document.querySelectorAll('.ring-row[data-zone="standby"]').length === 0, '收合動效結束後零殘留元素');
    check(feedLeftClosed < feedLeftOpen - 100, '動態牆順暢補上空出的清單空間', `${feedLeftOpen.toFixed(0)} -> ${feedLeftClosed.toFixed(0)}`);

    // 壓力測試 A：動效中快速連點 5 次（比對實際超過 50ms 防抖的有效切換次數，驗證狀態一致且無殘留）
    const rapidTimes = [];
    const onRapidCap = () => rapidTimes.push(performance.now());
    window.addEventListener('click', onRapidCap, true);
    const rapidStart = pressedOf('standby') === 'true';
    for (let i = 0; i < 5; i++) {
      await realClick(polarPt('standby').x, polarPt('standby').y, 110);
    }
    window.removeEventListener('click', onRapidCap, true);
    await wait(520);
    let accepted = 0, lastAcc = -Infinity;
    for (const t of rapidTimes) { if (t - lastAcc >= 50) { accepted++; lastAcc = t; } }
    const rapidExpect = accepted % 2 === 1 ? !rapidStart : rapidStart;
    check((pressedOf('standby') === 'true') === rapidExpect && document.querySelectorAll('[data-exiting="1"]').length === 0,
      `快速連點 5 次後狀態符合預期且無殘留`, `received=${rapidTimes.length} accepted=${accepted} expect=${rapidExpect} got=${pressedOf('standby')}`);

    // 壓力測試 B：確保 standby 展開 → 收合 standby 後立即展開 fault（換區段）
    if (pressedOf('standby') !== 'true') await realClick(polarPt('standby').x, polarPt('standby').y, 460);
    await realClick(polarPt('standby').x, polarPt('standby').y, 65);
    await realClick(polarPt('fault').x, polarPt('fault').y, 480);
    check(pressedOf('standby') === 'false' && pressedOf('fault') === 'true' && document.querySelectorAll('[data-exiting="1"]').length === 0, '收合中換區段不卡住、不錯開、無殘留', `standby=${pressedOf('standby')} fault=${pressedOf('fault')} exiting=${document.querySelectorAll('[data-exiting="1"]').length}`);

    // 壓力測試 C：同時展開後快速關閉 + 按 Esc
    await realClick(polarPt('standby').x, polarPt('standby').y, 120);
    await realClick(polarPt('standby').x, polarPt('standby').y, 40);
    await realKey('Escape', 500);
    check(pressedOf('standby') === 'false' && pressedOf('fault') === 'false' && document.querySelectorAll('[data-exiting="1"]').length === 0 && document.querySelectorAll('.ring-row').length === 0, '動效中按 Esc 全數收合無殘留');

    // 檢查 prefers-reduced-motion 樣式規則確實存在
    let hasReducedRule = false;
    for (const sheet of document.styleSheets) {
      try {
        for (const rule of sheet.cssRules) {
          if (rule.conditionText?.includes('prefers-reduced-motion') && rule.cssText.includes('rv2-lead')) {
            hasReducedRule = true;
          }
        }
      } catch {}
    }
    check(hasReducedRule, 'tray.css 具備 prefers-reduced-motion: reduce 停用動效規則');

    // 留一組「三塊全收合」的設定驗證重啟持久化（另由 run-tray-persist 確認）
    localStorage.setItem('nexus.tray.top', '0');
    localStorage.setItem('nexus.tray.side', '0');
    localStorage.setItem('nexus.tray.log', '0');

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
