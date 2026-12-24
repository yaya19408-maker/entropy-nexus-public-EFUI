// PR4 補充:擷取真實雙會議畫面(總管主持 1 場進綠環 + 外部會議 1 場放 MEETING 標籤,同時展開右側區段)
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 60000, step = 150) => { const t0 = Date.now(); while (Date.now() < t0 + ms) { const v = fn(); if (v) return v; await wait(step); } return null; };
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
    await mk('Idle-1', 'claude');
    await mk('Idle-2', 'codex');
    await window.nexus.setChief(chief.id);
    await wait(2600);
    console.log('[test] READY', JSON.stringify({ Chief: chief.id, P1: p1.id, P2: p2.id, Host2: h2.id, Q1: q1.id }));
    const ok = await until(() => document.querySelectorAll('.ring-room-v2').length === 2, 70000, 250);
    if (!ok) { console.log('[test] FAIL: 未等到 2 場會議, 實際:', document.querySelectorAll('.ring-room-v2').length); return; }
    await wait(450);
    const l2 = document.querySelector('.ring-ref-l2'), sc = Number(document.querySelector('.ring-v2').dataset.scale);
    const cr = document.querySelector('.ring-v2-canvas').getBoundingClientRect();
    const r = (Number(l2.dataset.rin) + Number(l2.dataset.rout)) / 2;
    document.title = `INPUT:|${JSON.stringify({ type: 'click', x: Math.round(cr.left + (Number(l2.getAttribute('cx')) + r) * sc), y: Math.round(cr.top + Number(l2.getAttribute('cy')) * sc), n: 1 })}`;
    await wait(450);
    document.title = 'SHOT:meeting-1920x1080-dark';
    await wait(350);
    document.documentElement.dataset.theme = 'light';
    await wait(550);
    document.title = 'SHOT:meeting-1920x1080-light';
    await wait(350);
    delete document.documentElement.dataset.theme;
    console.log('[test] GO 1');
    console.log('[test] MEETING SHOTS DONE');
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
  } finally {
    document.title = 'QUIT';
  }
})();
