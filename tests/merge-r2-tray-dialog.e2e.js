// merge-r2 聯動驗收 e2e（全流程真實輸入 INPUT:|）:
// 1. 補拍開啟動效約 60%（~216ms）的中段畫面，驗證雙層同步 translate3d、無縫隙、無殘影
// 2. 三塊托盤（top／side／log）各自收合與全收合狀態下開關對話視窗
// 3. 對話視窗開著時收合／展開每一塊托盤
// 4. 驗證左側牆與對話視窗對齊、無縫隙、無重疊，輸入框(.dlg-input textarea)與關閉鈕(.dlg-close-btn)皆可見且 elementFromPoint 可點
// 5. 1920×1080 與 1280×720 雙解析度 × 深淺代表截圖
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async (name, delay = 260) => { document.title = `SHOT:${name}`; await wait(delay); };
  let seq = 0;
  const realClick = async (x, y, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 200) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const until = async (fn, ms = 12000, step = 40) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) { const v = await fn(); if (v) return v; await wait(step); }
    return null;
  };
  const txOf = el => {
    if (!el) return NaN;
    const t = getComputedStyle(el).transform;
    if (!t || t === 'none') return 0;
    try { return new DOMMatrixReadOnly(t).m41; } catch { return 0; }
  };
  const findTrayBtn = tray => {
    const list = [...document.querySelectorAll(`[data-tray-toggle="${tray}"]`)];
    return list.find(el => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    }) ?? null;
  };
  const trayState = () => {
    const sh = document.querySelector('.shell');
    return { top: sh?.dataset.trayTop, side: sh?.dataset.traySide, log: sh?.dataset.trayLog };
  };
  const setTray = async (tray, want) => {
    if (trayState()[tray] === want) return;
    const btn = findTrayBtn(tray);
    if (!btn) throw new Error(`找不到可見的 tray toggle: ${tray}`);
    const r = btn.getBoundingClientRect();
    await realClick(r.left + r.width / 2, r.top + r.height / 2, 0);
    await until(() => trayState()[tray] === want, 2000, 30);
    await wait(520);
  };
  const setTheme = async th => {
    if (th === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    await wait(450);
  };
  const hitInside = (el) => {
    if (!el) return { ok: false, reason: 'missing' };
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return { ok: false, reason: `tiny(${Math.round(r.width)}x${Math.round(r.height)})` };
    if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) {
      return { ok: false, reason: `offscreen(${Math.round(r.left)},${Math.round(r.top)})` };
    }
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy);
    const ok = !!hit && (hit === el || el.contains(hit));
    return { ok, reason: ok ? 'ok' : `hit=${hit?.className || hit?.tagName || 'null'}@(${cx},${cy})` };
  };

  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  const verifyDialogAligned = (label) => {
    const stage = document.querySelector('.stage');
    const rail = document.querySelector('.dlg-rail.df-rail');
    const dlg = document.querySelector('.dialog:not(.meeting-dialog)');
    if (!stage || !rail || !dlg) {
      check(false, `${label}: 對話與左側牆存在`, `stage=${!!stage} rail=${!!rail} dlg=${!!dlg}`);
      return;
    }
    const stR = stage.getBoundingClientRect();
    const rR = rail.getBoundingClientRect();
    const dR = dlg.getBoundingClientRect();
    const leftErr = Math.abs(rR.left - stR.left);
    const gap = dR.left - rR.right;
    const rightErr = Math.abs(dR.right - stR.right);
    const taHit = hitInside(dlg.querySelector('.dlg-input textarea'));
    const closeHit = hitInside(dlg.querySelector('.dlg-close-btn'));
    const ok = leftErr <= 2 && Math.abs(gap) <= 2 && rightErr <= 2 && taHit.ok && closeHit.ok;
    check(
      ok,
      `${label}: 左牆與對話對齊無縫隙且輸入框／關閉鈕可點`,
      `leftErr=${leftErr.toFixed(1)} gap=${gap.toFixed(1)} rightErr=${rightErr.toFixed(1)} railW=${Math.round(rR.width)} dlgW=${Math.round(dR.width)} ta=${taHit.reason} close=${closeHit.reason}`,
    );
  };

  try {
    await window.nexus.setAutopilot(false);
    localStorage.removeItem('nexus.tray.top');
    localStorage.removeItem('nexus.tray.side');
    localStorage.removeItem('nexus.tray.log');
    localStorage.removeItem('nexus.tray.base');
    document.title = 'SIZE:1920,1080';
    await wait(800);

    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄');
    for (const a of (await window.nexus.getSnapshot()).agents) await window.nexus.removeAgent(a.id);
    await wait(250);

    const mk = (name, backend = 'claude') => window.nexus.createAgent({ name, character: '', model: '', backend, cwd, permissionMode: 'auto' });
    const chief = await mk('MR2-Chief', 'claude');
    await window.nexus.setChief(chief.id);
    const a1 = await mk('MR2-Alpha', 'claude');
    const a2 = await mk('MR2-Beta', 'codex');
    const a3 = await mk('MR2-Gamma', 'antigravity');
    await window.nexus.send(chief.id, 'merge-r2 托盤與對話視窗聯動驗證開始。');
    await window.nexus.send(a1.id, 'Alpha 就緒，測試收合與展開時左側牆是否對齊。');
    await window.nexus.send(a2.id, 'Beta 就緒。');
    await window.nexus.send(a3.id, 'Gamma 就緒。');
    await until(async () => {
      const list = (await window.nexus.getSnapshot()).agents;
      return [chief, a1, a2, a3].every(x => list.find(y => y.id === x.id)?.state === 'idle');
    }, 15000);
    await wait(500);

    // ---- 1. 補拍開啟動效 60%（固定於 inline translate3d 確保 capturePage 抓到真實中段影格）----
    await setTheme('dark');
    window.__nexusSelect(chief.id);
    const animPair = await until(() => {
      const rail = document.querySelector('.dlg-rail.df-rail');
      const dlg = document.querySelector('.dialog:not(.meeting-dialog)');
      if (!rail || !dlg) return null;
      const rAnims = rail.getAnimations();
      const dAnims = dlg.getAnimations();
      return rAnims.length && dAnims.length ? { rail, dlg, rAnim: rAnims[0], dAnim: dAnims[0] } : null;
    }, 2500, 8);
    if (animPair) {
      const { rail, dlg, rAnim, dAnim } = animPair;
      const rDur = Number(rAnim.effect?.getTiming().duration || 360);
      const dDur = Number(dAnim.effect?.getTiming().duration || 360);
      rAnim.pause();
      dAnim.pause();
      rAnim.currentTime = rDur * 0.6;
      dAnim.currentTime = dDur * 0.6;
      const rTx = txOf(rail);
      const dTx = txOf(dlg);
      const mainFeed = document.querySelector('.stage .rv2-feed');
      const mfOp = mainFeed ? getComputedStyle(mainFeed).opacity : 'none';
      const stageEl = document.querySelector('.stage');
      const stR = stageEl.getBoundingClientRect();
      const scrollL = stageEl.scrollLeft;
      const railBaseR = rail.getBoundingClientRect();
      const dlgBaseR = dlg.getBoundingClientRect();
      const gap60 = (dlgBaseR.left + dTx) - (railBaseR.right + rTx);
      // 用 inline transform 固定該影格，避免 pause 狀態下 capturePage 讀取到結束影格
      rAnim.cancel();
      dAnim.cancel();
      rail.style.transform = `translate3d(${rTx.toFixed(1)}px, 0, 0)`;
      dlg.style.transform = `translate3d(${dTx.toFixed(1)}px, 0, 0)`;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await wait(140);
      await shot('dark-1920x1080-open-60', 300);
      check(
        rTx > 40 && dTx > 40 && Math.abs(gap60) <= 2 && mfOp === '0' && scrollL === 0,
        '開啟動效 60% 影格雙層同步推移、零縫隙、stage 無水平捲動且主牆已隱藏',
        `rTx=${rTx.toFixed(1)} dTx=${dTx.toFixed(1)} gap=${gap60.toFixed(1)} scrollL=${scrollL} stageW=${Math.round(stR.width)} mainFeedOp=${mfOp}`,
      );
      rail.style.transform = '';
      dlg.style.transform = '';
      await wait(120);
    } else {
      check(false, '取得開啟動效 WAAPI 實例以固定 60% 影格');
    }
    await realKey('Escape', 0);
    await until(() => !document.querySelector('.dlg-rail') && !document.querySelector('.dialog'), 2500);
    await wait(250);

    // ---- 2. 1920×1080 與 1280×720 聯動矩陣 ----
    for (const [w, h] of [[1920, 1080], [1280, 720]]) {
      document.title = `SIZE:${w},${h}`;
      await setTheme('dark');
      await wait(550);
      // 還原全展開
      await setTray('top', 'open');
      await setTray('side', 'open');
      await setTray('log', 'open');

      // (A) 托盤已收合狀態下開關對話視窗
      const presets = [
        ['top-shut', { top: 'shut', side: 'open', log: 'open' }],
        ['side-shut', { top: 'open', side: 'shut', log: 'open' }],
        ['log-shut', { top: 'open', side: 'open', log: 'shut' }],
        ['all-shut', { top: 'shut', side: 'shut', log: 'shut' }],
      ];
      for (const [pname, target] of presets) {
        await setTray('top', target.top);
        await setTray('side', target.side);
        await setTray('log', target.log);
        window.__nexusSelect(a1.id);
        await until(() => {
          const r = document.querySelector('.dlg-rail.df-rail');
          return r && r.dataset.dfAnim === 'idle';
        }, 2500, 30);
        await wait(120);
        verifyDialogAligned(`${w}x${h} open-when-${pname}`);
        if (pname === 'all-shut') {
          await shot(`dark-${w}x${h}-dlg-all-shut`);
          await setTheme('light');
          await shot(`light-${w}x${h}-dlg-all-shut`);
          await setTheme('dark');
        }
        // 用真實點擊關閉鈕確認可點且關閉乾淨
        const closeBtn = document.querySelector('.dialog:not(.meeting-dialog) .dlg-close-btn');
        if (closeBtn) {
          const cr = closeBtn.getBoundingClientRect();
          await realClick(cr.left + cr.width / 2, cr.top + cr.height / 2, 0);
        } else {
          await realKey('Escape', 0);
        }
        const closed = await until(() => !document.querySelector('.dlg-rail') && !document.querySelector('.dialog'), 2500);
        check(!!closed, `${w}x${h} open-when-${pname}: 點關閉鈕可乾淨關閉對話`);
        await wait(180);
      }

      // (B) 對話視窗開著時，逐一收合與展開每一塊托盤
      await setTray('top', 'open');
      await setTray('side', 'open');
      await setTray('log', 'open');
      window.__nexusSelect(chief.id);
      await until(() => {
        const r = document.querySelector('.dlg-rail.df-rail');
        return r && r.dataset.dfAnim === 'idle';
      }, 2500, 30);
      await wait(120);

      for (const tray of ['top', 'side', 'log']) {
        await setTray(tray, 'shut');
        verifyDialogAligned(`${w}x${h} dlg-open collapse-${tray}`);
        if (tray === 'side') {
          await shot(`dark-${w}x${h}-dlg-side-shut`);
        }
        await setTray(tray, 'open');
        verifyDialogAligned(`${w}x${h} dlg-open expand-${tray}`);
      }
      await realKey('Escape', 0);
      await until(() => !document.querySelector('.dlg-rail') && !document.querySelector('.dialog'), 2500);
      await wait(180);
    }

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } finally {
    document.title = 'QUIT';
  }
})();
