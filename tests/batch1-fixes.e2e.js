// 第二輪第一批 8 項修正前後截圖與驗證 e2e(全流程真實輸入 INPUT:|)
// 要設 NEXUS_FAKE_NO_ERRORS=1:假節點會隨機變成異常,而畫面只展開待命區時不會列出異常節點,測試就找不到它的卡片
// 用法: 設 NEXUS_BATCH1_PHASE=before 或 after(預設 after);輸出至 NEXUS_TEST_DIR
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const phase = window.__BATCH1_PHASE__ || 'after';
  const shot = async name => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await wait(220);
    document.title = `SHOT:${phase}-${name}`;
    await wait(420);
  };
  let seq = 0;
  const realClickEl = async (el, pause = 260) => {
    const r = el.getBoundingClientRect();
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const until = async (fn, ms = 6000) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) { const v = await fn(); if (v) return v; await wait(80); }
    return null;
  };
  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  try {
    await window.nexus.setAutopilot(false);
    const cwd = window.__TEST_CWD__;
    document.title = 'SIZE:1600,900';
    await wait(700);
    const snap0 = await window.nexus.getSnapshot();
    for (const a of snap0.agents) await window.nexus.removeAgent(a.id);
    await wait(250);

    const a1 = await window.nexus.createAgent({ name: 'Uni the Vault Guardian', character: '', model: 'opus', backend: 'claude', cwd, permissionMode: 'auto' });
    const a2 = await window.nexus.createAgent({ name: 'Kitler the Monitor Manager With Long Name', character: '', model: '', backend: 'codex', cwd, permissionMode: 'auto' });
    await window.nexus.setChief(a1.id);
    await window.nexus.send(a1.id, '圖片測試\n已整理好 ( `commit` , 接續 `hash` ) 以及 ( `建置` ) 已完成，另外 ( `only` ) 應該清掉。');
    await until(async () => (await window.nexus.getSnapshot()).agents.find(x => x.id === a1.id)?.state === 'idle', 10000);
    await wait(400);

    for (const th of ['dark', 'light']) {
      if (th === 'light') document.documentElement.dataset.theme = 'light';
      else delete document.documentElement.dataset.theme;
      await wait(350);

      // (1) … 選單 vs 說明(.topbar-pop) & 快捷鍵面板(.keys) z-index 檢查
      const helpBtn = document.querySelector('button.help');
      const moreBtn = document.querySelector('.more-btn');
      if (helpBtn) {
        await realClickEl(helpBtn, 320);
        await realClickEl(moreBtn, 380);
        if (phase === 'after') {
          const menuEl = document.querySelector('.topbar .more-items');
          const mr = menuEl.getBoundingClientRect();
          const topEl = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2);
          check(menuEl.contains(topEl), `${th} #1a: ⋯ 選單蓋在說明面板之上`, `hit=${topEl?.className} open=${document.querySelector('.topbar-more')?.className} mr=${Math.round(mr.left)},${Math.round(mr.top)},${Math.round(mr.width)}x${Math.round(mr.height)}`);
        }
        await realClickEl(moreBtn, 160);
        const popClose = document.querySelector('.topbar-pop .remote-head button');
        if (popClose) await realClickEl(popClose, 200);
        else await realClickEl(helpBtn, 200);
      }
      await realKey('F1', 320);
      await realClickEl(moreBtn, 380);
      await shot(`${th}-01-menu-over-keys`);
      if (phase === 'after') {
        const menuEl = document.querySelector('.topbar .more-items');
        const mr = menuEl.getBoundingClientRect();
        const topEl = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2);
        check(menuEl.contains(topEl), `${th} #1b: ⋯ 選單蓋在快捷鍵面板之上`, `hit=${topEl?.className}`);
      }
      await realClickEl(moreBtn, 160);
      await realKey('Escape', 220);
      // 確保所有頂部浮層都已關閉，避免擋住動態牆點擊
      const leftoverPop = document.querySelector('.topbar-pop .remote-head button');
      if (leftoverPop) await realClickEl(leftoverPop, 200);
      if (document.querySelector('.keys')) await realKey('Escape', 200);

      // (2) 主面板 -> 白板 / 排程 / 語音 / 遠端 圖層檢查
      const checkLayer = async (btn, panelSel, label, closeFn) => {
        if (!btn) return;
        await realClickEl(btn, 360);
        const panel = await until(() => document.querySelector(panelSel), 2500);
        if (panelSel === '.bd-full') await shot(`${th}-02-board-layer`);
        if (phase === 'after') {
          const pr = panel?.getBoundingClientRect();
          const hit = pr ? document.elementFromPoint(pr.left + pr.width / 2, pr.top + pr.height / 2) : null;
          check(!!panel && (panel === hit || panel.contains(hit)), `${th} #2 (${label}): 不被圓環/動態牆穿透`, `hit=${hit?.className}`);
        }
        await closeFn(panel);
        await wait(220);
      };
      const mainNav = [...document.querySelectorAll('.nav-item')].find(b => b.textContent?.includes('主面板'));
      await checkLayer(document.querySelector('.nav-item.bd-top'), '.bd-full', '白板', async () => {
        if (mainNav) await realClickEl(mainNav, 240); else await realKey('Escape', 220);
      });
      await checkLayer(document.querySelector('.nav-item.sc-top'), '.sc-overlay', '排程', async panel => {
        const cls = panel?.querySelector('.remote-head button') || document.querySelector('.sc-overlay button[aria-label="關閉"]');
        if (cls) await realClickEl(cls, 220); else await realKey('Escape', 220);
      });
      const voiceBtn = [...document.querySelectorAll('.nav-item')].find(b => b.textContent?.includes('語音'));
      await checkLayer(voiceBtn, '.remote.voice', '語音', async panel => {
        const cls = panel?.querySelector('.remote-head button');
        if (cls) await realClickEl(cls, 220); else await realClickEl(voiceBtn, 220);
      });
      const remoteBtn = [...document.querySelectorAll('.nav-item')].find(b => b.textContent?.includes('遠端'));
      await checkLayer(remoteBtn, '.remote.hub', '遠端', async panel => {
        const cls = panel?.querySelector('.remote-head button');
        if (cls) await realClickEl(cls, 220); else await realClickEl(remoteBtn, 220);
      });
      if (mainNav) await realClickEl(mainNav, 180);

      // (3)-(6)-(8) 打開對話視窗
      const card = document.querySelector(`.rv2-feed-card[data-feed-agent="${a1.id}"]`);
      if (card) await realClickEl(card, 320);
      const dlgEl = await until(() => document.querySelector('.dialog'), 4000);
      if (!dlgEl) throw new Error('等不到對話視窗 .dialog');
      await wait(300);

      // (5) & (8) 標籤對齊 + 黃色立體關閉鈕
      await shot(`${th}-05-08-dialog`);
      if (phase === 'after') {
        const stEl = document.querySelector('.dlg-tags .dlg-state');
        const chEl = document.querySelector('.dlg-tags .tag-chief');
        const sr = stEl.getBoundingClientRect(), cr = chEl.getBoundingClientRect();
        const hDiff = Math.abs(sr.height - cr.height);
        const midDiff = Math.abs((sr.top + sr.height / 2) - (cr.top + cr.height / 2));
        check(hDiff <= 1 && midDiff <= 1, `${th} #5: 「待命」「總管」高度與垂直置中對齊`, `hDiff=${hDiff.toFixed(1)} midDiff=${midDiff.toFixed(1)}`);
        const clsBtn = document.querySelector('.dlg-close-btn');
        const cs = clsBtn ? getComputedStyle(clsBtn) : null;
        check(!!clsBtn && cs.boxShadow !== 'none', `${th} #8: 黃色立體關閉鈕套用樣式`, `bg=${cs?.backgroundColor}`);
      }

      // (4) 設定面板說明文字獨立整行
      const setBtn = [...document.querySelectorAll('.dlg-id button')].find(b => b.textContent?.trim() === '設定');
      if (setBtn) {
        await realClickEl(setBtn, 280);
        await shot(`${th}-04-settings`);
        if (phase === 'after') {
          const noteEl = document.querySelector('.dlg-settings > .muted');
          const nr = noteEl?.getBoundingClientRect();
          const pr = document.querySelector('.dlg-settings')?.getBoundingClientRect();
          check(!!nr && !!pr && nr.width >= pr.width * 0.7 && nr.height <= 80, `${th} #4: 設定說明文字自成整行不擠壓`, `w=${Math.round(nr?.width || 0)}/${Math.round(pr?.width || 0)} h=${Math.round(nr?.height || 0)}`);
        }
        await realClickEl(setBtn, 200);
      }

      // (3) 對話輸入欄自動增高(含 40% 上限與送出縮小)
      const ta = document.querySelector('.dlg-input textarea');
      if (ta) {
        const setTa = v => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, v);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const h1 = ta.getBoundingClientRect().height;
        setTa('第 1 行\n第 2 行\n第 3 行\n第 4 行\n第 5 行\n第 6 行');
        await wait(160);
        const h6 = ta.getBoundingClientRect().height;
        await shot(`${th}-03-input-grow`);
        setTa(Array.from({ length: 30 }, (_, i) => `超長測試行 ${i + 1}`).join('\n'));
        await wait(160);
        const h30 = ta.getBoundingClientRect().height;
        const maxAllow = document.querySelector('.dlg-main').clientHeight * 0.4 + 4;
        setTa('');
        await wait(160);
        const h0 = ta.getBoundingClientRect().height;
        if (phase === 'after') {
          check(h6 > h1 + 30 && h30 <= maxAllow && h30 >= h6 && Math.abs(h0 - h1) <= 4, `${th} #3: 輸入欄隨行數增高、上限<=40%、清空後還原`, `h1=${Math.round(h1)} h6=${Math.round(h6)} h30=${Math.round(h30)} max=${Math.round(maxAllow)} h0=${Math.round(h0)}`);
        }
      }

      // 關對話
      await realKey('Escape', 260);
      await wait(200);

      // (6) 長名稱節點在 1280×720 與 1920×1080 檢查 .dlg-side 無捲軸
      const card2 = document.querySelector(`.rv2-feed-card[data-feed-agent="${a2.id}"]`);
      if (card2) await realClickEl(card2, 300);
      await until(() => document.querySelector('.dialog'), 4000);
      for (const [rw, rh] of [[1920, 1080], [1280, 720]]) {
        document.title = `SIZE:${rw},${rh}`;
        await wait(450);
        const side = document.querySelector('.dlg-side');
        const nm = document.querySelector('.dlg-name');
        await shot(`${th}-06-facts-${rw}x${rh}`);
        if (phase === 'after') {
          const fs = parseFloat(getComputedStyle(nm).fontSize);
          const nmH = nm.getBoundingClientRect().height;
          const noScroll = side.scrollHeight <= side.clientHeight + 2;
          const lbl = document.querySelector('.dlg-tools-label');
          const cls = document.querySelector('.dlg-close-btn');
          const sameRow = lbl && cls ? Math.abs(lbl.getBoundingClientRect().top - cls.getBoundingClientRect().top) <= 16 : true;
          check(fs >= 14 && nmH >= 14 && noScroll && sameRow, `${th} #6 (${rw}x${rh}): 名稱可見>=14px、無捲軸且關閉鈕同行`, `fs=${fs} nmH=${Math.round(nmH)} scroll=${side.scrollHeight}/${side.clientHeight} sameRow=${sameRow}`);
        }
      }
      document.title = 'SIZE:1600,900';
      await wait(350);
      await realKey('Escape', 240);
      await wait(200);
    }

    if (phase === 'after') {
      const feedTxt = document.querySelector(`.rv2-feed-card[data-feed-agent="${a1.id}"] .rv2-feed-msg`)?.textContent?.trim() ?? '';
      check(!feedTxt.includes('( ,') && !feedTxt.includes('( ') && !feedTxt.includes('()') && !feedTxt.includes(' )'), '動態牆空括號與孤立標點已清除', `got=${JSON.stringify(feedTxt)}`);
    }

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
