// 驗收:圓環主面板環外列排序與溢位切分(白板 #180,純函式)
// 用法:在 ring-180 資料夾執行 node tests/ring-order.test.mjs
import assert from 'node:assert/strict';
import { orderAgents } from '../src/shared/node-order.ts';
import { memberTier, moveInTier, sortRowMembers, splitRowMembers } from '../src/renderer/src/ring-order.ts';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };
const ag = (id, state, createdAt, parentId = null) => ({ id, state, createdAt, parentId });
const ids = list => list.map(a => a.id);

test('memberTier: 忙碌=0、醒著=1、休眠=2', () => {
  assert.equal(memberTier('working'), 0);
  assert.equal(memberTier('planning'), 0);
  assert.equal(memberTier('awaiting'), 0);
  assert.equal(memberTier('idle'), 1);
  assert.equal(memberTier('error'), 1);
  assert.equal(memberTier('lost'), 1);
  assert.equal(memberTier('sleeping'), 2);
});

test('sortRowMembers: 穩定分層,同層內保留 orderAgents 手動順序', () => {
  const list = [
    ag('s1', 'sleeping', 1),
    ag('i1', 'idle', 2),
    ag('w1', 'working', 3),
    ag('i2', 'idle', 4),
    ag('p1', 'planning', 5),
    ag('s2', 'sleeping', 6),
    ag('i3', 'idle', 7),
  ];
  // 手動順序故意反轉各層內部次序
  const ordered = orderAgents(list, ['s2', 'i3', 'p1', 'i1', 'w1', 's1', 'i2']);
  assert.deepEqual(ids(sortRowMembers(ordered)), ['p1', 'w1', 'i3', 'i1', 'i2', 's2', 's1']);
});

test('sortRowMembers: 沒有手動順序時同層依建立時間', () => {
  const list = [ag('s2', 'sleeping', 20), ag('i2', 'idle', 15), ag('i1', 'idle', 5), ag('s1', 'sleeping', 10)];
  assert.deepEqual(ids(sortRowMembers(orderAgents(list, []))), ['i1', 'i2', 's1', 's2']);
});

test('splitRowMembers: 超過 maxv 才溢位到 +N(保留一格給 +N 標記)', () => {
  const list = Array.from({ length: 10 }, (_, i) => ag(`n${i}`, 'idle', i));
  const full = splitRowMembers(list.slice(0, 8), 8, null);
  assert.equal(full.vis.length, 8);
  assert.equal(full.rest.length, 0);
  const over = splitRowMembers(list, 8, null);
  assert.equal(over.vis.length, 7);
  assert.equal(over.rest.length, 3);
  assert.deepEqual(ids(over.rest), ['n7', 'n8', 'n9']);
});

test('splitRowMembers: 被選中但收在 +N 裡的節點拉到可見最後一格', () => {
  const list = Array.from({ length: 10 }, (_, i) => ag(`n${i}`, 'idle', i));
  const out = splitRowMembers(list, 8, 'n9');
  assert.equal(out.vis.length, 7);
  assert.equal(out.vis[6].id, 'n9');
  assert.ok(!out.rest.some(a => a.id === 'n9'));
  assert.equal(out.rest[0].id, 'n6');
  assert.equal(out.rest.length, 3);
});

test('moveInTier: 拖動預覽限制在同一分層內,不會跨層跳位', () => {
  const list = [ag('w1', 'working', 1), ag('i1', 'idle', 2), ag('i2', 'idle', 3), ag('i3', 'idle', 4), ag('s1', 'sleeping', 5)];
  // 嘗試把 i3 拖到 index 0(忙碌層)→ 卡在醒著層起點 index 1
  const up = moveInTier(list, 'i3', 0);
  assert.equal(up.idx, 1);
  assert.deepEqual(ids(up.list), ['w1', 'i3', 'i1', 'i2', 's1']);
  // 嘗試把 i1 拖到 index 4(休眠層)→ 卡在醒著層終點 index 3
  const dn = moveInTier(list, 'i1', 4);
  assert.equal(dn.idx, 3);
  assert.deepEqual(ids(dn.list), ['w1', 'i2', 'i3', 'i1', 's1']);
});

console.log(`\n${passed} 項通過`);
