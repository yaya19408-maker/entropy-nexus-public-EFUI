import assert from 'node:assert/strict';
import {
  BASE_CHIEF_FACE_D,
  BASE_HUB_GAP,
  CHIEF_FACE_D,
  CHIEF_FACE_R,
  HUB_GAP,
  HUB_R,
  L1_IN,
  L1_OUT,
  L2_IN,
  L2_OUT,
  MIN_SCALE,
  RING_SEGS,
  computeStageLayout,
  isInsideL2Sector,
  layoutMeetingNodes,
  roundedPath,
  ZONE_FLOW_ORDER,
  estimateSectionHeight,
  packZoneColumns,
  packZoneRowColumns,
} from '../src/renderer/src/ring-layout.ts';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

test('總管頭像 1.5–2× 基準、綠環間距 = 3× 基準', () => {
  const faceRatio = CHIEF_FACE_D / BASE_CHIEF_FACE_D;
  assert.ok(faceRatio >= 1.5 && faceRatio <= 2.0, `faceRatio=${faceRatio}`);
  assert.equal(HUB_GAP, BASE_HUB_GAP * 3);
  assert.equal(HUB_R - CHIEF_FACE_R, HUB_GAP);
});

test('雙層右半圓幾何: 內層較窄、外層較寬、待命弧度最大', () => {
  const l1 = RING_SEGS.filter(s => s.tier === 1);
  const l2 = RING_SEGS.filter(s => s.tier === 2);
  assert.deepEqual(l1.map(s => s.zone), ['auth', 'fault']);
  assert.deepEqual(l2.map(s => s.zone), ['planning', 'standby', 'active']);
  assert.ok(L1_OUT < L2_IN);
  assert.ok((L1_OUT - L1_IN) < (L2_OUT - L2_IN));
  const arc = z => { const s = l2.find(x => x.zone === z); return s.to - s.from; };
  assert.ok(arc('standby') > arc('planning') && arc('standby') > arc('active'));
});

test('等比例縮放: 1280×720 / 1920×1080 / 2560×1080 下限 0.75、寬度不足時 L1 轉浮層', () => {
  const s1280 = computeStageLayout(940, 474, false, true, true);
  assert.ok(s1280.scale >= MIN_SCALE && s1280.scale <= 1);
  assert.equal(s1280.l1Popover, false, '940px 寬度縮到 0.75 後可用 742px 仍足夠');
  const sTight = computeStageLayout(720, 474, false, true, true);
  assert.equal(sTight.scale, MIN_SCALE);
  assert.equal(sTight.l1Popover, true, '極窄視窗縮到 0.75 仍放不下兩欄時 L1 轉浮層');
  const s1920 = computeStageLayout(1580, 792, false, true, true);
  assert.equal(s1920.scale, 1);
  assert.equal(s1920.l1Popover, false);
  const s2560 = computeStageLayout(2220, 792, false, true, true);
  assert.equal(s2560.scale, 1);
  const sMeet = computeStageLayout(470, 474, true, false, false);
  assert.ok(sMeet.scale >= MIN_SCALE && sMeet.scale <= 1);
  assert.ok(sMeet.cx - HUB_R >= 0);
  const s440 = computeStageLayout(1100, 440, false, true, true);
  assert.ok(s440.scale < MIN_SCALE && s440.scale >= 0.5, `s440.scale=${s440.scale}`);
  assert.ok((s440.cy - L2_OUT) * s440.scale >= 0, '440px 舞台圓環頂部不可被裁');
  assert.ok((s440.cy + L2_OUT) * s440.scale <= 440, '440px 舞台圓環底部不可被裁');
  assert.ok((s1280.cy - L2_OUT) * s1280.scale >= 0 && (s1280.cy + L2_OUT) * s1280.scale <= 474, '1280×720 圓環上下不可被裁');
});

test('開會縮圖 N=1..12: 零重疊、留在綠環內、避開頭像與底部避讓區、1–2 人 ≤ 70%、單調不增', () => {
  let prevD = Infinity;
  for (let n = 1; n <= 12; n++) {
    const ids = Array.from({ length: n }, (_, i) => `a${i}`);
    const pts = layoutMeetingNodes(ids, 0, 0);
    assert.equal(pts.length, n);
    const d = pts[0].r * 2;
    if (n <= 2) assert.ok(d <= CHIEF_FACE_D * 0.7 + 0.01, `n=${n} d=${d}`);
    assert.ok(d <= prevD + 0.01, `n=${n} d=${d} > prev=${prevD}`);
    prevD = d;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const dist = Math.hypot(p.x, p.y);
      assert.ok(dist + p.r <= HUB_R - 10, `n=${n} i=${i} outside hub: ${dist + p.r}`);
      assert.ok(dist - p.r >= CHIEF_FACE_R + 10, `n=${n} i=${i} hits chief: ${dist - p.r}`);
      // 不可落在正下方避讓扇區(y > CHIEF_FACE_R && |x| < 42)
      assert.ok(!(p.y > CHIEF_FACE_R + 8 && Math.abs(p.x) < 38), `n=${n} i=${i} enters bottom clearance (${p.x.toFixed(1)}, ${p.y.toFixed(1)})`);
      for (let j = i + 1; j < pts.length; j++) {
        const q = pts[j];
        const dd = Math.hypot(p.x - q.x, p.y - q.y);
        assert.ok(dd >= p.r + q.r - 0.5, `n=${n} overlap ${i}-${j}: ${dd.toFixed(1)} < ${p.r + q.r}`);
      }
    }
    if (n >= 8) assert.ok(pts.some(p => p.ring === 2), `n=${n} should use 2 rings`);
  }
});

test('圓角路徑與 L2 扇形檢測', () => {
  const p = roundedPath([[0, 0], [100, 0], [100, 100]], 10);
  assert.ok(p.includes('Q100.0,0.0'));
  assert.equal(isInsideL2Sector(270, 0, 0, 0), true);
  assert.equal(isInsideL2Sector(200, 0, 0, 0), false);
  assert.equal(isInsideL2Sector(-270, 0, 0, 0), false);
  assert.equal(isInsideL2Sector(270, -340, 0, 0), false);
});


test('彈性分欄: 左欄優先填滿、不捲動優先、溢位接右欄', () => {
  assert.deepEqual(ZONE_FLOW_ORDER, ['auth', 'fault', 'planning', 'standby', 'active']);
  const secs = [
    { zone: 'auth', height: estimateSectionHeight(2) },
    { zone: 'fault', height: estimateSectionHeight(2) },
    { zone: 'planning', height: estimateSectionHeight(2) },
    { zone: 'standby', height: estimateSectionHeight(3) },
    { zone: 'active', height: estimateSectionHeight(2) },
  ];
  const packed = packZoneColumns(secs, 548);
  assert.deepEqual(packed.left, ['auth', 'fault', 'planning'], '前三組塞滿左欄');
  assert.deepEqual(packed.right, ['standby', 'active'], '放不下接到右欄');
  const fitOne = packZoneColumns(secs.slice(0, 2), 548);
  assert.deepEqual(fitOne.left, ['auth', 'fault']);
  assert.deepEqual(fitOne.right, [], '左欄放得下就不開右欄');
  const tiny = packZoneColumns(secs, 100);
  assert.deepEqual(tiny.left, ['auth'], '極矮時左欄至少放第一組');
  assert.deepEqual(tiny.right, ['fault', 'planning', 'standby', 'active']);
});

test('彈性拆列: 單一長分組溢出左欄時續排右欄,兩欄滿才捲動', () => {
  const single = packZoneRowColumns([{ zone: 'standby', rowCount: 9 }], 500);
  assert.equal(single.left.length, 1);
  assert.equal(single.right.length, 1);
  assert.equal(single.left[0].start, 0);
  assert.equal(single.left[0].continued, false);
  assert.equal(single.right[0].continued, true);
  assert.equal(single.left[0].count + single.right[0].count, 9);
  assert.equal(single.right[0].start, single.left[0].count);
  const fit = packZoneRowColumns([{ zone: 'standby', rowCount: 4 }], 500);
  assert.equal(fit.left.length, 1);
  assert.equal(fit.right.length, 0);
  const multi = packZoneRowColumns([{ zone: 'auth', rowCount: 2 }, { zone: 'standby', rowCount: 8 }], 500);
  assert.deepEqual(multi.left.map(x => x.zone), ['auth', 'standby']);
  assert.deepEqual(multi.right.map(x => x.zone), ['standby']);
  assert.equal(multi.right[0].continued, true);
  assert.equal(multi.left[1].count + multi.right[0].count, 8);
  const noOrphan = packZoneRowColumns([{ zone: 'auth', rowCount: 2 }, { zone: 'standby', rowCount: 3 }], 190);
  assert.deepEqual(noOrphan.left.map(x => x.zone), ['auth']);
  assert.deepEqual(noOrphan.right.map(x => x.zone), ['standby']);
  assert.equal(noOrphan.right[0].continued, false);
  const tiny = packZoneRowColumns([{ zone: 'standby', rowCount: 4 }], 40);
  assert.equal(tiny.left[0].count, 1);
  assert.equal(tiny.right[0].count, 3);
  assert.equal(tiny.right[0].continued, true);
});
console.log(`\n${passed} 項通過`);
