import assert from 'node:assert/strict';
import {
  INITIAL_VISIBLE,
  LOAD_STEP,
  HISTORY_CACHE_LIMIT,
  HISTORY_CACHE_TTL_MS,
  sliceVisibleItems,
  nextVisibleCount,
  createHistoryCache,
} from '../src/renderer/src/dialog-window.ts';

// 1. Default constants
assert.equal(INITIAL_VISIBLE, 60);
assert.equal(LOAD_STEP, 80);
assert.equal(HISTORY_CACHE_LIMIT, 4);
assert.equal(HISTORY_CACHE_TTL_MS, 10_000);

// 2. sliceVisibleItems
const small = Array.from({ length: 25 }, (_, i) => i + 1);
const s1 = sliceVisibleItems(small, INITIAL_VISIBLE);
assert.equal(s1.hiddenCount, 0);
assert.equal(s1.visible.length, 25);
assert.deepEqual(s1.visible, small);

const large = Array.from({ length: 200 }, (_, i) => i + 1);
const s2 = sliceVisibleItems(large, INITIAL_VISIBLE);
assert.equal(s2.hiddenCount, 140);
assert.equal(s2.visible.length, 60);
assert.equal(s2.visible[0], 141);
assert.equal(s2.visible[59], 200);

// 3. nextVisibleCount
assert.equal(nextVisibleCount(200, 60), 140);
assert.equal(nextVisibleCount(200, 140), 200);
assert.equal(nextVisibleCount(200, 200), 200);
assert.equal(nextVisibleCount(10, 60), 10);

// 4. createHistoryCache: LRU + TTL
let clock = 1000;
const cache = createHistoryCache({ limit: 4, ttlMs: 10_000, now: () => clock });
cache.set('a', [1]);
cache.set('b', [2]);
cache.set('c', [3]);
cache.set('d', [4]);
assert.equal(cache.size(), 4);

// Touch 'a' so 'b' becomes LRU
assert.deepEqual(cache.get('a'), [1]);
cache.set('e', [5]);
assert.equal(cache.size(), 4);
assert.equal(cache.get('b'), null); // evicted
assert.deepEqual(cache.get('a'), [1]);
assert.deepEqual(cache.get('e'), [5]);

// TTL expiry
clock += 10_001;
assert.equal(cache.get('a'), null);
assert.equal(cache.get('c'), null);
assert.equal(cache.get('d'), null);
assert.equal(cache.get('e'), null);
assert.equal(cache.size(), 0);

console.log('通過 dialog-window: constants, windowing, nextVisibleCount, LRU, TTL');
