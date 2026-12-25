// 驗收:訊息分層(src/shared/sender.ts、src/renderer/src/feed-text.ts):不是使用者打的指令標出送出者,通知不算任務。
// 用法:在 app 資料夾執行 node tests/sender.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
const { senderOf, isNoticeFrom, legacySender, resolveSender } = await import('../src/shared/sender.ts');
const { pickLatestMessage } = await import('../src/renderer/src/feed-text.ts');
const { isWorkTask } = await import('../src/shared/node-stats.ts');

assert.equal(senderOf('desktop'), null);
assert.equal(senderOf('remote'), null);
assert.equal(senderOf('call', { id: 'call', name: '手機通話', call: { callId: 'c' } }), null);
assert.deepEqual(senderOf('board', { id: 'board', name: '白板' }), { name: '白板通知', notice: true });
assert.deepEqual(senderOf('board', { id: 'board', name: '白板', board: { itemId: 'x' } }), { name: '白板' });
assert.deepEqual(senderOf('interop', { id: 'report', name: '節點回報' }), { name: '節點回報', notice: true });
assert.deepEqual(senderOf('interop', { id: 'a1', name: 'Hagemi' }), { name: 'Hagemi' });
assert.deepEqual(senderOf('schedule', { id: 'schedule', name: '排程喚醒', schedule: { id: 's' } }), { name: '排程喚醒' });
assert.deepEqual(senderOf('interop', { id: 'quota-resume', name: '額度恢復自動繼續', resume: true }), { name: '額度恢復' });
console.log('[ok] 依來源判斷送出者');

assert.equal(isNoticeFrom('board', { id: 'board', name: '白板' }), true);
assert.equal(isNoticeFrom('board', { id: 'board', name: '白板', board: { itemId: 'x' } }), false, '白板派的工作是任務');
assert.equal(isNoticeFrom('interop', { id: 'report', name: '通話中沒送出的通知' }), true);
assert.equal(isNoticeFrom('desktop', undefined), false);
assert.equal(isWorkTask({ source: 'board', from: { id: 'board', name: '白板' } }), false, '通知回合不算進統計');
assert.equal(isWorkTask({ source: 'interop', from: { id: 'a1', name: 'Hagemi' } }), true);
console.log('[ok] 通知不算任務');

assert.deepEqual(legacySender('(主控台:白板更新通知。這不是使用者的新指令。)\n以下白板項目有變化:'), { name: '白板通知', notice: true });
assert.deepEqual(legacySender('(主控台:節點回報。這不是使用者的新指令。)\nOrbit 做完了'), { name: '節點回報', notice: true });
assert.deepEqual(legacySender('(主控台:這則指令來自節點「Hagemi」(Antigravity),不是使用者直接下的)\n幫我看'), { name: 'Hagemi' });
assert.equal(legacySender('幫我看一下 (主控台 那個'), null);
console.log('[ok] 舊紀錄依開頭說明判斷');

const ev = (seq, role, text, sender) => ({ type: 'message', role, text, seq, agentId: 'a', ts: seq * 1000, ...(sender ? { sender } : {}) });
let e = pickLatestMessage([ev(1, 'agent', '好'), ev(2, 'user', '(主控台:白板更新通知。這不是使用者的新指令。)\n以下白板項目有變化:\n- #3 做完了')]);
assert.equal(e.isAgent, false); assert.equal(e.sender, '白板通知');
assert.ok(!e.text.includes('主控台'), '摘要拿掉開頭說明');
e = pickLatestMessage([ev(1, 'user', '幫我整理')]);
assert.equal(e.sender, undefined, '使用者自己打的沒有送出者');
e = pickLatestMessage([ev(1, 'user', '跑測試', { name: 'Hagemi' })]);
assert.equal(e.sender, 'Hagemi');
e = pickLatestMessage([ev(1, 'user', '(主控台:這則指令來自節點「Hagemi」(Antigravity · gemini),不是使用者直接下的;你這個回合的答覆會交還給它。)\n\n跑測試', { name: 'Hagemi' })]);
assert.equal(e.text, '跑測試', '開頭說明裡有括號也整段拿掉');
console.log('[ok] 動態牆摘要標出送出者');
// 新紀錄 sender: null 代表使用者自己送的,即使文字以 (主控台 開頭也不誤判、不截掉前綴
for (const tricky of [
  '(主控台測試',
  '(主控台:白板更新通知。這不是使用者的新指令。)\n測試內容',
  '(主控台:節點回報。這不是使用者的新指令。)\n測試內容',
  '(主控台:這則指令來自節點「Hagemi」)\n測試內容',
]) {
  assert.equal(resolveSender({ text: tricky, sender: null }), null, `sender: null 不得誤判: ${tricky}`);
  const r = pickLatestMessage([{ type: 'message', role: 'user', text: tricky, seq: 1, agentId: 'a', ts: 1000, sender: null }]);
  assert.equal(r.isAgent, false);
  assert.equal(r.sender, undefined, `動態牆不得誤判: ${tricky}`);
  assert.ok(r.text.includes('主控台'), `動態牆不得截掉使用者輸入的前綴: ${tricky}`);
}
assert.deepEqual(resolveSender({ text: '(主控台:白板更新通知)', sender: undefined }), { name: '白板通知', notice: true });
assert.deepEqual(resolveSender({ text: '任意文字', sender: { name: 'Hagemi' } }), { name: 'Hagemi' });
console.log('[ok] 使用者輸入 (主控台… 不誤判且不截斷');

// 手機遠端頁複製的規則(remote-page.html):sender: null 不誤判,排隊卡標出非使用者送出者且跳脫 HTML
const { readFileSync } = await import('node:fs');
const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8');
const block = html.slice(html.indexOf('const isNotice ='), html.indexOf('function taskCard'));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const { senderName, queuedSender } = new Function('esc', `${block}\nreturn { senderName, queuedSender };`)(esc);
assert.equal(senderName({ text: '(主控台:白板更新通知)', sender: null }), '');
assert.equal(senderName({ text: '(主控台:白板更新通知)' }), '白板通知');
assert.equal(senderName({ text: '跑測試', sender: { name: 'Hagemi' } }), 'Hagemi');
assert.equal(queuedSender({ source: 'desktop' }), '');
assert.equal(queuedSender({ source: 'interop', from: { id: 'a1', name: 'Hagemi' } }), 'Hagemi');
assert.equal(queuedSender({ source: 'board', from: { id: 'board', name: '白板', board: { itemId: 'x' } } }), '白板');
assert.equal(queuedSender({ source: 'schedule', from: { id: 'schedule', name: '排程喚醒', schedule: { id: 's' } } }), '排程喚醒');
assert.equal(queuedSender({ source: 'interop', from: { id: 'r', name: '額度', resume: true } }), '額度恢復');
assert.equal(queuedSender({ source: 'interop', from: { id: 'm', name: '會議', meeting: true } }), '會議');
console.log('[ok] 手機遠端頁 senderName 與 queuedSender');

console.log('\n6 項通過');
