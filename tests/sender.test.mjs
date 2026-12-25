// 驗收:訊息分層(src/shared/sender.ts、src/renderer/src/feed-text.ts):不是使用者打的指令標出送出者,通知不算任務。
// 用法:在 app 資料夾執行 node tests/sender.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
const { senderOf, isNoticeFrom, legacySender } = await import('../src/shared/sender.ts');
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
console.log('\n4 項通過');
