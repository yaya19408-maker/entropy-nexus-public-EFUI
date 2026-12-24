// PR-A 點擊修補驗收 e2e:全流程使用真實輸入事件(INPUT:| -> webContents.sendInputEvent),不使用合成點擊
// 涵蓋:扇形中央/邊緣/文字三處點擊、01 展開與收合、開對話再關閉後可收合、Esc 層級(先關 +N / 各類浮層,再收合全部)、
// 點空白處不收合、50ms 防連點、hover 與 selected 計算後 fill 不同(深/淺兩色)、鍵盤 Enter 切換。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let seq = 0;
  const realClick = async (x, y, pause = 160) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realMove = async (x, y, pause = 180) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'move', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const polarPt = (zone, rFrac, degFrac) => {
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
  const pressedOf = z => document.querySelector(`[data-zone-btn="${z}"]`)?.getAttribute('aria-pressed');
  const rowsOf = z => document.querySelectorAll(`.ring-row[data-zone="${z}"]`).length;
  const plateOf = z => document.querySelector(`[data-zone-plate="${z}"]`);
  const waitExitClear = async (ms = 600) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) {
      if (document.querySelectorAll('[data-exiting="1"]').length === 0) return true;
      await wait(25);
    }
    return document.querySelectorAll('[data-exiting="1"]').length === 0;
  };

  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1920,1080';
    await wait(900);
    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄(禁止寫入 Downloads)');
    const snap0 = await window.nexus.getSnapshot();
    // 清除其餘預設假資料節點(避免啟動瞬間自動運作已進入限速/異常,干擾 01 區段驗證)
    for (const a of snap0.agents.slice(1)) await window.nexus.removeAgent(a.id);
    if (snap0.agents[0]) await window.nexus.setChief(snap0.agents[0].id);
    await wait(300);

    // 建 7 個 claude 待命(觸發 +N) + 1 個異常(01 區段)
    for (let i = 1; i <= 7; i++) {
      await window.nexus.createAgent({ backend: 'claude', cwd, name: `C-S${i}`, character: '', model: '', permissionMode: 'auto' });
    }
    const errA = await window.nexus.createAgent({ backend: 'codex', cwd, name: 'C-E1', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.send(errA.id, '〔測試出錯〕');
    for (let i = 0; i < 40; i++) {
      if (Number(document.querySelector('.ring-seg.z-fault')?.dataset.count) === 1) break;
      await wait(150);
    }
    await wait(400);

    // 1. hover vs selected fill 計算值必須不同(深色 + 淺色)
    const sbCenter = polarPt('standby', 0.5, 0.5);
    for (const th of ['dark', 'light']) {
      if (th === 'light') document.documentElement.dataset.theme = 'light';
      else delete document.documentElement.dataset.theme;
      await wait(260);
      await realMove(sbCenter.x, sbCenter.y, 260);
      const hoverFill = getComputedStyle(plateOf('standby')).fill;
      await realClick(sbCenter.x, sbCenter.y, 280);
      const selectedFill = getComputedStyle(plateOf('standby')).fill;
      check(pressedOf('standby') === 'true' && hoverFill !== selectedFill, `${th}: hover 與 selected 的 fill 計算值不同`, `hover=${hoverFill} sel=${selectedFill}`);
      await realClick(sbCenter.x, sbCenter.y, 120);
      await waitExitClear(600);
      check(pressedOf('standby') === 'false', `${th}: 再點一次收合`);
    }
    delete document.documentElement.dataset.theme;
    await wait(200);

    // 2. 三處真實點擊: 中央、邊緣(遠離 58x48 按鈕)、文字上
    const sbEdge = polarPt('standby', 0.85, 0.14);
    const zhRect = document.querySelector('.ring-seg.z-standby .ring-zh').getBoundingClientRect();
    const sbText = { x: zhRect.left + zhRect.width / 2, y: zhRect.top + zhRect.height / 2 };
    for (const [label, pt] of [['中央', sbCenter], ['邊緣', sbEdge], ['文字上', sbText]]) {
      const b0 = pressedOf('standby'), r0 = rowsOf('standby');
      await realClick(pt.x, pt.y, 200);
      const b1 = pressedOf('standby'), r1 = rowsOf('standby');
      check(b0 === 'false' && b1 === 'true' && r0 === 0 && r1 > 0, `點擊扇形${label}可展開`, `${b0}->${b1} rows ${r0}->${r1}`);
      await realClick(pt.x, pt.y, 100);
      await waitExitClear(600);
      const b2 = pressedOf('standby'), r2 = rowsOf('standby');
      check(b2 === 'false' && r2 === 0, `點擊扇形${label}再點可收合`, `${b1}->${b2} rows ${r1}->${r2}`);
    }

    // 3. 01 區塊(fault)展開與收合
    const faultCount = Number(document.querySelector('.ring-seg.z-fault').dataset.count);
    check(faultCount === 1, '異常區塊計數為 01', `count=${faultCount}`);
    const fCenter = polarPt('fault', 0.5, 0.5);
    const fEdge = polarPt('fault', 0.82, 0.85);
    await realClick(fCenter.x, fCenter.y, 200);
    check(pressedOf('fault') === 'true' && rowsOf('fault') === 1, '01 區塊(異常)可展開且列數=1', `pressed=${pressedOf('fault')} rows=${rowsOf('fault')}`);
    await realClick(fEdge.x, fEdge.y, 100);
    await waitExitClear(600);
    check(pressedOf('fault') === 'false' && rowsOf('fault') === 0, '01 區塊(異常)點邊緣可收合且列數=0', `pressed=${pressedOf('fault')} rows=${rowsOf('fault')}`);

    // 4. 選一個節點、開對話後再關閉,該區段仍可收合(不再被 selZone 強制彈回)
    const untilEl = async (fn, ms = 6000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(60); }
      return null;
    };
    await realClick(sbCenter.x, sbCenter.y, 220);
    const faceR = document.querySelector('.ring-row[data-zone="standby"] .rr-face').getBoundingClientRect();
    await realClick(faceR.left + faceR.width / 2, faceR.top + faceR.height / 2, 0);
    const dlg = await untilEl(() => document.querySelector('.dialog'), 5000);
    // 等待對話視窗焦點穩定(連續兩次觀察 activeElement 不變且無進行中過場)
    let prevFocus = document.activeElement;
    await untilEl(() => {
      const curFocus = document.activeElement;
      const stable = curFocus === prevFocus && dlg && !dlg.classList.contains('closing');
      prevFocus = curFocus;
      return stable;
    }, 1500);
    await wait(80);
    check(!!dlg, '點節點打開對話視窗(已等焦點穩定)');
    await realKey('Escape', 120);
    const dlgClosed = await untilEl(() => !document.querySelector('.dialog'), 2000);
    check(!!dlgClosed, '按 Esc 關閉對話視窗');
    await realClick(sbCenter.x, sbCenter.y, 100);
    await waitExitClear(600);
    check(pressedOf('standby') === 'false' && rowsOf('standby') === 0, '開過對話再關閉後,仍可點區段收合待命', `pressed=${pressedOf('standby')} rows=${rowsOf('standby')}`);

    // 5. 點空白處不收合
    await realClick(sbCenter.x, sbCenter.y, 220);
    const st = document.querySelector('.stage').getBoundingClientRect();
    await realClick(st.right - 40, st.bottom - 40, 220);
    check(pressedOf('standby') === 'true' && rowsOf('standby') > 0, '點空白處不收合展開區塊');

    // 6. Esc 層級:先關 +N 浮層 -> 再按一次 Esc 收合全部展開區塊
    const mbR = document.querySelector('.ring-row[data-zone="standby"] button.rr-more').getBoundingClientRect();
    await realClick(mbR.left + mbR.width / 2, mbR.top + mbR.height / 2, 240);
    check(!!document.querySelector('.rv2-more-pop'), '打開 +N 浮層');
    await realKey('Escape', 220);
    check(!document.querySelector('.rv2-more-pop') && pressedOf('standby') === 'true', '第 1 次 Esc 只關 +N 浮層,區塊維持展開');
    await realKey('Escape', 100);
    await waitExitClear(600);
    check(pressedOf('standby') === 'false' && rowsOf('standby') === 0, '第 2 次 Esc 收合全部展開區塊');

    // 7. 50ms 防連點:用捕獲階段 click 監聽器量測兩次真實點擊的實際送達間隔,確認只切換一次
    const clickTimes = [];
    const onCapClick = () => clickTimes.push(performance.now());
    window.addEventListener('click', onCapClick, true);
    const dc0 = performance.now();
    await realClick(sbCenter.x, sbCenter.y, 0);
    const dc1 = performance.now();
    await realClick(sbCenter.x, sbCenter.y, 260);
    window.removeEventListener('click', onCapClick, true);
    const sendGapMs = dc1 - dc0;
    const recvGapMs = clickTimes.length >= 2 ? clickTimes[1] - clickTimes[0] : -1;
    console.log(`[test] INFO: 50ms 連點測試 送出間隔=${sendGapMs.toFixed(2)}ms 實際送達間隔=${recvGapMs >= 0 ? recvGapMs.toFixed(2) + 'ms' : 'n/a'} (收到 ${clickTimes.length} 次 click)`);
    check(recvGapMs >= 0 && recvGapMs < 50 && pressedOf('standby') === 'true' && rowsOf('standby') > 0,
      `50ms 內連點兩下只切換一次(送達間隔 ${recvGapMs >= 0 ? recvGapMs.toFixed(2) : '?'}ms)`,
      `sendGap=${sendGapMs.toFixed(2)}ms recvGap=${recvGapMs.toFixed(2)}ms pressed=${pressedOf('standby')}`);
    await realKey('Escape', 100);
    await waitExitClear(600);

    // 8. 鍵盤 Enter 仍可切換聚焦按鈕
    const sbBtn = document.querySelector('[data-zone-btn="standby"]');
    sbBtn.focus();
    check(document.activeElement === sbBtn, '鍵盤可聚焦 .ring-seg-btn');
    await realKey('Enter', 220);
    check(pressedOf('standby') === 'true' && rowsOf('standby') > 0, '按 Enter 可展開聚焦區段');
    await realKey('Enter', 100);
    await waitExitClear(600);
    check(pressedOf('standby') === 'false' && rowsOf('standby') === 0, '再按 Enter 可收合聚焦區段');

    // 9. pointer-events 與 :active 檢查
    const btnStyle = getComputedStyle(sbBtn);
    const zhStyle = getComputedStyle(document.querySelector('.ring-seg.z-standby .ring-zh'));
    const plStyle = getComputedStyle(plateOf('standby'));
    check(btnStyle.pointerEvents === 'none' && zhStyle.pointerEvents === 'none' && plStyle.pointerEvents === 'all',
      'pointer-events 設定正確(btn=none, text=none, plate=all)',
      `btn=${btnStyle.pointerEvents} zh=${zhStyle.pointerEvents} plate=${plStyle.pointerEvents}`);

    // 10. Esc 層級:所有上層浮層開著時按一次 Esc,只關浮層、不收合已展開的圓環區段
    const realClickEl = async (el, pause = 240) => {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      await wait(40);
      const r = el.getBoundingClientRect();
      await realClick(r.left + r.width / 2, r.top + r.height / 2, pause);
    };
    const until = async (fn, ms = 12000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(120); }
      return null;
    };
    const ensureStandbyOpen = async () => {
      if (pressedOf('standby') !== 'true') await realClick(sbCenter.x, sbCenter.y, 240);
      if (pressedOf('standby') !== 'true') throw new Error('無法展開待命區段以進行浮層 Esc 測試');
    };
    const verifyOverlayEsc = async (name, openFn, sel, expectClosed = true, cleanupFn = null) => {
      await ensureStandbyOpen();
      await openFn();
      const opened = await until(() => document.querySelector(sel), 4000);
      check(!!opened, `Esc 浮層(${name}):已開啟`);
      if (!opened) return;
      await realKey('Escape', 260);
      const stillOpen = !!document.querySelector(sel);
      const ringOpen = pressedOf('standby') === 'true' && rowsOf('standby') > 0;
      if (expectClosed) {
        check(!stillOpen && ringOpen, `Esc 浮層(${name}):按一次 Esc 只關浮層、圓環維持展開`, `stillOpen=${stillOpen} ringOpen=${ringOpen}`);
      } else {
        check(stillOpen && ringOpen, `Esc 浮層(${name}):按 Esc 不關面板且圓環維持展開`, `stillOpen=${stillOpen} ringOpen=${ringOpen}`);
      }
      if (cleanupFn) await cleanupFn();
    };

    // (a) 總覽 .dash-full
    await verifyOverlayEsc('總覽 .dash-full', () => realClickEl(document.querySelector('.dash-expand'), 240), '.dash-full');
    // (b) 總任務白板 .bd-full
    const bdBtn = document.querySelector('.nav-item.bd-top');
    if (bdBtn) await verifyOverlayEsc('白板 .bd-full', () => realClickEl(bdBtn, 260), '.bd-full');
    else check(false, 'Esc 浮層(白板 .bd-full):找不到入口按鈕');
    // (c) Flow 面板 .flow-panel.flow-apply(App.tsx 設計按 Esc 不關 FlowApply,只驗圓環不被收合)
    const flowBtn = document.querySelector('.flow-apply-btn');
    if (flowBtn) {
      await verifyOverlayEsc(
        'Flow .flow-panel.flow-apply',
        () => realClickEl(flowBtn, 260),
        '.flow-panel.flow-apply',
        false,
        async () => {
          const closeBtn = document.querySelector('.flow-panel .flow-head button.ghost');
          if (closeBtn) await realClickEl(closeBtn, 220);
        }
      );
    } else check(false, 'Esc 浮層(Flow .flow-panel):找不到入口按鈕');
    // (d) 快捷鍵說明 .keys
    await verifyOverlayEsc('快捷鍵 .keys', () => realKey('F1', 240), '.keys');
    // (e) showMore .topbar-more.open
    await verifyOverlayEsc('更多選單 .topbar-more.open', () => realClickEl(document.querySelector('.more-btn'), 220), '.topbar-more.open');
    // (f) OldSessions .review.oldsessions
    await verifyOverlayEsc('舊 session .review.oldsessions', () => realClickEl(document.querySelector('.add.old'), 260), '.review.oldsessions');
    // (g) Review .review(透過假資料寫檔產生 .task-changes;等 captureEnd 算完 files>0 避免短暫卸載)
    const s1 = (await window.nexus.getSnapshot()).agents.find(a => a.name === 'C-S1');
    if (s1) {
      await window.nexus.send(s1.id, '〔測試寫檔:esc-check.txt=hello〕');
      const readyChip = await until(async () => {
        const snap = await window.nexus.getSnapshot();
        const done = snap.tasks.some(t => t.agentId === s1.id && t.endedAt !== null && t.changes?.end && t.changes.files > 0);
        return done ? document.querySelector('.task-changes') : null;
      }, 15000);
      if (readyChip) {
        await verifyOverlayEsc('變更檢視 .review', () => realClickEl(document.querySelector('.task-changes'), 300), '.review');
      } else {
        const snapD = await window.nexus.getSnapshot();
        const sTasks = snapD.tasks.filter(t => t.agentId === s1.id).map(t => ({ ended: t.endedAt, changes: t.changes, status: t.status }));
        check(false, 'Esc 浮層(變更檢視 .review):等不到 .task-changes', `chip=${!!document.querySelector('.task-changes')} tasks=${JSON.stringify(sTasks)}`);
      }
    } else {
      check(false, 'Esc 浮層(變更檢視 .review):找不到 C-S1');
    }

    // 最後確認無任何浮層時,按一次 Esc 仍可正常收合圓環
    await ensureStandbyOpen();
    await realKey('Escape', 100);
    await waitExitClear(600);
    check(pressedOf('standby') === 'false' && rowsOf('standby') === 0, '無浮層時按 Esc 正常收合圓環', `pressed=${pressedOf('standby')} rows=${rowsOf('standby')}`);

    // 11. 收合途中立刻點同一區段與別的區段,畫面最後狀態正確且無殘留
    await realClick(sbCenter.x, sbCenter.y, 240);
    await realClick(sbCenter.x, sbCenter.y, 90);
    const midSameExiting = document.querySelectorAll('.rv2-sec.z-standby[data-exiting="1"]').length;
    await realClick(sbCenter.x, sbCenter.y, 120);
    await waitExitClear(600);
    check(pressedOf('standby') === 'true' && rowsOf('standby') > 0 && document.querySelectorAll('[data-exiting="1"]').length === 0,
      '收合途中立刻再點同一區段可取消退場並維持展開無殘留',
      `midExit=${midSameExiting} pressed=${pressedOf('standby')} rows=${rowsOf('standby')} exitLeft=${document.querySelectorAll('[data-exiting="1"]').length}`);

    await realClick(sbCenter.x, sbCenter.y, 90);
    const midOtherExiting = document.querySelectorAll('.rv2-sec.z-standby[data-exiting="1"]').length;
    await realClick(fCenter.x, fCenter.y, 120);
    await waitExitClear(600);
    check(pressedOf('standby') === 'false' && rowsOf('standby') === 0 && pressedOf('fault') === 'true' && rowsOf('fault') === 1 && document.querySelectorAll('[data-exiting="1"]').length === 0,
      '收合途中立刻點別的區段(異常),最後狀態正確且無殘留',
      `midExit=${midOtherExiting} sb=${pressedOf('standby')}/${rowsOf('standby')} ft=${pressedOf('fault')}/${rowsOf('fault')} exitLeft=${document.querySelectorAll('[data-exiting="1"]').length}`);
    await realKey('Escape', 100);
    await waitExitClear(600);

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
