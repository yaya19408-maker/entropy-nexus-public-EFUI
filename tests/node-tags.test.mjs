// 驗收:節點標籤「專案簡稱/職責」(src/shared/node-tags.ts、src/main/interop.ts 的 node_tag)。
// 用法:在 app 資料夾執行 node tests/node-tags.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { normalizeTag, normalizeTags, projectChips, projectSlot, tagChips, tagMatches, updateProjectOrder, visibleCardTags } = await import('../src/shared/node-tags.ts');
const { Interop } = await import('../src/main/interop.ts');

assert.deepEqual(normalizeTag(' 主控 / 版本控制 '), { tag: '主控/版本控制' });
assert.deepEqual(normalizeTag('主控／UI設計'), { tag: '主控/UI設計' });
assert.match(normalizeTag('版本控制').error, /專案簡稱\/職責/);
assert.match(normalizeTag('主控/一二三四五六七八九十一').error, /職責太長/);
assert.deepEqual(normalizeTags(['主控/版本控制', '主控/版本控制', '主控/更新驗收']), ['主控/版本控制', '主控/更新驗收']);
assert.deepEqual(normalizeTags('主控/UI設計、主控/更新驗收'), ['主控/UI設計', '主控/更新驗收']);
assert.deepEqual(normalizeTags('主控/版本控制，主控/UI設計'), ['主控/版本控制', '主控/UI設計'], '全形逗號也能分開(驗收第 4 項)');
assert.throws(() => normalizeTags(['a/b', 'c/d', 'e/f', 'g/h']), /最多 3 個/);
assert.deepEqual(normalizeTags([]), []);
console.log('[ok] 標籤格式整理');

const dir = mkdtempSync(join(tmpdir(), 'nexus-tags-'));
const agent = (id, name) => ({ id, name, backend: 'claude', model: '', cwd: dir, state: 'idle', permissionMode: 'auto', terminal: false });
const chief = agent('chief', 'Hestia'), w = agent('w1', 'Orbit');
const set = [];
const core = {
  snapshot: () => ({ agents: [chief, w] }), isChief: id => id === 'chief', calls: { heldBy: () => null },
  setNodeTags: (id, raw) => { const a = [chief, w].find(x => x.id === id); a.tags = normalizeTags(raw); set.push([id, a.tags]); return a; },
};
const i = new Interop(join(dir, 'data'));
i.core = core;
const call = async (who, args) => { const r = await i['rpc'](who, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'node_tag', arguments: args } }); return { text: r.result.content[0].text, error: r.result.isError === true }; };
let r = await call('w1', { node: 'Hestia', tags: ['主控/版本控制'] });
assert.equal(r.error, true); assert.match(r.text, /只有總管/);
r = await call('chief', { node: 'Orbit', tags: ['主控/版本控制'] });
assert.equal(r.error, false); assert.match(r.text, /Orbit」的標籤設成:主控\/版本控制/);
r = await call('chief', { node: 'Hestia', tags: ['主控/總管調度'] });
assert.match(r.text, /畫面暫不顯示/);
r = await call('chief', { node: 'Orbit', tags: ['不對'] });
assert.equal(r.error, true); assert.match(r.text, /專案簡稱\/職責/);
assert.deepEqual(set, [['w1', ['主控/版本控制']], ['chief', ['主控/總管調度']]]);
const list = await i['listNodes']('chief');
assert.match(list, /Orbit.*標籤:主控\/版本控制/);
console.log('[ok] node_tag 只限總管,可以貼自己;list_nodes 顯示標籤');
{
  const ag = [
    { id: 'h', parentId: null, tags: ['主控/總管調度'] },
    { id: 'o', parentId: null, tags: ['主控/版本控制', 'NX/測試'] },
    { id: 'g', parentId: null, tags: ['主控/UI設計'] },
    { id: 's', parentId: null },
    { id: 'sub', parentId: 'o' },
  ];
  const chips = tagChips(ag, 'h');
  assert.deepEqual(chips.map(c => `${c.key}:${c.count}`), ['主控:2', '主控/版本控制:1', '主控/UI設計:1', 'NX:1'], '總管的標籤不列;依 zh-Hant 排序');
  const byId = new Map(ag.map(a => [a.id, a]));
  assert.equal(tagMatches(ag[1], '主控', byId), true);
  assert.equal(tagMatches(ag[2], '主控/版本控制', byId), false);
  assert.equal(tagMatches(ag[4], 'NX', byId), true, '子代理跟著上層節點');
  assert.equal(tagMatches(ag[3], '主控', byId), false);
  assert.deepEqual(projectChips(ag, 'h').map(c => `${c.key}:${c.count}`), ['主控:2', 'NX:1'], '篩選列只列專案');
  const o1 = updateProjectOrder([], [{ id: 'a', parentId: null, tags: ['主控/UI', 'NX/測試', 'Beta/文件'] }]);
  assert.deepEqual(o1, ['主控', 'Beta', 'NX']);
  const o2 = updateProjectOrder(o1, [{ id: 'b', parentId: null, tags: ['AA/新專案', '主控/審查', 'G/x', 'H/y', 'I/z'] }]);
  assert.deepEqual(o2, ['主控', 'Beta', 'NX', 'AA', 'G', 'H', 'I'], '新專案接在後面,不搶走既有顏色');
  assert.equal(projectSlot('主控', o2), 'yellow');
  assert.equal(projectSlot('Beta', o2), 'magenta');
  assert.equal(projectSlot('NX', o2), 'mint');
  assert.equal(projectSlot('AA', o2), 'gray-solid');
  assert.equal(projectSlot('G', o2), 'gray-dashed');
  assert.equal(projectSlot('H', o2), 'gray-hatch');
  assert.equal(projectSlot('I', o2), 'gray-solid');
  assert.deepEqual(visibleCardTags(['主控/UI', 'NX/測試', '主控/審查'], '主控').map(t => t.label), ['UI', '審查'], '選專案後只顯示該專案職責');
  assert.deepEqual(visibleCardTags(['主控/UI', 'NX/測試'], '').map(t => t.label), ['主控/UI', 'NX/測試']);
  console.log('[ok] 篩選列分組與比對');
}
console.log('\n3 項通過');
process.exit(0);
