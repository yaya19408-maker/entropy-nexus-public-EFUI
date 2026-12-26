// 驗收:總管額度自動接手與轉交紀錄(src/main/chief-handoff.ts)
// 用法:node tests/chief-handoff.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { appendChiefHandoff, CHIEF_HANDOFF_MAX, CHIEF_HANDOFF_MIN_LEFT, parseChiefHandoffs, pickChiefHandoff } = await import('../src/main/chief-handoff.ts');

const now = Date.parse('2026-12-26T02:00:00Z');
const future = Math.floor((now + 3600_000) / 1000);
const past = Math.floor((now - 3600_000) / 1000);

const mk = (id, name, backend, over = {}) => ({
  id, name, backend, model: '', cwd: 'c:/work', state: 'idle', permissionMode: 'auto',
  terminal: false, parentId: null, sessionId: null, detail: '', pendingApproval: null,
  pendingQuestion: null, worktree: null, spent: { tokens: 0, usd: 0 }, simulated: true,
  createdAt: 1000, queued: [], queuePaused: null, context: null, ...over,
});

const win = (label, used, resetsAt = future) => ({ label, used, resetsAt });

const chief = mk('c1', 'Alpha', 'claude', { context: { used: 120000, max: 200000 } });
const lowMsg = 'Claude 的 5 小時額度剩 15%,低於自動調度門檻 20%';

// 1. quotaShift <= 0 → off
assert.equal(pickChiefHandoff({
  chief, chiefLow: lowMsg, quotaShift: 0, agents: [chief, mk('a1', 'Beta', 'codex')],
  windowsOf: () => [win('5 小時', 0.2)], now,
}).action, 'off');
console.log('[ok] quotaShift=0(關閉)不接手');

// 2. 總管額度正常 → ok
assert.equal(pickChiefHandoff({
  chief, chiefLow: null, quotaShift: 20, agents: [chief, mk('a1', 'Beta', 'codex')],
  windowsOf: () => [win('5 小時', 0.2)], now,
}).action, 'ok');
console.log('[ok] 總管額度未低於門檻不接手');

// 3. 總管忙碌 / 通話或等待授權 → wait,不中斷正在跑的回合
assert.equal(pickChiefHandoff({
  chief: mk('c1', 'Alpha', 'claude', { state: 'working' }), chiefLow: lowMsg, quotaShift: 20,
  agents: [mk('a1', 'Beta', 'codex')], windowsOf: () => [win('5 小時', 0.2)], now,
}).action, 'wait');
assert.equal(pickChiefHandoff({
  chief, chiefBusy: true, chiefLow: lowMsg, quotaShift: 20,
  agents: [mk('a1', 'Beta', 'codex')], windowsOf: () => [win('5 小時', 0.2)], now,
}).action, 'wait');
console.log('[ok] 總管非閒置或通話/等待授權時不中斷');

// 4. 依累積對話脈絡由多到少排序;排除終端機、失聯、出錯、鎖定休眠、子代理、無額度資料、主要額度 < 40%
{
  const sub = mk('sub', 'Sub', 'codex', { parentId: 'a1', context: { used: 190000, max: 200000 } });
  const term = mk('t1', 'Term', 'codex', { terminal: true, context: { used: 180000, max: 200000 } });
  const lost = mk('l1', 'Lost', 'codex', { state: 'lost', context: { used: 170000, max: 200000 } });
  const err = mk('e1', 'Err', 'codex', { state: 'error', context: { used: 160000, max: 200000 } });
  const locked = mk('k1', 'Lock', 'codex', { sleepLock: true, context: { used: 150000, max: 200000 } });
  const noData = mk('n1', 'NoData', 'antigravity', { context: { used: 140000, max: 200000 } });
  const lowCand = mk('w1', 'LowCand', 'codex', { context: { used: 130000, max: 200000 } }); // 剩 39%
  const highCtx = mk('g1', 'HighCtx', 'codex', { context: { used: 80000, max: 200000 } }); // 剩 40%
  const midCtx = mk('g2', 'MidCtx', 'antigravity', { context: { used: 40000, max: 200000 } }); // 剩 90%

  const ws = new Map([
    ['sub', [win('5 小時', 0.1)]],
    ['t1', [win('5 小時', 0.1)]],
    ['l1', [win('5 小時', 0.1)]],
    ['e1', [win('5 小時', 0.1)]],
    ['k1', [win('5 小時', 0.1)]],
    ['n1', []],
    ['w1', [win('5 小時', 0.61)]],
    ['g1', [win('5 小時', 0.6)]],
    ['g2', [win('5 小時', 0.1)]],
  ]);
  const d = pickChiefHandoff({
    chief, chiefLow: lowMsg, quotaShift: 20,
    agents: [chief, sub, term, lost, err, locked, noData, lowCand, midCtx, highCtx],
    windowsOf: a => ws.get(a.id) ?? [], now,
  });
  assert.equal(d.action, 'handoff');
  assert.equal(d.target.agent.id, 'g1', '應選合格且脈絡最高的 HighCtx');
  assert.equal(d.target.leftPct, CHIEF_HANDOFF_MIN_LEFT);
  assert.match(d.reason, /Alpha.*HighCtx.*脈絡 80K\/200K \(40%\).*5 小時剩 40%/);
  console.log('[ok] 依脈絡由多到少選合格節點,正確排除不合格者');
}

// 5. 沒有 5 小時視窗時退回最短週期;過期視窗視為用量 0(100% 剩餘)
{
  const weekly = mk('w', 'Weekly', 'codex', { context: { used: 50000, max: 200000 } });
  const expired = mk('x', 'Expired', 'antigravity', { context: { used: 10000, max: 200000 } });
  const d1 = pickChiefHandoff({
    chief, chiefLow: lowMsg, quotaShift: 20, agents: [chief, weekly],
    windowsOf: () => [win('30 天', 0.1), win('每週', 0.7)], now,
  });
  assert.equal(d1.action, 'none', '最短週期每週只剩 30%,應不合格');
  const d2 = pickChiefHandoff({
    chief, chiefLow: lowMsg, quotaShift: 20, agents: [chief, expired],
    windowsOf: () => [win('5 小時', 0.99, past)], now,
  });
  assert.equal(d2.action, 'handoff');
  assert.equal(d2.target.leftPct, 100, '重置時間已過應視為剩 100%');
  console.log('[ok] 無 5 小時看最短週期,過期視窗視為歸零');
}

// 6. quotaShift > 40 時接手門檻跟著拉高,避免立刻互踢
{
  const cand = mk('p1', 'Mid', 'codex', { context: { used: 50000, max: 200000 } });
  const d = pickChiefHandoff({
    chief, chiefLow: lowMsg, quotaShift: 50, agents: [chief, cand],
    windowsOf: () => [win('5 小時', 0.55)], now, // 剩 45% >= 40% 但 < 50%
  });
  assert.equal(d.action, 'none');
  assert.equal(d.minLeft, 50);
  console.log('[ok] quotaShift > 40 時拉高接手門檻防止來回轉交');
}

// 7. 脈絡皆無時以 spent.tokens、idle 優先決勝
{
  const a = mk('a', 'A', 'codex', { spent: { tokens: 1000, usd: 0 }, state: 'idle' });
  const b = mk('b', 'B', 'antigravity', { spent: { tokens: 5000, usd: 0 }, state: 'sleeping' });
  const d = pickChiefHandoff({
    chief, chiefLow: lowMsg, quotaShift: 20, agents: [chief, a, b],
    windowsOf: () => [win('5 小時', 0.2)], now,
  });
  assert.equal(d.action, 'handoff');
  assert.equal(d.target.agent.id, 'b');
  console.log('[ok] 無脈絡時以 spent.tokens 決勝');
}

// 8. 轉交紀錄持久化解析與上限
{
  assert.deepEqual(parseChiefHandoffs('bad-json'), []);
  let list = [];
  for (let i = 0; i < CHIEF_HANDOFF_MAX + 5; i++) {
    list = appendChiefHandoff(list, { ts: i, fromId: 'a', fromName: 'A', toId: 'b', toName: 'B', reason: `r${i}` });
  }
  assert.equal(list.length, CHIEF_HANDOFF_MAX);
  assert.equal(list[0].ts, 5);
  assert.equal(parseChiefHandoffs(JSON.stringify(list)).length, CHIEF_HANDOFF_MAX);
  console.log('[ok] 轉交紀錄解析與上限 50 筆');
}

// 9. 總管出錯/失聯/休眠(沒有進行中回合)照樣接手;其他週期偏低的候選不接
{
  for (const state of ['error', 'lost', 'sleeping']) {
    assert.equal(pickChiefHandoff({
      chief: mk('c1', 'Alpha', 'claude', { state }), chiefLow: lowMsg, quotaShift: 20,
      agents: [mk('a1', 'Beta', 'codex')], windowsOf: () => [win('5 小時', 0.2)], now,
    }).action, 'handoff', state);
  }
  const weeklyLow = mk('a1', 'WeeklyLow', 'codex', { context: { used: 90000, max: 200000 } });
  const ok = mk('a2', 'Ok', 'antigravity', { context: { used: 10000, max: 200000 } });
  const d = pickChiefHandoff({
    chief, chiefLow: lowMsg, quotaShift: 20, agents: [chief, weeklyLow, ok],
    windowsOf: () => [win('5 小時', 0.2)], lowOf: a => (a.id === 'a1' ? '每週偏低' : null), now,
  });
  assert.equal(d.target.agent.id, 'a2');
  console.log('[ok] 出錯的總管可轉交,偏低的候選略過');
}

console.log('\n9 項通過');
