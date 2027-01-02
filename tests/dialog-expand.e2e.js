// 對話視窗展開到佔滿作業區、輸入框展開成多行編輯。假資料模式,由 tests/dialog-expand.sh 啟動。
(async () => {
  const log = (...a) => console.log('[test]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = `SHOT:${name}`; await wait(900); document.title = `SHOT:${name}-b`; await wait(900); };
  let bad = 0;
  let checks = 0;
  const expect = (label, ok, detail = '') => { checks++; if (!ok) bad++; log(`${ok ? '通過' : '不符'}:${label}${detail ? ` → ${detail}` : ''}`); };
  const key = (el, init) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const until = async (what, fn, timeout = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { const v = await fn(); if (v) return v; await wait(150); }
    throw new Error(`等不到:${what}`);
  };
  // 等元素停止移動再量。抽屜滑入、展開/還原都是動畫,固定等一段時間在 Windows 的隱藏桌面上不夠,
  // 會量到還在 translateX(100%) 的抽屜(右緣多出一個抽屜寬度)。
  const settle = async (what, sel = '.dialog') => {
    let last = '';
    let steady = 0;
    await until(`${what}(定位完成)`, () => {
      const el = document.querySelector(sel);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cur = [r.left, r.top, r.width, r.height].map(v => Math.round(v)).join(',');
      steady = cur === last ? steady + 1 : 0;
      last = cur;
      // 抽屜要真的進到作業區裡才算到位:Windows 的隱藏桌面上滑入還沒開始時,右緣會多出一個抽屜寬度
      const stage = document.querySelector('.stage').getBoundingClientRect();
      const inside = r.left >= stage.left - 2 && r.right <= stage.right + 2;
      return steady >= 2 && el.getAnimations().every(an => an.playState === 'finished') && (sel !== '.dialog' || inside);
    });
  };
  const setText = (ta, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, v); ta.dispatchEvent(new Event('input', { bubbles: true })); };
  try {
    await window.nexus.setAutopilot(false);
    await wait(2500);
    log('起始狀態', JSON.stringify({ stored: localStorage.getItem('nexus.dlgFull'), dialogOpen: !!document.querySelector('.dialog'), origin: location.origin }));
    localStorage.removeItem('nexus.dlgFull');
    const a = (await window.nexus.getSnapshot()).agents.find(x => !x.parentId);
    const open = async () => { window.__nexusSelect(a.name); await settle('對話視窗滑入'); };
    await open();
    const stage = document.querySelector('.stage').getBoundingClientRect();
    const dlg = () => document.querySelector('.dialog').getBoundingClientRect();
    // 介面重建後,詳情是從右邊滑進作業區的抽屜:預設佔滿高度、貼右,左邊留一條節點列;「展開」改成佔滿整個作業區
    const w0 = dlg().width;
    const railW = () => { const r = document.querySelector('.dlg-rail'); return r ? Math.round(r.getBoundingClientRect().width) : -1; };
    expect('預設是右側抽屜', dlg().height >= stage.height - 2 && Math.abs(dlg().right - stage.right) < 2 && w0 < stage.width - 40, `寬 ${Math.round(w0)}/${Math.round(stage.width)},高 ${Math.round(dlg().height)}/${Math.round(stage.height)},右緣 ${Math.round(dlg().right)}/${Math.round(stage.right)}`);
    expect('沒展開時左邊留給節點列', railW() > 40, String(railW()));

    // 展開到滿
    document.querySelector('.dlg-full').click(); await settle('展開');
    expect('展開後佔滿作業區', dlg().width >= stage.width - 2 && Math.abs(dlg().left - stage.left) < 2, `寬 ${Math.round(dlg().width)}/${Math.round(stage.width)},左緣 ${Math.round(dlg().left)}/${Math.round(stage.left)}`);
    expect('按鈕變成還原', document.querySelector('.dlg-full').textContent.includes('還原'));
    await shot('expand-1-full');
    // 設定會記住:關掉再開、換節點都維持展開
    document.querySelector('.dlg-id button[aria-label="關閉"]').click(); await wait(400);
    await open();
    expect('重新打開仍是展開', document.querySelector('.dialog').classList.contains('full'));
    // 快捷鍵 Alt+F 還原
    key(window, { key: 'f', altKey: true }); await settle('還原');
    expect('Alt+F 還原', !document.querySelector('.dialog').classList.contains('full') && Math.abs(dlg().width - w0) < 4, String(Math.round(dlg().width)));

    // 輸入框展開
    const ta = () => document.querySelector('.dlg-input textarea');
    const t0 = ta().getBoundingClientRect().height;
    document.querySelector('.dlg-tall').click(); await settle('輸入框展開', '.dlg-input textarea');
    const t1 = ta().getBoundingClientRect().height;
    expect('輸入框展開', t1 > t0 * 3 && t1 > 120, `${Math.round(t0)} → ${Math.round(t1)}`);
    expect('對話內容仍看得到', document.querySelector('.dlg-stream').getBoundingClientRect().height > 40, String(Math.round(document.querySelector('.dlg-stream').getBoundingClientRect().height)));
    setText(ta(), '第一行\n第二行'); await wait(200);
    const before = (await window.nexus.getHistory(a.id)).filter(e => e.type === 'message' && e.role === 'user').length;
    key(ta(), { key: 'Enter' }); await wait(700);
    expect('展開時 Enter 不送出', (await window.nexus.getHistory(a.id)).filter(e => e.type === 'message' && e.role === 'user').length === before && ta().value === '第一行\n第二行');
    await shot('expand-2-input');
    key(window, { key: 'f', altKey: true }); await settle('視窗展開');
    await settle('輸入框隨視窗變高', '.dlg-input textarea');
    const t2 = ta().getBoundingClientRect().height;
    expect('視窗展開時輸入框更高', t2 > t1 * 1.4, `${Math.round(t1)} → ${Math.round(t2)}`);
    await shot('expand-3-both');
    key(ta(), { key: 'Enter', ctrlKey: true }); await wait(900);
    const msgs = (await window.nexus.getHistory(a.id)).filter(e => e.type === 'message' && e.role === 'user');
    expect('Ctrl+Enter 送出多行指令', msgs.length === before + 1 && msgs[msgs.length - 1].text === '第一行\n第二行', JSON.stringify(msgs.slice(-1).map(m => m.text)));
    expect('送出後輸入框收回', !document.querySelector('.dlg-input').classList.contains('tall') && ta().value === '');
    // Alt+E 展開與收回;收回後 Enter 照常送出
    key(window, { key: 'e', altKey: true }); await wait(300);
    expect('Alt+E 展開輸入框', document.querySelector('.dlg-input').classList.contains('tall'));
    key(window, { key: 'e', altKey: true }); await wait(300);
    expect('Alt+E 收回輸入框', !document.querySelector('.dlg-input').classList.contains('tall'));
    localStorage.removeItem('nexus.dlgFull');
    log(bad ? `有 ${bad} 項不符` : `全部通過(${checks} 項)`);
  } catch (err) {
    log('失敗', err.message);
  }
  document.title = 'QUIT';
})();
