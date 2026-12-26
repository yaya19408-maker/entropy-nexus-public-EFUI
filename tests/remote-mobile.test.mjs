// 驗收:手機端頭像端點權限、不放寬 CSP、節點排序(總管置頂 → 非休眠優先 → 最新訊息由新到舊)
// 用法:node tests/remote-mobile.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { httpRule } = await import('../src/main/access.ts');

// 1. /api/avatar 權限與桌面/手機讀取立繪相同(viewer/operator/full 皆可讀)
const rule = httpRule('GET', '/api/avatar');
assert.equal(rule.level, 'read');
assert.equal(rule.scope, undefined);
console.log('[ok] GET /api/avatar 權限為 read(不限角色)');

// 2. 手機頁 CSP 未放寬,只允許同源與 data: blob:
const remoteSrc = readFileSync(new URL('../src/main/remote.ts', import.meta.url), 'utf8');
assert.ok(remoteSrc.includes(`"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self'; manifest-src 'self'"`), '手機頁 CSP 只能加同源 img-src(favicon)/script-src/media-src/worker-src/manifest-src,不可放寬到外部');
console.log('[ok] 手機頁 CSP 未放寬');

// 3. remote-page.html 腳本語法與 sortNodes 排序規則
const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8');
const m = /<script>([\s\S]*?)<\/script>/.exec(html);
assert.ok(m, '找不到 <script>');
const sortStart = m[1].indexOf('const sortNodes =');
const sortEnd = m[1].indexOf('function renderNodes()');
assert.ok(sortStart >= 0 && sortEnd > sortStart, '找不到 sortNodes');
const sortNodes = new Function(m[1].slice(sortStart, sortEnd) + '\nreturn sortNodes;')();

const list = [
  { id: 'sleep-new', state: 'sleeping', createdAt: 1 },
  { id: 'idle-old', state: 'idle', createdAt: 2 },
  { id: 'work-mid', state: 'working', createdAt: 3 },
  { id: 'chief-sleep', state: 'sleeping', createdAt: 4 },
  { id: 'idle-none', state: 'idle', createdAt: 5 },
  { id: 'await-new', state: 'awaiting', createdAt: 6 },
];
const msgTs = { 'sleep-new': 999, 'idle-old': 100, 'work-mid': 500, 'chief-sleep': 10, 'await-new': 800 };
assert.deepEqual(
  sortNodes(list, 'chief-sleep', msgTs).map(a => a.id),
  ['chief-sleep', 'await-new', 'work-mid', 'idle-old', 'idle-none', 'sleep-new'],
  '總管置頂,其餘非休眠優先,再依最新訊息時間由新到舊',
);
assert.deepEqual(
  sortNodes(list, null, msgTs).map(a => a.id),
  ['await-new', 'work-mid', 'idle-old', 'idle-none', 'sleep-new', 'chief-sleep'],
  '無總管時非休眠優先,再依最新訊息時間由新到舊',
);
console.log('[ok] 手機端節點排序規則正確');

// 4. hydrateAvatars 僅接受 data:image/ 開頭的 URL
assert.ok(html.includes("j.url.startsWith('data:image/')"), '頭像僅接受 data:image/ URL');
console.log('[ok] 頭像 data URL 驗證存在');

// 5. Store.lastMessageTimes() 只算 type='message',忽略 note/state 等非對話事件
{
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Store } = await import('../src/main/store.ts');
  const dir = mkdtempSync(join(tmpdir(), 'nexus-mobile-store-'));
  const st = new Store(join(dir, 'nexus.db'));
  try {
    const e1 = st.appendEvent('a1', { type: 'message', role: 'user', text: 'hi' });
    st.appendEvent('a1', { type: 'note', text: 'not a message' });
    const e2 = st.appendEvent('a2', { type: 'message', role: 'agent', text: 'hello' });
    st.appendEvent('a3', { type: 'state', state: 'idle' });
    const map = st.lastMessageTimes();
    assert.equal(map.a1, e1.ts);
    assert.equal(map.a2, e2.ts);
    assert.equal(map.a3, undefined, '非 message 事件不應列入');
    console.log('[ok] Store.lastMessageTimes 只統計 message 事件');
  } finally {
    st.close?.();
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

// 6. 標籤顏色規則直接重用 node-tags.ts,不洩漏權限外節點,且保留 6px 斜紋警告色條
{
  const { projectOrderByCount, projectSlot, splitCardTags } = await import('../src/shared/node-tags.ts');
  assert.ok(remoteSrc.includes('projectOrderByCount(agents, chiefId)'), 'buildMobileTagMeta 應重用 projectOrderByCount');
  assert.ok(remoteSrc.includes("visibleCardTags(a.tags, '', order)"), 'buildMobileTagMeta 應送出全部可見標籤');
  assert.ok(remoteSrc.includes('buildMobileTagMeta(seen.agents, chiefId)'), '/api/state 應只吃 seen.agents 防止洩漏');
  assert.ok(remoteSrc.includes('buildMobileTagMeta(visAgents, visChief)'), 'SSE 應只吃 visAgents 防止洩漏');
  assert.ok(html.includes('repeating-linear-gradient(-45deg,var(--signal) 0 4px,#161616 4px 8px)'), '待授權/出錯/失聯應有 6px 斜紋色條');
  assert.ok(html.includes('.card.tag-bar-yellow') && html.includes('.card.tag-bar-magenta') && html.includes('.card.tag-bar-mint'), '三色左側色條樣式齊全');

  const sample = [
    { id: 'c', parentId: null, tags: ['秘書/調度'] },
    { id: 'a1', parentId: null, tags: ['主控/UI'] },
    { id: 'a2', parentId: null, tags: ['主控/後端'] },
    { id: 'a3', parentId: null, tags: ['主控/測試'] },
    { id: 'b1', parentId: null, tags: ['遠端/連線'] },
    { id: 'b2', parentId: null, tags: ['遠端/版面'] },
    { id: 'd1', parentId: null, tags: ['白板/通知', '雜項/清理'] },
    { id: 'd2', parentId: null, tags: ['白板/驗收'] },
    { id: 'd3', parentId: null, tags: ['遠端/驗證'] },
    { id: 'e1', parentId: null, tags: ['文書/筆記'] },
  ];
  const order = projectOrderByCount(sample, 'c');
  assert.deepEqual(order.slice(0, 3), ['主控', '遠端', '白板']);
  assert.equal(projectSlot('主控', order), 'yellow');
  assert.equal(projectSlot('遠端', order), 'magenta');
  assert.equal(projectSlot('白板', order), 'mint');
  assert.equal(projectSlot('雜項', order), 'overflow');
  assert.equal(projectSlot('文書', order), 'overflow');
  const dSplit = splitCardTags(sample[6].tags, '', order);
  assert.equal(dSplit.colored.length, 1);
  assert.equal(dSplit.overflowCount, 1);
  console.log('[ok] 手機端重用桌面三色標籤排序與斜紋警告條');
}

console.log('\n6 項通過');
