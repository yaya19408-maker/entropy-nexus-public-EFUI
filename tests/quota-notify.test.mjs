import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { lowQuotaNotificationText, lowQuotaRefillCheck, nextFiveHourResetMs } = await import('../src/main/quota-notify.ts');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };
const T0 = Date.UTC(2026, 11, 26, 2, 0, 0);
const H = 3_600_000;
const makeUsage = (backend, windows) => ({ [backend]: { backend, windows, unsupported: false, updatedAt: T0 } });

test('首次讀到低額度只記錄 lowSeen,不通知', () => {
  const r = lowQuotaRefillCheck({}, makeUsage('claude', [{ label: '5 小時', used: 0.85, resetsAt: (T0 + H) / 1000 }]), T0);
  assert.deepEqual(r.notices, []);
  assert.equal(r.memo.claude.lowSeen, true);
});

test('5 小時額度由 <20% 補滿時通知一次;同週期不重複發', () => {
  const r1 = lowQuotaRefillCheck({}, makeUsage('claude', [{ label: '5 小時', used: 0.85, resetsAt: (T0 + H) / 1000 }]), T0);
  const r2 = lowQuotaRefillCheck(r1.memo, makeUsage('claude', [{ label: '5 小時', used: 0.0, resetsAt: (T0 + 6 * H) / 1000 }]), T0 + H + 1000);
  assert.equal(r2.notices.length, 1);
  assert.equal(r2.notices[0].key, 'claude');
  assert.equal(r2.memo.claude.lowSeen, false);
  // 重複讀到滿額不重發
  const r3 = lowQuotaRefillCheck(r2.memo, makeUsage('claude', [{ label: '5 小時', used: 0.0, resetsAt: (T0 + 6 * H) / 1000 }]), T0 + H + 5000);
  assert.deepEqual(r3.notices, []);
  // 同一個重置時間即使又低再滿也不重發
  const r4 = lowQuotaRefillCheck(r2.memo, makeUsage('claude', [{ label: '5 小時', used: 0.9, resetsAt: (T0 + H) / 1000 }]), T0 + 2 * H);
  const r5 = lowQuotaRefillCheck(r4.memo, makeUsage('claude', [{ label: '5 小時', used: 0.0, resetsAt: (T0 + 6 * H) / 1000 }]), T0 + 2 * H + 1000);
  assert.deepEqual(r5.notices, []);
  // 下一輪(>5 小時且不同 resetsAt)會再通知
  const r6 = lowQuotaRefillCheck(r5.memo, makeUsage('claude', [{ label: '5 小時', used: 0.9, resetsAt: (T0 + 7 * H) / 1000 }]), T0 + 6.5 * H);
  const r7 = lowQuotaRefillCheck(r6.memo, makeUsage('claude', [{ label: '5 小時', used: 0.0, resetsAt: (T0 + 12 * H) / 1000 }]), T0 + 7 * H + 1000);
  assert.equal(r7.notices.length, 1);
});

test('原本剩 >=20% 補滿時不發系統通知', () => {
  const r1 = lowQuotaRefillCheck({}, makeUsage('codex', [{ label: '5 小時', used: 0.8, resetsAt: (T0 + H) / 1000 }]), T0);
  const r2 = lowQuotaRefillCheck(r1.memo, makeUsage('codex', [{ label: '5 小時', used: 0.0, resetsAt: (T0 + 6 * H) / 1000 }]), T0 + H + 1000);
  assert.deepEqual(r2.notices, []);
});

test('沒有 5 小時視窗(只有 30 天或每週)時不通知', () => {
  const r1 = lowQuotaRefillCheck({}, makeUsage('codex', [{ label: '30 天', used: 0.95, resetsAt: (T0 + H) / 1000 }]), T0);
  const r2 = lowQuotaRefillCheck(r1.memo, makeUsage('codex', [{ label: '30 天', used: 0.0, resetsAt: (T0 + 720 * H) / 1000 }]), T0 + H + 1000);
  assert.deepEqual(r2.notices, []);
  const r3 = lowQuotaRefillCheck({}, makeUsage('claude', [{ label: '每週', used: 0.99, resetsAt: (T0 + H) / 1000 }]), T0);
  const r4 = lowQuotaRefillCheck(r3.memo, makeUsage('claude', [{ label: '每週', used: 0.0, resetsAt: (T0 + 168 * H) / 1000 }]), T0 + H + 1000);
  assert.deepEqual(r4.notices, []);
});

test('重置時間到達(未收到新事件)仍藉由 liveUsed=0 觸發通知', () => {
  const u = makeUsage('claude', [{ label: '5 小時', used: 0.92, resetsAt: (T0 + H) / 1000 }]);
  assert.equal(nextFiveHourResetMs(u, T0), T0 + H);
  const r1 = lowQuotaRefillCheck({}, u, T0);
  const r2 = lowQuotaRefillCheck(r1.memo, u, T0 + H + 1000);
  assert.equal(r2.notices.length, 1);
  assert.equal(nextFiveHourResetMs(u, T0 + H + 1000), null);
});

test('每週額度用盡時文案加註提示;Antigravity 兩組獨立計算', () => {
  const u = makeUsage('antigravity', [
    { label: '5 小時', used: 0.9, resetsAt: (T0 + H) / 1000, group: 'Gemini', match: ['gemini'] },
    { label: '每週', used: 1.0, resetsAt: (T0 + 24 * H) / 1000, group: 'Gemini', match: ['gemini'] },
    { label: '5 小時', used: 0.5, resetsAt: (T0 + H) / 1000, group: 'Claude', match: ['claude'] },
  ]);
  const r1 = lowQuotaRefillCheck({}, u, T0);
  const r2 = lowQuotaRefillCheck(r1.memo, u, T0 + H + 1000);
  assert.equal(r2.notices.length, 1);
  assert.equal(r2.notices[0].key, 'agy-gemini');
  assert.equal(r2.notices[0].weeklyOut, true);
  assert.match(lowQuotaNotificationText(r2.notices[0], (T0 + H + 1000) / 1000).body, /每週額度仍已用盡/);
});

console.log(`\n${passed} 項通過`);
