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
assert.match(list.split('\n').find(l => l.includes('Sirius')), /額度偏低:.*先不要派新工作/);
assert.ok(!list.split('\n').find(l => l.includes('Orbit')).includes('額度偏低'));
console.log('[ok] list_nodes 標出額度偏低的節點');

console.log('\n3 項通過');
process.exit(0);
