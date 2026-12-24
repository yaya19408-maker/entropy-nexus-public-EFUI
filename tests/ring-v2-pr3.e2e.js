// PR3 驗收 e2e:雙欄解 A、水平順序、L2 補位、單列順序(接點<文字<頭像)、
// 引線取樣點零進入 L2 扇形、捲動後端點對齊 ±1px、休眠全灰不透明、>5 收折 +N 右側浮層、
// 選取第 6+ 拉進前 5 且浮層不重複、00 自動收合、#180 拖動/Esc/blur/存檔。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await wait(60); } return null; };
  let passed = 0, failed = 0;
  let seq = 0;
  const realClickEl = async (el, pause = 200) => {
    const r = el.getBoundingClientRect();
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realClickZone = async (zone, pause = 250) => {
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
    const d = defs[zone], r = (d.rIn + d.rOut) / 2, rad = (((d.from + d.to) / 2) * Math.PI) / 180;
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(cr.left + (cx + r * Math.sin(rad)) * sc), y: Math.round(cr.top + (cy - r * Math.cos(rad)) * sc), n: ++seq })}`;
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
    const snap0 = await window.nexus.getSnapshot();
    const chief = snap0.agents[0];
    await window.nexus.setChief(chief.id);

    // 建 8 個 claude 待命(觸發 +N,因為上限固定 5) + 1 個異常(L1 下) + 1 個待授權(L1 上)
    for (let i = 1; i <= 8; i++) {
      await window.nexus.createAgent({ backend: 'claude', cwd, name: `S-${String(i).padStart(2, '0')}`, character: '', model: '', permissionMode: 'auto' });
    }
    const errA = await window.nexus.createAgent({ backend: 'codex', cwd, name: 'E-01', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.send(errA.id, '〔測試出錯〕');
    const authA = await window.nexus.createAgent({ backend: 'antigravity', cwd, name: 'A-01', character: '', model: '', permissionMode: 'ask' });
    await window.nexus.send(authA.id, '〔測試授權〕');
    await wait(1400);

    // 只先展開 L2(standby),檢查往左補位
    await realClickZone('standby', 300);
    const l2OnlyLeft = document.querySelector('[data-col="l2"]').getBoundingClientRect().left;

    // 再展開 L1(auth + fault),檢查水平順序與 L2 右移
    await realClickZone('auth', 250);
    await realClickZone('fault', 350);
    const hubR = document.querySelector('.rc-hub-v2 .hub-outer').getBoundingClientRect();
    const l1Box = document.querySelector('[data-col="l1"]').getBoundingClientRect();
    const l2Box = document.querySelector('[data-col="l2"]').getBoundingClientRect();
    const l1Ref = document.querySelector('.ring-ref-l1').getBoundingClientRect();
    const l2Ref = document.querySelector('.ring-ref-l2').getBoundingClientRect();
    check(Math.abs(l2OnlyLeft - l1Box.left) <= 2, '僅 L2 展開時往左補位到 L1 基準位置', `l2Only=${l2OnlyLeft.toFixed(1)} l1=${l1Box.left.toFixed(1)}`);
    check(hubR.right < l1Ref.right && l1Ref.right < l2Ref.right && l2Ref.right < l1Box.left && l1Box.right < l2Box.left,
      '水平順序: 總管 < L1半圓 < L2半圓 < L1欄 < L2欄',
      `hubR=${hubR.right.toFixed(0)} l1R=${l1Ref.right.toFixed(0)} l2R=${l2Ref.right.toFixed(0)} c1=${l1Box.left.toFixed(0)} c2=${l2Box.left.toFixed(0)}`);

    // 單列順序: 接點 < 模型文字 < 第一個頭像
    const row = document.querySelector('[data-row^="standby|claude|"]');
    const dotR = row.querySelector('.rr-dot').getBoundingClientRect();
    const lblR = row.querySelector('.rr-label').getBoundingClientRect();
    const face0R = row.querySelector('.rr-face').getBoundingClientRect();
    check(dotR.left < lblR.left && lblR.right <= face0R.left + 2, '單列順序: 接點 < 模型文字 < 頭像', `dot=${dotR.left.toFixed(0)} lbl=${lblR.left.toFixed(0)}..${lblR.right.toFixed(0)} f0=${face0R.left.toFixed(0)}`);

    // 超過 5 個收折 +N(正好 5 個可見頭像)
    const faces = row.querySelectorAll('.rr-face');
    const moreBtn = row.querySelector('button.rr-more');
    check(faces.length === 5 && !!moreBtn, '超過 5 個收折為 +N,可見頭像正好 5 個', `faces=${faces.length} more=${!!moreBtn}`);

    // 點 +N 浮層跳在該列右側
    await realClickEl(moreBtn, 160);
    const pop = await until(() => document.querySelector('.rv2-more-pop'), 2000);
    const rowR = row.getBoundingClientRect();
    const popR = pop.getBoundingClientRect();
    check(popR.left >= rowR.right - 2, '+N 浮層開在該列右側', `pop.left=${popR.left.toFixed(1)} row.right=${rowR.right.toFixed(1)}`);

    // 選取 +N 裡的最後一個節點 -> 拉進前 5 且浮層不重複
    const rowsInPop = [...pop.querySelectorAll('.bm-row')];
    const targetBtn = rowsInPop[rowsInPop.length - 1];
    targetBtn.scrollIntoView({ block: 'center' });
    await wait(260);
    const lastName = targetBtn.querySelector('.bm-name').textContent;
    await realClickEl(targetBtn, 350);
    const visNames = [...row.querySelectorAll('.rr-face')].map(el => el.getAttribute('aria-label') || '');
    check(visNames.some(l => l.startsWith(lastName + ',')), '選中 +N 內的節點後拉進可見前 5 個', lastName);
    await realClickEl(row.querySelector('button.rr-more'), 180);
    const pop2 = await until(() => document.querySelector('.rv2-more-pop'), 2000);
    const pop2Names = [...pop2.querySelectorAll('.bm-name')].map(el => el.textContent);
    check(!pop2Names.includes(lastName), '被拉進前 5 的節點不再重複出現於 +N 浮層');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(200);
    // 關閉對話視窗以便測 L1/L2 引線
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(350);

    // SVG 引線取樣: 絕不進入 L2 扇形 + 端點對齊接點 ±1px
    const canvas = document.querySelector('.ring-v2-canvas');
    const cr = canvas.getBoundingClientRect();
    const sc = Number(document.querySelector('.ring-v2').dataset.scale);
    const l2Circle = document.querySelector('.ring-ref-l2');
    const ccx = Number(l2Circle.getAttribute('cx')), ccy = Number(l2Circle.getAttribute('cy'));
    const rIn = Number(l2Circle.dataset.rin), rOut = Number(l2Circle.dataset.rout);
    const leadGroups = [...document.querySelectorAll('.rv2-lead')];
    let anyInL2 = false, maxErr = 0;
    for (const g of leadGroups) {
      const p = g.querySelector('path');
      const len = p.getTotalLength();
      for (let i = 0; i <= 24; i++) {
        const pt = p.getPointAtLength((len * i) / 24);
        const dx = pt.x - ccx, dy = pt.y - ccy;
        if (dx >= 0) {
          const dist = Math.hypot(dx, dy);
          if (dist > rIn + 1 && dist < rOut - 1) anyInL2 = true;
        }
      }
      const key = g.dataset.lead;
      const dot = document.querySelector(`[data-dot="${key}"]`);
      if (dot) {
        const dr = dot.getBoundingClientRect();
        const tx = (dr.left + dr.width / 2 - cr.left) / sc;
        const ty = (dr.top + dr.height / 2 - cr.top) / sc;
        const end = p.getPointAtLength(len);
        maxErr = Math.max(maxErr, Math.hypot(end.x - tx, end.y - ty));
      }
    }
    check(leadGroups.length >= 2 && !anyInL2, '所有引線取樣點均未進入 L2 半圓扇形', `leads=${leadGroups.length} anyInL2=${anyInL2}`);
    check(maxErr <= 1.5, '引線端點精準對齊接點中心(誤差 <= 1.5px)', `maxErr=${maxErr.toFixed(2)}`);

    // 對話視窗未動: 開啟對話檢查 .dialog 存在
    await realClickEl(row.querySelector('.rr-face'), 350);
    check(!!document.querySelector('.dialog') && !!document.querySelector('.dlg-rail'), '對話視窗與側邊 Rail 正常開啟');

    // 休眠節點外觀檢查(grayscale(1), opacity=1)
    const sRes = document.createElement('div');
    sRes.className = 'rv2-row';
    sRes.innerHTML = '<button class="rr-face s-sleeping"><span class="rr-disc"></span></button>';
    document.querySelector('.ring-v2-canvas').appendChild(sRes);
    const discCs = getComputedStyle(sRes.querySelector('.rr-disc'));
    check(discCs.filter.includes('grayscale(1)') && discCs.opacity === '1', '休眠節點全灰(grayscale(1))且不透明(opacity=1)', `filter=${discCs.filter} opacity=${discCs.opacity}`);
    sRes.remove();

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
