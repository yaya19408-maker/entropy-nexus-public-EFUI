// 驗收：可插拔主題包（第一期）— 白名單驗證、安全擋惡意值／SVG／路徑跳脫／超限、匯入預覽、退回預設、移除留底。
// 用法：node tests/theme-pack.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);

const shared = await import('../src/shared/theme-pack.ts');
const mgr = await import('../src/main/theme-packs.ts');

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const demoAmber = join(rootDir, 'docs', 'examples', 'themes', 'amber-slate');
const demoMist = join(rootDir, 'docs', 'examples', 'themes', 'mist-harbor');

const tmp = mkdtempSync(join(tmpdir(), 'nexus-theme-pack-test-'));
const storeDir = join(tmp, 'themes');
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('[ok]', name); };

try {
  // 1) 兩個示範包：驗證、預覽、匯入、讀取 payload
  await test('兩個示範包可預覽、匯入與讀取', () => {
    const pv1 = mgr.previewThemePackFolder(demoAmber);
    assert.equal(pv1.manifest.id, 'amber-slate');
    assert.equal(pv1.warnings.length, 0);
    assert.equal(pv1.backgroundDataUrl, null);

    const pv2 = mgr.previewThemePackFolder(demoMist);
    assert.equal(pv2.manifest.id, 'mist-harbor');
    assert.equal(pv2.warnings.length, 0);
    assert.ok(pv2.backgroundDataUrl?.startsWith('data:image/png;base64,'));

    const info1 = mgr.importThemePackFolder(storeDir, demoAmber);
    assert.equal(info1.id, 'amber-slate');
    const info2 = mgr.importThemePackFolder(storeDir, demoMist);
    assert.equal(info2.id, 'mist-harbor');
    assert.equal(info2.hasBackground, true);

    const list = mgr.loadThemePacks(storeDir);
    assert.equal(list.errors.length, 0);
    assert.deepEqual(list.items.map(i => i.id), ['amber-slate', 'mist-harbor']);

    const payload = mgr.readThemePackPayload(storeDir, 'mist-harbor');
    assert.ok(payload);
    assert.equal(payload.dark['--signal'], '#5ad2f4');
    assert.ok(payload.backgroundDataUrl?.startsWith('data:image/png;base64,'));
  });

  // 2) ID 與必填欄位限制
  await test('擋內建 ID 衝突、不合法 ID、錯誤 format 與缺必填欄位', () => {
    const base = { format: shared.THEME_PACK_FORMAT, id: 'valid-pack', name: 'Valid', author: 'A', license: 'MIT', dark: {}, light: {} };
    for (const badId of ['ef', 'vh', 'aq', 'a', 'Upper', '1abc', 'bad_id', '../x', '']) {
      assert.throws(() => shared.parseThemeManifest({ ...base, id: badId }));
    }
    assert.throws(() => shared.parseThemeManifest({ ...base, format: 'nexus.theme/99' }));
    assert.throws(() => shared.parseThemeManifest({ ...base, name: '' }));
    assert.throws(() => shared.parseThemeManifest({ ...base, author: '' }));
    assert.throws(() => shared.parseThemeManifest({ ...base, license: '' }));
  });

  // 3) 變數白名單與注入字元過濾
  await test('惡意變數值被忽略並記錄警告，合法值保留', () => {
    const { manifest, warnings } = shared.parseThemeManifest({
      format: shared.THEME_PACK_FORMAT,
      id: 'sec-check',
      name: 'Security Check',
      author: 'Tester',
      license: 'MIT',
      dark: {
        '--bg': '#123456',
        '--panel': 'red; } body { display: none }',
        '--signal': 'url(https://evil.invalid/x.png)',
        '--text': '#ededed /* evil */',
        '--accent': 'expression(alert(1))',
        '--bg-rgb': '256 0 0',
        '--ink-rgb': '20 30 40',
        '--cut': '999px',
        '--radius-sm': '6px',
        '--blur': '999',
        '--motion-scale': '1.2',
        '--font': 'EvilBundledFont, sans-serif',
        '--font-text': 'Segoe UI, sans-serif',
        '--ease': 'cubic-bezier(0.2, 0.7, 0.1, 1)',
        '--unknown-var': '#ffffff',
      },
      light: {
        '--bg': '#f4f4f2',
        '--danger': 'rgba(179, 38, 30, 0.9)',
      },
    });
    assert.equal(manifest.dark['--bg'], '#123456');
    assert.equal(manifest.dark['--ink-rgb'], '20 30 40');
    assert.equal(manifest.dark['--radius-sm'], '6px');
    assert.equal(manifest.dark['--motion-scale'], '1.2');
    assert.equal(manifest.dark['--font-text'], '"Segoe UI", sans-serif');
    assert.equal(manifest.dark['--ease'], 'cubic-bezier(0.2, 0.7, 0.1, 1)');
    assert.equal(manifest.light['--danger'], 'rgba(179, 38, 30, 0.9)');
    for (const badKey of ['--panel', '--signal', '--text', '--accent', '--bg-rgb', '--cut', '--blur', '--font', '--unknown-var']) {
      assert.equal(manifest.dark[badKey], undefined, `${badKey} should be ignored`);
    }
    assert.ok(warnings.length >= 9, `expected >=9 warnings, got ${warnings.length}`);
  });

  // 4) 圖片安全：SVG、偽裝檔、外部 URL、路徑跳脫、超大尺寸／檔案
  await test('擋 SVG、偽裝 SVG 的 .png、外部 URL 與路徑跳脫', () => {
    for (const badPath of ['bg.svg', '../secret.png', '/etc/passwd.png', 'C:\\x.png', 'https://evil.invalid/a.png', 'data:image/png;base64,aaaa', 'sub/../../a.png']) {
      assert.equal(shared.isSafeRelativeImagePath(badPath), false, badPath);
      assert.throws(() => shared.parseThemeManifest({
        format: shared.THEME_PACK_FORMAT, id: 'bad-img', name: 'Bad', author: 'A', license: 'MIT', background: badPath, dark: {}, light: {},
      }));
    }

    // 偽裝 SVG 內容的 background.png
    const fakeDir = join(tmp, 'fake-svg');
    mkdirSync(fakeDir, { recursive: true });
    writeFileSync(join(fakeDir, 'theme.json'), JSON.stringify({
      format: shared.THEME_PACK_FORMAT, id: 'fake-svg', name: 'Fake SVG', author: 'A', license: 'MIT', background: 'background.png', dark: {}, light: {},
    }));
    writeFileSync(join(fakeDir, 'background.png'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.throws(() => mgr.previewThemePackFolder(fakeDir), /PNG\/JPEG\/WebP/);
  });

  await test('擋超大圖片尺寸（>4096）與超大單檔（>8MB）', () => {
    // 偽造合法 PNG header 但寬度 5000px
    const bigDimBuf = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bigDimBuf, 0);
    bigDimBuf.writeUInt32BE(13, 8);
    bigDimBuf.write('IHDR', 12, 'ascii');
    bigDimBuf.writeUInt32BE(5000, 16);
    bigDimBuf.writeUInt32BE(100, 20);
    const bigDimDir = join(tmp, 'big-dim');
    mkdirSync(bigDimDir, { recursive: true });
    writeFileSync(join(bigDimDir, 'theme.json'), JSON.stringify({
      format: shared.THEME_PACK_FORMAT, id: 'big-dim', name: 'Big Dim', author: 'A', license: 'MIT', background: 'bg.png', dark: {}, light: {},
    }));
    writeFileSync(join(bigDimDir, 'bg.png'), bigDimBuf);
    assert.throws(() => mgr.previewThemePackFolder(bigDimDir), /尺寸超過上限/);

    // 超過 8MB 單檔
    const bigFileDir = join(tmp, 'big-file');
    mkdirSync(bigFileDir, { recursive: true });
    writeFileSync(join(bigFileDir, 'theme.json'), JSON.stringify({
      format: shared.THEME_PACK_FORMAT, id: 'big-file', name: 'Big File', author: 'A', license: 'MIT', background: 'bg.png', dark: {}, light: {},
    }));
    writeFileSync(join(bigFileDir, 'bg.png'), Buffer.alloc(shared.THEME_PACK_MAX_IMAGE_BYTES + 16));
    assert.throws(() => mgr.previewThemePackFolder(bigFileDir), /單檔上限/);
  });

  // 5) 匯入只複製白名單檔案（忽略額外 .js / .css / .svg）
  await test('匯入時忽略資料夾內的 .js / .css / .svg 等多餘檔案', () => {
    const dirtyDir = join(tmp, 'dirty-pack');
    mkdirSync(dirtyDir, { recursive: true });
    writeFileSync(join(dirtyDir, 'theme.json'), JSON.stringify({
      format: shared.THEME_PACK_FORMAT, id: 'clean-only', name: 'Clean Only', author: 'A', license: 'MIT', dark: { '--bg': '#111111' }, light: {},
    }));
    writeFileSync(join(dirtyDir, 'evil.js'), 'console.log(1)');
    writeFileSync(join(dirtyDir, 'extra.css'), 'body { display: none; }');
    writeFileSync(join(dirtyDir, 'bad.svg'), '<svg/>');

    mgr.importThemePackFolder(storeDir, dirtyDir);
    const copied = readdirSync(join(storeDir, 'clean-only')).sort();
    assert.deepEqual(copied, ['theme.json']);
  });

  // 6) 符號連結跳出檢查（若 Windows 不允許建 symlink 則略過）
  await test('符號連結圖片拒絕載入（若環境不允許建 symlink 則略過）', () => {
    const outside = join(tmp, 'outside.png');
    writeFileSync(outside, readFileSync(join(demoMist, 'background.png')));
    const symDir = join(tmp, 'sym-pack');
    mkdirSync(symDir, { recursive: true });
    writeFileSync(join(symDir, 'theme.json'), JSON.stringify({
      format: shared.THEME_PACK_FORMAT, id: 'sym-pack', name: 'Sym Pack', author: 'A', license: 'MIT', background: 'background.png', dark: {}, light: {},
    }));
    try {
      symlinkSync(outside, join(symDir, 'background.png'));
    } catch (e) {
      if (e && (e.code === 'EPERM' || e.code === 'EACCES')) {
        console.log('[skip] 系統不允許建立 symlink，略過 symlink 斷言');
        return;
      }
      throw e;
    }
    assert.throws(() => mgr.previewThemePackFolder(symDir), /符號連結/);
  });

  // 7) 圖片遺失／損壞時只退背景圖，變數照常套用
  await test('背景圖遺失時只退背景圖，變數照常套用', () => {
    rmSync(join(storeDir, 'mist-harbor', 'background.png'));
    const payload = mgr.readThemePackPayload(storeDir, 'mist-harbor');
    assert.ok(payload);
    assert.equal(payload.backgroundDataUrl, null);
    assert.equal(payload.dark['--signal'], '#5ad2f4');
    assert.ok(payload.warnings.some(w => /背景圖/.test(w)));
  });

  // 8) 啟用中不可移除；未啟用移除時移至 已移除/ 留底
  await test('啟用中主題包不可移除；移除後移到 已移除/ 留底', () => {
    assert.throws(() => mgr.removeThemePack(storeDir, 'ef', 'ef'), /內建主題/);
    assert.throws(() => mgr.removeThemePack(storeDir, 'amber-slate', 'amber-slate'), /使用中/);
    assert.equal(mgr.removeThemePack(storeDir, 'amber-slate', 'ef', 1700000000000), true);
    assert.equal(existsSync(join(storeDir, 'amber-slate')), false);
    assert.ok(existsSync(join(storeDir, '已移除')));
    assert.ok(readdirSync(join(storeDir, '已移除')).some(n => n.startsWith('amber-slate-')));
  });

  console.log(`\n${passed} 項通過`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
