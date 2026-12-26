// 驗收:手機端「更多」分頁自動調度與相關設定的權限、伺服器端驗證與前端草稿規則。
// 用法:node --no-warnings tests/remote-dispatch.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { auditDetail, denial, filterUpdate, httpRule, rpcRule } = await import('../src/main/access.ts');
const { validateSettingsPatch } = await import('../src/main/remote-settings.ts');

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('權限:POST /api/settings 與 RPC 設定方法僅完整權限可改', () => {
  const r = httpRule('POST', '/api/settings');
  assert.equal(r.level, 'admin');
  assert.equal(r.log, true);
  assert.equal(denial({ role: 'full', agents: null }, r, true), '');
  assert.ok(denial({ role: 'operator', agents: null }, r, true));
  assert.ok(denial({ role: 'viewer', agents: null }, r, true));
  for (const m of ['maxActive', 'quotaStop', 'quotaResume', 'quotaShift', 'idleSleep', 'autoTag']) {
    assert.equal(rpcRule(m).level, 'admin', `rpc ${m}`);
  }
});

test('權限:操作與唯讀裝置可接收設定更新用於唯讀顯示', () => {
  const u = { maxActive: 6, quotaStop: 80, quotaResume: true, quotaShift: 25, idleSleep: { on: true, minutes: 90 }, autoTag: true };
  for (const role of ['operator', 'viewer']) {
    const out = filterUpdate(u, { role, agents: ['a1'] }, () => 'a1');
    assert.deepEqual(out, u);
  }
  const d = auditDetail('settings', u);
  assert.ok(d.includes('同時上限 6'));
  assert.ok(d.includes('額度上限 80%'));
  assert.ok(d.includes('額度恢復繼續 開'));
  assert.ok(d.includes('自動調度 25%'));
  assert.ok(d.includes('閒置休眠 開 閒置門檻 90 分'));
  assert.ok(d.includes('無標籤提醒 開'));
  assert.ok(auditDetail('settings', { quotaShift: 0 }).includes('自動調度 關閉'));
});

test('伺服器驗證:接受合法值、夾限閒置分鐘數', () => {
  const ok = validateSettingsPatch({
    maxActive: 8,
    quotaStop: 0,
    quotaResume: true,
    quotaShift: 20,
    idleSleep: { on: true, minutes: 30 },
    autoTag: false,
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.patch, {
    maxActive: 8,
    quotaStop: 0,
    quotaResume: true,
    quotaShift: 20,
    idleSleep: { on: true, minutes: 30 },
    autoTag: false,
  });
  const lo = validateSettingsPatch({ idleSleep: { minutes: 5 } });
  assert.equal(lo.ok, true);
  assert.equal(lo.patch.idleSleep.minutes, 15);
  const hi = validateSettingsPatch({ idleSleep: { minutes: 99999 } });
  assert.equal(hi.ok, true);
  assert.equal(hi.patch.idleSleep.minutes, 7 * 24 * 60);
});

test('伺服器驗證:拒絕清空、字串、非整數與越界輸入', () => {
  for (const bad of [
    null,
    [],
    { maxActive: 0 },
    { maxActive: 33 },
    { maxActive: 2.5 },
    { maxActive: '' },
    { maxActive: null },
    { maxActive: '4' },
    { quotaStop: -1 },
    { quotaStop: 101 },
    { quotaStop: '' },
    { quotaStop: null },
    { quotaShift: -1 },
    { quotaShift: 101 },
    { quotaShift: 12.5 },
    { quotaShift: '' },
    { quotaShift: null },
    { quotaShift: '20' },
    { quotaResume: 'true' },
    { quotaResume: 1 },
    { autoTag: 'false' },
    { autoTag: null },
    { idleSleep: null },
    { idleSleep: 'on' },
    { idleSleep: { on: 'yes' } },
    { idleSleep: { minutes: '' } },
    { idleSleep: { minutes: null } },
    { idleSleep: { minutes: NaN } },
    { idleSleep: { minutes: '60' } },
  ]) {
    const res = validateSettingsPatch(bad);
    assert.equal(res.ok, false, `expected reject for ${JSON.stringify(bad)}`);
  }
});

test('remote-page.html:語法正確、草稿清空不送、失焦/Enter 才送、非完整裝置唯讀', () => {
  const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8');
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, '找不到 <script>');
  // 確認整段 script 可通過語法解析
  new Function(m[1]);
  const start = m[1].indexOf('const parseIntDraft =');
  const end = m[1].indexOf('const applySettingsResp =');
  assert.ok(start >= 0 && end > start, '找不到 parseIntDraft / parseIdleMinDraft');
  const { parseIntDraft, parseIdleMinDraft } = new Function(m[1].slice(start, end) + '\nreturn { parseIntDraft, parseIdleMinDraft };')();

  // 清空、空白、非法、越界、與原值相同 → null(不送出)
  assert.equal(parseIntDraft('', 0, 100, 20), null);
  assert.equal(parseIntDraft('   ', 0, 100, 20), null);
  assert.equal(parseIntDraft('abc', 0, 100, 20), null);
  assert.equal(parseIntDraft('12.5', 0, 100, 20), null);
  assert.equal(parseIntDraft('-1', 0, 100, 20), null);
  assert.equal(parseIntDraft('101', 0, 100, 20), null);
  assert.equal(parseIntDraft('20', 0, 100, 20), null);
  assert.equal(parseIntDraft('0', 0, 100, 20), 0);
  assert.equal(parseIntDraft('35', 0, 100, 20), 35);
  assert.equal(parseIntDraft('0', 1, 32, 4), null);
  assert.equal(parseIntDraft('8', 1, 32, 4), 8);

  assert.equal(parseIdleMinDraft('', 60), null);
  assert.equal(parseIdleMinDraft('  ', 60), null);
  assert.equal(parseIdleMinDraft('60', 60), null);
  assert.equal(parseIdleMinDraft('abc', 60), null);
  assert.equal(parseIdleMinDraft('30', 60), 30);
  assert.equal(parseIdleMinDraft('90.4', 60), 90);

  // 畫面含所有 6 個設定項目與唯讀區塊,且仍保留失焦/Enter/Escape 行為
  for (const id of ['setmax', 'setquota', 'set-qresume', 'set-qshift', 'set-idle-on', 'set-idle-min', 'set-autotag', 'ro-max', 'ro-quota', 'ro-qresume', 'ro-qshift', 'ro-idle', 'ro-autotag']) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  assert.ok(html.includes('el.onblur = () => { void commit(); }'));
  assert.ok(html.includes("if (e.key === 'Enter') el.blur();"));
  assert.ok(html.includes("if (e.key === 'Escape')"));
  assert.ok(html.includes("if (access.role !== 'full')"));
  assert.ok(html.includes('只有完整權限的裝置可以修改設定。'));
});

for (const [name, fn] of tests) {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
}
console.log(`remote-dispatch: ${passed}/${tests.length} 通過`);
