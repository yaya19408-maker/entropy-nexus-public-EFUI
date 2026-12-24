// 確定性對話視窗比對截圖:在 release-20261224 與 ring-v2 使用相同假資料與選取狀態擷取 .dialog + .rail,供逐像素比對。
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    await window.nexus.setAutopilot(false);
    document.title = 'SIZE:1280,720';
    await wait(800);
    const cwd = window.__TEST_CWD__; if (!cwd) throw new Error('請用 NEXUS_TEST_CWD 指定暫存工作目錄');
    const snap0 = await window.nexus.getSnapshot();
    const chief = snap0.agents[0];
    if (chief) await window.nexus.setChief(chief.id);
    const target = await window.nexus.createAgent({ backend: 'claude', cwd, name: 'CMP-Target', character: '', model: '', permissionMode: 'auto' });
    await window.nexus.createAgent({ backend: 'codex', cwd, name: 'CMP-Other', character: '', model: '', permissionMode: 'auto' });
    await wait(600);

    // 點選同一個節點打開對話視窗(支援新舊兩種 Ring 版面)
    const sb = document.querySelector('[data-zone-btn="standby"]') || document.querySelector('.ring-seg.z-standby .ring-hit');
    if (sb && sb.getAttribute('aria-pressed') !== 'true') {
      sb.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(450);
    }
    const face = document.querySelector(`[data-agent="${target.id}"] button`) || document.querySelector(`[data-agent="${target.id}"]`);
    if (face) face.click();
    await wait(1400);
    const dlg = document.querySelector('.dialog')?.getBoundingClientRect();
    const rail = document.querySelector('.rail')?.getBoundingClientRect();
    console.log('[test] DIALOG_BOX', JSON.stringify({ dlg, rail }));
    const tag = window.__CMP_TAG__ || 'dialog-cmp';
    document.title = `SHOT:${tag}`;
    await wait(300);
    console.log('[test] DONE', tag);
  } catch (err) {
    console.log('[test] FATAL:', err?.stack || err);
  } finally {
    document.title = 'QUIT';
  }
})();
