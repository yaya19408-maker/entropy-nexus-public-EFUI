// 驗收：地圖回報核心（上游 alpha.10 4426dae + cf6f1d2）— isReport、plainReport、reportLine、idleDetail 與 Store.lastReply。
// 用法：node tests/report-line.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);

const { isReport, idleDetail, plainReport, reportLine, REPORT_MAX } = await import('../src/shared/report-line.ts');
const { Store } = await import('../src/main/store.ts');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

test('isReport 排除空白與中斷訊息', () => {
  assert.equal(isReport(''), false);
  assert.equal(isReport('   \n '), false);
  assert.equal(isReport('(已中斷)'), false);
  assert.equal(isReport(' 已中斷。 '), false);
  assert.equal(isReport('已完成測試並推送。'), true);
});

test('idleDetail 判斷續接／分支狀態', () => {
  assert.equal(idleDetail(''), true);
  assert.equal(idleDetail('已續接'), true);
  assert.equal(idleDetail('已分支'), true);
  assert.equal(idleDetail('工具呼叫中'), false);
});

test('plainReport 移除 Markdown 標記與程式碼區塊', () => {
  const out = plainReport('## 標題\n- **重點** [連結](https://example.invalid)\n```js\nconst x = 1;\n```\n![圖](a.png)\n---');
  assert.equal(out, '標題\n· 重點 連結\n〔程式碼〕');
});

test('reportLine 截斷長度並回傳重點', () => {
  assert.ok(reportLine('x'.repeat(500)).length <= 200);
  assert.equal(reportLine('已完成第一階段。'), '已完成第一階段。');
});

test('Store.lastReply 略過中斷訊息與使用者訊息，回傳最近一則有效回覆並限制長度', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-report-line-'));
  const store = new Store(join(dir, 'test.db'));
  try {
    const r1 = store.appendEvent('a1', { type: 'message', role: 'agent', text: 'A'.repeat(REPORT_MAX + 500) });
    store.appendEvent('a1', { type: 'message', role: 'user', text: '使用者提問' });
    store.appendEvent('a1', { type: 'message', role: 'agent', text: '(已中斷)' });
    store.appendEvent('a1', { type: 'message', role: 'agent', text: '   ' });
    const rep = store.lastReply('a1');
    assert.ok(rep);
    assert.equal(rep.seq, r1.seq);
    assert.equal(rep.text.length, REPORT_MAX);
    assert.equal(store.lastReply('missing'), null);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\nreport-line:${passed} 項通過`);
