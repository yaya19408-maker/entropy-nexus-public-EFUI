// PR-C 右側雙層半圓左端垂直切齊 e2e 驗證:
// 1. 解析 planning / auth / fault / active 四段 path 左端兩個端點(外圓弧、內圓弧)的 x 座標,
//    斷言每段 |xOuter - xInner| <= 0.5px,且四段左端 x 與總管綠環中心 cx / 上下灰菱形 x 皆對齊(誤差 <= 0.5px)。
// 2. 驗證異常區段展開時引線起點位於 x = cx。
// 3. 拍 1280x720 / 1920x1080 × 深/淺 4 張截圖,並額外拍疊上垂直參考線的圖供特寫裁切檢視。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = `SHOT:${name}`; await wait(550); };
  let seq = 0;
  const realClick = async (x, y, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const parseLeftEdge = (d, side) => {
    // 格式: M xO0,yO0 A r r 0 large 1 xO1,yO1 L xI1,yI1 A r r 0 large 0 xI0,yI0 Z
    const m = /^M([-\d.]+),([-\d.]+)A[-\d.]+\s+[-\d.]+\s+0\s+\d\s+1\s+([-\d.]+),([-\d.]+)L([-\d.]+),([-\d.]+)A[-\d.]+\s+[-\d.]+\s+0\s+\d\s+0\s+([-\d.]+),([-\d.]+)Z$/.exec(d.trim());
    if (!m) return null;
    if (side === 'start') {
      return { outerX: Number(m[1]), outerY: Number(m[2]), innerX: Number(m[7]), innerY: Number(m[8]) };
    }
    return { outerX: Number(m[3]), outerY: Number(m[4]), innerX: Number(m[5]), innerY: Number(m[6]) };
  };

  let passed = 0, failed = 0;
  const check = (ok, name, extra = '') => {
    if (ok) { passed++; console.log('[test] OK:', name, extra ? `(${extra})` : ''); }
    else { failed++; console.log('[test] FAIL:', name, extra); }
  };

  try {
    await window.nexus.setAutopilot(false);
    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄');
    document.title = 'SIZE:1920,1080';
    await wait(800);

    // 清掉多餘預設節點並建一個乾淨場景(1 總管 + 1 異常 + 數個待命)
    const snap0 = await window.nexus.getSnapshot();
    for (const a of snap0.agents.slice(1)) await window.nexus.removeAgent(a.id);
    if (snap0.agents[0]) await window.nexus.setChief(snap0.agents[0].id);
    const mk = (name, backend = 'claude') => window.nexus.createAgent({ name, character: '', model: '', backend, cwd, permissionMode: 'auto' });
    await mk('Plan-1', 'claude');
    await mk('Idle-1', 'claude');
    await mk('Idle-2', 'codex');
    const errA = await mk('Err-1', 'codex');
    await window.nexus.send(errA.id, '〔測試出錯〕');
    for (let i = 0; i < 40; i++) {
      if (Number(document.querySelector('.ring-seg.z-fault')?.dataset.count) === 1) break;
      await wait(150);
    }
    await wait(500);

    // 展開異常與待命,讓截圖與引線驗證都看得到
    const l1 = document.querySelector('.ring-ref-l1');
    const l2 = document.querySelector('.ring-ref-l2');
    const polarPt = (zone, rFrac, degFrac) => {
      const sc = Number(document.querySelector('.ring-v2').dataset.scale);
      const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
      const cx = Number(l2.getAttribute('cx')), cy = Number(l2.getAttribute('cy'));
      const defs = {
        fault:   { rIn: Number(l1.dataset.rin), rOut: Number(l1.dataset.rout), from: 90, to: 180 },
        standby: { rIn: Number(l2.dataset.rin), rOut: Number(l2.dataset.rout), from: 44, to: 136 },
      };
      const d = defs[zone];
      const r = d.rIn + (d.rOut - d.rIn) * rFrac;
      const deg = d.from + 4 + (d.to - d.from - 8) * degFrac;
      const rad = (deg * Math.PI) / 180;
      return { x: cr.left + (cx + r * Math.sin(rad)) * sc, y: cr.top + (cy - r * Math.cos(rad)) * sc };
    };
    const fp = polarPt('fault', 0.5, 0.5);
    const sp = polarPt('standby', 0.5, 0.5);
    await realClick(fp.x, fp.y, 260);
    await realClick(sp.x, sp.y, 260);

    const targets = [
      ['planning', 'start'],
      ['auth', 'start'],
      ['fault', 'end'],
      ['active', 'end'],
    ];

    for (const [w, h] of [[1280, 720], [1920, 1080]]) {
      document.title = `SIZE:${w},${h}`;
      await wait(650);
      const cx = Number(document.querySelector('.ring-ref-l2').getAttribute('cx'));
      const sc = Number(document.querySelector('.ring-v2').dataset.scale);
      const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
      const allXs = [];
      const report = [];
      for (const [z, side] of targets) {
        const pathEl = document.querySelector(`[data-zone-plate="${z}"]`);
        const edge = parseLeftEdge(pathEl.getAttribute('d'), side);
        check(!!edge, `${w}x${h} 解析 ${z} 路徑端點`);
        if (!edge) continue;
        const dx = Math.abs(edge.outerX - edge.innerX) * sc;
        const dcxO = Math.abs(edge.outerX - cx) * sc;
        const dcxI = Math.abs(edge.innerX - cx) * sc;
        check(dx <= 0.5, `${w}x${h} ${z} 左端兩端點 x 垂直對齊(|dx|<=0.5px)`,
          `outerX=${edge.outerX.toFixed(2)} innerX=${edge.innerX.toFixed(2)} cx=${cx.toFixed(2)} |dx|=${dx.toFixed(3)}px`);
        check(dcxO <= 0.5 && dcxI <= 0.5, `${w}x${h} ${z} 左端落在 cx 垂直軸`,
          `dcxO=${dcxO.toFixed(3)}px dcxI=${dcxI.toFixed(3)}px`);
        allXs.push(edge.outerX, edge.innerX);
        report.push({ zone: z, outerX: edge.outerX, innerX: edge.innerX, outerY: edge.outerY, innerY: edge.innerY });
      }
      const spread = (Math.max(...allXs) - Math.min(...allXs)) * sc;
      check(spread <= 0.5, `${w}x${h} 四段左端位於同一條垂直線(spread<=0.5px)`, `spread=${spread.toFixed(3)}px`);

      // 上下灰色菱形 x 座標與 cx 對齊
      const dias = [...document.querySelectorAll('.hub-dia')];
      const topDia = dias[0]?.getBoundingClientRect();
      const botDia = dias[2]?.getBoundingClientRect();
      const cxScreen = cr.left + cx * sc;
      if (topDia && botDia) {
        const td = Math.abs(topDia.left + topDia.width / 2 - cxScreen);
        const bd = Math.abs(botDia.left + botDia.width / 2 - cxScreen);
        check(td <= 0.5 && bd <= 0.5, `${w}x${h} 上下灰菱形中心與左端切口垂直對齊`, `topDiff=${td.toFixed(3)}px botDiff=${bd.toFixed(3)}px`);
      }

      // 異常引線起點 x 對齊 cx
      const faultLead = document.querySelector('.rv2-lead.z-fault path');
      if (faultLead) {
        const mLead = /^M([-\d.]+)[,\s]+([-\d.]+)/.exec(faultLead.getAttribute('d').trim());
        const startX = mLead ? Number(mLead[1]) : NaN;
        const dLead = Math.abs(startX - cx) * sc;
        check(Number.isFinite(startX) && dLead <= 0.5, `${w}x${h} 異常引線起點對齊左端切口`, `leadStartX=${startX.toFixed(2)} cx=${cx.toFixed(2)} diff=${dLead.toFixed(3)}px`);
      }

      // 輸出供特寫裁切使用的螢幕座標
      const minY = Math.min(...report.map(r => Math.min(r.outerY, r.innerY)));
      const maxY = Math.max(...report.map(r => Math.max(r.outerY, r.innerY)));
      console.log(`[test] INFO: CROP ${w}x${h} ` + JSON.stringify({
        cxScreen: Math.round(cxScreen),
        yTop: Math.max(0, Math.round(cr.top + minY * sc - 30)),
        yBot: Math.min(h, Math.round(cr.top + maxY * sc + 30)),
        scale: sc,
        report,
      }));

      for (const th of ['dark', 'light']) {
        if (th === 'light') document.documentElement.dataset.theme = 'light';
        else delete document.documentElement.dataset.theme;
        document.title = `INPUT:|${JSON.stringify({ type: 'move', x: 10, y: 10, n: ++seq })}`;
        await wait(1000);
        await shot(`${th}-${w}x${h}`);
        if (w === 1920 && h === 1080) {
          // 疊一條 1px 半透明紅色垂直參考線在 x = cx 拍參考圖
          const svg = document.querySelector('.ring-svg');
          const ref = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          ref.setAttribute('x1', String(cx));
          ref.setAttribute('x2', String(cx));
          ref.setAttribute('y1', String(minY - 26));
          ref.setAttribute('y2', String(maxY + 26));
          ref.setAttribute('stroke', '#ff2d55');
          ref.setAttribute('stroke-width', '1');
          ref.setAttribute('stroke-dasharray', '4 3');
          ref.setAttribute('opacity', '0.9');
          svg.appendChild(ref);
          await wait(180);
          await shot(`${th}-1920x1080-ref`);
          ref.remove();
        }
      }
    }
    delete document.documentElement.dataset.theme;
    console.log(`[test] SUMMARY: ${passed} 通過 / ${failed} 失敗`);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
    failed++;
  } finally {
    document.title = 'QUIT';
  }
})();
