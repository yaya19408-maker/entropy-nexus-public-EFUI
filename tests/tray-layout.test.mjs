import assert from 'node:assert/strict';
import {
  MIN_SCALE,
  TRAY_MAX_SCALE,
  computeStageLayout,
  computeTrayMaxScale,
} from '../src/renderer/src/ring-layout.ts';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

test('全展開時 computeTrayMaxScale 嚴格為 1.0', () => {
  assert.equal(computeTrayMaxScale(1580, 770, 1580, 770), 1);
  assert.equal(computeTrayMaxScale(940, 452, 940, 452), 1);
  assert.equal(computeTrayMaxScale(1400, 700, 1580, 770), 1);
  assert.equal(computeTrayMaxScale(0, 0, 1580, 770), 1);
});

test('托盤收合時縮放連續單調增加且不超過 TRAY_MAX_SCALE', () => {
  let prev = 1;
  for (let dh = 0; dh <= 240; dh += 20) {
    const s = computeTrayMaxScale(1580, 770 + dh, 1580, 770);
    assert.ok(s >= prev, `non-monotonic at dh=${dh}: ${s} < ${prev}`);
    assert.ok(s <= TRAY_MAX_SCALE + 1e-9);
    prev = s;
  }
  const allShut = computeTrayMaxScale(1886, 978, 1580, 770);
  assert.equal(allShut, TRAY_MAX_SCALE);
});

test('1920×1080 與 1280×720 收合後不裁切且維持 3/2 欄動態牆空間', () => {
  const s1920All = computeStageLayout(1886, 978, false, false, false, computeTrayMaxScale(1886, 978, 1580, 770));
  assert.equal(s1920All.scale, TRAY_MAX_SCALE);
  assert.ok(s1920All.lh >= 628, `1920 all-shut lh=${s1920All.lh}`);
  const feedW1920 = s1920All.lw - (28 + 158 + 294 + 16) - 16 - 12;
  assert.ok(feedW1920 >= 980, `1920 all-shut should fit 3 feed cols, got ${feedW1920}`);

  const s1280Top = computeStageLayout(940, 556, false, false, false, computeTrayMaxScale(940, 556, 940, 452));
  assert.ok(s1280Top.scale > MIN_SCALE && s1280Top.scale < 1, `1280 top-shut scale=${s1280Top.scale}`);
  const s1280All = computeStageLayout(1246, 608, false, false, false, computeTrayMaxScale(1246, 608, 940, 452));
  assert.ok(s1280All.scale > s1280Top.scale, `1280 all-shut should exceed top-shut: ${s1280All.scale} <= ${s1280Top.scale}`);
  assert.ok(s1280All.lh >= 627, `1280 all-shut lh=${s1280All.lh}`);
});

test('meetingOnly 模式維持上限 1.0 不受托盤放大影響', () => {
  const m = computeStageLayout(800, 900, true, false, false, TRAY_MAX_SCALE);
  assert.equal(m.scale, 1);
});

console.log(`\n${passed} 項通過`);
