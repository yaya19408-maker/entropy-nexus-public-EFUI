import assert from 'node:assert/strict';
import { LEGACY_ORDER_MIGRATION_MODE, migrateNodeOrderOnce, orderAgents } from '../src/shared/node-order.ts';
import {
  dropExplicitOrder,
  memberTier,
  moveInTier,
  promoteExplicitOrder,
  sortRowMembers,
  splitRowMembers,
} from '../src/renderer/src/ring-order.ts';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

test('memberTier: 活躍(忙碌+待機+異常)=0、休眠=1', () => {
  assert.equal(memberTier('working'), 0);
  assert.equal(memberTier('planning'), 0);
  assert.equal(memberTier('awaiting'), 0);
  assert.equal(memberTier('idle'), 0);
  assert.equal(memberTier('error'), 0);
  assert.equal(memberTier('sleeping'), 1);
});

test('sortRowMembers: 休眠即使最近互動較新仍排在活躍之後', () => {
  const list = [
    { id: 'sleep-new', state: 'sleeping', createdAt: 1, stateSince: 9999, parentId: null },
    { id: 'idle-old',  state: 'idle',     createdAt: 2, stateSince: 100,  parentId: null },
    { id: 'work-mid',  state: 'working',  createdAt: 3, stateSince: 500,  parentId: null },
  ];
  assert.deepEqual(sortRowMembers(list).map(a => a.id), ['work-mid', 'idle-old', 'sleep-new']);
});

test('sortRowMembers: 同層內手動排過優先於最近互動,未排過依最近互動由新到舊', () => {
  const list = [
    { id: 'u1', state: 'idle', createdAt: 1, stateSince: 5000, parentId: null },
    { id: 'u2', state: 'idle', createdAt: 2, stateSince: 9000, parentId: null },
    { id: 'm1', state: 'idle', createdAt: 3, stateSince: 100,  parentId: null },
    { id: 'm2', state: 'idle', createdAt: 4, stateSince: 50,   parentId: null },
  ];
  assert.deepEqual(sortRowMembers(list, ['m2', 'm1']).map(a => a.id), ['m2', 'm1', 'u2', 'u1']);
});

test('整合(dropcheck 5 種情境): 每次拖動放開後的實際排序必須與預覽完全一致', () => {
  const ag = (id, since, state = 'idle') => ({ id, state, createdAt: 1, stateSince: since, parentId: null });
  const A = [ag('a', 400), ag('b', 300), ag('c', 200), ag('d', 100)];
  const cases = [
    [[], 'd', 2, 'unranked: d -> idx2'],
    [[], 'a', 3, 'unranked: a -> last'],
    [[], 'c', 0, 'unranked: c -> first'],
    [['a'], 'a', 3, 'a manual -> last'],
    [['b'], 'd', 1, 'b manual, d -> idx1'],
  ];
  for (const [explicit, id, toIdx, label] of cases) {
    const shown = sortRowMembers(orderAgents(A, explicit), explicit);
    const preview = moveInTier(shown, id, toIdx).list;
    const next = dropExplicitOrder(explicit, preview, id);
    const after = sortRowMembers(orderAgents(A, next), next);
    assert.deepEqual(
      after.map(a => a.id),
      preview.map(a => a.id),
      `${label}: preview=${preview.map(a => a.id).join(',')} saved=${JSON.stringify(next)} after=${after.map(a => a.id).join(',')}`,
    );
  }
});

test('整合(orderAgents + promoteExplicitOrder + sortRowMembers): ⤒ 一次後未排過的仍照最近互動排,休眠仍在後', () => {
  const agents = [
    { id: 'u1', state: 'idle',     createdAt: 1, stateSince: 1000, parentId: null },
    { id: 'u2', state: 'idle',     createdAt: 2, stateSince: 3000, parentId: null },
    { id: 'p1', state: 'idle',     createdAt: 3, stateSince: 100,  parentId: null },
    { id: 's1', state: 'sleeping', createdAt: 4, stateSince: 9999, parentId: null },
  ];
  const nextOrder = promoteExplicitOrder([], 'p1');
  assert.deepEqual(nextOrder, ['p1']);
  const updated = agents.map(a => (a.id === 'u1' ? { ...a, stateSince: 8000 } : a));
  assert.deepEqual(sortRowMembers(orderAgents(updated, nextOrder), nextOrder).map(a => a.id), ['p1', 'u1', 'u2', 's1']);
});

test('整合(dropExplicitOrder): 拖到第 0 位時排在後面的未排過節點仍照最近互動排', () => {
  const agents = [
    { id: 'm1', state: 'idle',     createdAt: 1, stateSince: 100,  parentId: null },
    { id: 'u1', state: 'idle',     createdAt: 2, stateSince: 2000, parentId: null },
    { id: 'u2', state: 'idle',     createdAt: 3, stateSince: 5000, parentId: null },
    { id: 'u3', state: 'idle',     createdAt: 4, stateSince: 1000, parentId: null },
    { id: 's1', state: 'sleeping', createdAt: 5, stateSince: 9999, parentId: null },
  ];
  const initial = sortRowMembers(orderAgents(agents, ['m1']), ['m1']);
  const preview = moveInTier(initial, 'u3', 0).list;
  const nextOrder = dropExplicitOrder(['m1'], preview, 'u3');
  assert.deepEqual(nextOrder, ['u3', 'm1']);
  const updated = agents.map(a => (a.id === 'u1' ? { ...a, stateSince: 9000 } : a));
  assert.deepEqual(sortRowMembers(orderAgents(updated, nextOrder), nextOrder).map(a => a.id), ['u3', 'm1', 'u1', 'u2', 's1']);
});

test('整合(既有案例保留): orderAgents 手動順序 + 兩層穩定分層', () => {
  const agents = [
    { id: 'a', state: 'sleeping', createdAt: 1, stateSince: 9000, parentId: null },
    { id: 'b', state: 'idle',     createdAt: 2, stateSince: 200,  parentId: null },
    { id: 'c', state: 'working',  createdAt: 3, stateSince: 100,  parentId: null },
    { id: 'sub', state: 'idle',   createdAt: 4, stateSince: 50,   parentId: 'b' },
  ];
  const order = ['a', 'c', 'b'];
  const ordered = orderAgents(agents, order);
  assert.deepEqual(ordered.map(x => x.id), ['a', 'c', 'b', 'sub']);
  const tops = ordered.filter(x => !x.parentId);
  assert.deepEqual(sortRowMembers(tops, order).map(x => x.id), ['c', 'b', 'a']);
});

test('migrateNodeOrderOnce: B 保留且不擋住後續切到 A;切到 A 清空一次;A 下 ⤒ 後重載仍保留', () => {
  assert.equal(LEGACY_ORDER_MIGRATION_MODE, 'B');
  // 1. 用 B 載入,順序保留,旗標記錄 'B'
  const resB = migrateNodeOrderOnce(['x1', 'x2', 'x3'], undefined, 'B');
  assert.deepEqual(resB.order, ['x1', 'x2', 'x3']);
  assert.equal(resB.nextFlag, 'B');
  assert.equal(resB.changed, false);
  // 2. 之後改用 A 載入(帶著 B 旗標),順序被清空一次並寫入 'A'
  const resA1 = migrateNodeOrderOnce(resB.order, resB.nextFlag, 'A');
  assert.deepEqual(resA1.order, []);
  assert.equal(resA1.nextFlag, 'A');
  assert.equal(resA1.changed, true);
  // 3. 在 A 下 ⤒ 一次,再用 A 載入一次,⤒ 的結果要保留
  const afterFront = promoteExplicitOrder(resA1.order, 'target-1');
  assert.deepEqual(afterFront, ['target-1']);
  const resA2 = migrateNodeOrderOnce(afterFront, resA1.nextFlag, 'A');
  assert.deepEqual(resA2.order, ['target-1']);
  assert.equal(resA2.nextFlag, null);
  assert.equal(resA2.changed, false);
});

test('splitRowMembers: 超過 5 個顯示正好 5 個 +N,選中第 6+ 名拉進前 5 且不重複', () => {
  const arr = [1, 2, 3, 4, 5, 6, 7].map(i => ({ id: `a${i}` }));
  const s1 = splitRowMembers(arr, 5, null);
  assert.deepEqual(s1.vis.map(a => a.id), ['a1', 'a2', 'a3', 'a4', 'a5']);
  assert.deepEqual(s1.rest.map(a => a.id), ['a6', 'a7']);
  const s2 = splitRowMembers(arr, 5, 'a7');
  assert.equal(s2.vis.length, 5);
  assert.ok(s2.vis.some(a => a.id === 'a7'));
  assert.ok(!s2.rest.some(a => a.id === 'a7'));
  assert.ok(s2.rest.some(a => a.id === 'a5'));
});

test('moveInTier: 拖動預覽限制在同層內(活躍不可跨進休眠)', () => {
  const arr = [
    { id: 'a1', state: 'idle', createdAt: 1, parentId: null },
    { id: 'a2', state: 'working', createdAt: 2, parentId: null },
    { id: 's1', state: 'sleeping', createdAt: 3, parentId: null },
  ];
  const m = moveInTier(arr, 'a1', 2);
  assert.deepEqual(m.list.map(a => a.id), ['a2', 'a1', 's1']);
  assert.equal(m.idx, 1);
});

console.log(`\n${passed} 項通過`);
