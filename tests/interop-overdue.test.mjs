// 驗收:交辦超過等候時限(30 分鐘)但被呼叫的節點仍在執行時,不判成「沒有完成」,標示仍在執行,做完再送結果(src/main/interop.ts 的 prune)。
// 用法:在 app 資料夾執行 node tests/interop-overdue.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NEXUS_INTEROP_WAIT_MS = '200';
process.env.NEXUS_REPORT_MERGE_MS = '0';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { Interop, REPORT_GRACE_MS, REQUEST_TTL, overdueText } = await import('../src/main/interop.ts');

const dir = mkdtempSync(join(tmpdir(), 'nexus-overdue-'));
const agent = (id, name, state = 'idle') => ({ id, name, backend: 'claude', model: '', cwd: dir, state, permissionMode: 'auto', terminal: false });
function setup() {
  const chief = agent('chief', '總管', 'working');
  const worker = agent('w1', 'Imare');
  const reports = [], dispatches = [];
  let task = 't1';
  const core = {
    snapshot: () => ({ agents: [chief, worker] }),
    knownProjects: async () => [],
    send: async () => { worker.state = 'working'; },
    currentTaskId: () => task, recordDispatch: d => dispatches.push({ ...d }), isChief: id => id === 'chief',
    calls: { heldBy: () => null, followUpOpen: () => false },
    requestApproval: async () => 'allow', setMeetings: () => {}, setLinks: () => {},
    deliverReport: (id, text) => reports.push({ id, text }),
  };
  const i = new Interop(join(dir, 'data'));
  i.core = core;
  return { i, chief, worker, reports, dispatches, setTask: t => { task = t; }, pendingOf: () => [...i.pending.values()].at(-1) };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const agePast = p => { p.createdAt = Date.now() - REQUEST_TTL - 60_000; };

// 1) 超過時限但對方仍在執行:不判失敗,wait_reply 回「仍在執行」,分派紀錄維持進行中;做完後 wait_reply 拿到答覆
{
  const { i, dispatches, pendingOf } = setup();
  await i['askNode']('chief', 'Imare', '跑很久的工作', '', true);
  const p = pendingOf();
  p.started = true;
  agePast(p);
  const out = await i['waitReply']('chief', p.id);
  assert.equal(p.status, 'running', '仍在執行,不判成失敗');
  assert.equal(p.overdue, true, '標示超過時限');
  assert.match(out, /仍在執行,不是沒有完成/);
  assert.doesNotMatch(out, /沒有完成:/);
  assert.ok(!dispatches.some(d => d.status === 'timeout' || d.status === 'failed'), '分派紀錄沒有逾時或失敗');
  p.parts.push('跑完了,全部通過。');
  i['finish'](p, 'done', '');
  assert.match(await i['waitReply']('chief', p.id), /跑完了,全部通過。/, '做完後拿到答覆');
  assert.equal(dispatches.at(-1).status, 'done', '分派紀錄記成完成');
  console.log('[ok] 超過時限仍在執行時標示執行中,做完拿到答覆');
}

// 2) 呼叫者沒有再等:做完時結果當成節點回報補送,不是「沒有完成」
{
  const { i, chief, reports, pendingOf } = setup();
  await i['askNode']('chief', 'Imare', '跑很久的工作', '', true);
  const p = pendingOf();
  p.started = true;
  agePast(p);
  i['prune']();
  assert.equal(p.status, 'running');
  chief.state = 'idle';
  await sleep(REPORT_GRACE_MS + 300);
  assert.equal(reports.length, 0, '還在執行時不送回報');
  p.parts.push('報告寫好了。');
  i['finish'](p, 'done', '');
  await sleep(REPORT_GRACE_MS + 300);
  assert.equal(reports.length, 1, '做完補送一次');
  assert.match(reports[0].text, /已經完成,它的答覆:\n\n報告寫好了。/);
  assert.doesNotMatch(reports[0].text, /沒有完成/);
  console.log('[ok] 做完後補送結果');
}

// 3) 結束很久之後才收尾的交辦:結束後 10 分鐘內 wait_reply 還查得到
{
  const { i, pendingOf } = setup();
  await i['askNode']('chief', 'Imare', '跑很久的工作', '', true);
  const p = pendingOf();
  p.started = true;
  p.createdAt = Date.now() - REQUEST_TTL - 20 * 60_000;
  i['prune']();
  p.parts.push('終於好了。');
  i['finish'](p, 'done', '');
  i['prune']();
  assert.match(await i['waitReply']('chief', p.id), /終於好了。/, '剛結束的不被清掉');
  console.log('[ok] 剛結束的交辦不被清掉');
}

// 4) 對方已經不在執行(待命、休眠、換成別的任務、從沒開始):照舊判成等候逾時
for (const [label, prep] of [
  ['對方已回到待命', ({ worker, p }) => { p.started = true; worker.state = 'idle'; }],
  ['對方在休眠', ({ worker, p }) => { p.started = true; worker.state = 'sleeping'; }],
  ['對方在做別的任務', ({ p, setTask }) => { p.started = true; p.taskId = 't1'; setTask('t2'); }],
  ['對方從沒開始', ({ p }) => { p.started = false; }],
]) {
  const ctx = setup();
  await ctx.i['askNode']('chief', 'Imare', '工作', '', true);
  const p = ctx.pendingOf();
  prep({ ...ctx, p });
  agePast(p);
  ctx.i['prune']();
  assert.equal(p.status, 'failed', label);
  assert.equal(p.error, '等候超過 30 分鐘', label);
  assert.equal(ctx.dispatches.at(-1).status, 'timeout', label);
  console.log(`[ok] ${label}:判成等候逾時`);
}

// 5) 已標成超過時限的交辦,之後對方停了卻沒收到結束事件:下次清理時判成逾時
{
  const { i, worker, pendingOf } = setup();
  await i['askNode']('chief', 'Imare', '工作', '', true);
  const p = pendingOf();
  p.started = true;
  agePast(p);
  i['prune']();
  assert.equal(p.status, 'running');
  worker.state = 'idle';
  i['prune']();
  assert.equal(p.status, 'failed');
  console.log('[ok] 之後不在執行就判成逾時');
}

// 6) 文字:沒超過時限時和原本一樣
assert.equal(overdueText('Imare', 'ab12', 61_000, false), '節點「Imare」還在執行(已經 61 秒)。request_id:ab12\n請呼叫 wait_reply,帶上這個 request_id 繼續等它的答覆。');
assert.match(overdueText('Imare', 'ab12', 31 * 60_000, true), /超過 30 分鐘的等候時限,但它仍在執行/);
console.log('[ok] 文字');

rmSync(dir, { recursive: true, force: true });
console.log('\n10 項通過');
process.exit(0);
