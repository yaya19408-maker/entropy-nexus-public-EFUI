// 驗收:list_nodes 的精簡清單與 node / detail 參數(src/main/interop.ts 的 listNodes)。
// 用法:在 app 資料夾執行 node tests/interop-list-nodes.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { Interop } = await import('../src/main/interop.ts');

const dir = mkdtempSync(join(tmpdir(), 'nexus-list-'));
const agent = (id, name, backend, state = 'idle', more = {}) => ({ id, name, backend, model: 'm-1', cwd: dir, state, terminal: false, ...more });
const agents = [
  agent('chief', '總管', 'claude'),
  agent('w1', 'Sirius', 'claude', 'idle', { tags: ['主控/版本控制'] }),
  agent('w2', 'Orbit', 'codex', 'working'),
  agent('w3', 'Vega', 'codex', 'error'),
  agent('s1', 'Nova', 'claude', 'sleeping', { tags: ['主控/UI設計'] }),
  agent('s2', 'Lyra', 'claude', 'sleeping'),
  agent('t1', 'Echo', 'codex', 'idle', { terminal: true }),
  agent('l1', 'Lost', 'codex', 'lost'),
  agent('d1', 'Twin', 'codex'),
  agent('d2', 'twin', 'codex', 'sleeping'),
  agent('sub', 'Child', 'codex', 'idle', { parentId: 'w1' }),
];
const i = new Interop(join(dir, 'data'));
i.core = { snapshot: () => ({ agents }), quotaLow: a => (a.backend === 'claude' ? 'Claude Code 的5 小時額度剩 15%,低於自動調度門檻 20%' : null) };
const call = async args => { const r = await i['rpc']('chief', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_nodes', arguments: args } }); return { text: r.result.content[0].text, error: r.result.isError === true }; };
const lineOf = (text, name) => text.split('\n').find(l => l.startsWith('- ') && l.includes(name));

const { text } = await call({});
for (const hidden of ['工作目錄:', '模型:', 'm-1', '(還沒有)', 'Child', '總管 |', 'id:w1']) assert.ok(!text.includes(hidden), `精簡清單不該有 ${hidden}`);
assert.match(lineOf(text, 'Sirius'), /^- Sirius \| 待命,可呼叫 \| Claude Code \| 專案:.+ \| 標籤:主控\/版本控制 \| 額度偏低$/);
assert.match(lineOf(text, 'Orbit'), /^- Orbit \| 執行中 \| /);
assert.ok(!lineOf(text, 'Orbit').includes('可呼叫') && !lineOf(text, 'Orbit').includes('標籤'));
assert.match(lineOf(text, 'Vega'), /出錯,可呼叫/);
console.log('[ok] 精簡格式:名稱、狀態、後台、專案,有標籤才附');

assert.equal(lineOf(text, 'Nova'), lineOf(text, 'Lyra'), '同後台同專案的休眠節點併成一行');
assert.match(lineOf(text, 'Nova'), /^- 休眠 \| Claude Code \| 專案:.+ \| 節點:Nova〔主控\/UI設計〕\(額度偏低\)、Lyra\(額度偏低\)$/);
assert.match(lineOf(text, 'Echo'), /^- 終端機模式 \| /);
assert.match(lineOf(text, 'Lost'), /^- 失聯 \| /);
console.log('[ok] 休眠、終端機、失聯併行,保留專案與標籤');

assert.equal(text.match(/額度剩 15%/g).length, 1, '相同原因只寫一次');
assert.match(text, /「額度偏低」的節點先不要派新工作:Claude Code 的5 小時額度剩 15%/);
console.log('[ok] 額度偏低:每個節點(含休眠)都標,原因列一次');

assert.match(lineOf(text, 'Twin(id:d1)'), /^- Twin\(id:d1\) \| 待命/);
assert.ok(text.includes('twin(id:d2)'));
const twins = await call({ node: 'TWIN' });
assert.ok(twins.text.includes('id:d1') && twins.text.includes('id:d2'));
console.log('[ok] 同名節點附 id,用名稱查會全部列出');

const one = await call({ node: 'Nova' });
assert.equal(one.text.split('\n').length, 2);
assert.match(one.text, /名稱:Nova \| id:s1 \| 後台:Claude Code \| 模型:m-1 \| 狀態:休眠\(現在不能呼叫\) \| 工作目錄:.+ \| 標籤:主控\/UI設計 \| 額度偏低:.+先不要派新工作/);
assert.match((await call({ node: 's1' })).text, /名稱:Nova/);
const missing = await call({ node: 'Child' });
assert.ok(missing.error && missing.text.includes('找不到節點'), '子代理查不到');
const full = await call({ detail: true });
assert.equal(full.text.split('\n').filter(l => l.startsWith('- 名稱:')).length, 9);
assert.equal((await call({ detail: 'true' })).text, full.text);
assert.equal((await call({ detail: false })).text, text);
console.log('[ok] node / detail 參數');

console.log('\n5 項通過');
process.exit(0);
