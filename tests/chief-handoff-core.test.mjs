// 驗收:總管轉交在 Core 上的行為(工作搬移、手動指定、脈絡保存、接手資格、喚醒、遠端快照)
// 用法:node --experimental-transform-types tests/chief-handoff-core.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NEXUS_FAKE = '1';
process.env.NEXUS_FAKE_NO_ERRORS = '1';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(s==='electron')return{url:'data:text/javascript,export const nativeImage={};export const net={};export const protocol={};export const shell={};export const app={getPath:()=>process.cwd()};',shortCircuit:true};if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { Store } = await import('../src/main/store.ts');
const { Core } = await import('../src/main/core.ts');
const { filterSnapshot } = await import('../src/main/access.ts');
const { ChiefNotifier } = await import('../src/main/board-chief.ts');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const root = mkdtempSync(join(tmpdir(), 'en-handoff-test-'));
const hour = () => Math.floor(Date.now() / 1000) + 3600;
const use = (c, id, used, context) => c.onAdapterEvent(id, { type: 'usage', windows: [{ label: '5 小時', used, resetsAt: hour() }], ...(context ? { context: { used: context, max: 200000 } } : {}) });
let n = 0;
async function mk() {
  const db = join(root, `d${++n}.db`);
  const c = new Core(new Store(db), () => {});
  await c.init();
  c.setAutopilot(false);
  c.setQuotaShift(20);
  const ids = {};
  for (const [name, backend] of [['A', 'claude'], ['B', 'codex'], ['C', 'antigravity']]) ids[name] = (await c.createAgent({ name, character: '', model: '', backend, cwd: root, permissionMode: 'auto' })).id;
  await sleep(300);
  use(c, ids.B, 0.1, 150000);
  use(c, ids.C, 0.1, 1000);
  return { c, db, ids, chief: () => c.agents.get(c.snapshotChiefId())?.name, ag: k => c.agents.get(ids[k]) };
}

// 手動指定偏低的總管:這次偏低期間不轉走,恢復後重新納入
{
  const x = await mk();
  x.c.setChief(x.ids.A); use(x.c, x.ids.A, 0.9);
  assert.equal(x.chief(), 'B');
  x.c.setChief(x.ids.A); x.c.watchdogTick();
  assert.equal(x.chief(), 'A');
  use(x.c, x.ids.A, 0.1); x.c.watchdogTick(); use(x.c, x.ids.A, 0.9);
  assert.equal(x.chief(), 'B');
  console.log('[ok] 手動指定的總管在偏低期間不轉走,恢復後重新納入');
}

// 佇列裡的總管工作、之後的回報搬給新總管;使用者的指令留下
{
  const x = await mk();
  x.c.setChief(x.ids.A);
  x.ag('A').state = 'working';
  x.c.deliverReport(x.ids.A, '節點回報:做完了');
  x.c.enqueue(x.ids.A, '白板有變化', [], 'board', { id: 'board', name: '白板' });
  x.c.enqueue(x.ids.A, '使用者打給 A 的', [], 'desktop');
  x.ag('B').state = 'working';
  x.c.onAdapterEvent(x.ids.A, { type: 'state', state: 'error', detail: '額度用完' });
  use(x.c, x.ids.A, 1);
  await sleep(0);
  assert.equal(x.chief(), 'B');
  assert.deepEqual(x.ag('A').queued.map(q => q.text), ['使用者打給 A 的']);
  assert.equal(x.ag('B').queued.length, 2);
  x.c.deliverReport(x.ids.A, '晚到的回報');
  assert.ok(x.ag('B').queued.some(q => q.text.includes('晚到的回報')));
  assert.equal(x.c.chiefHeir(x.ids.A, Date.now() + 1000), x.ids.A, '卸任後自己交辦的不改報');
  console.log('[ok] 回報與白板通知改歸新總管,使用者指令留在原節點');
}

// 額度中斷的接續改由新總管做
{
  const x = await mk();
  x.c.setQuotaResume(true); x.c.setChief(x.ids.A);
  await x.c.send(x.ids.A, '幫我分派三件事');
  use(x.c, x.ids.A, 1);
  const msg = "You've hit your limit · resets 3pm";
  x.c.onAdapterEvent(x.ids.A, { type: 'error', message: msg });
  x.c.onAdapterEvent(x.ids.A, { type: 'state', state: 'error', detail: msg });
  await sleep(300);
  assert.equal(x.chief(), 'B');
  assert.equal(x.c.quotaResume.list().length, 0);
  const sent = x.c.history(x.ids.B).filter(e => e.type === 'message' && e.role === 'user').map(e => e.text).join('\n');
  assert.match(sent, /總管轉交[\s\S]*幫我分派三件事/);
  console.log('[ok] 中斷的工作交給新總管,原總管不自動接續');
}

// 終止中、已達額度上限、佇列暫停、失聯、鎖定休眠的不接手
for (const [label, spoil] of [
  ['終止中', x => x.c.terminating.add(x.ids.B)],
  ['移除中', x => x.c.removing.add(x.ids.B)],
  ['轉移中', x => x.c.moving.add(x.ids.B)],
  ['額度上限', x => { x.c.setQuotaStop(50); use(x.c, x.ids.B, 0.55); }],
  ['佇列暫停', x => { x.ag('B').queuePaused = '回合出錯'; }],
  ['失聯', x => { x.ag('B').state = 'lost'; }],
  ['鎖定休眠', x => { x.ag('B').state = 'sleeping'; x.ag('B').sleepLock = true; }],
]) {
  const x = await mk();
  x.c.setChief(x.ids.A); spoil(x); use(x.c, x.ids.A, 0.9);
  assert.equal(x.chief(), 'C', label);
}
console.log('[ok] 不能收指令的節點略過,落到下一個');

// 休眠節點接手時喚醒,白板通知送得到
{
  const x = await mk();
  x.c.setChief(x.ids.A);
  await x.c.sleep(x.ids.B);
  assert.equal(x.ag('B').state, 'sleeping');
  use(x.c, x.ids.A, 0.9);
  assert.equal(x.chief(), 'B');
  assert.notEqual(x.ag('B').state, 'sleeping');
  await sleep(1500);
  const got = [];
  const notifier = new ChiefNotifier({ chief: () => x.c.agentById(x.c.snapshotChiefId()), settingsOf: () => ({ paused: false, mode: 'shared' }), enqueue: id => got.push(id), notifyUser: () => {}, setTimer: () => 1, clearTimer: () => {} });
  notifier.addNotice('t', { text: '測試通知' });
  assert.equal(notifier.flush(), true, `新總管狀態 ${x.ag('B').state}`);
  assert.deepEqual(got, [x.ids.B]);
  console.log('[ok] 休眠節點喚醒接手,白板通知送得到');
}

// 脈絡讀數重啟後還在,接手順序不變;受限遠端裝置拿不到轉交紀錄
{
  const x = await mk();
  const c2 = new Core(new Store(x.db), () => {});
  await c2.init();
  assert.equal(c2.agents.get(x.ids.B).context.used, 150000);
  x.c.setChief(x.ids.A); use(x.c, x.ids.A, 0.9);
  const snap = x.c.snapshot();
  assert.equal(snap.chiefHandoffs.length, 1);
  assert.equal('chiefHandoffs' in filterSnapshot(snap, { role: 'viewer', agents: [x.ids.C] }, id => id), false);
  assert.equal('chiefHandoffs' in filterSnapshot(snap, { role: 'operator', agents: null }, id => id), false);
  assert.equal(filterSnapshot(snap, { role: 'full', agents: null }, id => id).chiefHandoffs.length, 1);
  console.log('[ok] 脈絡讀數有保存;非完整角色看不到轉交紀錄');
}

try { rmSync(root, { recursive: true, force: true }); } catch { /* Windows 上資料庫可能還開著 */ }
console.log('\n6 項通過');
process.exit(0);
