// PR-E3 第二階段:使用同一個 NEXUS_DATA_DIR 冷重啟主控台,驗證重新載入後 10 張動態牆卡片全數正確(無 getHistory 競態)並補驗空狀態。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 12000) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) { const v = await fn(); if (v) return v; await wait(120); }
    return null;
  };
  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };
  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1920,1080';
    await wait(1200);

    const expected = [
      { name: 'Case-Mix',    expect: '處理完成 我已經 修正 問題。 另外把 內不必要的重算移除了。' },
      { name: 'Case-Inline', expect: '把 內的 整理好了。' },
      { name: 'Case-Back',   expect: '你:圖片測試' },
      { name: 'Case-Tool',   expect: '你:圖片測試' },
      { name: 'Case-Race1',  expect: '第二次回覆完成。' },
      { name: 'Case-Race2',  expect: '競態驗證回覆第 2 號已完成。' },
      { name: 'Case-Race3',  expect: '競態驗證回覆第 3 號已完成。' },
      { name: 'Case-Race4',  expect: '競態驗證回覆第 4 號已完成。' },
      { name: 'Case-Race5',  expect: '競態驗證回覆第 5 號已完成。' },
      { name: 'Case-Race6',  expect: '競態驗證回覆第 6 號已完成。' },
    ];

    const snap = await window.nexus.getSnapshot();
    const targets = expected.map(e => ({ ...e, id: snap.agents.find(a => a.name === e.name)?.id }));
    check(targets.every(t => !!t.id), '冷重啟後找到全部 10 個測試節點');

    const loaded = await until(() => targets.every(t => {
      const txt = document.querySelector(`.rv2-feed-card[data-feed-agent="${t.id}"] .rv2-feed-msg`)?.textContent?.trim();
      return txt === t.expect;
    }), 10000);
    check(!!loaded, '冷重啟後 10 張動態牆卡片全數於 10s 內正確載入(無競態遺失)');

    for (const t of targets) {
      const txt = document.querySelector(`.rv2-feed-card[data-feed-agent="${t.id}"] .rv2-feed-msg`)?.textContent?.trim() ?? '';
      check(txt === t.expect, `冷重啟:${t.name} 內容正確`, `got=${JSON.stringify(txt)}`);
    }

    // 最後驗空狀態
    for (const a of (await window.nexus.getSnapshot()).agents) await window.nexus.removeAgent(a.id);
    check(!!(await until(() => document.querySelector('.rv2-feed-empty'), 5000)), '節點數為 0 時動態牆顯示空狀態');

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
