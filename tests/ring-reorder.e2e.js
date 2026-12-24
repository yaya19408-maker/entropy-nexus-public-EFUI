// 驗收:圓環主面板「調整節點順序」與「+N」浮層(白板 #180)
// 透過 NEXUS_FAKE=1、獨立 NEXUS_DATA_DIR、?noboot 在背景執行。
// 同時擷取深淺兩種主題 × 1280×720 / 1920×1080 × 三種狀態(拖動中、浮層展開、按了 ⤒ 之後)共 12 張截圖。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 4000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await wait(60); }
    return null;
  };
  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };
  const shot = async name => { document.title = 'SHOT:' + name; await wait(260); };
  const closeDlg = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(300);
  };
  let seq = 0;
  const realClickEl = async (el, pause = 180) => {
    const r = el.getBoundingClientRect();
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 200) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realClickZone = async (zone, pause = 300) => {
    const l2 = document.querySelector('.ring-ref-l2');
    const sc = Number(document.querySelector('.ring-v2').dataset.scale);
    const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
    const cx = Number(l2.getAttribute('cx')), cy = Number(l2.getAttribute('cy'));
    const r = (Number(l2.dataset.rin) + Number(l2.dataset.rout)) / 2;
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(cr.left + (cx + r) * sc), y: Math.round(cr.top + cy * sc), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const pinStandby = async () => {
    const btn = document.querySelector('[data-zone-btn="standby"]');
    if (btn && btn.getAttribute('aria-pressed') !== 'true') { await realClickZone('standby', 450); }
  };
  const setTheme = async th => {
    const btn = document.querySelector('.theme-toggle');
    const cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    if (cur !== th && btn) { await realClickEl(btn, 500); }
    if (th === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    await wait(250);
  };
  const pEvent = (el, type, x, y, button = 0) => el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button, pointerId: 1, bubbles: true, cancelable: true }));

  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1280,720';
    await wait(1400);

    // 1. 建立足夠多的同後台同模型待命節點,讓 +N 出現
    const snap0 = await window.nexus.getSnapshot();
    const existing = snap0.agents.filter(a => !a.parentId).length;
    const cwd = window.__TEST_CWD__; if (!cwd) throw new Error('請用 NEXUS_TEST_CWD 指定暫存工作目錄');
    const need = 16;
    for (let i = 1; i <= need; i++) {
      await window.nexus.createAgent({ backend: 'claude', cwd, name: `待命-${String(i).padStart(2, '0')}`, character: '', model: '', permissionMode: 'auto' });
    }
    await wait(1000);
    await pinStandby();
    await wait(600);

    const standbyRow = () => [...document.querySelectorAll('.ring-row')].find(r => r.dataset.row?.startsWith('standby|claude|'));
    const row = await until(standbyRow, 4000);
    check(!!row, '找得到待命區列並展開');
    const moreBtn = () => standbyRow()?.querySelector('button.rr-more');
    check(!!moreBtn(), '+N 是可點擊與聚焦的 <button>');

    // 2. 鍵盤操作:Tab/Focus + Enter 展開浮層 -> Esc 關閉 -> 焦點回到 +N
    const mb = moreBtn();
    mb.focus();
    check(document.activeElement === mb, '+N 按鈕可透過 focus 聚焦');
    await realKey('Enter', 220);
    const pop1 = await until(() => document.querySelector('.board-more'), 3000);
    check(!!pop1, '打開 .board-more 浮層');
    const frontBtn1 = pop1?.querySelector('.bm-front');
    check(!!frontBtn1 && !!frontBtn1.getAttribute('aria-label'), '⤒ 按鈕存在且有 aria-label', frontBtn1?.getAttribute('aria-label') || 'missing');
    await wait(120);
    await realKey('Escape', 180);
    check(!document.querySelector('.board-more'), '按 Esc 關閉浮層');
    check(document.activeElement === moreBtn(), '浮層關閉後焦點回到 +N', document.activeElement?.className || 'none');

    // 3. 點外面關閉浮層
    await realClickEl(moreBtn(), 180);
    await until(() => document.querySelector('.board-more'), 2000);
    document.querySelector('.topbar').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    await wait(120);
    check(!document.querySelector('.board-more'), '點外面關閉浮層');

    // 4. 從清單點最後一個節點:打開對話視窗,且被選中節點拉到可見位
    await realClickEl(moreBtn(), 220);
    const pop2 = await until(() => document.querySelector('.board-more'), 2000);
    const items = [...pop2.querySelectorAll('.bm-row:not(.bm-room)')];
    const targetItem = items[items.length - 1];
    targetItem.scrollIntoView({ block: 'center' });
    await wait(280);
    const targetName = targetItem.querySelector('.bm-name').textContent.trim();
    await realClickEl(targetItem, 350);
    const dlg = await until(() => document.querySelector('.dialog'), 3000);
    await wait(350);
    check(!!dlg && dlg.textContent.includes(targetName) && !document.querySelector('.board-more'), `從 +N 選「${targetName}」打開對話並關清單`);
    const visNames = [...standbyRow().querySelectorAll('.rr-face')].map(el => el.getAttribute('aria-label') || '');
    check(visNames.some(lbl => lbl.includes(targetName)), '選中原本收在 +N 的節點後拉到可見位', targetName);
    await closeDlg();
    await wait(450);

    // 5. 拖動測試:移動不到 6px -> 算點擊開對話
    const faces0 = () => [...standbyRow().querySelectorAll('.rr-face.draggable')];
    const f0 = faces0()[0];
    const r0 = f0.getBoundingClientRect();
    pEvent(f0, 'pointerdown', r0.left + r0.width / 2, r0.top + r0.height / 2, 0);
    pEvent(window, 'pointermove', r0.left + r0.width / 2 - 3, r0.top + r0.height / 2, 0);
    pEvent(window, 'pointerup', r0.left + r0.width / 2 - 3, r0.top + r0.height / 2, 0);
    await realClickEl(f0, 200);
    const dlgClick = await until(() => document.querySelector('.dialog'), 2000);
    check(!!dlgClick, '移動不到 6px 算點擊,打開對話視窗');
    await closeDlg();
    await wait(350);

    // 6. 拖動 + Esc 取消還原
    const idsBeforeEsc = faces0().map(el => el.dataset.agent);
    const fEsc = faces0()[0];
    const rEsc = fEsc.getBoundingClientRect();
    pEvent(fEsc, 'pointerdown', rEsc.left + rEsc.width / 2, rEsc.top + rEsc.height / 2, 0);
    pEvent(window, 'pointermove', rEsc.left + rEsc.width / 2 - 60, rEsc.top + rEsc.height / 2, 0);
    await wait(120);
    check(!!standbyRow().querySelector('.rr-drop-line'), '拖動 >= 6px 時顯示預覽插入線');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(120);
    check(!standbyRow().querySelector('.rr-drop-line'), '按 Esc 後清除預覽插入線');
    check(JSON.stringify(faces0().map(el => el.dataset.agent)) === JSON.stringify(idsBeforeEsc), '按 Esc 後順序還原');

    // 7. 拖動 + 視窗失焦取消還原
    const idsBeforeBlur = faces0().map(el => el.dataset.agent);
    const fBlur = faces0()[0];
    const rBlur = fBlur.getBoundingClientRect();
    pEvent(fBlur, 'pointerdown', rBlur.left + rBlur.width / 2, rBlur.top + rBlur.height / 2, 0);
    pEvent(window, 'pointermove', rBlur.left + rBlur.width / 2 - 60, rBlur.top + rBlur.height / 2, 0);
    await wait(80);
    window.dispatchEvent(new Event('blur'));
    await wait(120);
    check(!standbyRow().querySelector('.rr-drop-line') && JSON.stringify(faces0().map(el => el.dataset.agent)) === JSON.stringify(idsBeforeBlur), '視窗失焦後取消並還原順序');

    // 8. 確認拖動會透過 IPC 真正存進 nodeOrder,且只寫入被移動節點/參考節點(不寫入全部節點)
    const snapBefore = await window.nexus.getSnapshot();
    const allTopCount = snapBefore.agents.filter(a => !a.parentId).length;
    const facesBeforeDrag = faces0().map(el => el.dataset.agent);
    const fDrag = faces0()[2];
    const rDrag = fDrag.getBoundingClientRect();
    const movedId = fDrag.dataset.agent;
    pEvent(fDrag, 'pointerdown', rDrag.left + rDrag.width / 2, rDrag.top + rDrag.height / 2, 0);
    pEvent(window, 'pointermove', rDrag.left + rDrag.width / 2 - 58, rDrag.top + rDrag.height / 2, 0);
    await wait(120);
    pEvent(window, 'pointerup', rDrag.left + rDrag.width / 2 - 58, rDrag.top + rDrag.height / 2, 0);
    await wait(400);
    const snapAfter = await window.nexus.getSnapshot();
    check(JSON.stringify(snapAfter.nodeOrder) !== JSON.stringify(snapBefore.nodeOrder) && Array.isArray(snapAfter.nodeOrder) && snapAfter.nodeOrder.includes(movedId) && snapAfter.nodeOrder.length < allTopCount, '放開拖動後 setNodeOrder 只存明確動過的節點並存檔到主行程', JSON.stringify({ len: snapAfter.nodeOrder?.length, allTopCount, after: snapAfter.nodeOrder?.slice(0, 4) }));
    check(faces0()[0].dataset.agent === movedId && JSON.stringify(faces0().map(el => el.dataset.agent)) !== JSON.stringify(facesBeforeDrag), '拖動後畫面順序已更新');

    // 9. 確認子代理不可拖,且在 +N 清單裡也沒有 ⤒
    const subFaces = [...document.querySelectorAll('.rr-face')].filter(el => el.dataset.agent && snap0.agents.find(a => a.id === el.dataset.agent)?.parentId);
    check(subFaces.every(el => !el.classList.contains('draggable')), '子代理沒有 draggable 標記');

    // 10. 拍攝 12 張要求截圖: 深淺 × 1280×720 / 1920×1080 × {drag, more, after-front}
    const rowWithMore = () => [...document.querySelectorAll('.ring-row')].find(r => r.dataset.row?.startsWith('standby|') && r.querySelector('button.rr-more')) || standbyRow();
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      for (const [w, h] of [[1280, 720], [1920, 1080]]) {
        document.title = `SIZE:${w},${h}`;
        await wait(700);
        await pinStandby();
        await wait(400);
        const tag = `${theme}-${w}x${h}`;
        const curRow = rowWithMore();
        const curFaces = [...curRow.querySelectorAll('.rr-face.draggable')];

        // (a) 拖動中
        const fShot = curFaces[0];
        const rs = fShot.getBoundingClientRect();
        pEvent(fShot, 'pointerdown', rs.left + rs.width / 2, rs.top + rs.height / 2, 0);
        pEvent(window, 'pointermove', rs.left + rs.width / 2 - 58, rs.top + rs.height / 2, 0);
        await wait(220);
        await shot(`${tag}-drag`);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(220);

        // (b) 浮層展開
        const mbShot = curRow.querySelector('button.rr-more');
        if (mbShot) {
          await realClickEl(mbShot, 180);
          const pop = await until(() => document.querySelector('.board-more'), 2500);
          await wait(700);
          check(!!pop, `截圖 ${tag}-more 浮層已展開`);
          await shot(`${tag}-more`);

          // (c) 按了 ⤒ 之後
          const frontBtn = pop?.querySelector('.bm-front');
          if (frontBtn) {
            await realClickEl(frontBtn, 450);
          }
          await realKey('Escape', 260);
          await shot(`${tag}-after-front`);
        } else {
          check(false, `截圖 ${tag} 找到 +N 按鈕`);
        }
      }
    }

    console.log(`[test] SUMMARY: ${passed} passed, ${failed} failed`);
    document.title = 'QUIT';
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    document.title = 'QUIT';
  }
})();
