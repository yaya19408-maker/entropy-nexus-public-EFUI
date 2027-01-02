// 驗收:超過等候時限仍在執行的交辦有最終上限(連續沒有新輸出就判逾時並註明,等授權另外計),還在佇列裡尚未開跑的交辦不判逾時(src/main/interop.ts 的 prune)。
// 用法:在 app 資料夾執行 node tests/interop-timeout-cap.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NEXUS_INTEROP_WAIT_MS = '200';
process.env.NEXUS_REPORT_MERGE_MS = '0';
delete process.env.NEXUS_INTEROP_STALL_MIN;
delete process.env.NEXUS_INTEROP_APPROVAL_MIN;
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { Interop, REPORT_GRACE_MS, REQUEST_TTL, STALL_MS, APPROVAL_MS, minutesEnv, overdueText } = await import('../src/main/interop.ts');

const dir = mkdtempSync(join(tmpdir(), 'nexus-timeout-cap-'));
const agent = (id, name, state = 'idle') => ({ id, name, backend: 'claude', model: '', cwd: dir, state, permissionMode: 'auto', terminal: false, queued: [] });
const MIN = 60_000;
/** queue:送出時對方在忙,指令進佇列(不開跑) */
function setup({ queue = false } = {}) {
  const chief = agent('chief', '總管', 'working');
  const worker = agent('w1', 'Imare');
  const reports = [], dispatches = [];
  let task = queue ? undefined : 't1';
  const core = {
    snapshot: () => ({ agents: [chief, worker] }),
    knownProjects: async () => [],
    send: async (_id, text, _img, _o, _s, from) => {
      if (queue) worker.queued.push({ id: 'q1', text, images: [], createdAt: Date.now(), source: 'interop', from });
      else worker.state = 'working';
      return true;
    },
    currentTaskId: () => task, recordDispatch: d => dispatches.push({ ...d }), isChief: id => id === 'chief',
    calls: { heldBy: () => null, followUpOpen: () => false },
    requestApproval: async () => 'allow', setMeetings: () => {}, setLinks: () => {},
    deliverReport: (id, text) => reports.push({ id, text }),
  };
  const i = new Interop(join(dir, 'data'));
  i.core = core;
  const ev = e => i.onUpdate({ event: { agentId: 'w1', seq: 0, ts: Date.now(), ...e } });
  return { i, chief, worker, reports, dispatches, ev, setTask: t => { task = t; }, pendingOf: () => [...i.pending.values()].at(-1) };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** 送出一筆已開跑、已超過等候時限的交辦;lastMin 是最後一次有輸出距今幾分鐘 */
async function overdue(ctx, lastMin) {
  await ctx.i['askNode']('chief', 'Imare', '跑很久的工作', '', true);
  const p = ctx.pendingOf();
  ctx.ev({ type: 'state', state: 'working' });
  assert.equal(p.started, true);
  p.createdAt = Date.now() - REQUEST_TTL - 90 * MIN;
  p.lastActivity = Date.now() - lastMin * MIN;
  return p;
}

// 1) 預設值與環境變數
assert.equal(STALL_MS, 60 * MIN, '沒有新輸出的上限預設 60 分鐘');
assert.equal(APPROVAL_MS, 240 * MIN, '等授權的上限預設 240 分鐘');
assert.equal(minutesEnv('15', 60), 15 * MIN);
assert.equal(minutesEnv('0', 60), 0, '0 表示不設上限');
assert.equal(minutesEnv('', 60), 60 * MIN);
assert.equal(minutesEnv('abc', 60), 60 * MIN, '看不懂的值用預設');
assert.equal(minutesEnv('-5', 60), 60 * MIN, '負數用預設');
console.log('[ok] 預設值與環境變數');

// 2) 超過時限、仍在執行但 61 分鐘沒有新輸出:判成逾時並註明原因,分派紀錄記逾時,呼叫者拿到註明的原因
{
  const ctx = setup();
  const p = await overdue(ctx, 61);
  ctx.i['prune']();
  assert.equal(p.status, 'failed');
  assert.match(p.error, /已經 61 分鐘沒有新輸出,判成等候逾時/);
  assert.match(p.error, /節點仍顯示執行中/);
  assert.equal(ctx.dispatches.at(-1).status, 'timeout');
  await assert.rejects(ctx.i['waitReply']('chief', p.id), /沒有完成:超過 30 分鐘的等候時限,而且已經 61 分鐘沒有新輸出/);
  console.log('[ok] 長時間沒有新輸出:判逾時並註明');
}

// 3) 呼叫者沒在等:逾時的原因當成節點回報補送
{
  const ctx = setup();
  const p = await overdue(ctx, 61);
  ctx.chief.state = 'idle';
  ctx.i['prune']();
  await sleep(REPORT_GRACE_MS + 300);
  assert.equal(ctx.reports.length, 1, '補送一次');
  assert.match(ctx.reports[0].text, /沒有新輸出/);
  assert.equal(p.delivered, true);
  console.log('[ok] 逾時原因補送給呼叫者');
}

// 4) 一直有新輸出:超過時限多久都不判逾時;usage 之類的計量事件不算新輸出
{
  const ctx = setup();
  const p = await overdue(ctx, 59);
  ctx.i['prune']();
  assert.equal(p.status, 'running', '59 分鐘還沒到上限');
  assert.equal(p.overdue, true);
  p.lastActivity = Date.now() - 61 * MIN;
  ctx.ev({ type: 'usage', context: { used: 1, max: 2 } });
  ctx.ev({ type: 'note', text: '主控台說明' });
  assert.ok(Date.now() - p.lastActivity > 60 * MIN, 'usage、note 不算新輸出');
  ctx.ev({ type: 'tool', phase: 'start', name: 'Bash', summary: 'npm test' });
  assert.ok(Date.now() - p.lastActivity < 1000, '工具呼叫算新輸出');
  ctx.i['prune']();
  assert.equal(p.status, 'running');
  p.lastActivity = Date.now() - 61 * MIN;
  ctx.ev({ type: 'message', role: 'agent', text: '還在跑' });
  ctx.i['prune']();
  assert.equal(p.status, 'running', '回覆文字算新輸出');
  assert.ok(p.parts.includes('還在跑'));
  console.log('[ok] 有新輸出就不判逾時');
}

// 5) 等授權另外計:等授權期間不算沒有輸出;連續等授權超過 240 分鐘才判逾時
{
  const ctx = setup();
  const p = await overdue(ctx, 61);
  ctx.ev({ type: 'state', state: 'awaiting' });
  ctx.worker.state = 'awaiting';
  p.lastActivity = Date.now() - 200 * MIN;
  p.awaitingSince = Date.now() - 200 * MIN;
  ctx.i['prune']();
  assert.equal(p.status, 'running', '等授權 200 分鐘:還沒到等授權的上限,沒有輸出的時間也不算');
  assert.match(overdueText('Imare', p.id, Date.now() - p.createdAt, true), /仍在執行,不是沒有完成/);
  p.awaitingSince = Date.now() - 241 * MIN;
  ctx.i['prune']();
  assert.equal(p.status, 'failed');
  assert.match(p.error, /等使用者授權超過 240 分鐘,判成等候逾時/);
  console.log('[ok] 等授權另外計,超過上限才判逾時');
}

// 6) 從等授權回來:重新開始算沒有輸出的時間
{
  const ctx = setup();
  const p = await overdue(ctx, 61);
  ctx.ev({ type: 'state', state: 'awaiting' });
  assert.notEqual(p.awaitingSince, undefined);
  p.awaitingSince = Date.now() - 100 * MIN;
  ctx.ev({ type: 'state', state: 'working' });
  assert.equal(p.awaitingSince, undefined);
  ctx.i['prune']();
  assert.equal(p.status, 'running', '授權後剛恢復執行');
  console.log('[ok] 從等授權回來重新計時');
}

// 7) 節點狀態顯示等授權、但沒收到狀態事件(例如升級前就開始等):清理時從當下起算,不當成沒有輸出
{
  const ctx = setup();
  const p = await overdue(ctx, 90);
  ctx.worker.state = 'awaiting';
  ctx.i['prune']();
  assert.equal(p.status, 'running');
  assert.ok(Date.now() - p.awaitingSince < 1000);
  console.log('[ok] 狀態是等授權時從當下起算');
}

// 8) 上限設成 0:不設上限
{
  const ctx = setup();
  ctx.i.stallMs = 0;
  ctx.i.approvalMs = 0;
  const p = await overdue(ctx, 600);
  ctx.i['prune']();
  assert.equal(p.status, 'running', '沒有輸出的上限關掉');
  ctx.worker.state = 'awaiting';
  p.awaitingSince = Date.now() - 6000 * MIN;
  ctx.i['prune']();
  assert.equal(p.status, 'running', '等授權的上限關掉');
  console.log('[ok] 上限設成 0 不判逾時');
}

// 9) 還在佇列裡、尚未開跑:超過時限不判逾時,回覆說明在排隊;開跑後記下任務並照常交還結果
{
  const ctx = setup({ queue: true });
  await ctx.i['askNode']('chief', 'Imare', '排隊的工作', '', true);
  const p = ctx.pendingOf();
  assert.equal(p.queuedId, 'q1', '記下佇列裡那一筆');
  p.createdAt = Date.now() - REQUEST_TTL - 120 * MIN;
  ctx.i['prune']();
  assert.equal(p.status, 'running', '排隊中不判逾時');
  assert.notEqual(p.overdue, true);
  const out = await ctx.i['waitReply']('chief', p.id);
  assert.match(out, /還沒開始執行:這筆交辦在它的佇列裡排隊/);
  assert.ok(!ctx.dispatches.some(d => d.status === 'timeout' || d.status === 'failed'));
  // 佇列送出、開跑
  ctx.worker.queued = [];
  ctx.setTask('t9');
  ctx.worker.state = 'working';
  ctx.ev({ type: 'state', state: 'working' });
  assert.equal(p.started, true);
  assert.equal(p.taskId, 't9', '開跑時記下任務');
  assert.equal(ctx.dispatches.at(-1).taskId, 't9');
  ctx.i['prune']();
  assert.equal(p.status, 'running', '剛開跑:從開跑起算沒有輸出的時間');
  ctx.ev({ type: 'message', role: 'agent', text: '排到了,做完了。' });
  ctx.ev({ type: 'state', state: 'idle' });
  assert.equal(p.status, 'done');
  assert.match(await ctx.i['waitReply']('chief', p.id), /排到了,做完了。/);
  console.log('[ok] 佇列中不判逾時,開跑後照常交還');
}

// 10) 佇列裡的那一筆被搬到別的節點(總管轉交):仍算排隊
{
  const ctx = setup({ queue: true });
  await ctx.i['askNode']('chief', 'Imare', '排隊的工作', '', true);
  const p = ctx.pendingOf();
  ctx.chief.queued = ctx.worker.queued;
  ctx.worker.queued = [];
  p.createdAt = Date.now() - REQUEST_TTL - MIN;
  ctx.i['prune']();
  assert.equal(p.status, 'running');
  console.log('[ok] 佇列搬到別的節點仍算排隊');
}

// 11) 佇列裡的那一筆不見了(被使用者取消)又沒開跑:照舊判成等候逾時
{
  const ctx = setup({ queue: true });
  await ctx.i['askNode']('chief', 'Imare', '排隊的工作', '', true);
  const p = ctx.pendingOf();
  ctx.worker.queued = [];
  p.createdAt = Date.now() - REQUEST_TTL - MIN;
  ctx.i['prune']();
  assert.equal(p.status, 'failed');
  assert.equal(p.error, '等候超過 30 分鐘');
  console.log('[ok] 佇列裡的指令被取消:照舊判逾時');
}

// 12) 有進行中的交辦時定時檢查,沒有人呼叫 wait_reply 也會生效
{
  const ctx = setup();
  await ctx.i['askNode']('chief', 'Imare', '工作', '', true);
  assert.ok(ctx.i['pruneTimer'], '送出交辦後開始定時檢查');
  clearInterval(ctx.i['pruneTimer']);
  console.log('[ok] 定時檢查');
}

rmSync(dir, { recursive: true, force: true });
console.log('\n12 項通過');
process.exit(0);
