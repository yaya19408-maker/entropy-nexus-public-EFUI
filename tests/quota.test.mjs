// 驗收:額度扇區的資料與通知判斷(src/renderer/src/quota.ts)、扇區文字排版(src/renderer/src/quota-geom.ts)。
// 重置時間過了當成用量 0、最近的重置時間、重置文字、補滿通知(缺讀數、0%/1% 來回、同週期去重、每週用盡)、文字不貼弧線。
// 用法:在 app 資料夾執行 node --no-warnings tests/quota.test.mjs(Node 22.18 以上可直接載入 .ts)
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { compactWindows, isAgyOtherWeeklyOut, liveUsed, nextResetMs, quotaGroups, refillCheck, refillText, resetText } = await import('../src/renderer/src/quota.ts');
const { QUOTA_R_IN, QUOTA_R_OUT, TEXT_MARGIN, HALF_GAP, ROWS, layoutText } = await import('../src/renderer/src/quota-geom.ts');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };
const NOW = 1_800_000_000_000; // 毫秒
const S = NOW / 1000;
const w5 = (used, resetsAt = null, extra = {}) => ({ label: '5 小時', used, resetsAt, ...extra });
const wk = (used, resetsAt = null, extra = {}) => ({ label: '每週', used, resetsAt, ...extra });
const grp = (groups, key) => groups.find(g => g.key === key);

test('重置時間過了的視窗當成用量 0(和主程序 liveUsed 相同)', () => {
  assert.equal(liveUsed(w5(0.92, S - 1), NOW), 0);
  assert.equal(liveUsed(w5(0.92, S + 60), NOW), 0.92);
  assert.equal(liveUsed(w5(0.92, null), NOW), 0.92);
});

test('quotaGroups:5 小時與每週都套用過期歸零', () => {
  const usage = { claude: { windows: [w5(0.92, S - 10), wk(1, S - 10)] }, codex: { windows: [w5(0.3, S + 3600), wk(1, S + 86400)] } };
  const g = quotaGroups(usage, NOW);
  assert.equal(grp(g, 'claude').remaining, 1);
  assert.equal(grp(g, 'claude').weeklyOut, false);
  assert.equal(grp(g, 'codex').remaining, 0.7);
  assert.equal(grp(g, 'codex').weeklyOut, true);
  assert.equal(grp(g, 'agy-gemini').remaining, null);
});

test('Antigravity 依群組分成 Gemini 與 Claude/GPT 兩組', () => {
  const usage = { antigravity: { windows: [w5(0.2, null, { group: 'Gemini Pro' }), w5(0.6, null, { group: 'Claude and GPT', match: ['claude sonnet', 'gpt oss'] })] } };
  const g = quotaGroups(usage, NOW);
  assert.equal(grp(g, 'agy-gemini').remaining, 0.8);
  assert.equal(grp(g, 'agy-other').remaining, 0.4);
  assert.equal(grp(g, 'agy-other').en, 'AGY / C&G');
});

test('同一組有多條 5 小時視窗時取用量最高的那條(和每週額度一致)', () => {
  const usage = { antigravity: { windows: [w5(0.1, S + 600, { group: 'Gemini Flash' }), w5(1, S + 1200, { group: 'Gemini Pro' })] } };
  const g = grp(quotaGroups(usage, NOW), 'agy-gemini');
  assert.equal(g.remaining, 0);
  assert.equal(g.resetsAt, S + 1200);
  // 用量最高的那條已過重置時間,就換成另一條
  const g2 = grp(quotaGroups({ antigravity: { windows: [w5(0.1, S + 600, { group: 'Gemini Flash' }), w5(1, S - 5, { group: 'Gemini Pro' })] } }, NOW), 'agy-gemini');
  assert.equal(g2.remaining, 0.9);
});

test('nextResetMs:取最近一個還沒到的 5 小時或每週重置', () => {
  const usage = { claude: { windows: [w5(0.5, S + 7200), wk(0.5, S + 600)] }, codex: { windows: [w5(0.5, S - 5)] } };
  assert.equal(nextResetMs(usage, NOW), (S + 600) * 1000);
  assert.equal(nextResetMs({ codex: { windows: [w5(0.5, S - 5)] } }, NOW), null);
});

test('resetText:未來寫時間,過了或沒有都寫「使用後起算」', () => {
  assert.match(resetText(S + 3600, S), /重置$/);
  assert.equal(resetText(S - 1, S), '使用後起算');
  assert.equal(resetText(null, S), '使用後起算');
  assert.equal(resetText(S + 60, S, () => '12/26 08:00'), '12/26 08:00 重置');
});

const G = (key, remaining, resetsAt = null, weeklyOut = false, period = '5 小時') => ({ key, name: 'Claude Code', en: 'CLAUDE', short: 'CLAUDE', period, remaining, resetsAt, weeklyOut, weeklyRemaining: null });

test('補滿通知:啟動時本來就滿的不通知,從未滿到滿才通知', () => {
  let r = refillCheck({}, [G('claude', 1)], NOW);
  assert.deepEqual(r.keys, []);
  r = refillCheck(r.memo, [G('claude', 0.4, S - 1)], NOW);
  assert.deepEqual(r.keys, []);
  r = refillCheck(r.memo, [G('claude', 1, S - 1)], NOW);
  assert.deepEqual(r.keys, ['claude']);
});

test('補滿通知:某次讀數缺 5 小時視窗(null)不覆寫上次狀態,之後照常通知', () => {
  let r = refillCheck({}, [G('claude', 0.3, S - 1)], NOW);
  r = refillCheck(r.memo, [G('claude', null)], NOW);
  assert.equal(r.memo.claude.remaining, 0.3);
  r = refillCheck(r.memo, [G('claude', 1, S - 1)], NOW);
  assert.deepEqual(r.keys, ['claude']);
});

test('補滿通知:重置後讀數在 0%/1% 來回不重複通知', () => {
  let r = refillCheck({}, [G('claude', 0.3, S - 1)], NOW);
  r = refillCheck(r.memo, [G('claude', 1, S - 1)], NOW);
  assert.deepEqual(r.keys, ['claude']);
  for (let i = 0; i < 3; i++) {
    r = refillCheck(r.memo, [G('claude', 0.99, S + 5 * 3600)], NOW + i * 1000);
    r = refillCheck(r.memo, [G('claude', 1, S + 5 * 3600)], NOW + i * 1000 + 500);
    assert.deepEqual(r.keys, [], `第 ${i + 1} 次來回`);
  }
});

test('補滿通知:同一個重置週期只通知一次;不知道重置時間的 5 小時內只通知一次', () => {
  let r = refillCheck({}, [G('claude', 0.3, S - 1)], NOW);
  r = refillCheck(r.memo, [G('claude', 1, S - 1)], NOW);
  r = refillCheck(r.memo, [G('claude', 0.5, S - 1)], NOW + 1000);
  r = refillCheck(r.memo, [G('claude', 1, S - 1)], NOW + 2000);
  assert.deepEqual(r.keys, []);
  let n = refillCheck({}, [G('codex', 0.3, null)], NOW);
  n = refillCheck(n.memo, [G('codex', 1, null)], NOW);
  assert.deepEqual(n.keys, ['codex']);
  n = refillCheck(n.memo, [G('codex', 0.5, null)], NOW + 60_000);
  n = refillCheck(n.memo, [G('codex', 1, null)], NOW + 120_000);
  assert.deepEqual(n.keys, []);
  n = refillCheck(n.memo, [G('codex', 0.5, null)], NOW + 5 * 3600_000);
  n = refillCheck(n.memo, [G('codex', 1, null)], NOW + 5 * 3600_000 + 1);
  assert.deepEqual(n.keys, ['codex']);
});

test('補滿通知:提早重置(讀數歸零,重置時間還沒到)也會通知一次', () => {
  let r = refillCheck({}, [G('claude', 0.1, S + 7200)], NOW);
  r = refillCheck(r.memo, [G('claude', 1, S - 30)], NOW);
  assert.deepEqual(r.keys, ['claude']);
});

test('補滿文字:每週用盡時不說可以用,改成加註', () => {
  assert.match(refillText(G('claude', 1, null), S), /已補滿 · 下次使用後起算$/);
  assert.equal(refillText(G('claude', 1, null, true), S), 'Claude Code 5 小時額度已補滿,但每週額度仍用盡');
});

test('額度週期彈性讀取:優先 5 小時,沒有就取最短其他週期(例如 30 天)並標出期間', () => {
  const d30 = (used, resetsAt = null) => ({ label: '30 天', used, resetsAt });
  const d7 = (used, resetsAt = null) => ({ label: '7 天', used, resetsAt });
  const usage = {
    codex: { windows: [d30(0.4, S + 86400 * 10)] },
    claude: { windows: [wk(0.25, S + 86400 * 3), d30(0.8, S + 86400 * 12)] },
    antigravity: { windows: [d30(0.6, S + 86400 * 5, { group: 'Gemini' }), w5(0.2, S + 3600, { group: 'Gemini' }), d7(0.5, S + 86400, { group: 'Claude' })] },
  };
  const g = quotaGroups(usage, NOW);
  assert.equal(grp(g, 'codex').period, '30 天');
  assert.equal(grp(g, 'codex').remaining, 0.6);
  assert.equal(grp(g, 'claude').period, '每週');
  assert.equal(grp(g, 'claude').remaining, 0.75);
  assert.equal(grp(g, 'agy-gemini').period, '5 小時');
  assert.equal(grp(g, 'agy-gemini').remaining, 0.8);
  assert.equal(grp(g, 'agy-other').period, '7 天');
  assert.equal(grp(g, 'agy-other').remaining, 0.5);
  assert.equal(nextResetMs({ codex: { windows: [d30(0.4, S + 500)] } }, NOW), (S + 500) * 1000, 'nextResetMs 涵蓋 30 天');
  assert.equal(refillText(G('codex', 1, S + 3600, false, '30 天'), S).includes('30 天額度已補滿'), true);
  // 切換不同週期不誤發補滿通知
  let sw = refillCheck({}, [G('codex', 0.2, null, false, '5 小時')], NOW);
  sw = refillCheck(sw.memo, [G('codex', 1, null, false, '30 天')], NOW + 1000);
  assert.deepEqual(sw.keys, []);
});

test('扇區文字排版:各種寬度的字都留在環形扇區裡,離弧線至少 TEXT_MARGIN', () => {
  const inside = (x, y) => { const r = Math.hypot(x, y); return r <= QUOTA_R_OUT - TEXT_MARGIN + 0.06 && r >= QUOTA_R_IN + TEXT_MARGIN - 0.06 && Math.abs(x) >= HALF_GAP + TEXT_MARGIN - 0.06 && Math.abs(y) >= HALF_GAP + TEXT_MARGIN - 0.06; };
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    for (const enW of [40, 70, 95, 130]) {
      for (const second of ['pct', 'none', 'week']) {
        const need = { en: enW, pct: 66, none: 42, week: 70 };
        const lay = layoutText(sx, sy, need, second);
        for (const row of ['en', second]) {
          const p = lay[row], half = need[row] * p.k / 2, R = ROWS[row], base = p.y;
          for (const x of [p.x - half, p.x + half]) for (const y of [base + R.top * p.k, base + R.bottom * p.k]) {
            assert.ok(inside(x, y), `象限 ${sx},${sy} 眉標寬 ${enW} 的 ${row} 角落 (${x.toFixed(1)}, ${y.toFixed(1)}) 超出扇區`);
          }
          assert.ok(Math.sign(p.x) === sx && Math.sign(p.y) === sy, '字留在自己的象限');
        }
      }
    }
  }
});

test('compactWindows: Antigravity 優先顯示 Gemini,不被空掉的 C&G 蓋過;週用盡才回傳 true', () => {
  const cgEmpty = [
    w5(0.2, S + 3600, { group: 'Gemini Pro' }),
    wk(0.35, S + 86400 * 3, { group: 'Gemini Pro' }),
    w5(1, S + 1800, { group: 'Claude and GPT', match: ['claude sonnet', 'gpt oss'] }),
    wk(1, S + 86400 * 5, { group: 'Claude and GPT', match: ['claude sonnet', 'gpt oss'] }),
  ];
  const cw = compactWindows(cgEmpty, 'antigravity', NOW);
  assert.equal(cw.length, 2);
  assert.equal(cw[0].group, 'Gemini Pro');
  assert.equal(cw[0].label, '5 小時');
  assert.equal(cw[0].used, 0.2);
  assert.equal(cw[1].group, 'Gemini Pro');
  assert.equal(cw[1].label, '每週');
  assert.equal(cw[1].used, 0.35);
  assert.equal(isAgyOtherWeeklyOut(cgEmpty, NOW), true);

  // C&G 週額度還有剩時,不顯示用盡
  const cgPartial = [
    w5(0.2, S + 3600, { group: 'Gemini Pro' }),
    wk(0.7, S + 86400 * 5, { group: 'Claude and GPT' }),
  ];
  assert.equal(isAgyOtherWeeklyOut(cgPartial, NOW), false);

  // C&G 週額度已過重置時間,視為未用盡
  const cgExpired = [
    w5(0.2, S + 3600, { group: 'Gemini Pro' }),
    wk(1, S - 10, { group: 'Claude and GPT' }),
  ];
  assert.equal(isAgyOtherWeeklyOut(cgExpired, NOW), false);

  // 若完全沒有 Gemini 群組,退回顯示其他群組
  const onlyCg = [w5(0.5, S + 3600, { group: 'Claude and GPT' })];
  assert.equal(compactWindows(onlyCg, 'antigravity', NOW)[0].group, 'Claude and GPT');
});

console.log(`[quota] ${passed} 項通過`);
