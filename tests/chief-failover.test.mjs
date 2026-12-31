// 驗收:自動接任的總管出錯換人、interop 非同步回報改報新總管
// 用法:node --experimental-transform-types tests/chief-failover.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NEXUS_FAKE = '1';
process.env.NEXUS_FAKE_NO_ERRORS = '1';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(s==='electron')return{url:'data:text/javascript,export const nativeImage={};export const net={};export const protocol={};export const shell={};export const app={getPath:()=>process.cwd()};',shortCircuit:true};if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
process.env.NEXUS_REPORT_MERGE_MS = '0';
const { Store } = await import('../src/main/store.ts');
const { Core } = await import('../src/main/core.ts');
const { Interop, REPORT_GRACE_MS } = await import('../src/main/interop.ts');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const root = mkdtempSync(join(tmpdir(), 'en-failover-test-'));
const hour = () => Math.floor(Date.now() / 1000) + 3600;
let n = 0;
async function mk(names = ['A', 'B', 'C', 'D', 'E', 'F']) {
  const db = join(root, `d${++n}.db`);
  const c = new Core(new Store(db), () => {});
  await c.init();
  const notes = [];
  c.onNotifyUser = (title, body) => notes.push([title, body]);
  c.setAutopilot(false);
  c.setQuotaShift(20);
  const ids = {};
  for (const [i, name] of names.entries()) ids[name] = (await c.createAgent({ name, character: '', model: '', backend: i ? 'codex' : 'claude', cwd: root, permissionMode: 'auto' })).id;
  await sleep(300);
  const use = (id, used, context) => c.onAdapterEvent(id, { type: 'usage', windows: [{ label: '5 小時', used, resetsAt: hour() }], ...(context ? { context: { used: context, max: 200000 } } : {}) });
  names.slice(1).forEach((name, i) => use(ids[name], 0.1, 100000 - i * 1000));
  const fail = async name => { c.onAdapterEvent(ids[name], { type: 'state', state: 'error', detail: 'boom' }); await sleep(20); };
  const chief = () => c.agents.get(c.snapshotChiefId())?.name;
  const handoff = () => { c.setChief(ids.A); use(ids.A, 0.9); };
  return { c, db, ids, notes, use, fail, chief, handoff, ag: k => c.agents.get(ids[k]) };
}

// 放棄之後節點恢復正常(成功做完一回合),之後出錯且額度低要能再換手
{
  const x = await mk(['A', 'B', 'C']);
  x.handoff(); await x.fail('B'); await x.fail('C');
  const gaveUp = () => x.c.store.getSetting('chiefGaveUp');
  assert.equal(gaveUp(), x.ids.C);
  x.c.onAdapterEvent(x.ids.C, { type: 'state', state: 'idle', detail: '' }); await sleep(20);
  assert.equal(gaveUp(), x.ids.C, '只是回到待命、沒做完任何回合,不算恢復');
  await x.c.send(x.ids.C, '做一件事');
  for (let i = 0; i < 1200 && gaveUp(); i++) { const p = x.ag('C').pendingApproval; if (p) x.c.resolveApproval(x.ids.C, p.requestId, 'allow'); await sleep(20); }
  assert.equal(gaveUp(), '', '做完一回合後解除放棄狀態');
  x.use(x.ids.A, 0.1); x.use(x.ids.C, 0.95); await x.fail('C');
  assert.equal(x.chief(), 'A');
  console.log('[ok] 放棄接手的節點恢復正常後,之後照常換手');
}

// ---- 使用者直接下給總管的指令 ----
// 讓假後台不自己跑完:送出後停在執行中,由測試決定結果
async function mkHeld(names) {
  const x = await mk(names);
  for (const name of names) x.c.sessions.get(x.ids[name]).send = () => {};
  x.busy = async name => { x.c.onAdapterEvent(x.ids[name], { type: 'state', state: 'working', detail: '' }); await sleep(20); };
  x.tell = async (name, text) => { await x.c.send(x.ids[name], text); await x.busy(name); };
  // 這個節點收到(對話裡或佇列裡)幾次含這段字的指令
  x.got = (name, word) => [...x.c.history(x.ids[name]).filter(e => e.type === 'message' && e.role === 'user').map(e => e.text), ...x.ag(name).queued.map(q => q.text)].filter(t => t.includes(word));
  return x;
}

// 做到一半的與還排著的都交給下一位,各一次;連續換手不重複、說明行不疊加;前任恢復後不會再做
{
  const x = await mkHeld(['A', 'B', 'C', 'D']);
  x.handoff();
  await x.tell('B', '把報告寄給大家');
  x.c.enqueue(x.ids.B, '再刪掉舊檔');
  await x.fail('B'); await sleep(50);
  assert.equal(x.chief(), 'C');
  const [first] = x.got('C', '寄給大家');
  assert.match(first, /前任總管「B」未完成的使用者指令;前任可能已經做了一部分,請先查現況/);
  assert.equal(x.got('C', '寄給大家').length, 1);
  assert.equal(x.got('C', '刪掉舊檔').length, 1);
  assert.match(x.got('C', '刪掉舊檔')[0], /還沒開始做/);
  assert.equal(x.ag('B').queued.length, 0, '前任佇列不留,恢復後不會兩邊做');
  await x.busy('C'); await x.fail('C'); await sleep(50);
  assert.equal(x.chief(), 'D');
  for (const word of ['寄給大家', '刪掉舊檔']) assert.equal(x.got('D', word).length, 1, word);
  assert.equal(x.got('D', '寄給大家')[0].match(/\(總管轉交\)/g).length, 1);
  x.c.onAdapterEvent(x.ids.B, { type: 'state', state: 'idle', detail: '' }); await sleep(50);
  assert.equal(x.got('B', '寄給大家').length, 1, '只有當初那一次');
  console.log('[ok] 使用者指令轉給下一位:不重複、不疊說明、前任恢復不重做');
}

// 使用者中斷過的回合不轉,之後回報出錯也一樣
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.handoff();
  await x.tell('B', '把報告寄給大家');
  x.c.sessions.get(x.ids.B).interrupt = () => {};
  x.c.interrupt(x.ids.B);
  await x.fail('B'); await sleep(50);
  assert.equal(x.chief(), 'C');
  assert.equal(x.got('C', '寄給大家').length, 0);
  console.log('[ok] 使用者中斷的回合不轉');
}

// 失聯的前任:指令交出去,同時停掉它的行程
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.handoff();
  await x.tell('B', '把報告寄給大家');
  x.c.onAdapterEvent(x.ids.B, { type: 'state', state: 'lost', detail: '久未回應' }); await sleep(100);
  assert.equal(x.got('C', '寄給大家').length, 1);
  assert.equal(x.c.sessions.has(x.ids.B), false);
  assert.equal(x.ag('B').state, 'sleeping');
  console.log('[ok] 失聯的前任會被停掉,不會回來接著做');
}

// 全部接手失敗:指令留在最後一位的暫停佇列,通知看得到內容
{
  const x = await mkHeld(['A', 'B']);
  x.handoff();
  await x.tell('B', '把報告寄給大家');
  x.c.enqueue(x.ids.B, '再刪掉舊檔');
  await x.fail('B'); await sleep(50);
  assert.equal(x.ag('B').queued.length, 2);
  assert.ok(x.ag('B').queuePaused);
  assert.match(x.ag('B').queued[0].text, /接手失敗[\s\S]*請先查現況[\s\S]*寄給大家/);
  const [title, body] = x.notes.at(-1);
  assert.equal(title, '總管接手失敗');
  assert.match(body, /2 則使用者指令沒完成/);
  assert.match(body, /寄給大家/);
  console.log('[ok] 全部失敗時指令保留並寫進通知');
}

// 失聯又沒人可換:停手之後,就算額度偏低、後來有人合格了也不再轉
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.handoff();
  x.use(x.ids.C, 0.99);
  await x.tell('B', '把報告寄給大家');
  x.c.onAdapterEvent(x.ids.B, { type: 'state', state: 'lost', detail: '久未回應' }); await sleep(100);
  assert.equal(x.ag('B').state, 'sleeping');
  assert.match(x.notes.at(-1)[1], /先喚醒再按「繼續」[\s\S]*寄給大家/);
  const records = x.c.getChiefHandoffs().length;
  x.use(x.ids.B, 0.95); x.use(x.ids.C, 0.1); x.c.watchdogTick(); await sleep(50);
  assert.equal(x.chief(), 'B');
  assert.equal(x.c.getChiefHandoffs().length, records);
  assert.equal(x.got('B', '寄給大家').length, 2);
  assert.equal(x.got('C', '寄給大家').length, 0);
  // 喚醒再按繼續,保留的指令真的會送出
  await x.c.wake(x.ids.B); await sleep(300);
  x.c.resumeQueue(x.ids.B); await sleep(300);
  assert.equal(x.ag('B').queued.length, 0);
  console.log('[ok] 失聯放棄後不再轉交,指令保留,喚醒繼續後送出');
}

// 順序:做到一半的固定排在前任待辦前面(待辦排入時間比那回合開始還早),一手、兩手換人與額度中斷都一樣
for (const [label, quota] of [['出錯', false], ['額度中斷', true]]) {
  const x = await mkHeld(['A', 'B', 'C', 'D']);
  if (quota) x.c.quotaResumeOn = true;
  x.handoff();
  x.ag('B').queuePaused = '暫停';
  x.c.enqueue(x.ids.B, '第一步備份'); await sleep(10);
  x.c.enqueue(x.ids.B, '第二步刪除'); await sleep(10);
  x.c.enqueue(x.ids.B, '第三步回報'); await sleep(10);
  // 接任者先不送出,順序才看得出來
  for (const name of ['C', 'D']) x.ag(name).sleepLock = false;
  const sent = name => x.c.history(x.ids[name]).filter(e => e.type === 'message' && e.role === 'user').map(e => e.text.split('\n').pop());
  const order = name => [...sent(name), ...x.ag(name).queued.map(q => q.text.split('\n').pop())];
  const first = x.ag('B').queued.shift();
  await x.c.send(x.ids.B, first.text); await x.busy('B');
  const hold = name => { x.c.sessions.get(x.ids[name]).send = () => { x.c.onAdapterEvent(x.ids[name], { type: 'state', state: 'working', detail: '' }); }; };
  hold('C'); hold('D');
  const fail = async name => {
    if (quota) x.c.onAdapterEvent(x.ids[name], { type: 'state', state: 'error', detail: 'You have hit your usage limit' });
    else await x.fail(name);
    await sleep(80);
  };
  const want = ['第一步備份', '第二步刪除', '第三步回報'];
  await fail('B');
  assert.equal(x.chief(), 'C');
  assert.deepEqual(order('C'), want, `${label}:一手`);
  await fail('C');
  assert.equal(x.chief(), 'D');
  assert.deepEqual(order('D'), want, `${label}:兩手`);
  console.log(`[ok] ${label}換人一手、兩手後順序不變`);
}

// 做到一半的是總管工作時,一樣排在前任待辦前面
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.handoff();
  x.ag('B').queuePaused = '暫停';
  x.c.deliverReport(x.ids.B, '節點回報:甲做完了'); await sleep(10);
  x.c.enqueue(x.ids.B, '之後寄信'); await sleep(10);
  const report = x.ag('B').queued.shift();
  await x.c.send(x.ids.B, report.text, [], report); await x.busy('B');
  x.c.sessions.get(x.ids.C).send = () => { x.c.onAdapterEvent(x.ids.C, { type: 'state', state: 'working', detail: '' }); };
  await x.fail('B'); await sleep(80);
  const order = [...x.c.history(x.ids.C).filter(e => e.type === 'message' && e.role === 'user').map(e => e.text), ...x.ag('C').queued.map(q => q.text)];
  assert.equal(order.length, 2);
  assert.match(order[0], /甲做完了/);
  assert.match(order[1], /寄信/);
  console.log('[ok] 中斷的總管工作排在前任待辦前面');
}

// 放棄後被使用者中斷的回合不算恢復
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.handoff(); await x.fail('B'); await x.fail('C');
  const gaveUp = () => x.c.store.getSetting('chiefGaveUp');
  await x.tell('C', '試試');
  x.c.sessions.get(x.ids.C).interrupt = () => {};
  x.c.interrupt(x.ids.C);
  x.c.onAdapterEvent(x.ids.C, { type: 'state', state: 'idle', detail: '' }); await sleep(30);
  assert.equal(gaveUp(), x.ids.C);
  await x.tell('C', '再試');
  x.c.onAdapterEvent(x.ids.C, { type: 'state', state: 'idle', detail: '', outcome: 'interrupted' }); await sleep(30);
  assert.equal(gaveUp(), x.ids.C);
  console.log('[ok] 中斷的回合不清掉放棄狀態');
}

// 額度用完中斷、且開了「恢復後自動繼續」:交給下一位一次,前任不再自己接續
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.c.quotaResumeOn = true;
  x.handoff();
  await x.tell('B', '把報告寄給大家');
  x.c.onAdapterEvent(x.ids.B, { type: 'state', state: 'error', detail: 'You have hit your usage limit' }); await sleep(50);
  assert.equal(x.chief(), 'C');
  assert.equal(x.got('C', '寄給大家').length, 1);
  assert.match(x.got('C', '寄給大家')[0], /請先查現況/);
  assert.equal(x.c.quotaResume.get(x.ids.B), undefined);
  console.log('[ok] 額度中斷的使用者指令只交出一次');
}

// 總管在處理節點回報時使用者插話:整回合只交一份
{
  const x = await mkHeld(['A', 'B', 'C']);
  x.handoff();
  x.c.deliverReport(x.ids.B, '節點回報:甲做完了'); await sleep(50); await x.busy('B');
  await x.c.send(x.ids.B, '順便把報告寄給大家'); await sleep(20);
  await x.fail('B'); await sleep(50);
  assert.equal(x.got('C', '寄給大家').length, 1);
  assert.equal(x.got('C', '甲做完了').length, 1);
  assert.equal(x.got('C', '寄給大家')[0], x.got('C', '甲做完了')[0]);
  console.log('[ok] 回報回合裡的插話和回報合成一份交出');
}

// 接任者出錯就換下一位,最多 3 次;用完通知使用者並停手
{
  const x = await mk();
  x.handoff();
  assert.equal(x.chief(), 'B');
  for (const [bad, next] of [['B', 'C'], ['C', 'D'], ['D', 'E']]) { await x.fail(bad); assert.equal(x.chief(), next); }
  await x.fail('E');
  x.c.watchdogTick(); x.use(x.ids.E, 0.95); x.c.watchdogTick(); await sleep(20);
  assert.equal(x.chief(), 'E', '到上限後不再繞,F 不會被叫到');
  assert.equal(x.notes.filter(n => n[0] === '總管接手失敗').length, 1);
  assert.equal(x.c.getChiefHandoffs().at(-1).failed, true);
  console.log('[ok] 出錯換人有上限,全部失敗會通知並記在轉交紀錄');
}

// 沒人可換:同樣通知
{
  const x = await mk(['A', 'B']);
  x.handoff(); await x.fail('B');
  assert.equal(x.chief(), 'B');
  assert.match(x.notes.at(-1)[1], /沒有其他合格的接手節點/);
  console.log('[ok] 沒有下一位時通知使用者');
}

// 喚醒時就失敗
{
  const x = await mk(['A', 'B', 'C']);
  await x.c.sleep(x.ids.B);
  const start = x.c.startSession.bind(x.c);
  x.c.startSession = a => (a.id === x.ids.B ? x.c.onAdapterEvent(a.id, { type: 'state', state: 'error', detail: '起不來' }) : start(a));
  x.handoff(); await sleep(20);
  assert.equal(x.chief(), 'C');
  console.log('[ok] 一起來就出錯也會換人');
}

// 出錯那回合做的是總管工作:交給下一位;做完一回合後的出錯不再換人
{
  const x = await mk(['A', 'B', 'C']);
  x.handoff();
  x.c.deliverReport(x.ids.B, '節點回報:甲做完了');
  await sleep(0); x.c.pump();
  for (let i = 0; i < 200 && x.ag('B').state === 'idle'; i++) await sleep(5);
  await x.fail('B');
  assert.equal(x.chief(), 'C');
  await sleep(200);
  const got = [...x.ag('C').queued.map(q => q.text), ...x.c.history(x.ids.C).filter(e => e.type === 'message' && e.role === 'user').map(e => e.text)].join('\n');
  assert.match(got, /甲做完了/);
  console.log('[ok] 出錯回合的總管工作補給下一位');

  const y = await mk(['A', 'B', 'C']);
  y.handoff();
  await y.c.send(y.ids.B, '你好');
  for (let i = 0; i < 1000 && y.c.failover(); i++) { const p = y.ag('B').pendingApproval; if (p) void y.c.respondApproval(y.ids.B, p.requestId, 'allow'); await sleep(20); }
  assert.equal(y.c.failover(), null, `B 狀態 ${y.ag('B').state}`);
  await y.fail('B');
  assert.equal(y.chief(), 'B');
  console.log('[ok] 成功做完一回合後不再因出錯換人');
}

// 重啟後仍盯著;使用者手動指定就不再盯
{
  const x = await mk(['A', 'B', 'C']);
  x.handoff();
  const c2 = new Core(new Store(x.db), () => {});
  await c2.init();
  assert.equal(c2.failover().id, x.ids.B);
  x.c.setChief(x.ids.C); x.c.setChief(x.ids.B); await x.fail('B');
  assert.equal(x.chief(), 'B');
  console.log('[ok] 盯梢狀態重啟保留;手動指定後不換人');
}

// ask_node 非同步回報:呼叫時是 A、做完時已轉交 → 只報給新總管
{
  const x = await mk(['A', 'B', 'C']);
  const i = new Interop(join(root, 'interop-data'));
  i.core = x.c;
  const noted = [];
  const note = x.c.noteHandover.bind(x.c);
  x.c.noteHandover = id => { noted.push(id); note(id); };
  x.c.setChief(x.ids.A);
  x.ag('A').state = 'working';
  const send = x.c.send.bind(x.c);
  x.c.send = async id => { x.c.agents.get(id).state = 'working'; };
  await i['askNode'](x.ids.A, 'C', '跑測試', '', true);
  const p = [...i.pending.values()].at(-1);
  x.c.send = send;
  x.ag('A').state = 'idle';
  x.use(x.ids.A, 0.9);
  assert.equal(x.chief(), 'B');
  x.ag('B').state = 'working';
  p.parts.push('全部通過。');
  i['finish'](p, 'done', '');
  x.ag('B').state = 'idle';
  const sent = () => [...x.ag('B').queued.map(q => q.text), ...x.c.history(x.ids.B).filter(e => e.type === 'message' && e.role === 'user').map(e => e.text)].join('\n');
  await sleep(REPORT_GRACE_MS + 800);
  assert.match(sent(), /全部通過/);
  assert.equal(x.ag('A').queued.length, 0);
  assert.ok(!x.c.history(x.ids.A).some(e => e.type === 'message' && /全部通過/.test(e.text)));
  assert.deepEqual(noted, [x.ids.A]);
  console.log('[ok] 非同步回報改報新總管,並註明是前任交辦');
}

try { rmSync(root, { recursive: true, force: true }); } catch { /* 資料庫可能還開著 */ }
console.log('\n全部通過');
process.exit(0);
