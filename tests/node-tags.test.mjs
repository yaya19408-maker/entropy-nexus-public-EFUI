// 驗收:節點標籤「專案簡稱/職責」(src/shared/node-tags.ts、src/main/interop.ts 的 node_tag)。
// 用法:在 app 資料夾執行 node tests/node-tags.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { normalizeTag, normalizeTags, projectChips, projectOrderByCount, projectSlot, splitCardTags, tagChips, tagMatches, visibleCardTags } = await import('../src/shared/node-tags.ts');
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
  assert.deepEqual(projectChips(ag, 'h').map(c => `${c.key}:${c.count}`), ['主控:2', 'NX:1'], '篩選列只列專案且依節點數由多到少');
  const agMany = [
    { id: 'h', parentId: null, tags: ['P9/總管'] },
    { id: 'a1', parentId: null, tags: ['P2/一', 'P1/一', 'P8/一'] },
    { id: 'a2', parentId: null, tags: ['P2/二', 'P3/二', 'P7/二'] },
    { id: 'a3', parentId: null, tags: ['P2/三', 'P3/三', 'P4/三'] },
    { id: 'a4', parentId: null, tags: ['P5/四', 'P6/四'] },
    { id: 'a5', parentId: null, tags: ['P1/五', 'P6/五'] },
    { id: 'a6', parentId: null, tags: ['P1/六'] },
  ];
  const ranked = projectOrderByCount(agMany, 'h');
  assert.deepEqual(ranked, ['P1', 'P2', 'P3', 'P6', 'P4', 'P5', 'P7', 'P8'], '同數量依 zh-Hant 固定排列(P1=3/P2=3, P3=2/P6=2, P4=1/P5=1/P7=1/P8=1)');
  assert.equal(projectSlot('P1', ranked), 'yellow');
  assert.equal(projectSlot('P2', ranked), 'magenta');
  assert.equal(projectSlot('P3', ranked), 'mint');
  assert.equal(projectSlot('P6', ranked), 'overflow');
  assert.equal(projectSlot('P4', ranked), 'overflow');
  assert.equal(projectSlot('P5', ranked), 'overflow');
  assert.equal(projectSlot('P7', ranked), 'overflow');
  assert.equal(projectSlot('P8', ranked), 'overflow');
  assert.deepEqual(splitCardTags(['P8/一', 'P2/一', 'P1/一'], '', ranked), { colored: [{ full: 'P1/一', label: 'P1/一', project: 'P1' }, { full: 'P2/一', label: 'P2/一', project: 'P2' }], overflowCount: 1 }, '第 4 個起專案收進 +N');
  assert.deepEqual(splitCardTags(['P7/a', 'P8/b'], '', ranked), { colored: [{ full: 'P7/a', label: 'P7/a', project: 'P7' }], overflowCount: 1 }, '沒有有色標籤時第一個用無色細框完整顯示,其餘收進 +N');
  assert.deepEqual(splitCardTags(['P7/only'], '', ranked), { colored: [{ full: 'P7/only', label: 'P7/only', project: 'P7' }], overflowCount: 0 }, '單一無色標籤完整顯示不附 +0');
  assert.deepEqual(splitCardTags(['P7/a', 'P8/b'], 'P7', ranked), { colored: [{ full: 'P7/a', label: 'a', project: 'P7' }], overflowCount: 0 }, '選中 overflow 專案時顯示職責');
  assert.deepEqual(visibleCardTags(['P8/一', 'P2/一', 'P1/一'], '', ranked).map(t => t.full), ['P1/一', 'P2/一', 'P8/一'], '節點多標籤依專案排名排序');
  assert.deepEqual(visibleCardTags(['主控/UI', 'NX/測試', '主控/審查'], '主控', ranked).map(t => t.label), ['UI', '審查'], '選專案後只顯示該專案職責');
  assert.deepEqual(visibleCardTags(['主控/UI', 'NX/測試'], '').map(t => t.label), ['主控/UI', 'NX/測試']);
  console.log('[ok] 篩選列分組與比對');
}
console.log('\n3 項通過');
process.exit(0);
