// PR1 驗收 e2e:總管圓環左靠(1.56× 頭像、3× 綠環間距)、雙層右半圓、多選 aria-pressed、00 禁用與自動收合、
// 縮放下限 0.75、meetingOnly、淺色深琥珀對比。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let passed = 0, failed = 0;
  let seq = 0;
  const realClickEl = async (el, pause = 160) => {
    const r = el.getBoundingClientRect();
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realClickZone = async (zone, pause = 180) => {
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
    await wait(900);
    const snap = await window.nexus.getSnapshot();
    const cwd = window.__TEST_CWD__; if (!cwd) throw new Error('請用 NEXUS_TEST_CWD 指定暫存工作目錄');
    if (snap.agents[0]) await window.nexus.setChief(snap.agents[0].id);
    // 建幾個待命 + 觸發異常,確保 L1 & L2 都有可點擊區段
    await window.nexus.createAgent({ backend: 'claude', cwd, name: 'PR1-S1', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.createAgent({ backend: 'claude', cwd, name: 'PR1-S2', character: '', model: '', permissionMode: 'auto' });
    const errA = await window.nexus.createAgent({ backend: 'codex', cwd, name: 'PR1-E1', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.send(errA.id, '〔測試出錯〕');
    await wait(1200);

    // 1. 總管圓環左靠與比例
    const stageRect = document.querySelector('.stage').getBoundingClientRect();
    const hub = document.querySelector('.rc-hub-v2').getBoundingClientRect();
    const face = document.querySelector('.ring-core-v2 .rc-face-v2').getBoundingClientRect();
    check(hub.left >= stageRect.left + 8, '綠環完整顯示並留有左邊距', `hub.left=${hub.left.toFixed(1)}`);
    const faceRatio = face.width / 72;
    check(faceRatio >= 1.5 && faceRatio <= 2.0, '總管頭像直徑為基準 1.5–2×', `ratio=${faceRatio.toFixed(2)}`);
    const hubOuter = document.querySelector('.rc-hub-v2 .hub-outer').getBoundingClientRect();
    const gap = hubOuter.width / 2 - face.width / 2;
    check(Math.abs(gap - 102) <= 3, '綠環與頭像間距 = 3× 基準(102px ±3px)', `gap=${gap.toFixed(1)}`);

    // 2. 雙層右半圓幾何
    const l1Ref = document.querySelector('.ring-ref-l1');
    const l2Ref = document.querySelector('.ring-ref-l2');
    check(Number(l1Ref.dataset.rout) < Number(l2Ref.dataset.rin), '雙層半圓: L1 外半徑 < L2 內半徑');
    const l1Zones = [...document.querySelectorAll('.ring-seg-t1')].map(el => el.dataset.zone);
    const l2Zones = [...document.querySelectorAll('.ring-seg-t2')].map(el => el.dataset.zone);
    check(l1Zones.join(',') === 'auth,fault', 'L1 區段順序為 auth,fault', l1Zones.join(','));
    check(l2Zones.join(',') === 'planning,standby,active', 'L2 區段順序為 planning,standby,active', l2Zones.join(','));

    // 3. 多選展開 + 00 禁用 + 鍵盤操作
    const standbyBtn = document.querySelector('[data-zone-btn="standby"]');
    const faultBtn = document.querySelector('[data-zone-btn="fault"]');
    const authBtn = document.querySelector('[data-zone-btn="auth"]');
    const authCount = Number(document.querySelector('.ring-seg.z-auth').dataset.count);
    check(authCount === 0 && authBtn.getAttribute('aria-disabled') === 'true', '00 區段標示 aria-disabled');
    await realClickZone('auth', 120);
    check(authBtn.getAttribute('aria-pressed') === 'false', '00 區段點擊不可展開');

    standbyBtn.focus();
    check(document.activeElement === standbyBtn, '區段按鈕可鍵盤聚焦');
    await realClickZone('standby', 180);
    await realClickZone('fault', 200);
    check(standbyBtn.getAttribute('aria-pressed') === 'true' && faultBtn.getAttribute('aria-pressed') === 'true', '允許多選同時展開(standby + fault)');

    // 4. 三解析度 × 深淺主題:所有半圓、引線與欄位不超出舞台,且不碰總覽列(.dash)或紀錄列(.logbar/.log)
    const authA = await window.nexus.createAgent({ backend: 'antigravity', cwd, name: 'PR1-A1', character: '', model: '', permissionMode: 'ask' });
    await window.nexus.send(authA.id, '〔測試授權〕');
    for (let i = 0; i < 40; i++) {
      const aOk = document.querySelector('[data-zone-btn="auth"]')?.getAttribute('aria-disabled') !== 'true';
      if (aOk) break;
      await wait(150);
    }
    const authBtnNow = document.querySelector('[data-zone-btn="auth"]');
    if (authBtnNow && authBtnNow.getAttribute('aria-disabled') !== 'true' && authBtnNow.getAttribute('aria-pressed') !== 'true') await realClickZone('auth', 350);
    else await wait(350);

    const hits = (a, b) => !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1);
    const clipIssues = [];
    for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1080]]) {
      document.title = `SIZE:${w},${h}`;
      await wait(550);
      const sc = Number(document.querySelector('.ring-v2').dataset.scale);
      if (sc < 0.75 || sc > 1.0) clipIssues.push(`${w}x${h}:scale=${sc}`);
      for (const th of ['dark', 'light']) {
        if (th === 'light') document.documentElement.dataset.theme = 'light';
        else delete document.documentElement.dataset.theme;
        await wait(220);
        const st = document.querySelector('.stage').getBoundingClientRect();
        const dash = document.querySelector('.ops > .dash')?.getBoundingClientRect();
        const logBar = document.querySelector('.ops > .log')?.getBoundingClientRect() || document.querySelector('.logbar')?.getBoundingClientRect();
        const els = [
          ...document.querySelectorAll('.ring-v2 .ring-seg .ring-plate'),
          ...document.querySelectorAll('.rv2-lead path'),
          ...document.querySelectorAll('.ring-v2 [data-col]'),
        ];
        for (const el of els) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const tag = el.closest('[data-zone]')?.dataset.zone || el.closest('[data-lead]')?.dataset.lead || el.dataset.col || el.tagName;
          if (r.left < st.left - 2 || r.right > st.right + 2 || r.top < st.top - 2 || r.bottom > st.bottom + 2) {
            clipIssues.push(`${th} ${w}x${h} out:${tag}(${r.top.toFixed(0)}..${r.bottom.toFixed(0)} vs st ${st.top.toFixed(0)}..${st.bottom.toFixed(0)})`);
          }
          if (dash && hits(r, dash)) clipIssues.push(`${th} ${w}x${h} hit-dash:${tag}`);
          if (logBar && hits(r, logBar)) clipIssues.push(`${th} ${w}x${h} hit-log:${tag}`);
        }
      }
    }
    delete document.documentElement.dataset.theme;
    check(clipIssues.length === 0, '三解析度 × 深淺主題: 半圓/引線/欄位均在舞台內且不碰總覽列與紀錄列', clipIssues.slice(0, 6).join('; '));

    document.title = 'SIZE:1280,720';
    await wait(500);
    const sc1280 = Number(document.querySelector('.ring-v2').dataset.scale);
    check(sc1280 >= 0.75 && sc1280 <= 1.0, '1280×720 縮放 >= 0.75', `scale=${sc1280}`);
    const hub1280 = document.querySelector('.rc-hub-v2').getBoundingClientRect();
    const st1280 = document.querySelector('.stage').getBoundingClientRect();
    check(hub1280.left >= st1280.left && hub1280.bottom <= st1280.bottom + 4, '1280×720 總管圓環未超出視窗', `left=${hub1280.left.toFixed(1)} bottom=${hub1280.bottom.toFixed(1)} stBottom=${st1280.bottom.toFixed(1)}`);

    // 5. 淺色主題深琥珀色對比 >= 3:1
    document.documentElement.dataset.theme = 'light';
    await wait(150);
    const lum = hex => {
      const m = hex.trim().match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
      const c = m ? [1,2,3].map(i => { const v = parseInt(m[i], 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }) : [0,0,0];
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ry = getComputedStyle(document.documentElement).getPropertyValue('--ring-yellow').trim();
    const lbg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    const cr = (Math.max(lum(ry), lum(lbg)) + 0.05) / (Math.min(lum(ry), lum(lbg)) + 0.05);
    check(cr >= 3.0, '淺色主題黃色(--ring-yellow)對比 >= 3:1', `color=${ry} bg=${lbg} ratio=${cr.toFixed(2)}`);
    delete document.documentElement.dataset.theme;

    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
