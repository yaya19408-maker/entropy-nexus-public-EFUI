// PR-E2 右側整塊區域動態牆 e2e 驗證(全流程真實輸入 INPUT:|):
// 涵蓋:填滿清單右側至舞台右緣 bbox 斷言、多欄網格、狀態圖示尺寸(1920 >=16px, 1280 >=12px)、
// 6 種狀態 SVG 圖示、排序、篩選、頭像 hover 連動、點擊開對話、Esc 層級、空狀態、
// 以及深/淺 × 1280×720/1920×1080 × 0/1/2 欄展開之完整截圖矩陣。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = `SHOT:${name}`; await wait(480); };
  let seq = 0;
  const realClick = async (x, y, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realMove = async (x, y, pause = 180) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'move', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 240) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const until = async (fn, ms = 12000) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) { const v = await fn(); if (v) return v; await wait(120); }
    return null;
  };
  const waitExitClear = async (ms = 600) => {
    const t0 = Date.now();
    while (Date.now() < t0 + ms) {
      if (document.querySelectorAll('[data-exiting="1"]').length === 0) return true;
      await wait(25);
    }
    return document.querySelectorAll('[data-exiting="1"]').length === 0;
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
  const overlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;

  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  try {
    await window.nexus.setAutopilot(false);
    await window.nexus.setMaxActive(16);
    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄');
    document.title = 'SIZE:1920,1080';
    await wait(700);

    const snap0 = await window.nexus.getSnapshot();
    for (const a of snap0.agents) await window.nexus.removeAgent(a.id);
    await wait(300);

    const mk = (name, backend = 'claude') => window.nexus.createAgent({ name, character: '', model: '', backend, cwd, permissionMode: 'auto' });
    const aIdle = await mk('Feed-Idle', 'claude');
    const aPlan = await mk('Feed-Plan', 'claude');
    const aWork = await mk('Feed-Work', 'codex');
    const aSleep = await mk('Feed-Sleep', 'antigravity');
    const aErr = await mk('Feed-Err', 'codex');
    const aAuth = await mk('Feed-Auth', 'claude');
    await window.nexus.setChief(aIdle.id);
    await wait(500);

    await window.nexus.send(aIdle.id, '〔測試寫檔:feed-long.txt=ok〕這是一則用來驗證動態牆最多顯示兩行文字而且超過會自動省略號截斷的測試訊息內容，看看是否乾淨俐落。');
    await wait(250);
    await window.nexus.send(aSleep.id, '準備進入休眠前的最後紀錄，這段文字用來確認休眠卡片清晰易讀。');
    await wait(300);
    await window.nexus.send(aPlan.id, '〔測試規劃:60000〕');
    await wait(250);
    await window.nexus.send(aWork.id, '〔測試執行:60000〕');
    await wait(250);
    await window.nexus.send(aErr.id, '〔測試出錯〕');
    await wait(250);
    await window.nexus.send(aAuth.id, '〔測試授權〕');

    await until(async () => {
      const list = (await window.nexus.getSnapshot()).agents;
      const st = id => list.find(x => x.id === id)?.state;
      return st(aIdle.id) === 'idle' && st(aPlan.id) === 'planning' && st(aWork.id) === 'working' && st(aErr.id) === 'error' && st(aAuth.id) === 'awaiting';
    }, 15000);
    await window.nexus.sleep(aSleep.id);
    await until(async () => (await window.nexus.getSnapshot()).agents.find(x => x.id === aSleep.id)?.state === 'sleeping', 8000);
    await wait(500);

    // 1. ARIA / 6 種狀態圖示 / 排序
    const feed = document.querySelector('[data-feed="1"]');
    check(!!feed && feed.getAttribute('role') === 'region' && !!feed.getAttribute('aria-label'), '動態牆具備 role=region 與 aria-label');
    check(feed?.querySelector('.rv2-feed-list')?.getAttribute('role') === 'list', '動態牆清單具備 role=list');
    const cards = [...document.querySelectorAll('.rv2-feed-card')];
    check(cards.length === 6, '動態牆顯示全部 6 張節點卡片', `count=${cards.length}`);
    const iconSet = new Set(cards.map(c => c.querySelector('[data-status-icon]')?.dataset.statusIcon));
    check(['idle', 'planning', 'working', 'sleeping', 'error', 'awaiting'].every(k => iconSet.has(k)), '六種狀態 SVG 圖示皆正確呈現', [...iconSet].join(','));
    const errSvg = document.querySelector('[data-status-icon="error"] svg');
    const errCircle = errSvg?.querySelector('circle');
    check(
      !!errSvg && errSvg.getAttribute('fill') === 'none' && !!errCircle && Number(errCircle.getAttribute('stroke-width')) >= 2,
      '異常圖示為空心紅圈(fill=none, strokeWidth>=2)',
      `fill=${errSvg?.getAttribute('fill')} sw=${errCircle?.getAttribute('stroke-width')}`,
    );
    const timestamps = cards.map(c => Number(c.dataset.feedTs));
    check(timestamps.every((t, i) => i === 0 || timestamps[i - 1] >= t), '卡片依最新時間由上而下排序');

    // 幫手:檢查動態牆填滿紅圈區域 + 零重疊 + 狀態圖示尺寸
    const checkFillAndSizes = (tag, resW, openCols) => {
      const st = document.querySelector('.stage').getBoundingClientRect();
      const f = document.querySelector('[data-feed="1"]');
      const tg = document.querySelector('[data-feed-toggle="1"]');
      if (!f && tg) {
        check(openCols === 2, `${tag}:雙欄齊開退回抽屜切換鈕`);
        const tr = tg.getBoundingClientRect();
        const cols = [...document.querySelectorAll('.rv2-col')];
        const hits = cols.filter(el => overlap(tr, el.getBoundingClientRect()));
        check(hits.length === 0, `${tag}:切換鈕不與清單重疊`);
        return;
      }
      if (!f) { check(false, `${tag}:找不到動態牆`); return; }
      const fr = f.getBoundingClientRect();
      const cols = [...document.querySelectorAll('.rv2-col')];
      const ringEl = document.querySelector('.ring-ref-l2');
      const refRight = openCols === 0
        ? (ringEl.getBoundingClientRect().right + 16)
        : Math.max(...cols.map(c => c.getBoundingClientRect().right));
      const leftGap = fr.left - refRight;
      const rightGap = st.right - fr.right;
      const botGap = st.bottom - fr.bottom;
      const topAlignDiff = openCols > 0
        ? Math.abs(fr.top - Math.min(...cols.map(c => c.getBoundingClientRect().top)))
        : fr.top - st.top;
      const listEl = f.querySelector('.rv2-feed-list');
      const colCount = getComputedStyle(listEl).gridTemplateColumns.split(' ').filter(Boolean).length;
      const iconEl = f.querySelector('.rv2-fstat');
      const iconPx = iconEl ? iconEl.getBoundingClientRect().width : 0;
      const minIcon = resW >= 1920 ? 16 : 12;
      check(leftGap >= -1 && leftGap <= 32, `${tag}:左緣距清單/圓環右側 <=32px`, `leftGap=${leftGap.toFixed(1)}px`);
      check(rightGap >= 0 && rightGap <= 24, `${tag}:右緣距舞台右緣 <=24px`, `rightGap=${rightGap.toFixed(1)}px`);
      check(openCols > 0 ? topAlignDiff <= 2 : topAlignDiff <= 24, `${tag}:上緣對齊區段標題列/舞台頂部`, `topDiff=${topAlignDiff.toFixed(1)}px`);
      check(botGap >= 0 && botGap <= 24, `${tag}:下緣貼近舞台底部 <=24px`, `botGap=${botGap.toFixed(1)}px`);
      check(!iconEl || iconPx >= minIcon, `${tag}:狀態圖示實際像素 >=${minIcon}px`, `icon=${iconPx.toFixed(1)}px`);
      const blockers = [...cols, ...document.querySelectorAll('.ring-room-stack-v2')];
      if (ringEl) blockers.push(ringEl);
      const hits = blockers.filter(el => el.getBoundingClientRect().width > 0 && overlap(fr, el.getBoundingClientRect()));
      check(hits.length === 0, `${tag}:動態牆零重疊`, hits.map(e => e.className).join(','));
      console.log(`[test] INFO: ${tag} feed=${Math.round(fr.width)}x${Math.round(fr.height)} cols=${colCount} icon=${iconPx.toFixed(1)}px leftGap=${leftGap.toFixed(1)} rightGap=${rightGap.toFixed(1)} botGap=${botGap.toFixed(1)}`);
    };

    const shootThemes = async prefix => {
      await realMove(10, 10, 180);
      delete document.documentElement.dataset.theme;
      await wait(850);
      await shot(`dark-${prefix}`);
      document.documentElement.dataset.theme = 'light';
      await wait(900);
      await shot(`light-${prefix}`);
      delete document.documentElement.dataset.theme;
      await wait(800);
    };

    // 2. 1920x1080: 0 / 1 / 2 欄截圖與 bbox 驗證
    checkFillAndSizes('1920x1080-0col', 1920, 0);
    await shootThemes('1920x1080-0col');

    const sbPt = polarPt('standby', 0.5, 0.5);
    await realClick(sbPt.x, sbPt.y, 260);
    checkFillAndSizes('1920x1080-1col', 1920, 1);
    check(document.querySelectorAll('.rv2-feed-card').length === 2, '選取「待命」後動態牆篩選為 2 張');
    const firstFace = document.querySelector('.ring-row[data-zone="standby"] .rr-face');
    if (firstFace) {
      const ffR = firstFace.getBoundingClientRect();
      await realMove(ffR.left + ffR.width / 2, ffR.top + ffR.height / 2, 220);
      check(!!document.querySelector(`.rv2-feed-card[data-feed-agent="${firstFace.dataset.agent}"]`)?.classList.contains('linked'), '頭像 hover 連動高亮動態牆卡片');
      await realMove(10, 10, 140);
    }
    await shootThemes('1920x1080-1col');

    const ftPt = polarPt('fault', 0.5, 0.5);
    await realClick(ftPt.x, ftPt.y, 260);
    checkFillAndSizes('1920x1080-2col', 1920, 2);
    await shootThemes('1920x1080-2col');

    // PR-E4: 1920x1080 只開 L1 欄(關 standby,留 fault):不得把還沒出現的 L2 欄算進寬度
    await realClick(polarPt('standby', 0.5, 0.5).x, polarPt('standby', 0.5, 0.5).y, 120);
    await waitExitClear(600);
    await wait(80);
    checkFillAndSizes('1920x1080-l1only', 1920, 1);
    check(!document.querySelector('[data-feed-toggle="1"]'), '1920x1080 只開 L1 時不得收成抽屜');
    const l1Cols1920 = getComputedStyle(document.querySelector('.rv2-feed-list')).gridTemplateColumns.split(' ').filter(Boolean).length;
    check(l1Cols1920 >= 2, '1920x1080 只開 L1 時動態牆應 >= 2 欄', `cols=${l1Cols1920}`);
    await shootThemes('1920x1080-l1only');
    // 恢復 standby 展開供後續點擊卡片/Esc 測試
    await realClick(polarPt('standby', 0.5, 0.5).x, polarPt('standby', 0.5, 0.5).y, 240);

    // 3. 點擊卡片開對話視窗 & Esc 層級 & Enter 鍵盤操作
    const targetCard = document.querySelector(`.rv2-feed-card[data-feed-agent="${aErr.id}"]`);
    const tr = targetCard.getBoundingClientRect();
    await realClick(tr.left + tr.width / 2, tr.top + tr.height / 2, 200);
    const dlg = await until(() => document.querySelector('.dialog'), 4000);
    check(!!dlg && (dlg.querySelector('.dlg-name')?.textContent?.trim() || '').includes('Feed-Err'), '點擊動態牆卡片開啟對應對話視窗');
    await realKey('Escape', 280);
    await until(() => !document.querySelector('.dialog'), 2000);
    check(!document.querySelector('.dialog') && document.querySelector('[data-zone-btn="fault"]')?.getAttribute('aria-pressed') === 'true', 'Esc 第 1 次只關對話視窗,圓環維持展開');
    await realKey('Escape', 120);
    await waitExitClear(600);
    check(document.querySelectorAll('.rv2-feed-card').length === 6, 'Esc 收合區段後動態牆恢復全部 6 張');

    const kCard = document.querySelector(`.rv2-feed-card[data-feed-agent="${aIdle.id}"]`);
    kCard.focus();
    await realKey('Enter', 260);
    const kDlg = await until(() => document.querySelector('.dialog'), 3000);
    check(!!kDlg && (kDlg.querySelector('.dlg-name')?.textContent?.trim() || '').includes('Feed-Idle'), '鍵盤 Enter 可開啟對應對話視窗');
    await realKey('Escape', 280);
    await until(() => !document.querySelector('.dialog'), 2000);

    // 4. 1280x720: 0 / 1 / 2 欄截圖與 bbox 驗證(並量測 1280 縮放下扳手與 zzz 等實際線寬 >= 1.2px)
    document.title = 'SIZE:1280,720';
    await wait(700);
    checkFillAndSizes('1280x720-0col', 1280, 0);
    const swReport = ['planning', 'working', 'sleeping', 'error'].map(k => {
      const svg = document.querySelector(`[data-status-icon="${k}"] svg`);
      if (!svg) return { k, eff: 0 };
      const sw = Number(svg.getAttribute('stroke-width') || svg.querySelector('circle')?.getAttribute('stroke-width') || 0);
      const eff = sw * (svg.getBoundingClientRect().width / 14);
      return { k, eff };
    });
    check(swReport.every(x => x.eff >= 1.2), '1280 下圖示實際線寬 >= 1.2px', swReport.map(x => `${x.k}=${x.eff.toFixed(2)}px`).join(','));
    await shootThemes('1280x720-0col');

    const sbSm = polarPt('standby', 0.5, 0.5);
    await realClick(sbSm.x, sbSm.y, 260);
    checkFillAndSizes('1280x720-1col', 1280, 1);
    await shootThemes('1280x720-1col');

    const ftSm = polarPt('fault', 0.5, 0.5);
    await realClick(ftSm.x, ftSm.y, 260);
    checkFillAndSizes('1280x720-2col', 1280, 2);
    await shootThemes('1280x720-2col');

    // PR-E4: 1280x720 只開 L1 欄(關 standby,留 fault):不得出現抽屜且左緣緊貼 L1 欄右緣 <= 32px
    const sbSm2 = polarPt('standby', 0.5, 0.5);
    await realClick(sbSm2.x, sbSm2.y, 120);
    await waitExitClear(600);
    await wait(80);
    check(!document.querySelector('[data-feed-toggle="1"]'), '1280x720 只開 L1 時不得出現抽屜');
    checkFillAndSizes('1280x720-l1only', 1280, 1);
    await shootThemes('1280x720-l1only');

    // 強制觸發抽屜模式(1600x900 雙欄齊開時可用寬度 <210px,保證 L1 inline 且收成右側切換鈕)
    document.title = 'SIZE:1600,900';
    await wait(700);
    if (document.querySelector('[data-zone-btn="standby"]')?.getAttribute('aria-pressed') !== 'true') {
      const p = polarPt('standby', 0.5, 0.5); await realClick(p.x, p.y, 240);
    }
    if (document.querySelector('[data-zone-btn="fault"]')?.getAttribute('aria-pressed') !== 'true') {
      const p = polarPt('fault', 0.5, 0.5); await realClick(p.x, p.y, 240);
    }
    await wait(300);
    const toggleBtn = document.querySelector('[data-feed-toggle="1"]');
    if (toggleBtn) {
      const tbR = toggleBtn.getBoundingClientRect();
      const cols = [...document.querySelectorAll('.rv2-col')];
      const tbHits = cols.filter(el => overlap(tbR, el.getBoundingClientRect()));
      check(tbR.width >= 26 && tbR.height >= 48 && tbHits.length === 0 && tbR.right <= window.innerWidth, '抽屜切換鈕尺寸清晰、無重疊且貼齊右緣', `${Math.round(tbR.width)}x${Math.round(tbR.height)}`);
      await shot('dark-drawer-toggle-1600x900');
      await realClick(tbR.left + tbR.width / 2, tbR.top + tbR.height / 2, 260);
      check(!!document.querySelector('.rv2-feed.is-drawer'), '點擊切換鈕可展開動態牆抽屜');
      await shot('dark-drawer-open-1600x900');
      await realKey('Escape', 240);
      check(!document.querySelector('.rv2-feed.is-drawer') && document.querySelector('[data-zone-btn="standby"]')?.getAttribute('aria-pressed') === 'true', 'Esc 只關動態牆抽屜不收合圓環');
      // 再開抽屜,點擊抽屜外部(左側圓環區)應關閉抽屜且不收合圓環
      const tb2 = document.querySelector('[data-feed-toggle="1"]').getBoundingClientRect();
      await realClick(tb2.left + tb2.width / 2, tb2.top + tb2.height / 2, 260);
      check(!!document.querySelector('.rv2-feed.is-drawer'), '再次點切換鈕展開抽屜');
      await realClick(40, 260, 260);
      check(!document.querySelector('.rv2-feed.is-drawer') && document.querySelector('[data-zone-btn="standby"]')?.getAttribute('aria-pressed') === 'true', '點擊抽屜外部可關閉抽屜且圓環維持展開');
    } else {
      const fNow = document.querySelector('[data-feed="1"]')?.getBoundingClientRect();
      check(false, '1600x900 雙欄齊開時應觸發抽屜切換鈕', fNow ? `feedW=${Math.round(fNow.width)}` : 'no-feed');
    }
    await realKey('Escape', 120);
    await waitExitClear(600);

    // 5. PR-E3: 透過 fake.ts「圖片測試」送出真實多行 agent 回覆(走完整 IPC + SQLite + onUpdate + getHistory,零 mock!)
    document.title = 'SIZE:1920,1080';
    await wait(500);
    for (const a of (await window.nexus.getSnapshot()).agents) await window.nexus.removeAgent(a.id);
    await wait(300);

    const spec = [
      {
        name: 'Case-Mix',
        msgs: ['圖片測試\n## 處理完成\n我已經 **修正** 問題。\n```ts\nconst fn = (a) => ({ a, SECRET_BLOCK: 1 });\n```\n另外把 `Ring.tsx` 內不必要的重算移除了。'],
        expect: '處理完成 我已經 修正 問題。 另外把 內不必要的重算移除了。',
      },
      {
        name: 'Case-Inline',
        msgs: ['圖片測試\n把 `ActivityFeed.tsx` 內的 `useMemo(() => 1)` 整理好了。'],
        expect: '把 內的 整理好了。',
      },
      {
        name: 'Case-Back',
        msgs: [
          '圖片測試\n上一輪已確認版面沒問題。',
          '圖片測試\n```js\nconst onlyCode = () => ({ x: 1 });\n```',
        ],
        expect: '你:圖片測試',
        expectRole: 'user',
      },
      {
        name: 'Case-Tool',
        msgs: [
          '圖片測試\n已整理完主要原因，等下送驗。',
          '圖片測試\n{"type":"tool","name":"Bash","result":"ok"}\nTool output: done\ndiff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n-old\n+new\nD:\\work\\repo\\x.ts',
        ],
        expect: '你:圖片測試',
        expectRole: 'user',
      },
    ];
    for (let i = 1; i <= 6; i++) {
      spec.push({
        name: `Case-Race${i}`,
        msgs: [`圖片測試\n競態驗證回覆第 ${i} 號已完成。`],
        expect: `競態驗證回覆第 ${i} 號已完成。`,
      });
    }

    const created = [];
    for (const s of spec) {
      const ag = await mk(s.name, 'claude');
      created.push({ ag, ...s });
    }
    // PR-E4: 驗證尚未有任何訊息的新節點顯示淡色「尚無對話」(不得顯示 a.detail 工具狀態)
    await wait(250);
    const emptyMsgEl = document.querySelector(`.rv2-feed-card[data-feed-agent="${created[0].ag.id}"] .rv2-feed-msg`);
    check(emptyMsgEl?.textContent?.trim() === '尚無對話' && !!emptyMsgEl?.classList.contains('is-code-only'), '無訊息節點顯示淡色「尚無對話」(不使用 a.detail)', `got=${JSON.stringify(emptyMsgEl?.textContent?.trim())}`);

    // 第 1 輪訊息(並行送出;暫不設總管以免 core.ts 在首句前插入總管說明導致 fake.ts 的「圖片測試」失效)
    await Promise.all(created.map(c => window.nexus.send(c.ag.id, c.msgs[0])));
    await until(async () => {
      const list = (await window.nexus.getSnapshot()).agents;
      return created.every(c => list.find(x => x.id === c.ag.id)?.state === 'idle');
    }, 15000);
    // 第 2 輪訊息(回溯案例:純程式碼與純工具/JSON)
    const round2 = created.filter(c => c.msgs.length > 1);
    await Promise.all(round2.map(c => window.nexus.send(c.ag.id, c.msgs[1])));
    await until(async () => {
      const list = (await window.nexus.getSnapshot()).agents;
      return round2.every(c => list.find(x => x.id === c.ag.id)?.state === 'idle');
    }, 15000);
    await window.nexus.setChief(created[0].ag.id);
    await wait(500);

    for (const c of created) {
      const cardEl = document.querySelector(`.rv2-feed-card[data-feed-agent="${c.ag.id}"]`);
      const el = cardEl?.querySelector('.rv2-feed-msg');
      const txt = el?.textContent?.trim() ?? '';
      check(txt === c.expect, `${c.name} 卡片顯示符合預期`, `got=${JSON.stringify(txt)}`);
      if (c.expectRole) check(cardEl?.dataset.feedRole === c.expectRole, `${c.name} data-feed-role=${c.expectRole}`, `got=${cardEl?.dataset.feedRole}`);
      check(!txt.includes('`') && !txt.includes('{') && !txt.includes('=>') && !txt.includes('SECRET_BLOCK') && !txt.includes('onlyCode') && !txt.includes('diff --git'), `${c.name} 不含反引號/{/=>/程式碼內容`);
    }

    // PR-E5: 即時送出指令 -> 回覆前顯示淡色「你:」且 aria-label 含「你說:」-> 回覆後前綴消失、換成回覆(深/淺各拍一張「你:」狀態)
    const youTarget = created.find(c => c.name === 'Case-Race1');
    const youSel = `.rv2-feed-card[data-feed-agent="${youTarget.ag.id}"]`;
    // 深色狀態
    delete document.documentElement.dataset.theme;
    await wait(250);
    await window.nexus.send(youTarget.ag.id, '圖片測試\n節點已收到並完成回覆。');
    const beforeDark = await until(() => {
      const c = document.querySelector(youSel);
      return c?.dataset.feedRole === 'user' ? c.querySelector('.rv2-feed-msg') : null;
    }, 2000);
    const youCardDark = document.querySelector(youSel);
    check(!!beforeDark && beforeDark.querySelector('.rv2-feed-you')?.textContent === '你:' && (youCardDark?.getAttribute('aria-label') || '').includes('你說:'), 'PR-E5 深色:回覆前卡片顯示「你:」且 aria-label 含「你說:」', `got=${JSON.stringify(beforeDark?.textContent)}`);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await wait(250);
    await shot('dark-1920x1080-you');
    const afterDark = await until(() => {
      const c = document.querySelector(youSel);
      const m = c?.querySelector('.rv2-feed-msg');
      return c?.dataset.feedRole === 'agent' && m?.textContent?.trim() === '節點已收到並完成回覆。' ? m : null;
    }, 10000);
    check(!!afterDark && !afterDark.querySelector('.rv2-feed-you') && !(document.querySelector(youSel)?.getAttribute('aria-label') || '').includes('你說:'), 'PR-E5 深色:回覆後「你:」消失並顯示回覆文字', `got=${JSON.stringify(afterDark?.textContent)}`);

    // 淺色狀態
    document.documentElement.dataset.theme = 'light';
    await wait(450);
    await window.nexus.send(youTarget.ag.id, '圖片測試\n第二次回覆完成。');
    const beforeLight = await until(() => {
      const c = document.querySelector(youSel);
      return c?.dataset.feedRole === 'user' ? c.querySelector('.rv2-feed-msg') : null;
    }, 2000);
    check(!!beforeLight && beforeLight.querySelector('.rv2-feed-you')?.textContent === '你:', 'PR-E5 淺色:回覆前卡片顯示「你:」', `got=${JSON.stringify(beforeLight?.textContent)}`);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await wait(250);
    await shot('light-1920x1080-you');
    const afterLight = await until(() => {
      const c = document.querySelector(youSel);
      const m = c?.querySelector('.rv2-feed-msg');
      return c?.dataset.feedRole === 'agent' && m?.textContent?.trim() === '第二次回覆完成。' ? m : null;
    }, 10000);
    check(!!afterLight && !afterLight.querySelector('.rv2-feed-you'), 'PR-E5 淺色:回覆後「你:」消失並顯示回覆文字', `got=${JSON.stringify(afterLight?.textContent)}`);
    delete document.documentElement.dataset.theme;
    await wait(300);

    // 供第二階段冷重啟 e2e(同一個 dataDir)驗證重新載入後 10 張卡片全部正確
    console.log('[test] RELOAD_EXPECT', JSON.stringify(created.map(c => ({ id: c.ag.id, name: c.name, expect: c.name === 'Case-Race1' ? '第二次回覆完成。' : c.expect }))));

    // 重新拍一張 1920x1080 深/淺 PR-E3 對話濾除展示截圖
    await shootThemes('1920x1080-codefilter');

    // 保留此 10 個節點與歷史資料給緊接著的冷重啟競態驗證腳本使用!
    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
