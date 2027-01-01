// 驗收:自動調度,額度偏低的節點不接 ask_node,list_nodes 標出來(src/main/interop.ts 的 checkQuota)。
// 用法:在 app 資料夾執行 node tests/interop-quota.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { Interop } = await import('../src/main/interop.ts');

const dir = mkdtempSync(join(tmpdir(), 'nexus-quota-shift-'));
const agent = (id, name, backend, state = 'idle') => ({ id, name, backend, model: '', cwd: dir, state, permissionMode: 'auto', terminal: false });
const chief = agent('chief', '總管', 'claude', 'working');
const low = agent('w1', 'Sirius', 'claude');
const ok = agent('w2', 'Orbit', 'codex');
const busy = agent('w3', 'Hagemi', 'antigravity', 'working');
let sent = [];
const core = {
  snapshot: () => ({ agents: [chief, low, ok, busy] }),
  knownProjects: async () => [],
  send: async id => { sent.push(id); },
  currentTaskId: () => null, recordDispatch: () => {}, isChief: id => id === 'chief',
  calls: { heldBy: () => null, followUpOpen: () => false },
  requestApproval: async () => 'allow', setMeetings: () => {}, setLinks: () => {},
  deliverReport: () => {},
  quotaLow: a => (a.backend === 'claude' ? 'Claude 的5 小時額度剩 15%,低於自動調度門檻 20%' : null),
};
const i = new Interop(join(dir, 'data'));
i.core = core;

await assert.rejects(i['askNode']('chief', 'Sirius', '寫測試', '', true), e => {
  assert.match(e.message, /Sirius」先不接新工作:Claude 的5 小時額度剩 15%/);
  assert.match(e.message, /可以改派給:Orbit/);
  assert.ok(!e.message.includes('Hagemi'), '忙碌中的不列');
  return true;
});
assert.equal(sent.length, 0, '沒有送出');
console.log('[ok] 額度偏低的節點不接 ask_node,列出其他家的待命節點');

await i['askNode']('chief', 'Orbit', '寫測試', '', true);
assert.deepEqual(sent, ['w2']);
console.log('[ok] 額度正常的節點照常接');

const list = await i['listNodes']('chief');
assert.match(list.split('\n').find(l => l.startsWith('- Sirius')), /\| 額度偏低$/);
assert.match(list, /「額度偏低」的節點先不要派新工作:Claude/);
assert.ok(!list.split('\n').find(l => l.includes('Orbit')).includes('額度偏低'));
console.log('[ok] list_nodes 標出額度偏低的節點');

// 開會看額度(門檻 5%):名單裡有偏低的節點整場不開;會議中掉到門檻以下的參與者從那一輪起不發言
{
  const left = new Map([['w2', 0.5], ['w4', 0.5], ['w1', 0.03]]);
  const m1 = agent('w4', 'Vega', 'codex');
  const meetCore = {
    ...core,
    snapshot: () => ({ agents: [chief, low, ok, busy, m1] }),
    quotaLow: (a, minLeft) => { const l = left.get(a.id); if (l === undefined) return null; const lim = minLeft ?? 20; return l * 100 < lim ? `${a.name} 的5 小時額度剩 ${Math.round(l * 100)}%,低於${minLeft !== undefined ? '開會的' : '自動調度'}門檻 ${lim}%` : null; },
    note: () => {}, interrupt: () => {},
  };
  const j = new Interop(join(dir, 'data2'));
  j.core = meetCore;
  sent = [];
  meetCore.send = async id => { sent.push(id); setTimeout(() => { const p = [...j.pending.values()].find(x => x.targetId === id && x.status === 'running'); if (p) { p.parts.push(`${id} 的發言`); j['finish'](p, 'done', ''); } }, 5); };
  await assert.rejects(j['startMeeting']('chief', '匯出流程', ['Sirius', 'Orbit'], 2, false), e => {
    assert.match(e.message, /會議沒有召開:「Sirius」.*剩 3%,低於開會的門檻 5%/);
    assert.match(e.message, /可以換成:Vega/);
    return true;
  });
  assert.equal(sent.length, 0, '沒有送出任何發言');
  console.log('[ok] 開會:名單裡有額度剩不到 5% 的節點時整場不開,列出可以替換的');

  left.set('w1', 0.15);
  const out = j['startMeeting']('chief', '匯出流程', ['Sirius', 'Orbit'], 2, false, '', false);
  // 第一輪 Sirius 剩 15%(高於 5%,照常發言);第一輪結束前把它改成 3%
  for (let k = 0; k < 100 && sent.filter(x => x === 'w2').length < 1; k++) await new Promise(r => setTimeout(r, 10));
  left.set('w1', 0.03);
  const text = await out;
  assert.deepEqual(sent, ['w1', 'w2', 'w2'], '第二輪只送給 Orbit');
  assert.match(text, /額度偏低,第 2 輪起不發言/);
  console.log('[ok] 開會:會議中額度掉到 5% 以下的參與者從那一輪起不發言');
}
// 授權卡等待期間額度下降:允許後、真正交辦前必須重查額度(ask_node 與 start_meeting)
{
  const askCaller = agent('caller', 'AskCaller', 'codex', 'idle');
  askCaller.permissionMode = 'ask';
  const target = agent('t1', 'Target', 'claude', 'idle');
  const alt = agent('t2', 'Alt', 'antigravity', 'idle');
  let lowNow = false;
  const apSent = [];
  const apCore = {
    ...core,
    snapshot: () => ({ agents: [askCaller, target, alt] }),
    send: async id => { apSent.push(id); },
    quotaLow: (a, minLeft) => {
      if (!lowNow || a.id !== 't1') return null;
      const lim = minLeft ?? 20;
      return `Claude 額度剩 3%,低於門檻 ${lim}%`;
    },
    requestApproval: async () => { lowNow = true; return 'allow'; },
    note: () => {}, interrupt: () => {},
  };
  const k = new Interop(join(dir, 'data3'));
  k.core = apCore;
  await assert.rejects(k['askNode']('caller', 'Target', '跑測試', '', true), /先不接新工作.*額度剩 3%/);
  assert.equal(apSent.length, 0, 'ask_node 授權後額度下降不應送出');
  lowNow = false;
  await assert.rejects(k['startMeeting']('caller', '討論', ['Target', 'Alt'], 1, false), /會議沒有召開.*額度剩 3%/);
  assert.equal(apSent.length, 0, 'start_meeting 授權後額度下降不應送出');
  console.log('[ok] 授權卡允許後重查額度:ask_node 與 start_meeting 皆攔截');
}

console.log('\n6 項通過');
process.exit(0);
