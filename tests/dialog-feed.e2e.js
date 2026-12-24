// 對話視窗左側動態牆與由右往左推移動效 e2e 驗證(全流程真實輸入 INPUT:|)
// 驗證項目:
// 1. 左側牆重用 .rv2-feed-card / .rv2-feed-av / [data-status-icon],不放狀態文字(.rn-st),標題保留總數
// 2. 6 種狀態 SVG 圖示、feed-text.ts 規則(僅程式碼、剔除程式碼區塊、你: 前綴)、最多兩行、相對時間
// 3. 選取節點黃底標示(aria-current="true")、總管排第一、其餘依最新訊息降冪排序
// 4. 點擊切換對話、點擊／停留時凍結排序避免卡片跳走誤點、離開後才恢復重排
// 5. 清單長時可捲動、切換後目前節點捲進可見範圍、上下捲動鈕運作
// 6. 寬度不足時(<=1240px,約 84px)退回僅頭像 + 右下角狀態圖示
// 7. 開啟時由主面板動態牆位置往左推(mode=push,主面板動態牆 opacity=0 無雙牆殘影),關閉反向退回
// 8. 抽屜/窄模式無常駐動態牆時改為滑入(mode=slide)
// 9. 對話間切換左側牆維持不動;快速開關、連點不同卡片、動效中按 Esc 不卡住、不殘留、不開錯對話
// 10. 深/淺色 × 1920×1080 / 1280×720 / 1200×720(極窄)與動效中間影格截圖
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = `SHOT:${name}`; await wait(420); };
  const shotFast = name => { document.title = `SHOT:${name}`; };
  let seq = 0;
  const realClick = async (x, y, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realClickEl = async (el, pause = 220) => {
    const r = el.getBoundingClientRect();
    await realClick(r.left + r.width / 2, r.top + r.height / 2, pause);
  };
  const realMove = async (x, y, pause = 160) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'move', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 240) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const until = async (fn, ms = 12000, step = 60) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) {
      const v = await fn();
      if (v) return v;
      await wait(step);
    }
    return null;
  };
  const setTheme = async th => {
    const cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    if (cur === th) return;
    const btn = document.querySelector('.theme-btn');
    if (btn) await realClickEl(btn, 480);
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

  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  try {
    await window.nexus.setAutopilot(false);
    await window.nexus.setMaxActive(16);
    localStorage.setItem('nexus.dlgFull', '0');
    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄');

    document.title = 'SIZE:1920,1080';
    await wait(650);
    await setTheme('dark');

    // 清空既有節點
    const snap0 = await window.nexus.getSnapshot();
    for (const a of snap0.agents) await window.nexus.removeAgent(a.id);
    await wait(300);

    const mk = (name, backend = 'claude') => window.nexus.createAgent({ name, character: '', model: '', backend, cwd, permissionMode: 'auto' });
    const aChief = await mk('DF-Chief', 'claude');
    const aIdle  = await mk('DF-Idle', 'claude');
    const aPlan  = await mk('DF-Plan', 'claude');
    const aWork  = await mk('DF-Work', 'codex');
    const aSleep = await mk('DF-Sleep', 'antigravity');
    const aErr   = await mk('DF-Err', 'codex');
    const aAuth  = await mk('DF-Auth', 'claude');
    const aCode  = await mk('DF-CodeOnly', 'codex');
    const extras = [];
    for (let i = 1; i <= 6; i++) extras.push(await mk(`DF-Extra-${String(i).padStart(2, '0')}`, i % 2 === 0 ? 'codex' : 'antigravity'));
    await window.nexus.setChief(aChief.id);
    await wait(400);

    // 讓總管訊息刻意比其他節點更舊,驗證「總管仍排第一」
    await window.nexus.send(aChief.id, '總管早先的紀錄：這則訊息時間較早，但打開對話後總管仍然應該固定排在左側動態牆的第一張。');
    await wait(300);
    await window.nexus.send(aSleep.id, '休眠前的最後訊息，用來檢查休眠卡片在左側動態牆的可讀性。');
    await wait(220);
    await window.nexus.send(aIdle.id, '這是一則超過兩行長度的對話訊息，用來驗證左側動態牆卡片和主面板完全一樣會截斷成兩行並加上省略符號。');
    await wait(220);
    await window.nexus.send(aCode.id, '```js\nconst x = 1;\nconsole.log(x);\n```');
    await wait(220);
    for (let i = 0; i < extras.length; i++) {
      await window.nexus.send(extras[i].id, `輔助節點 ${i + 1} 的最新測試對話訊息。`);
      await wait(160);
    }
    await window.nexus.send(aPlan.id, '〔測試規劃:60000〕');
    await wait(200);
    await window.nexus.send(aWork.id, '〔測試執行:60000〕');
    await wait(200);
    await window.nexus.send(aErr.id, '〔測試出錯〕');
    await wait(200);
    await window.nexus.send(aAuth.id, '〔測試授權〕');

    await until(async () => {
      const list = (await window.nexus.getSnapshot()).agents;
      const st = id => list.find(x => x.id === id)?.state;
      return st(aChief.id) === 'idle' && st(aIdle.id) === 'idle' && st(aPlan.id) === 'planning' && st(aWork.id) === 'working' && st(aErr.id) === 'error' && st(aAuth.id) === 'awaiting';
    }, 15000);
    await window.nexus.sleep(aSleep.id);
    await until(async () => (await window.nexus.getSnapshot()).agents.find(x => x.id === aSleep.id)?.state === 'sleeping', 8000);
    await wait(700);

    // 1. 主面板拍一張作為對照
    await shot('dark-1920x1080-main');

    // 記下主面板動態牆位置
    const mainFeedBefore = document.querySelector('.stage .rv2-feed:not(.is-drawer)');
    const mainFeedRect = mainFeedBefore?.getBoundingClientRect();
    const stageRect = document.querySelector('.stage')?.getBoundingClientRect();
    check(!!mainFeedBefore && mainFeedRect.width > 200, '主面板常駐動態牆就緒', `w=${Math.round(mainFeedRect?.width || 0)}`);

    // 讀取即時動畫位移(Chromium 合成層 WAAPI transform 下 getBoundingClientRect 可能回傳布局位置 0)
    const txOf = el => {
      if (!el) return NaN;
      const t = getComputedStyle(el).transform;
      if (!t || t === 'none') return 0;
      try { return new DOMMatrixReadOnly(t).m41; } catch { return 0; }
    };

    // 2. 真實點擊打開對話視窗,捕捉推入動效中間影格
    const chiefMainCard = document.querySelector(`.stage .rv2-feed .rv2-feed-card[data-feed-agent="${aChief.id}"]`);
    const chiefMainMsg = chiefMainCard?.querySelector('.rv2-feed-msg')?.textContent?.trim() ?? '';
    check(!!chiefMainCard, '主面板找到總管卡片');
    await realClickEl(chiefMainCard, 0);
    const railMid = await until(() => {
      const el = document.querySelector('.dlg-rail.df-rail');
      return el && txOf(el) > 80 ? el : null;
    }, 3000, 12);
    const dlgMid = document.querySelector('.dialog:not(.meeting-dialog)');
    const mainFeedDuring = document.querySelector('.stage .rv2-feed:not(.is-drawer)');
    const railTx = txOf(railMid);
    const dlgTx = txOf(dlgMid);
    // 等動畫走到更接近中段再拍(避免剛起步貼右緣)
    const railHalf = await until(() => {
      const el = document.querySelector('.dlg-rail.df-rail');
      const x = txOf(el);
      return el && x > 120 && x < 920 ? el : null;
    }, 500, 12);
    shotFast('dark-1920x1080-open-mid');
    const shotTx = txOf(railHalf || railMid);
    check(!!railMid && railMid.dataset.dfMode === 'push', '常駐動態牆開啟時為 push 模式', `mode=${railMid?.dataset.dfMode}`);
    check(!!railMid && getComputedStyle(mainFeedDuring).opacity === '0', '推入途中主面板原動態牆已隱藏(無雙牆殘影)', `opacity=${mainFeedDuring ? getComputedStyle(mainFeedDuring).opacity : 'none'}`);
    check(!!railMid && railTx > 20, '推入中間影格左側牆仍在右側移動中', `tx=${Math.round(railTx)} shotTx=${Math.round(shotTx)}`);
    check(!!dlgMid && dlgTx > 20, '推入中間影格對話視窗緊貼左側牆往左推', `dlgTx=${Math.round(dlgTx)}`);
    await wait(650);

    // 3. 穩定就定位檢查
    const rail = document.querySelector('.dlg-rail.df-rail');
    const dlg = document.querySelector('.dialog:not(.meeting-dialog)');
    const rRect = rail.getBoundingClientRect();
    const dRect = dlg.getBoundingClientRect();
    const stR = document.querySelector('.stage').getBoundingClientRect();
    check(Math.abs(rRect.left - stR.left) <= 2 && Math.abs(dRect.left - rRect.right) <= 2 && rail.dataset.dfAnim === 'idle', '推入完成後左側牆與對話精準貼齊且動效結束', `railL=${Math.round(rRect.left - stR.left)} gap=${Math.round(dRect.left - rRect.right)} anim=${rail.dataset.dfAnim}`);
    await shot('dark-1920x1080-dialog');

    // 4. 卡片結構、總數、無狀態文字、6 種狀態圖示、兩行截斷、時間
    const totalAgents = (await window.nexus.getSnapshot()).agents.length;
    const countText = rail.querySelector('.rail-head b')?.textContent?.trim();
    check(countText === String(totalAgents).padStart(2, '0'), '標題保留節點總數', `head=${countText} expected=${totalAgents}`);
    const rCards = [...rail.querySelectorAll('.rv2-feed-card')];
    check(rCards.length === totalAgents, '左側牆顯示全部節點卡片', `cards=${rCards.length} total=${totalAgents}`);
    check(rail.querySelectorAll('.rn-st').length === 0, '左側牆卡片不放狀態文字(.rn-st)');
    const iconSet = new Set(rCards.map(c => c.querySelector('[data-status-icon]')?.dataset.statusIcon));
    check(['idle', 'planning', 'working', 'sleeping', 'error', 'awaiting'].every(k => iconSet.has(k)), '左側牆六種狀態 SVG 圖示皆正確呈現', [...iconSet].join(','));
    const sampleMsg = rCards[0]?.querySelector('.rv2-feed-msg');
    check(!!sampleMsg && getComputedStyle(sampleMsg).webkitLineClamp === '2', '卡片訊息最多顯示兩行', `clamp=${sampleMsg ? getComputedStyle(sampleMsg).webkitLineClamp : 'none'}`);
    check(rCards.every(c => (c.querySelector('.rv2-feed-time')?.textContent?.trim() ?? '').length > 0), '每張卡片皆有相對時間');
    // feed-text.ts 規則確認(與主面板動態牆完全一致)
    const chiefMsgEl = rail.querySelector(`.rv2-feed-card[data-feed-agent="${aChief.id}"] .rv2-feed-msg`);
    check(!!chiefMsgEl && chiefMsgEl.textContent.trim() === chiefMainMsg, '共用 feed-text 與快取顯示與主面板一致的訊息', `rail=${JSON.stringify(chiefMsgEl?.textContent?.trim())} main=${JSON.stringify(chiefMainMsg)}`);

    // 5. 黃底標示與排序(總管第一,其餘依最新訊息降冪)
    const activeCard = rail.querySelector(`.rv2-feed-card[data-feed-agent="${aChief.id}"]`);
    check(activeCard?.classList.contains('on') && activeCard?.getAttribute('aria-current') === 'true' && getComputedStyle(activeCard).backgroundColor === 'rgb(255, 250, 0)', '目前對話節點有黃底標示與 aria-current=true', `bg=${activeCard ? getComputedStyle(activeCard).backgroundColor : 'none'}`);
    check(rCards[0]?.dataset.feedAgent === aChief.id, '即使訊息較舊總管仍固定排第一', `first=${rCards[0]?.dataset.feedAgent}`);
    const restTs = rCards.slice(1).map(c => Number(c.dataset.feedTs));
    check(restTs.every((t, i) => i === 0 || restTs[i - 1] >= t), '其餘節點依最新訊息時間降冪排序');

    // 6. 切換對話時左側牆保持不動
    const listForClick = rail.querySelector('.df-list');
    const otherCard = rail.querySelector(`.rv2-feed-card[data-feed-agent="${aIdle.id}"]`);
    const otherName = otherCard.querySelector('.rv2-feed-name')?.textContent?.trim();
    if (listForClick) {
      const lr0 = listForClick.getBoundingClientRect();
      const cr0 = otherCard.getBoundingClientRect();
      if (cr0.top < lr0.top + 4 || cr0.bottom > lr0.bottom - 4) {
        const nextTop = listForClick.scrollTop + (cr0.top - lr0.top) - Math.max(0, (lr0.height - cr0.height) / 2);
        listForClick.scrollTo({ top: Math.max(0, nextTop), behavior: 'instant' });
        await wait(80);
      }
    }
    const ocR = otherCard.getBoundingClientRect();
    const ocX = Math.round(ocR.left + ocR.width / 2);
    const ocY = Math.round(ocR.top + ocR.height / 2);
    const hitEl = document.elementFromPoint(ocX, ocY);
    const hitInCard = !!hitEl && (hitEl === otherCard || otherCard.contains(hitEl));
    check(hitInCard, '點擊 DF-Idle 前卡片已捲入可見範圍且 elementFromPoint 命中該卡片', `hit=${hitEl?.className || 'null'} y=${ocY}`);
    await realClick(ocX, ocY, 80);
    const railSwapLeft = rail.getBoundingClientRect().left;
    const railSwapAnim = rail.dataset.dfAnim;
    await wait(320);
    check(Math.abs(railSwapLeft - stR.left) <= 2 && railSwapAnim === 'idle', '切換對話時左側牆保持不動不重播進場', `left=${Math.round(railSwapLeft - stR.left)} anim=${railSwapAnim}`);
    check(document.querySelector('.dlg-name')?.textContent?.trim() === otherName && rail.querySelector(`.rv2-feed-card[data-feed-agent="${aIdle.id}"]`)?.classList.contains('on'), '點擊卡片正確切換對話並更新黃底', `got=${document.querySelector('.dlg-name')?.textContent?.trim()} expected=${otherName}`);

    // 7. 捲動與切換後捲進可見範圍
    const listEl = rail.querySelector('.df-list');
    check(listEl.scrollHeight > listEl.clientHeight, '節點多時清單可捲動', `sh=${listEl.scrollHeight} ch=${listEl.clientHeight}`);
    const bottomId = rCards[rCards.length - 1].dataset.feedAgent;
    window.__nexusSelect(bottomId);
    await wait(550);
    const bottomCard = rail.querySelector(`.rv2-feed-card[data-feed-agent="${bottomId}"]`);
    const bcr = bottomCard.getBoundingClientRect();
    const lcr = listEl.getBoundingClientRect();
    check(bcr.top >= lcr.top - 4 && bcr.bottom <= lcr.bottom + 4, '切換至底部節點後自動捲進可見範圍', `card=${Math.round(bcr.top)}..${Math.round(bcr.bottom)} list=${Math.round(lcr.top)}..${Math.round(lcr.bottom)}`);
    await shot('dark-1920x1080-scroll-bottom');

    // 捲回頂部
    window.__nexusSelect(aChief.id);
    await wait(550);

    // 8. 點擊/停留防跳動驗證
    const orderBefore = [...rail.querySelectorAll('.rv2-feed-card')].map(c => c.dataset.feedAgent);
    const hoverId = orderBefore[1];
    const hoverTarget = rail.querySelector(`.rv2-feed-card[data-feed-agent="${hoverId}"]`);
    const hoverName = hoverTarget.querySelector('.rv2-feed-name')?.textContent?.trim();
    const hr = hoverTarget.getBoundingClientRect();
    await realMove(hr.left + hr.width / 2, hr.top + hr.height / 2, 220);
    check(rail.dataset.orderFrozen === '1', '指標進入左側牆後凍結排序');
    // 送新訊息給原本排在後面的節點
    const targetMoveId = orderBefore[orderBefore.length - 2];
    await window.nexus.send(targetMoveId, '凍結期間送達的新訊息，驗證卡片不會跳走！');
    await wait(900);
    const orderFrozenNow = [...rail.querySelectorAll('.rv2-feed-card')].map(c => c.dataset.feedAgent);
    check(JSON.stringify(orderFrozenNow) === JSON.stringify(orderBefore), '凍結期間新訊息到達卡片不跳動', `same=${JSON.stringify(orderFrozenNow) === JSON.stringify(orderBefore)}`);
    // 在凍結當下點擊原本 hover 的卡片,必須精準開到正確節點
    await realClick(hr.left + hr.width / 2, hr.top + hr.height / 2, 300);
    check(document.querySelector('.dlg-name')?.textContent?.trim() === hoverName, '凍結期間點擊準確切到原目標節點(不誤點)', `got=${document.querySelector('.dlg-name')?.textContent?.trim()} expected=${hoverName}`);
    // 把指標移出左側牆到對話區域,等凍結寬限結束後應重新排序
    const dr2 = dlg.getBoundingClientRect();
    await realMove(dr2.left + dr2.width / 2, dr2.top + dr2.height / 2, 1000);
    check(rail.dataset.orderFrozen === '0', '指標離開左側牆後解除排序凍結');
    const orderAfterUnfreeze = [...rail.querySelectorAll('.rv2-feed-card')].map(c => c.dataset.feedAgent);
    check(orderAfterUnfreeze[0] === aChief.id && orderAfterUnfreeze.indexOf(targetMoveId) < orderBefore.indexOf(targetMoveId), '解除凍結後依最新訊息完成重排(總管仍第一)', `before=${orderBefore.indexOf(targetMoveId)} after=${orderAfterUnfreeze.indexOf(targetMoveId)}`);

    // 9. 淺色 1920×1080 截圖
    await setTheme('light');
    await wait(350);
    await shot('light-1920x1080-dialog');
    await setTheme('dark');
    await wait(350);

    // 10. 關閉反向推回動效中間影格
    await realKey('Escape', 0);
    const railCloseMid = await until(() => {
      const el = document.querySelector('.dlg-rail.df-rail.closing');
      return el && txOf(el) > 30 ? el : null;
    }, 1500, 12);
    const closeTx = txOf(railCloseMid);
    shotFast('dark-1920x1080-close-mid');
    check(!!railCloseMid && closeTx > 20, '關閉時反向向右推回', `closeTx=${Math.round(closeTx)}`);
    const closedDone = await until(() => !document.querySelector('.dlg-rail') && !document.querySelector('.dialog'), 2000);
    check(!!closedDone, '關閉後無殘留 dialog 或 rail');
    const feedAfterClose = document.querySelector('.stage .rv2-feed:not(.is-drawer)');
    check(!!feedAfterClose && getComputedStyle(feedAfterClose).opacity === '1', '關閉後主面板動態牆恢復顯示');

    // 11. 快速開關與動效中按 Esc + 取消關閉重新開啟 + 連點不同卡片
    const chiefCard2 = document.querySelector(`.stage .rv2-feed .rv2-feed-card[data-feed-agent="${aChief.id}"]`);
    await realClickEl(chiefCard2, 0);
    await wait(80);
    await realKey('Escape', 0);
    const rapidClosed = await until(() => !document.querySelector('.dlg-rail') && !document.querySelector('.dialog'), 2000);
    check(!!rapidClosed, '進場 80ms 時按 Esc 可乾淨關閉無殘留');

    // 開啟 -> Esc(90ms) -> 立刻再開別的節點
    await realClickEl(document.querySelector(`.stage .rv2-feed .rv2-feed-card[data-feed-agent="${aChief.id}"]`), 0);
    await wait(90);
    await realKey('Escape', 0);
    await wait(70);
    window.__nexusSelect(aErr.id);
    await wait(500);
    check(document.querySelector('.dlg-name')?.textContent?.trim() === 'DF-Err' && !document.querySelector('.dlg-rail')?.classList.contains('closing'), '關閉途中重開別的節點不卡住且開對對話', `name=${document.querySelector('.dlg-name')?.textContent?.trim()}`);

    // 連點 4 張不同卡片
    const seqIds = [aPlan.id, aWork.id, aSleep.id, aAuth.id];
    for (const id of seqIds) {
      const c = document.querySelector(`.dlg-rail .rv2-feed-card[data-feed-agent="${id}"]`);
      if (c) await realClickEl(c, 50);
    }
    await wait(350);
    check(document.querySelector('.dlg-name')?.textContent?.trim() === 'DF-Auth' && document.querySelector(`.dlg-rail .rv2-feed-card[data-feed-agent="${aAuth.id}"]`)?.classList.contains('on'), '連點 4 張卡片後準確停在最後一張 DF-Auth');

    // 12. 1280×720 緊湊模式(深淺色)
    document.title = 'SIZE:1280,720';
    await wait(600);
    await shot('dark-1280x720-dialog');
    await setTheme('light');
    await wait(350);
    await shot('light-1280x720-dialog');
    await setTheme('dark');
    await wait(350);

    // 13. 滑入模式(使用 1600×1050 雙欄齊開讓 scale=1.0、L1 inline 且 feedAvail < 210,確實觸發抽屜切換鈕)
    await realKey('Escape', 0);
    await until(() => !document.querySelector('.dlg-rail') && !document.querySelector('.dialog'), 2000);
    document.title = 'SIZE:1600,1050';
    await wait(650);
    if (document.querySelector('[data-zone-btn="standby"]')?.getAttribute('aria-pressed') !== 'true') {
      const pStandby = polarPt('standby', 0.5, 0.5);
      await realClick(pStandby.x, pStandby.y, 260);
    }
    if (document.querySelector('[data-zone-btn="fault"]')?.getAttribute('aria-pressed') !== 'true') {
      const pFault = polarPt('fault', 0.5, 0.5);
      await realClick(pFault.x, pFault.y, 300);
    }
    const toggleBtn = await until(() => document.querySelector('[data-feed-toggle="1"]'), 1500);
    const zFault = document.querySelector('[data-zone-btn="fault"]')?.getAttribute('aria-pressed');
    const zStandby = document.querySelector('[data-zone-btn="standby"]')?.getAttribute('aria-pressed');
    const rScale = document.querySelector('.ring-v2')?.dataset.scale;
    check(!!toggleBtn, '1600×1050 雙欄齊開主面板動態牆退為抽屜切換鈕', `fault=${zFault} standby=${zStandby} scale=${rScale}`);
    window.__nexusSelect(aIdle.id);
    const slideRailMid = await until(() => {
      const el = document.querySelector('.dlg-rail.df-rail');
      return el && txOf(el) > 40 ? el : null;
    }, 2000, 12);
    const st1600 = document.querySelector('.stage').getBoundingClientRect();
    const slideTx = txOf(slideRailMid);
    shotFast('dark-1600x900-slide-mid');
    check(!!slideRailMid && slideRailMid.dataset.dfMode === 'slide' && slideTx > 20, '無常駐動態牆時改為從右往左 slide 模式', `mode=${slideRailMid?.dataset.dfMode} tx=${Math.round(slideTx)}`);
    await wait(550);
    check(Math.abs(document.querySelector('.dlg-rail').getBoundingClientRect().left - st1600.left) <= 2, 'slide 模式完成後準確就定位');

    // 14. 極窄寬度(1200×720 -> railW = 84px,僅頭像 + 狀態圖示)
    document.title = 'SIZE:1200,720';
    await wait(550);
    const nRail = document.querySelector('.dlg-rail.df-rail');
    const nW = nRail.getBoundingClientRect().width;
    const nCard = nRail.querySelector('.rv2-feed-card');
    const nBodyDisplay = getComputedStyle(nCard.querySelector('.rv2-feed-body')).display;
    const nIcon = nCard.querySelector('[data-status-icon]');
    const nIconRect = nIcon?.getBoundingClientRect();
    check(nW <= 90 && nBodyDisplay === 'none' && !!nIconRect && nIconRect.width >= 14, '極窄視窗(84px)退回僅頭像與狀態圖示', `railW=${Math.round(nW)} body=${nBodyDisplay} iconW=${Math.round(nIconRect?.width || 0)}`);
    await shot('dark-1200x720-narrow');
    await setTheme('light');
    await shot('light-1200x720-narrow');
    await setTheme('dark');

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } finally {
    document.title = 'QUIT';
  }
})();
