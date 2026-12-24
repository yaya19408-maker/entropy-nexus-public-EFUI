// PR-B 系統字型驗收 e2e:檢查 EN Sans / EN Num / EN Mono 之 @font-face、document.fonts.check、
// canvas measureText 實際渲染比對(確認命中系統字型而非退回字型)、對話視窗繼承情況、溢出檢查與深淺雙解析度截圖。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async name => { document.title = `SHOT:${name}`; await wait(500); };
  let seq = 0;
  const realClick = async (x, y, pause = 200) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(x), y: Math.round(y), n: ++seq })}`;
    if (pause > 0) await wait(pause);
  };
  const realKey = async (key, pause = 220) => {
    document.title = `INPUT:|${JSON.stringify({ type: 'key', key, n: ++seq })}`;
    if (pause > 0) await wait(pause);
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
    const cwd = window.__TEST_CWD__;
    if (!cwd) throw new Error('必須透過 NEXUS_TEST_CWD 提供暫存工作目錄');
    document.title = 'SIZE:1920,1080';
    await wait(800);

    // 1. 檢查 @font-face 宣告與載入狀態(禁止宣告 EN Sans Thin/100)
    const spec = [
      ['EN Sans', ['400', '500', '700', '900']],
      ['EN Num',  ['400', '500', '600', '700']],
      ['EN Mono', ['400', '700']],
    ];
    for (const [fam, weights] of spec) {
      for (const w of weights) {
        const desc = `${w} 16px "${fam}"`;
        const loaded = await document.fonts.load(desc, fam === 'EN Sans' ? 'Entropy 規劃' : fam === 'EN Num' ? '0123456789%' : 'src/core.ts');
        const okCheck = document.fonts.check(desc);
        const statuses = loaded.map(f => `${f.family}:${f.weight}:${f.status}`).join(',');
        check(okCheck && loaded.some(f => f.family.replace(/['"]/g, '') === fam && String(f.weight) === w && f.status === 'loaded'),
          `字型載入 ${desc}`, statuses || 'none');
      }
    }
    const sansThin = [...document.fonts].filter(f => f.family.replace(/['"]/g, '') === 'EN Sans' && Number(f.weight) <= 200);
    check(sansThin.length === 0, 'EN Sans 未宣告 Thin 字重', `count=${sansThin.length}`);

    // 2. Canvas measureText 寬度比對:確認實際渲染命中系統字型而非退回字型
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    const widthOf = (font, text) => { ctx.font = font; return ctx.measureText(text).width; };
    const wSans = widthOf('700 24px "EN Sans"', 'ENTROPY NEXUS 規劃待命');
    const wSansFb = widthOf('700 24px "Segoe UI"', 'ENTROPY NEXUS 規劃待命');
    const wSansJh = widthOf('700 24px "Microsoft JhengHei"', 'ENTROPY NEXUS 規劃待命');
    check(Math.abs(wSans - wSansFb) > 0.5 && Math.abs(wSans - wSansJh) > 0.5,
      'EN Sans 寬度不同於退回字型(Segoe UI / 微軟正黑體)',
      `EN=${wSans.toFixed(2)} Segoe=${wSansFb.toFixed(2)} JhengHei=${wSansJh.toFixed(2)}`);

    const wNum = widthOf('700 24px "EN Num"', '0123456789%');
    const wNumFb = widthOf('700 24px "Saira Variable"', '0123456789%');
    const wNumSans = widthOf('700 24px sans-serif', '0123456789%');
    check(Math.abs(wNum - wNumFb) > 0.5 && Math.abs(wNum - wNumSans) > 0.5,
      'EN Num(Novecento wide)寬度明顯不同於退回字型(Saira Variable / sans-serif)',
      `EN=${wNum.toFixed(2)} Saira=${wNumFb.toFixed(2)} sans=${wNumSans.toFixed(2)}`);

    const wMono = widthOf('400 20px "EN Mono"', 'src/renderer/src/Ring.tsx');
    const wMonoFb = widthOf('400 20px "Cascadia Mono"', 'src/renderer/src/Ring.tsx');
    const wMonoDef = widthOf('400 20px monospace', 'src/renderer/src/Ring.tsx');
    check(Math.abs(wMono - wMonoFb) > 0.5 && Math.abs(wMono - wMonoDef) > 0.5,
      'EN Mono(Iosevka)寬度明顯不同於退回字型(Cascadia Mono / monospace)',
      `EN=${wMono.toFixed(2)} Cascadia=${wMonoFb.toFixed(2)} mono=${wMonoDef.toFixed(2)}`);

    // 3. 建立節點以驗收圓環、數字、+N、用量百分比與對話視窗
    const snap0 = await window.nexus.getSnapshot();
    const mk = (name, backend = 'claude', model = '') => window.nexus.createAgent({ name, character: '', model, backend, cwd, permissionMode: 'auto' });
    const chief = await mk('Chief-F', 'claude', 'opus');
    await window.nexus.setChief(chief.id);
    for (let i = 1; i <= 7; i++) await mk(`Node-S${i}`, 'claude', 'sonnet');
    const errA = await mk('Node-E1', 'codex', '');
    await window.nexus.send(errA.id, '〔測試用量:{"windows":[{"label":"5小時","used":0.01,"resetsAt":1800000000}]}〕');
    await wait(600);
    await window.nexus.send(errA.id, '〔測試出錯〕');
    for (let i = 0; i < 40; i++) {
      if (Number(document.querySelector('.ring-seg.z-fault')?.dataset.count) === 1) break;
      await wait(150);
    }
    await wait(500);

    // 展開 standby 與 fault
    const sbPt = polarPt('standby', 0.5, 0.5);
    const ftPt = polarPt('fault', 0.5, 0.5);
    await realClick(sbPt.x, sbPt.y, 260);
    await realClick(ftPt.x, ftPt.y, 260);

    // 4. getComputedStyle 檢查
    const ff = sel => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontFamily : '(missing)'; };
    console.log('[test] INFO: computed fontFamily',
      JSON.stringify({
        navTitle: ff('.nav-item b'),
        ringZh: ff('.ring-seg.z-standby .ring-zh'),
        ringN: ff('.ring-seg.z-standby .ring-n'),
        dsB: ff('.ops > .dash .ds b'),
        dqPct: ff('.ops > .dash .dq-pct'),
        logTime: ff('.ops > .log .log-line time'),
        rrMore: ff('.shell .rr-more'),
        secHeadSpan: ff('.rv2-sec-head span'),
      }));
    const brand = document.querySelector('.topbar .brand');
    const brandIcon = document.querySelector('.topbar .brand .brand-icon');
    const brandWm = document.querySelector('.topbar .brand .brand-wordmark');
    const bWmRect = brandWm?.getBoundingClientRect();
    check(!!brand && brand.getAttribute('aria-label') === 'Entropy Nexus' && !!brandIcon && !!brandWm && !!bWmRect && bWmRect.width >= 100 && bWmRect.height >= 10, '左上角 SVG 字標存在且可讀(.brand-icon + .brand-wordmark)', bWmRect ? `${Math.round(bWmRect.width)}x${Math.round(bWmRect.height)} color=${getComputedStyle(brandWm).color}` : 'missing');
    check(ff('.nav-item b').includes('EN Sans'), '.nav-item b 使用 EN Sans', ff('.nav-item b'));
    check(ff('.ring-seg.z-standby .ring-zh').includes('EN Sans'), '.ring-zh 使用 EN Sans', ff('.ring-seg.z-standby .ring-zh'));
    check(ff('.ring-seg.z-standby .ring-n').includes('EN Num'), '.ring-n 使用 EN Num', ff('.ring-seg.z-standby .ring-n'));
    check(ff('.ops > .dash .ds b').includes('EN Num'), '.ds b 使用 EN Num', ff('.ops > .dash .ds b'));
    check(ff('.shell .rr-more').includes('EN Num'), '.rr-more 使用 EN Num', ff('.shell .rr-more'));
    const codeProbe = document.createElement('code');
    document.body.appendChild(codeProbe);
    const codeFF = getComputedStyle(codeProbe).fontFamily;
    codeProbe.remove();
    check(codeFF.includes('EN Mono'), '<code> 使用 EN Mono', codeFF);

    // 檢查對話視窗繼承字型(只回報,不改動 Dialog.tsx)
    const faceR = document.querySelector('.ring-row[data-zone="standby"] .rr-face').getBoundingClientRect();
    await realClick(faceR.left + faceR.width / 2, faceR.top + faceR.height / 2, 320);
    if (document.querySelector('.dialog')) {
      console.log('[test] INFO: dialog inherited fontFamily', JSON.stringify({
        dialog: ff('.dialog'),
        textarea: ff('.dlg-input textarea'),
        path: ff('.dlg-id .path'),
        state: ff('.dlg-state'),
        eyebrow: ff('.dlg-eyebrow'),
      }));
      await realKey('Escape', 240);
    }

    // 5. 深淺雙主題 × 1280×720 / 1920×1080 截圖與溢出檢查
    for (const [w, h] of [[1280, 720], [1920, 1080]]) {
      document.title = `SIZE:${w},${h}`;
      await wait(550);
      for (const th of ['dark', 'light']) {
        if (th === 'light') document.documentElement.dataset.theme = 'light';
        else delete document.documentElement.dataset.theme;
        document.title = `INPUT:|${JSON.stringify({ type: 'move', x: 10, y: 10, n: ++seq })}`;
        await wait(1100);
        const tag = `${th}-${w}x${h}`;

        // 檢查常見元件文字溢出 / 截斷
        const issues = [];
        for (const [label, sel] of [
          ['nav-item-b', '.nav-item b'],
          ['dq-pct', '.ops > .dash .dq-pct'],
          ['ds', '.ops > .dash .ds'],
          ['rr-more', '.shell .rr-more'],
          ['rv2-sec-head', '.rv2-sec-head'],
          ['limit-btn', '.shell .topbar .limit-btn'],
        ]) {
          for (const el of document.querySelectorAll(sel)) {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            if (el.getBoundingClientRect().width === 0) continue;
            if (el.scrollWidth > el.clientWidth + 2) {
              issues.push(`${label}("${el.textContent?.trim()}" sw=${el.scrollWidth}>cw=${el.clientWidth})`);
            }
          }
        }
        // 檢查所有 .ring-n SVG 文字是否留在其 .ring-plate bbox 內
        for (const seg of document.querySelectorAll('.ring-seg')) {
          const plate = seg.querySelector('.ring-plate');
          const num = seg.querySelector('.ring-n');
          if (!plate || !num) continue;
          const pr = plate.getBoundingClientRect();
          const nr = num.getBoundingClientRect();
          if (nr.left < pr.left - 1 || nr.right > pr.right + 1 || nr.top < pr.top - 1 || nr.bottom > pr.bottom + 1) {
            issues.push(`ring-n(${seg.dataset.count} num=${Math.round(nr.left)},${Math.round(nr.top)}-${Math.round(nr.right)},${Math.round(nr.bottom)} plate=${Math.round(pr.left)},${Math.round(pr.top)}-${Math.round(pr.right)},${Math.round(pr.bottom)})`);
          }
        }
        check(issues.length === 0, `${tag} 無字型溢出或截斷`, issues.join(' | '));
        await shot(tag);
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
