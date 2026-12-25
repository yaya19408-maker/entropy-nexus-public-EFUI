// PR2 驗收 e2e:兩場真實並行會議(總管主持一場 + 總管沒參加的一場)
// 驗證:綠環內只顯示總管參加的那場、縮圖不碰底部避讓區且<=70%、其他會議顯示為綠環上方 MEETING 標籤、
// 右側計數扣除所有開會節點、點擊標籤可旁聽且 meetingOnly 正常。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 60000, step = 150) => { const t0 = Date.now(); while (Date.now() < t0 + ms) { const v = fn(); if (v) return v; await wait(step); } return null; };
  let passed = 0, failed = 0;
  let seq = 0;
  const realClickEl = async (el, pause = 200) => {
    const r = el.getBoundingClientRect();
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };
  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1920,1080';
    await wait(700);
    const cwd = window.__TEST_CWD__; if (!cwd) throw new Error('請用 NEXUS_TEST_CWD 指定暫存工作目錄');
    const mk = (name, backend) => window.nexus.createAgent({ name, character: '', model: '', backend, cwd, permissionMode: 'auto' });
    const chief = await mk('Chief', 'claude');
    const p1 = await mk('P1', 'codex');
    const p2 = await mk('P2', 'antigravity');
    const h2 = await mk('Host2', 'claude');
    const q1 = await mk('Q1', 'codex');
    const idle = await mk('Idle', 'codex');
    await window.nexus.setChief(chief.id);
    await wait(2600);
    console.log('[test] READY', JSON.stringify({ Chief: chief.id, P1: p1.id, P2: p2.id, Host2: h2.id, Q1: q1.id, Idle: idle.id }));

    // 等兩場真實會議建立並呈現
    const twoTags = await until(() => document.querySelectorAll('.ring-room-v2').length === 2, 70000, 250);
    check(!!twoTags, '兩場會議各顯示一個 MEETING 標籤');
    await wait(400);

    // 1. 綠環內只有總管參加的那一場(P1、P2);Host2、Q1 不得出現於綠環內
    const innerIds = [...document.querySelectorAll('.ring-meet-node')].map(el => el.dataset.agent);
    check(innerIds.includes(p1.id) && innerIds.includes(p2.id), '綠環內顯示總管會議的 P1、P2', innerIds.join(','));
    check(!innerIds.includes(h2.id) && !innerIds.includes(q1.id), '總管沒參加的 Host2、Q1 不進綠環', innerIds.join(','));

    // 2. 縮圖尺寸 <= 總管頭像 70%、不碰底部避讓區、兩兩不重疊、全在綠環內
    const face = document.querySelector('.ring-core-v2 .rc-face-v2').getBoundingClientRect();
    // 總管名稱與狀態已移到 hover 卡片(docs/quota-ring/SPEC.md),頭像下方不再有避讓區
    const meta = document.querySelector('[data-clearance="chief-meta"]')?.getBoundingClientRect() ?? null;
    const hub = document.querySelector('.rc-hub-v2 .hub-outer').getBoundingClientRect();
    const hcx = hub.left + hub.width / 2, hcy = hub.top + hub.height / 2, hR = hub.width / 2;
    const nodes = [...document.querySelectorAll('.ring-meet-node')].map(el => el.getBoundingClientRect());
    const overlap = (a, b) => !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1);
    check(nodes.every(r => r.width <= face.width * 0.7 + 1), '1–2 人時縮圖直徑 <= 總管頭像 70%', nodes.map(r => r.width.toFixed(1)).join(','));
    check(nodes.every(r => !overlap(r, face)), '縮圖不碰總管頭像');
    if (meta) check(nodes.every(r => !overlap(r, meta)), '縮圖不碰總管名稱/待命避讓區');
    check(nodes.every(r => Math.hypot(r.left + r.width / 2 - hcx, r.top + r.height / 2 - hcy) + r.width / 2 <= hR + 2), '所有縮圖留在綠環內');
    let anyPair = false;
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (overlap(nodes[i], nodes[j])) anyPair = true;
    check(!anyPair, '縮圖彼此不重疊');

    // 3. 總管是主持人時有 is-host 標記
    const chiefWrap = document.querySelector('.ring-core-v2-wrap');
    check(chiefWrap.dataset.meetingHost === '1', '總管主持時標記 data-meeting-host=1');

    // 4. MEETING 標籤位於綠環上方、彼此之間保留間距(>=4px)、且不碰任何引線
    const standbyBtn = document.querySelector('[data-zone-btn="standby"]');
    if (standbyBtn && standbyBtn.getAttribute('aria-disabled') !== 'true') {
      const l2 = document.querySelector('.ring-ref-l2');
      const sc = Number(document.querySelector('.ring-v2').dataset.scale);
      const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
      const cx = Number(l2.getAttribute('cx')), cy = Number(l2.getAttribute('cy'));
      const r = (Number(l2.dataset.rin) + Number(l2.dataset.rout)) / 2;
      document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(cr.left + (cx + r) * sc), y: Math.round(cr.top + cy * sc), n: ++seq })}`;
      await wait(300);
    }
    const tags = [...document.querySelectorAll('.ring-room-v2')].map(el => el.getBoundingClientRect());
    check(tags.every(t => t.bottom <= hub.top + 2), 'MEETING 標籤位於綠環上方', tags.map(t => `${t.bottom.toFixed(1)} vs ${hub.top.toFixed(1)}`).join(','));
    const sortedTags = [...tags].sort((a, b) => a.top - b.top);
    let minTagGap = Infinity;
    for (let i = 1; i < sortedTags.length; i++) minTagGap = Math.min(minTagGap, sortedTags[i].top - sortedTags[i - 1].bottom);
    check(sortedTags.length >= 2 && minTagGap >= 4, 'MEETING 標籤彼此有間距(>= 4px)', `minGap=${minTagGap.toFixed(1)}`);
    const leadRects = [...document.querySelectorAll('.rv2-lead path')].map(el => el.getBoundingClientRect());
    check(tags.every(t => leadRects.every(lr => !overlap(t, lr))), 'MEETING 標籤不碰引線', `leads=${leadRects.length}`);

    // 4b. 三解析度 × 深淺主題:MEETING 標籤不碰兩層半圓(L1/L2)、不碰引線、彼此有間距
    const tagIssues = [];
    for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1080]]) {
      document.title = `SIZE:${w},${h}`;
      await wait(500);
      for (const th of ['dark', 'light']) {
        if (th === 'light') document.documentElement.dataset.theme = 'light';
        else delete document.documentElement.dataset.theme;
        await wait(220);
        const curTags = [...document.querySelectorAll('.ring-room-v2')].map(el => el.getBoundingClientRect());
        const plates = [...document.querySelectorAll('.ring-v2 .ring-seg .ring-plate')].map(el => el.getBoundingClientRect());
        const curLeads = [...document.querySelectorAll('.rv2-lead path')].map(el => el.getBoundingClientRect());
        for (const t of curTags) {
          if (plates.some(p => overlap(t, p))) tagIssues.push(`${th} ${w}x${h} tag-hit-plate(t=${t.right.toFixed(0)})`);
          if (curLeads.some(l => overlap(t, l))) tagIssues.push(`${th} ${w}x${h} tag-hit-lead`);
        }
        const sTags = [...curTags].sort((a, b) => a.top - b.top);
        for (let i = 1; i < sTags.length; i++) {
          if (sTags[i].top - sTags[i - 1].bottom < 4) tagIssues.push(`${th} ${w}x${h} tag-gap<4`);
        }
        const feedEl = document.querySelector('[data-feed="1"]') || document.querySelector('[data-feed-toggle="1"]');
        if (feedEl) {
          const fr = feedEl.getBoundingClientRect();
          if (curTags.some(t => overlap(fr, t))) tagIssues.push(`${th} ${w}x${h} feed-hit-tag`);
          const hubEl = document.querySelector('.ring-v2-hub-wrap');
          if (hubEl && overlap(fr, hubEl.getBoundingClientRect())) tagIssues.push(`${th} ${w}x${h} feed-hit-hub`);
          const mNodes = [...document.querySelectorAll('.ring-meet-node')].map(el => el.getBoundingClientRect());
          if (mNodes.some(mn => overlap(fr, mn))) tagIssues.push(`${th} ${w}x${h} feed-hit-meetnode`);
        }
      }
    }
    delete document.documentElement.dataset.theme;
    document.title = 'SIZE:1920,1080';
    await wait(450);
    check(tagIssues.length === 0, '三解析度 × 深淺主題: MEETING 標籤不碰兩層半圓/引線且動態牆不碰會議區', tagIssues.slice(0, 6).join('; '));

    // 5. 右側狀態計數扣除所有開會節點(只剩 Idle)
    const totalCount = [...document.querySelectorAll('.ring-seg')].reduce((s, el) => s + Number(el.dataset.count), 0);
    const snap = await window.nexus.getSnapshot();
    const expectedNonMeeting = snap.agents.filter(a => !a.parentId && a.id !== chief.id && ![p1.id, p2.id, h2.id, q1.id].includes(a.id)).length;
    check(totalCount === expectedNonMeeting, '右側總計數扣除所有開會節點', `got=${totalCount} expected=${expectedNonMeeting}`);

    // 6. 點擊其他會議標籤進入旁聽(meetingOnly)
    await realClickEl(document.querySelector('.ring-room-v2.is-other'), 500);
    check(!!document.querySelector('.meeting-dialog') && !!document.querySelector('.ring-v2.meeting-only'), '點其他會議標籤可開旁聽且左半進入 meetingOnly');
    console.log('[test] GO 1');
    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
