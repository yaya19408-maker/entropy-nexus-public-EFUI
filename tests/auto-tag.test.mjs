// 驗收:新節點對話滿 5 輪仍無標籤時提醒總管(試用功能,預設關閉)。
// 用法:node --no-warnings tests/auto-tag.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { AUTO_TAG_TURNS, AutoTagTracker, formatAutoTagNotice, isUserTurn, parseAutoTagState, shouldNotifyAutoTag } = await import('../src/main/auto-tag.ts');
const { ChiefNotifier, MAX_PER_HOUR, NOTIFY_LEAD } = await import('../src/main/board-chief.ts');

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const makeAgent = (over = {}) => ({ id: 'n1', name: 'Worker', cwd: 'C:/work/demo', parentId: null, backend: 'claude', state: 'idle', character: '', queued: [], ...over });
const userTask = (over = {}) => ({ source: 'desktop', status: 'done', ...over });

test('預設關閉:開啟前建立的節點不會被追蹤或通知', () => {
  let enabled = false;
  let saved = {};
  const ready = [];
  const t = new AutoTagTracker({ enabled: () => enabled, save: s => { saved = structuredClone(s); }, ready: id => ready.push(id) });
  t.track('old');
  enabled = true;
  const old = makeAgent({ id: 'old' });
  for (let i = 0; i < 6; i++) t.onTurnEnded(old, userTask(), 'chief');
  assert.equal(ready.length, 0);
  assert.equal(saved.old, undefined);
});

test('子代理、總管本身、已有標籤的節點不判定', () => {
  const ready = [];
  const t = new AutoTagTracker({ enabled: () => true, save: () => {}, ready: id => ready.push(id) });
  t.track('sub'); t.track('chief'); t.track('tagged');
  for (let i = 0; i < 6; i++) {
    t.onTurnEnded(makeAgent({ id: 'sub', parentId: 'p1' }), userTask(), 'chief');
    t.onTurnEnded(makeAgent({ id: 'chief' }), userTask(), 'chief');
    t.onTurnEnded(makeAgent({ id: 'tagged', tags: ['proj/role'] }), userTask(), 'chief');
  }
  assert.deepEqual(ready, []);
  assert.equal(shouldNotifyAutoTag(undefined, 'chief'), false);
  assert.equal(shouldNotifyAutoTag(makeAgent({ id: 'a', parentId: 'p' }), 'chief'), false);
  assert.equal(shouldNotifyAutoTag(makeAgent({ id: 'chief' }), 'chief'), false);
  assert.equal(shouldNotifyAutoTag(makeAgent({ id: 'a', tags: ['x/y'] }), 'chief'), false);
  assert.equal(shouldNotifyAutoTag(makeAgent({ id: 'a' }), 'chief'), true);
});

test('只算使用者自己送出且正常結束的回合', () => {
  assert.equal(isUserTurn({ source: 'desktop', status: 'done' }), true);
  assert.equal(isUserTurn({ source: 'remote', status: 'done' }), true);
  assert.equal(isUserTurn({ source: 'call', status: 'done' }), true);
  assert.equal(isUserTurn({ source: undefined, status: 'done' }), true);
  for (const s of ['interop', 'board', 'schedule', 'flow', 'archive', 'case', 'draft', 'autopilot']) {
    assert.equal(isUserTurn({ source: s, status: 'done' }), false, `source=${s}`);
  }
  assert.equal(isUserTurn({ source: 'desktop', status: 'interrupted' }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'failed' }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'done', from: { id: 'c', name: 'C', board: { itemId: 'b1' } } }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'done', from: { id: 'c', name: 'C', flow: { runId: 'r', assignmentId: 'a', stepId: 's' } } }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'done', from: { id: 'c', name: 'C', schedule: { id: 'sc' } } }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'done', from: { id: 'c', name: 'C', resume: true } }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'done', from: { id: 'c', name: 'C', meeting: true } }), false);
  assert.equal(isUserTurn({ source: 'desktop', status: 'done', from: { id: 'report', name: '節點回報' } }), false);

  const ready = [];
  const t = new AutoTagTracker({ enabled: () => true, save: () => {}, ready: id => ready.push(id) });
  t.track('n1');
  const a = makeAgent();
  for (let i = 0; i < 10; i++) t.onTurnEnded(a, userTask({ source: 'interop' }), 'chief');
  for (let i = 0; i < 10; i++) t.onTurnEnded(a, userTask({ status: 'interrupted' }), 'chief');
  for (let i = 0; i < AUTO_TAG_TURNS - 1; i++) t.onTurnEnded(a, userTask(), 'chief');
  assert.equal(ready.length, 0);
  t.onTurnEnded(a, userTask(), 'chief');
  assert.deepEqual(ready, ['n1']);
  // 滿 5 輪後不再重複觸發
  t.onTurnEnded(a, userTask(), 'chief');
  assert.deepEqual(ready, ['n1']);
});

test('重啟後已通知過的節點不重複提醒,未送達的會保留', () => {
  let raw = '';
  const ready1 = [];
  const t1 = new AutoTagTracker({ enabled: () => true, save: s => { raw = JSON.stringify(s); }, ready: id => ready1.push(id) });
  t1.track('n1'); t1.track('n2');
  for (let i = 0; i < AUTO_TAG_TURNS; i++) {
    t1.onTurnEnded(makeAgent({ id: 'n1' }), userTask(), null);
    t1.onTurnEnded(makeAgent({ id: 'n2' }), userTask(), null);
  }
  assert.deepEqual(ready1.sort(), ['n1', 'n2']);
  t1.markNotified('n1');

  const ready2 = [];
  const t2 = new AutoTagTracker({ enabled: () => true, initial: parseAutoTagState(raw), save: s => { raw = JSON.stringify(s); }, ready: id => ready2.push(id) });
  assert.deepEqual(t2.pendingIds(), ['n2']);
  for (let i = 0; i < 5; i++) t2.onTurnEnded(makeAgent({ id: 'n1' }), userTask(), 'chief');
  assert.deepEqual(ready2, []);
  assert.deepEqual(parseAutoTagState('not-json'), {});
});

test('通知文字含名稱與工作目錄,要求用 node_tag,不含對話內容', () => {
  const msg = formatAutoTagNotice({ name: 'Beta', cwd: 'C:/repo/secret-app' });
  assert.ok(msg.includes('Beta'));
  assert.ok(msg.includes('C:/repo/secret-app'));
  assert.ok(msg.includes('node_tag'));
});

test('與 ChiefNotifier 整合:無總管不送也不標已送,指定總管後補送;送出前若已貼標籤則取消', () => {
  let chief = undefined;
  let now = 10_000;
  let held = false;
  const queued = [];
  const timers = [];
  const dropped = [];
  const sent = [];
  let tags = [];
  const tracker = new AutoTagTracker({ enabled: () => true, save: () => {}, ready: () => {} });
  tracker.track('n1');
  for (let i = 0; i < AUTO_TAG_TURNS; i++) tracker.onTurnEnded(makeAgent({ id: 'n1' }), userTask(), null);

  const notifier = new ChiefNotifier({
    chief: () => chief,
    settingsOf: () => ({ mode: 'user', limit: 2, paused: false }),
    enqueue: (id, text) => { queued.push({ id, text }); return `q${queued.length}`; },
    held: () => held,
    notifyUser: () => {},
    now: () => now,
    delayMs: 1000,
    setTimer: fn => { const tok = { fn, cancelled: false }; timers.push(tok); return tok; },
    clearTimer: tok => { tok.cancelled = true; },
  });
  const fire = () => { const live = timers.filter(t => !t.cancelled); timers.length = 0; for (const t of live) t.fn(); };

  notifier.addNotice('autotag:n1', {
    text: formatAutoTagNotice({ name: 'Alpha', cwd: 'C:/work/alpha' }),
    guard: () => shouldNotifyAutoTag(makeAgent({ id: 'n1', tags }), chief?.id ?? null),
    onSent: () => { tracker.markNotified('n1'); sent.push('n1'); },
    onDrop: () => { tracker.clearPending('n1'); dropped.push('n1'); },
  });

  // 沒有總管:不送也不標已送
  fire();
  assert.equal(queued.length, 0);
  assert.equal(sent.length, 0);
  assert.deepEqual(tracker.pendingIds(), ['n1']);

  // 總管忙線/休眠/通話預約中:先累積不送
  chief = makeAgent({ id: 'chief', state: 'working' });
  notifier.tick();
  assert.equal(queued.length, 0);
  chief = makeAgent({ id: 'chief', state: 'sleeping' });
  notifier.tick();
  assert.equal(queued.length, 0);
  chief = makeAgent({ id: 'chief', state: 'idle' });
  held = true;
  notifier.tick();
  assert.equal(queued.length, 0);

  // 釋放後送出,開頭沿用 NOTIFY_LEAD,標記已送
  held = false;
  notifier.tick();
  assert.equal(queued.length, 1);
  assert.ok(queued[0].text.startsWith(NOTIFY_LEAD));
  assert.ok(queued[0].text.includes('Alpha'));
  assert.ok(queued[0].text.includes('C:/work/alpha'));
  assert.ok(!queued[0].text.includes('board_view'), '純提醒不應附白板結尾');
  assert.deepEqual(sent, ['n1']);
  assert.deepEqual(tracker.pendingIds(), []);

  // 通知前已經有標籤:guard 擋下並取消,不送
  tags = ['proj/dev'];
  notifier.addNotice('autotag:n2', {
    text: formatAutoTagNotice({ name: 'Beta', cwd: 'C:/work/beta' }),
    guard: () => shouldNotifyAutoTag(makeAgent({ id: 'n2', tags }), chief?.id ?? null),
    onSent: () => sent.push('n2'),
    onDrop: () => dropped.push('n2'),
  });
  fire();
  assert.equal(queued.length, 1);
  assert.deepEqual(dropped, ['n2']);
});

test('與 ChiefNotifier 整合:超過每小時上限會延後合併,不會遺失', () => {
  const chief = makeAgent({ id: 'chief', state: 'idle' });
  let now = 0;
  const queued = [];
  const timers = [];
  const notifier = new ChiefNotifier({
    chief: () => chief,
    settingsOf: () => ({ mode: 'user', limit: 2, paused: false }),
    enqueue: (id, text) => { queued.push({ id, text }); return `q${queued.length}`; },
    notifyUser: () => {},
    now: () => now,
    delayMs: 10,
    setTimer: fn => { const tok = { fn, cancelled: false }; timers.push(tok); return tok; },
    clearTimer: tok => { tok.cancelled = true; },
  });
  const fire = () => { const live = timers.filter(t => !t.cancelled); timers.length = 0; for (const t of live) t.fn(); };
  for (let i = 0; i < MAX_PER_HOUR + 1; i++) {
    now = i * 1000;
    notifier.addNotice(`autotag:n${i}`, { text: formatAutoTagNotice({ name: `N${i}`, cwd: `C:/w/${i}` }) });
    fire();
  }
  assert.equal(queued.length, MAX_PER_HOUR);
  now = 3600_000;
  fire();
  assert.equal(queued.length, MAX_PER_HOUR + 1);
  assert.ok(queued[queued.length - 1].text.includes(`N${MAX_PER_HOUR}`));
});

for (const [name, fn] of tests) {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
}
console.log(`auto-tag: ${passed}/${tests.length} 通過`);
