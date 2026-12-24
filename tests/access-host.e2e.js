(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(1200);
  await window.nexus.setAutopilot(false);
  await window.nexus.remoteSet({ enabled: true });
  await wait(300);
  await window.nexus.remotePairAccess({ role: 'full', agents: null });
  await window.nexus.remoteNewCode();
  await wait(200);
  const st0 = await window.nexus.remoteStatus();
  const code = st0.pairCode;
  const port = st0.port;
  const snap = await window.nexus.getSnapshot();
  const A = snap.agents.find(a => !a.parentId).id;
  console.log(`[test] REMOTE_READY port=${port} code=${code} A=${A}`);
  // Wait until access-remote.mjs finishes (sends marker message or timeout 45s)
  for (let i = 0; i < 90; i++) {
    await wait(500);
    const h = await window.nexus.getHistory(A);
    if (h.some(e => e.type === 'message' && typeof e.text === 'string' && e.text.includes('瀏覽器檢查完成'))) {
      console.log('[test] ACCESS_DONE');
      break;
    }
  }
  await window.nexus.remoteSet({ enabled: false });
  document.title = 'QUIT';
})();
