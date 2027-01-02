// 對話往上捲、載入較舊訊息時的抖動:舊訊息裡的圖片原本延後載入(loading=lazy、沒有預留尺寸),
// 捲到附近才載入並撐高;若那則訊息剛好卡在對話區頂端,圖片撐高後下方內容整段被往下推。
// 1. 畫面上方還沒捲到的舊訊息,圖片要先載好(捲到時高度已經定了)。
// 2. 圖片真的晚到(例如網頁版網路慢)時:三套主題 × 深淺色各做一次,讓圖片訊息卡在頂端、圖片從 1px 換成 800×600,
//    量對話區裡看得到的內容有沒有被推動。
// 假資料模式,由 tests/dialog-scroll-anchor.sh 啟動。測試不發出聲音。
(async () => {
  const log = (...a) => console.log('[test]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const raf = () => new Promise(r => requestAnimationFrame(() => r()));
  let bad = 0;
  const expect = (label, ok, detail = '') => { if (!ok) bad++; log(`${ok ? '通過' : '不符'}:${label}${detail ? ` → ${detail}` : ''}`); };
  try { localStorage.setItem('nexus.muted', '1'); localStorage.setItem('nexus.bootSound', '0'); } catch { /* 沒有 localStorage 就略過 */ }
  try { window.speechSynthesis.speak = () => {}; } catch { /* 沒有語音就略過 */ }
  HTMLMediaElement.prototype.play = function () { this.muted = true; this.volume = 0; return Promise.resolve(); };
  // 等圖片載入(最多 3 秒);圖片有 loading=lazy,要在畫面附近才會載入
  const loaded = img => Promise.race([new Promise(r => { img.addEventListener('load', () => r(true), { once: true }); img.addEventListener('error', () => r(false), { once: true }); }), wait(3000).then(() => false)]);
  const pngUrl = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.fillStyle = '#3a78c8'; g.fillRect(0, 0, w, h); return c.toDataURL('image/png'); };
  const TINY = pngUrl(1, 1), BIG = pngUrl(800, 600);
  const t0 = Date.now();
  try {
    // 關掉示範指令。假資料節點待命時會隨機收到示範指令,示範回合可能停在等授權(awaiting),
    // 之後送的「圖片測試」只會變成插話被丟掉,準備資料一張圖都沒有(量到「0/0 張」)。
    await window.nexus.setAutopilot(false);
    await wait(2500);
    if ((await window.nexus.getSnapshot()).autopilot !== false) throw new Error('沒準備好:關不掉示範指令(autopilot 仍是開的)');
    const a = (await window.nexus.getSnapshot()).agents.find(x => !x.parentId);
    if (!a) throw new Error('沒準備好:找不到要送訊息的節點');
    const who = async () => { const s = await window.nexus.getSnapshot(); return { agent: s.agents.find(x => x.id === a.id), open: s.tasks.some(t => t.agentId === a.id && t.endedAt === null) }; };
    const describe = ({ agent, open }) => !agent ? '節點不見了'
      : `狀態 ${agent.state}${agent.detail ? `(${agent.detail})` : ''}${agent.pendingApproval ? `,等授權「${agent.pendingApproval.summary ?? agent.pendingApproval.tool ?? ''}」` : ''}${agent.pendingQuestion ? ',等回答' : ''}${agent.queued?.length ? `,排隊 ${agent.queued.length} 句` : ''}${open ? ',還有沒結束的任務' : ''}`;
    // ok:可以接受的狀態。開始前的示範回合可能以模擬錯誤收尾(state 是 error,送指令照樣會開新回合),只有開始前接受
    const isIdle = ({ agent, open }, ok = ['idle']) => !!agent && ok.includes(agent.state) && !agent.pendingApproval && !agent.pendingQuestion && !agent.queued?.length && !open;
    // 等節點真的閒置:待命、沒有待授權或待回答、沒有排隊、沒有進行中的任務;30 秒內沒等到就報錯,不往下做
    const idle = async (what, ok) => {
      let s = await who();
      for (let i = 0; i < 60 && !isIdle(s, ok); i++) { await wait(500); s = await who(); }
      if (!isIdle(s, ok)) throw new Error(`沒準備好:${what},「${a.name}」沒有閒置(${describe(s)})`);
    };
    // 關掉示範指令前已經開始的示範回合:停在等授權或等回答就中斷它(這是測試自己的準備,不是受測的行為),再等它回到待命
    {
      let s = await who();
      const ready = ['idle', 'error'];
      for (let i = 0; i < 20 && !isIdle(s, ready) && !s.agent?.pendingApproval && !s.agent?.pendingQuestion; i++) { await wait(500); s = await who(); }
      if (!isIdle(s, ready)) { log(`開始前「${a.name}」沒有閒置(${describe(s)}),先中斷`); await window.nexus.interrupt(a.id); }
      await idle('開始送訊息前', ready);
    }
    const images = async () => (await window.nexus.getHistory(a.id)).filter(e => e.type === 'image').length;
    // 送一句「圖片測試」並確認這個回合真的跑完:送之前閒置、送完回到閒置、紀錄裡多了一張圖
    const sendImageTurn = async (label, text, first = false) => {
      await idle(`送「${label}」前`, first ? ['idle', 'error'] : undefined);
      const n0 = await images();
      await window.nexus.send(a.id, text);
      await wait(400);
      await idle(`「${label}」送出後 30 秒內沒有跑完`);
      const n1 = await images();
      if (n1 !== n0 + 1) throw new Error(`沒準備好:「${label}」送出後圖片訊息從 ${n0} 張變成 ${n1} 張,這個回合沒有照預期跑`);
    };
    const body = Array.from({ length: 30 }, (_, i) => `- 第 ${i + 1} 點:這一行是為了讓對話夠長,可以往上捲。`).join('\n');
    // 「圖片測試」:假資料後台先回一張圖(圖片訊息),再把第二行以後當成回覆
    for (let i = 0; i < 6; i++) await sendImageTurn(`第 ${i + 1} 段`, `圖片測試\n## 第 ${i + 1} 段\n\n${body}`, i === 0);
    const imgPath = (await window.nexus.getHistory(a.id)).find(e => e.type === 'image')?.path;
    if (!imgPath) throw new Error('沒準備好:紀錄裡找不到圖片訊息的檔案路徑');
    // 回覆文字裡內嵌的圖片(Markdown)
    await sendImageTurn('內嵌圖片', `圖片測試\n## 內嵌圖片\n\n![截圖](${imgPath})\n\n${body}`);
    for (let i = 0; i < 2; i++) await sendImageTurn(`結尾 ${i + 1}`, `圖片測試\n## 結尾 ${i + 1}\n\n${body}`);
    log(`準備好假資料,花了 ${Math.round((Date.now() - t0) / 1000)} 秒`);
    window.__nexusSelect(a.id); await wait(2500);
    let el = document.querySelector('.dlg-stream');
    // 切主題包走正式路徑 window.__nexusThemePack(applyThemePack 通知 listener,App 狀態
    // 跟著變,Dialog 立刻換版面)。直接改 data-theme-pack 會繞過 listener,版面要等下一次
    // snapshot rerender 才換(VH 是 portal 到 .shell 的另一棵 DOM),中途量到 rect 0~0
    // (Windows 隱藏桌面 idle-2 仍 5 次過 3 次)。切完再等元素連著、高度正常、連續三次
    // 同一節點才量;判定不變。
    const freshStream = async (what) => {
      let prev = null, steady = 0;
      for (let i = 0; i < 80; i++) {
        const cur = document.querySelector('.dlg-stream');
        const ok = !!cur && cur.isConnected && cur.getBoundingClientRect().height > 100 && cur.children.length > 0;
        steady = ok && cur === prev ? steady + 1 : 0;
        prev = ok ? cur : null;
        if (steady >= 3) { el = cur; return; }
        await wait(150);
      }
      const cur = document.querySelector('.dlg-stream');
      throw new Error(`沒準備好:${what}後對話區沒有穩定下來(元素${cur ? `高 ${Math.round(cur.getBoundingClientRect().height)}px、子元素 ${cur.children.length} 個` : '不存在'})`);
    };
    expect('對話視窗已開', !!el);
    if (!el) throw new Error('找不到對話區');
    {
      // 先捲到底再量。開窗時應該停在最下面,但訊息用 content-visibility:auto,捲過去才換成實際高度,
      // 捲到底之後高度還會再變,停的位置就可能不在底部,上方「離畫面一個高度以上」的訊息一則都沒有(量到「0/0 張」)。
      // 反覆捲到底,直到連續三次量到都在底部、總高度也不再變。
      let last = -1, steady = 0;
      for (let i = 0; i < 100 && steady < 3; i++) {
        el.scrollTop = el.scrollHeight;
        await raf(); await raf(); await wait(100);
        const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
        steady = gap <= 1 && el.scrollHeight === last ? steady + 1 : 0;
        last = el.scrollHeight;
      }
      const gap = Math.round(el.scrollHeight - el.scrollTop - el.clientHeight);
      if (steady < 3) throw new Error(`沒準備好:捲到底沒有穩定下來,離底部 ${gap}px`);
      // 離畫面一個高度以上的舊訊息
      const box = el.getBoundingClientRect();
      const imgs = [...el.querySelectorAll('.md-img')];
      const lost = imgs.filter(i => !i.closest('.dlg-stream > *')).length;
      if (lost) throw new Error(`取不到參考元素:對話區裡有 ${lost} 張圖片找不到所屬的訊息`);
      const far = imgs.filter(i => i.closest('.dlg-stream > *').getBoundingClientRect().bottom < box.top - box.height);
      const done = far.filter(i => i.complete && i.naturalHeight > 0).length;
      expect('畫面上方的舊訊息圖片已先載入', far.length >= 3 && done === far.length, `${done}/${far.length} 張`);
    }
    const items = () => [...el.children];
    const cases = [
      { name: '圖片訊息', find: () => items().filter(k => k.matches('.msg.agent.image')).at(-2) },
      { name: '回覆內嵌圖片', find: () => items().find(k => k.matches('.msg.agent:not(.image)') && k.querySelector('.md-img')) },
    ];
    const root = document.documentElement;
    const pack0 = root.dataset.themePack, theme0 = root.dataset.theme;
    for (const pack of ['ef', 'vh', 'aq']) for (const theme of ['dark', 'light']) {
      if (typeof window.__nexusThemePack !== 'function') throw new Error('沒準備好:找不到正式切主題入口 __nexusThemePack');
      window.__nexusThemePack(pack); root.dataset.theme = theme; await wait(500);
      await freshStream(`切到 ${pack} ${theme}`);
      for (const c of cases) {
        await freshStream(`${pack} ${theme} 量${c.name}前`);
        const item = c.find();
        const img = item?.querySelector('img');
        if (!item || !img) { expect(`找到${c.name}(${pack} ${theme})`, false); continue; }
        // 讓圖片的上緣在對話區頂端上方 10px(這則訊息卡在頂端,往下還看得到其他內容)
        const top = () => el.getBoundingClientRect().top;
        // 切主題後 content-visibility 的實際高度還在變,定位一次不夠(vh dark 量到
        // 「沒有卡在頂端」):反覆校正到圖片上緣穩定在頂端上方 10px、訊息跨著頂端為止。
        const place = async () => {
          for (let i = 0; i < 20; i++) {
            el.scrollTop += img.getBoundingClientRect().top - top() + 10;
            await raf(); await raf(); await wait(120);
            const off = img.getBoundingClientRect().top - top();
            if (Math.abs(off + 10) <= 2 && item.getBoundingClientRect().top < top() && item.getBoundingClientRect().bottom > top()) return;
          }
        };
        await place();
        // 模擬剛載入的舊訊息:圖片還沒到(1px 高)
        const p0 = loaded(img); img.src = TINY; const tinyOk = await p0;
        await place();
        // 量對話區下緣附近看得到的那段文字;下緣可能被任務清單等浮層擋住(aq dark),
        // 從下緣往上找第一個落在對話區內的點,找不到才報錯(判定不變)。
        const box = el.getBoundingClientRect();
        const px = Math.round(box.left + box.width / 2);
        let py = Math.round(box.bottom - 30), ref = document.elementFromPoint(px, py);
        for (let dy = 60; dy <= 240 && (!ref || !el.contains(ref)); dy += 30) { py = Math.round(box.bottom - dy); ref = document.elementFromPoint(px, py); }
        if (!ref) throw new Error(`取不到參考元素:對話區下緣附近 (${px}, ${py}) 沒有元素(${c.name},${pack} ${theme},視窗 ${innerWidth}×${innerHeight},對話區 ${Math.round(box.top)}~${Math.round(box.bottom)})`);
        if (!el.contains(ref)) throw new Error(`取不到參考元素:對話區下緣附近 (${px}, ${py}) 是對話區以外的元素 ${ref.tagName.toLowerCase()}${ref.className ? `.${String(ref.className).split(/\s+/).join('.')}` : ''}(${c.name},${pack} ${theme})`);
        const h0 = item.getBoundingClientRect().height, y0 = ref.getBoundingClientRect().top, st0 = el.scrollTop;
        const straddle = item.getBoundingClientRect().top < top() && item.getBoundingClientRect().bottom > top();
        // 圖片到了
        const p = loaded(img); img.src = BIG; const bigOk = await p;
        let worst = 0;
        for (let f = 0; f < 6; f++) { await raf(); worst = Math.max(worst, Math.abs(ref.getBoundingClientRect().top - y0)); }
        const grew = Math.round(item.getBoundingClientRect().height - h0);
        expect(`${c.name}晚到時下方內容不跳動(${pack} ${theme})`, tinyOk && bigOk && straddle && grew > 100 && worst <= 2,
          `長高 ${grew}px,下方內容位移 ${Math.round(worst)}px,捲動位置 ${Math.round(st0)} → ${Math.round(el.scrollTop)}${straddle ? '' : ',沒有卡在頂端'}${tinyOk && bigOk ? '' : ',圖片沒有載入'}`);
      }
    }
    window.__nexusThemePack(pack0); root.dataset.theme = theme0;
    log(`總共花了 ${Math.round((Date.now() - t0) / 1000)} 秒`);
    log(bad ? `有 ${bad} 項不符` : '全部通過');
  } catch (err) {
    log('失敗', err.message);
  }
  document.title = 'QUIT';
})();
