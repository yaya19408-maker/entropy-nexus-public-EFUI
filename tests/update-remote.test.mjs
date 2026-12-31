// 單元／整合測試：GitHub Releases 檢查、安全下載、雜湊與 Zip-Slip 防護、dry-run 發布腳本稽核。
// 用法：node tests/update-remote.test.mjs（會先用 esbuild/tsc 產出 out/main/*.js？不，直接透過 node --test 或動態轉譯測試 build:test 產物）
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'nexus-remote-test-'));
const repo = join(import.meta.dirname, '..');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// 從 repo 的 src/main/update/remote.ts 與 src/shared/update.ts 編譯成暫存 ESM 供測試（不改專案檔案）
const buildOut = join(root, 'compiled');
const globalsDts = join(root, 'globals.d.ts');
writeFileSync(globalsDts, 'declare const __TEST_HOOKS__: boolean;\n');
execFileSync(join(repo, 'node_modules/.bin/tsc.cmd'), ['--outDir', buildOut, '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--typeRoots', join(repo, 'node_modules/@types'),
  globalsDts,
  join(repo, 'src/shared/update.ts'),
  join(repo, 'src/main/update/link.ts'),
  join(repo, 'src/main/update/files.ts'),
  join(repo, 'src/main/update/remote.ts'),
], { cwd: root, shell: true, stdio: 'pipe' });
// 替換 __TEST_HOOKS__ 避免未定義
const filesJs = join(buildOut, 'main/update/files.js');
writeFileSync(filesJs, `const __TEST_HOOKS__ = false;\n` + readFileSync(filesJs, 'utf8'));

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const shared = require(join(buildOut, 'shared/update.js'));
const remote = require(join(buildOut, 'main/update/remote.js'));

const makeZip = (files, outZip) => {
  const srcRoot = mkdtempSync(join(root, 'zipsrc-'));
  for (const [entry, content] of Object.entries(files)) {
    const clean = entry.replace(/\//g, '\\');
    const dir = join(srcRoot, clean.includes('\\') ? clean.slice(0, clean.lastIndexOf('\\')) : '');
    if (dir && dir !== srcRoot) mkdirSync(dir, { recursive: true });
    writeFileSync(join(srcRoot, clean), content);
  }
  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$fs = [IO.File]::Open($env:Z_OUT, [IO.FileMode]::Create)
$z = New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create, $false)
try {
  Get-ChildItem -LiteralPath $env:Z_SRC -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($env:Z_SRC.Length).TrimStart('\\','/').Replace('\\','/')
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, $_.FullName, $rel, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $z.Dispose(); $fs.Dispose() }
`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, Z_SRC: srcRoot, Z_OUT: outZip } });
};

let server = null;
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`通過 ${name}`);
};

try {
  // 準備一組合法的遠端套件
  const pkgFiles = {
    'app.exe': 'fake-exe-binary',
    'resources/runtime.dll': 'fake-runtime-dll',
    'resources/app.asar': 'fake-asar-content',
    'resources/build.json': JSON.stringify({ build: 200, version: '1.9.4', commit: 'forkabc', builder: 'ci', builtAt: '2026-12-25T00:00:00.000Z' }),
  };
  const validZip = join(root, 'entropy-nexus-build-200.zip');
  makeZip(Object.fromEntries(Object.entries(pkgFiles).map(([k, v]) => [`build-200/${k}`, v])), validZip);
  const validZipBuf = readFileSync(validZip);
  const validZipSha = sha256(validZipBuf);
  const validManifest = JSON.stringify({
    schema: 1, build: 200, version: '1.9.4', commit: 'forkabc', builder: 'ci', builtAt: '2026-12-25T00:00:00.000Z',
    dir: 'build-200', exe: 'app.exe', notes: ['測試遠端更新'],
    files: Object.fromEntries(Object.entries(pkgFiles).map(([k, v]) => [k, { sha256: sha256(Buffer.from(v)), size: Buffer.byteLength(v) }])),
  });
  const validManifestSha = sha256(Buffer.from(validManifest, 'utf8'));
  const validSums = `${validZipSha}  entropy-nexus-build-200.zip\n${validManifestSha}  manifest.json\n`;

  // 一個可切換情境的本地假伺服器
  let mode = 'ok';
  let baseUrl = '';
  server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (mode === 'stall') { setTimeout(() => { try { res.end('{}'); } catch {} }, 1500); return; }
    if (mode === '403') { res.writeHead(403); res.end('rate limited'); return; }
    if (mode === '429') { res.writeHead(429); res.end('too many'); return; }
    if (mode === '404') { res.writeHead(404); res.end('not found'); return; }
    if (mode === 'badjson') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{not json'); return; }
    if (url === '/latest') {
      const assets = [
        { name: 'manifest.json', size: Buffer.byteLength(validManifest), browser_download_url: `${baseUrl}/manifest.json` },
        { name: 'SHA256SUMS.txt', size: Buffer.byteLength(validSums), browser_download_url: `${baseUrl}/SHA256SUMS.txt` },
        { name: 'entropy-nexus-build-200.zip', size: validZipBuf.length, browser_download_url: mode === 'evilurl' ? 'https://evil.example.com/pkg.zip' : `${baseUrl}/entropy-nexus-build-200.zip` },
      ];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v1.9.4-b200', draft: false, prerelease: false, assets }));
      return;
    }
    if (url === '/manifest.json') { res.writeHead(200); res.end(mode === 'tampermf' ? validManifest + ' ' : validManifest); return; }
    if (url === '/SHA256SUMS.txt') { res.writeHead(200); res.end(validSums); return; }
    if (url === '/entropy-nexus-build-200.zip') { res.writeHead(200); res.end(validZipBuf); return; }
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  await test('repo 寫死為使用者 fork 且不含原版網址', async () => {
    assert.equal(shared.GITHUB_RELEASE_REPO, 'yaya19408-maker/entropy-nexus-public-EFUI');
    assert.ok(shared.GITHUB_RELEASE_API.includes('yaya19408-maker/entropy-nexus-public-EFUI'));
    assert.equal(shared.isAllowedDownloadUrl('https://evil.example.com/a.zip'), false);
    assert.equal(shared.isAllowedDownloadUrl('http://github.com/a.zip'), false);
    assert.equal(shared.isAllowedDownloadUrl('https://github.com/yaya19408-maker/a.zip'), true);
    assert.equal(shared.isAllowedDownloadUrl('https://objects.githubusercontent.com/a.zip'), true);
  });

  await test('遠端有新版(commit 不同但 build 較大)可正確偵測', async () => {
    mode = 'ok';
    const rel = await remote.checkLatestRelease(100, { apiUrl: `${baseUrl}/latest`, timeoutMs: 2000, allowLocalHttp: true });
    assert.ok(rel);
    assert.equal(rel.manifest.build, 200);
    assert.equal(rel.zipSha256, validZipSha);
  });

  await test('build 等於或小於目前版本時略過', async () => {
    mode = 'ok';
    assert.equal(await remote.checkLatestRelease(200, { apiUrl: `${baseUrl}/latest`, timeoutMs: 2000, allowLocalHttp: true }), null);
    assert.equal(await remote.checkLatestRelease(250, { apiUrl: `${baseUrl}/latest`, timeoutMs: 2000, allowLocalHttp: true }), null);
  });

  await test('離線、逾時、403、429、404、壞 JSON、竄改 manifest、非白名單網址皆安靜回傳 null', async () => {
    assert.equal(await remote.checkLatestRelease(100, { apiUrl: 'http://127.0.0.1:1/latest', timeoutMs: 500, allowLocalHttp: true }), null);
    for (const m of ['stall', '403', '429', '404', 'badjson', 'tampermf', 'evilurl']) {
      mode = m;
      const got = await remote.checkLatestRelease(100, { apiUrl: `${baseUrl}/latest`, timeoutMs: 250, allowLocalHttp: true });
      assert.equal(got, null, `mode=${m} 應回傳 null`);
    }
  });

  await test('進度計算:本機與遠端流程皆單調遞增且完成為 100', async () => {
    assert.equal(shared.updatePercent({ phase: 'running', stage: 'download', ratio: 0, remote: true }), 0);
    assert.equal(shared.updatePercent({ phase: 'running', stage: 'download', ratio: 1, remote: true }), 32);
    assert.equal(shared.updatePercent({ phase: 'running', stage: 'verify', ratio: 0, remote: true }), 32);
    assert.equal(shared.updatePercent({ phase: 'done', stage: 'check', ratio: 1, remote: true }), 100);
    assert.equal(shared.updatePercent({ phase: 'running', stage: 'verify', ratio: 1 }), 40);
    assert.equal(shared.updatePercent({ phase: 'running', stage: 'close', ratio: 0 }), 40);
    assert.equal(shared.updatePercent({ phase: 'done', stage: 'check', ratio: 1 }), 100);
  });

  await test('Zip-Slip 防護:拒絕 ../、磁碟代號、意外根目錄與額外檔案', async () => {
    const mf = JSON.parse(validManifest);
    assert.equal(shared.safeZipEntry('build-200/../evil.dll'), null);
    assert.equal(shared.safeZipEntry('C:/evil.dll'), null);
    assert.equal(shared.safeZipEntry('/etc/passwd'), null);
    assert.equal(shared.safeZipEntry('build-200/resources/app.asar'), 'build-200/resources/app.asar');
    assert.throws(() => remote.validateZipEntryList(['build-200/evil.dll'], mf));
    assert.throws(() => remote.validateZipEntryList(['other/app.exe'], mf));
    assert.throws(() => remote.validateZipEntryList(['build-200/../app.exe'], mf));
    remote.validateZipEntryList(['build-200/app.exe', 'build-200/resources/app.asar', 'build-200/resources/build.json'], mf);
  });

  await test('按更新下載 -> 驗證大小/SHA-256 -> 安全解壓 -> 放入 feed(先資料夾後 manifest)', async () => {
    mode = 'ok';
    const rel = await remote.checkLatestRelease(100, { apiUrl: `${baseUrl}/latest`, timeoutMs: 2000, allowLocalHttp: true });
    assert.ok(rel);
    const feedDir = join(root, 'feed');
    const prog = [];
    await remote.downloadAndInstallToFeed(rel, feedDir, root, r => prog.push(r), { allowLocalHttp: true, timeoutMs: 5000 });
    assert.ok(prog.length > 0 && prog.at(-1) === 1);
    assert.equal(readFileSync(join(feedDir, 'build-200/resources/app.asar'), 'utf8'), 'fake-asar-content');
    assert.equal(JSON.parse(readFileSync(join(feedDir, 'manifest.json'), 'utf8')).build, 200);
    // 不可殘留暫存資料夾
    const left = (await import('node:fs')).readdirSync(feedDir);
    assert.deepEqual(left.sort(), ['build-200', 'manifest.json']);
  });

  await test('下載檔 SHA-256 不符時拒絕放入 feed 且清除暫存', async () => {
    mode = 'ok';
    const rel = await remote.checkLatestRelease(100, { apiUrl: `${baseUrl}/latest`, timeoutMs: 2000, allowLocalHttp: true });
    assert.ok(rel);
    const badRel = { ...rel, zipSha256: '0'.repeat(64) };
    const feedDir = join(root, 'feed-bad');
    await assert.rejects(() => remote.downloadAndInstallToFeed(badRel, feedDir, root, () => undefined, { allowLocalHttp: true, timeoutMs: 5000 }));
    assert.equal(existsSync(join(feedDir, 'manifest.json')), false);
    assert.equal(existsSync(join(feedDir, 'build-200')), false);
  });

  await test('停滯逾時(#8): 收到標頭後內文停住會逾時取消', async () => {
    const stallSrv = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.write('partial');
      // 故意不呼叫 res.end() 模擬內文卡死
    });
    await new Promise(r => stallSrv.listen(0, '127.0.0.1', r));
    const port = stallSrv.address().port;
    try {
      const got = await remote.checkLatestRelease(100, { apiUrl: `http://127.0.0.1:${port}/latest`, timeoutMs: 250, allowLocalHttp: true });
      assert.equal(got, null);
    } finally {
      stallSrv.closeAllConnections?.();
      stallSrv.close();
    }
  });

  await test('絕不覆蓋本機較新的版本(#6)與清除殘留暫存(#9)', async () => {
    mode = 'ok';
    const rel = await remote.checkLatestRelease(100, { apiUrl: `${baseUrl}/latest`, timeoutMs: 2000, allowLocalHttp: true });
    assert.ok(rel);
    const feedDir = join(root, 'feed-newer');
    mkdirSync(feedDir, { recursive: true });
    const newerMf = { ...rel.manifest, build: 300, dir: 'build-300' };
    writeFileSync(join(feedDir, 'manifest.json'), JSON.stringify(newerMf));
    mkdirSync(join(feedDir, '.dl-tmp-200-12345'), { recursive: true });
    writeFileSync(join(feedDir, 'manifest.json.999.tmp'), 'half');
    assert.equal(remote.cleanupStaleDownloads(feedDir), 2);
    assert.equal(existsSync(join(feedDir, '.dl-tmp-200-12345')), false);
    assert.equal(existsSync(join(feedDir, 'manifest.json.999.tmp')), false);
    await assert.rejects(() => remote.downloadAndInstallToFeed(rel, feedDir, feedDir, () => undefined, { allowLocalHttp: true, timeoutMs: 5000 }));
    assert.equal(JSON.parse(readFileSync(join(feedDir, 'manifest.json'), 'utf8')).build, 300);
  });

  await test('刪舊備份:清單以外的檔案一律搬到 kept-*,不刪使用者的檔案', async () => {
    const files = require(filesJs);
    for (const [label, hasList] of [['沒有舊版清單', false], ['有舊版清單', true]]) {
      const dir = mkdtempSync(join(root, 'prune-'));
      const name = 'backup-1-1';
      const app = ['app.exe', 'resources/app.asar', 'resources/voice-server/server.py', 'Uninstall app.exe'];
      const cache = ['resources/voice-server/__pycache__/server.cpython-312.pyc'];
      const mine = ['my.dll', 'data.bin', 'notes.dat', 'resources/x.txt', 'locales/my.pak', 'swiftshader/my.dll', 'scripts/a.pyc', 'scripts/__pycache__/b.txt', 'resources/voice-server/my.pyc'];
      for (const rel of [...app, ...cache, ...mine]) { const p = join(dir, name, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, rel); }
      writeFileSync(join(dir, 'backups.json'), JSON.stringify([name]));
      const list = app.slice(0, 3);
      if (hasList) writeFileSync(join(dir, name + '.files.json'), JSON.stringify({ build: 1, files: list }));
      assert.deepEqual(files.pruneBackups(dir, 'backup-9-9', Object.fromEntries(list.map(f => [f, {}]))), [name], label);
      for (const rel of mine) assert.ok(existsSync(join(dir, 'kept-' + name, rel)), label + ':使用者的檔案要留下 ' + rel);
      for (const rel of [...app, ...cache]) assert.equal(existsSync(join(dir, 'kept-' + name, rel)), false, label + ':程式檔不搬 ' + rel);
      assert.equal(existsSync(join(dir, name)), false);
    }
  });

  await test('make-release.mjs dry-run: 正常套件通過、含私鑰/字型/信箱/app.asar機密時阻擋(#3,#12)', async () => {
    const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
    const fakeAsar = extra => {
      const pkg = Buffer.from(JSON.stringify({ name: 'entropy-nexus', version }));
      const json = Buffer.from(JSON.stringify({ files: { 'package.json': { size: pkg.length, offset: '0' } } }));
      const padded = json.length + ((4 - (json.length % 4)) % 4);
      const head = Buffer.alloc(16 + padded);
      [4, padded + 8, padded + 4, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4));
      json.copy(head, 16);
      return Buffer.concat([head, pkg, Buffer.from(`\n${extra}\n`)]);
    };
    // make-release 就算 --skip-git-check 也會比對 GitHub 上已發布的編號,用很大的號碼避免撞到
    const B = 90000000;
    // 必須阻擋的案例要核對原因,不然會因為別的檢查(例如讀不到版本)假通過
    const blockedBy = (args, reason, label) => assert.throws(
      () => execFileSync(process.execPath, [join(repo, 'tools/make-release.mjs'), ...args], { stdio: 'pipe' }),
      e => { assert.match(String(e.stderr) + String(e.stdout), reason, label); return true; }, label);
    const fakeApp = join(root, 'relapp');
    mkdirSync(join(fakeApp, 'resources'), { recursive: true });
    writeFileSync(join(fakeApp, 'Entropy Nexus.exe'), 'clean-exe');
    writeFileSync(join(fakeApp, 'resources/app.asar'), fakeAsar('clean'));
    const relOut = join(root, 'relout');
    execFileSync(process.execPath, [
      join(repo, 'tools/make-release.mjs'),
      '--app', fakeApp, '--out', relOut, '--build', String(B), '--commit', 'abc1234', '--skip-git-check', '--note', 'dry-run test',
    ], { stdio: 'pipe' });
    assert.ok(existsSync(join(relOut, `entropy-nexus-build-${B}.zip`)));
    assert.ok(existsSync(join(relOut, `entropy-nexus-app-${B}.zip`)));
    assert.ok(readFileSync(join(relOut, 'SHA256SUMS.txt'), 'utf8').includes(`entropy-nexus-app-${B}.zip`));
    assert.ok(existsSync(join(relOut, 'manifest.json')));
    assert.ok(existsSync(join(relOut, 'SHA256SUMS.txt')));
    assert.ok(existsSync(join(relOut, 'RELEASE_NOTES.md')));

    const rel2 = (app, out, build, ...more) => ['--app', app, '--out', join(root, out), '--build', String(build), ...more];
    // 缺少遠端更新標記且未 --skip-git-check -> 必須阻擋(#3);不帶 --commit,才會走到標記檢查
    blockedBy(rel2(fakeApp, 'relout-stale', B + 3), /缺少遠端更新檢查/, '舊版產物');

    // app.asar 含疑似金鑰 -> 必須阻擋(#12)
    writeFileSync(join(fakeApp, 'resources/app.asar'), fakeAsar('leaked ghp_123456789012345678901234567890'));
    blockedBy(rel2(fakeApp, 'relout-sec', B + 4, '--skip-git-check'), /app\.asar 疑似含金鑰/, '金鑰');
    writeFileSync(join(fakeApp, 'resources/app.asar'), fakeAsar('clean'));

    // 加入禁帶的 .ttf 字型檔 -> 必須阻擋
    writeFileSync(join(fakeApp, 'bad.ttf'), 'font');
    blockedBy(rel2(fakeApp, 'relout-bad', B + 1, '--skip-git-check', '--commit', 'abc1234'), /禁止附帶的檔案類型.*bad\.ttf/, '字型');

    // 移除 .ttf 改加私人信箱 -> 必須阻擋
    rmSync(join(fakeApp, 'bad.ttf'));
    blockedBy(rel2(fakeApp, 'relout-mail', B + 2, '--skip-git-check', '--commit', 'abc1234', '--note', 'contact me@gmail.com'), /含未核准信箱/, '信箱');

    // #2:本機路徑、token、公司信箱、voice-server 內的機密
    const shouldBlock = (label, file, content, reason) => {
      const d = join(root, 'rel-blk-' + label);
      mkdirSync(join(d, 'resources/voice-server'), { recursive: true });
      writeFileSync(join(d, 'Entropy Nexus.exe'), 'clean-exe');
      writeFileSync(join(d, 'resources/app.asar'), fakeAsar('clean'));
      writeFileSync(join(d, file), file.endsWith('app.asar') ? fakeAsar(content) : content);
      blockedBy(rel2(d, 'rel-out-' + label, B + 5, '--skip-git-check'), reason, label);
    };
    const asar = 'resources/app.asar';
    shouldBlock('userpath', asar, 'C:\\Users\\user\\secret.txt', /含本機使用者路徑/);
    shouldBlock('fwdslash', asar, 'D:/EntropicRegression/foo', /含本機使用者路徑/);
    shouldBlock('gho', asar, 'gho_123456789012345678901234567890', /疑似含金鑰/);
    shouldBlock('corpemail', asar, 'dev@acme-corp.io', /含未核准信箱/);
    shouldBlock('voicesrv', 'resources/voice-server/leak.py', 'TOKEN="ghp_123456789012345678901234567890"', /voice-server\/leak\.py 疑似含金鑰/);

    // 影音檔的隨機位元組湊出像信箱的字串:只有信箱比對略過影音檔,文字檔照擋,金鑰與路徑也照擋
    const asarWith = files => {
      const pkg = Buffer.from(JSON.stringify({ name: 'entropy-nexus', version }));
      const all = [['package.json', pkg], ...files.map(([n, b]) => [n, Buffer.isBuffer(b) ? b : Buffer.from(b)])];
      const dir = {}; let off = 0;
      for (const [n, b] of all) {
        const parts = n.split('/'); let cur = dir;
        for (const d of parts.slice(0, -1)) cur = (cur[d] ??= { files: {} }).files;
        cur[parts.at(-1)] = { size: b.length, offset: String(off) }; off += b.length;
      }
      const json = Buffer.from(JSON.stringify({ files: dir }));
      const padded = json.length + ((4 - (json.length % 4)) % 4);
      const head = Buffer.alloc(16 + padded);
      [4, padded + 8, padded + 4, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4));
      json.copy(head, 16);
      return Buffer.concat([head, ...all.map(([, b]) => b)]);
    };
    const noise = Buffer.concat([Buffer.from([0x00, 0xff, 0x13]), Buffer.from('k9@w2q.xk'), Buffer.from([0x8a, 0x00, 0xfe])]);
    const mediaApp = (label, files) => {
      const d = join(root, 'rel-media-' + label);
      mkdirSync(join(d, 'resources'), { recursive: true });
      writeFileSync(join(d, 'Entropy Nexus.exe'), 'clean-exe');
      writeFileSync(join(d, 'resources/app.asar'), asarWith(files));
      return d;
    };
    execFileSync(process.execPath, [join(repo, 'tools/make-release.mjs'),
      ...rel2(mediaApp('ok', [['out/renderer/assets/boot.mp4', noise], ['out/renderer/assets/bg.jpg', noise], ['out/renderer/assets/chime.mp3', noise]]), 'rel-media-out-ok', B + 6, '--skip-git-check', '--commit', 'abc1234')], { stdio: 'pipe' });
    blockedBy(rel2(mediaApp('txt', [['out/renderer/assets/boot.mp4', noise], ['out/renderer/assets/note.txt', noise]]), 'rel-media-out-txt', B + 7, '--skip-git-check'), /app\.asar 含未核准信箱：k9@w2q\.xk/, '文字檔裡的信箱照擋');
    blockedBy(rel2(mediaApp('key', [['out/renderer/assets/boot.mp4', 'x ghp_123456789012345678901234567890 x']]), 'rel-media-out-key', B + 8, '--skip-git-check'), /app\.asar 疑似含金鑰/, '影音檔裡的金鑰照擋');
    blockedBy(rel2(mediaApp('path', [['out/renderer/assets/boot.mp4', 'C:\\Users\\user\\x']]), 'rel-media-out-path', B + 9, '--skip-git-check'), /含本機使用者路徑/, '影音檔裡的路徑照擋');
  });

  await test('差量更新:僅下載 app 包且逐檔核對本機複製檔;缺檔/雜湊不符/HTTP 429/夾帶額外檔皆退回整包', async () => {
    const appOnlyFiles = {
      'build-200/app.exe': pkgFiles['app.exe'],
      'build-200/resources/app.asar': pkgFiles['resources/app.asar'],
      'build-200/resources/build.json': pkgFiles['resources/build.json'],
    };
    const validAppZip = join(root, 'entropy-nexus-app-200.zip');
    makeZip(appOnlyFiles, validAppZip);
    const validAppZipBuf = readFileSync(validAppZip);
    const validAppZipSha = sha256(validAppZipBuf);

    // 含額外檔案的惡意/錯誤差量包(必須被 subset allowlist 擋下並退回整包)
    const smuggledAppZip = join(root, 'entropy-nexus-app-200-smuggle.zip');
    makeZip({ ...appOnlyFiles, 'build-200/evil.dll': 'oops' }, smuggledAppZip);
    const smuggledAppZipBuf = readFileSync(smuggledAppZip);
    const smuggledAppZipSha = sha256(smuggledAppZipBuf);

    const deltaSums = `${validZipSha}  entropy-nexus-build-200.zip\n${validManifestSha}  manifest.json\n${validAppZipSha}  entropy-nexus-app-200.zip\n`;
    const smuggleSums = `${validZipSha}  entropy-nexus-build-200.zip\n${validManifestSha}  manifest.json\n${smuggledAppZipSha}  entropy-nexus-app-200.zip\n`;

    let hits = [];
    let dMode = 'ok';
    let dPort = 0;
    const dSrv = createServer((req, res) => {
      const u = req.url ?? '/';
      hits.push(u);
      const base = `http://127.0.0.1:${dPort}`;
      if (u === '/latest') {
        const appBuf = dMode === 'smuggle' ? smuggledAppZipBuf : validAppZipBuf;
        const assets = [
          { name: 'manifest.json', size: Buffer.byteLength(validManifest), browser_download_url: `${base}/manifest.json` },
          { name: 'SHA256SUMS.txt', size: Buffer.byteLength(dMode === 'smuggle' ? smuggleSums : deltaSums), browser_download_url: `${base}/SHA256SUMS.txt` },
          { name: 'entropy-nexus-build-200.zip', size: validZipBuf.length, browser_download_url: `${base}/entropy-nexus-build-200.zip` },
          { name: 'entropy-nexus-app-200.zip', size: appBuf.length, browser_download_url: dMode === 'evilappurl' ? 'https://evil.example.com/app.zip' : `${base}/entropy-nexus-app-200.zip` },
        ];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tag_name: 'v1.9.4-b200', draft: false, prerelease: false, assets }));
        return;
      }
      if (u === '/manifest.json') { res.writeHead(200); res.end(validManifest); return; }
      if (u === '/SHA256SUMS.txt') { res.writeHead(200); res.end(dMode === 'smuggle' ? smuggleSums : deltaSums); return; }
      if (u === '/entropy-nexus-build-200.zip') { res.writeHead(200); res.end(validZipBuf); return; }
      if (u === '/entropy-nexus-app-200.zip') {
        if (dMode === '429') { res.writeHead(429); res.end('rate limited'); return; }
        res.writeHead(200); res.end(dMode === 'smuggle' ? smuggledAppZipBuf : validAppZipBuf); return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => dSrv.listen(0, '127.0.0.1', r));
    dPort = dSrv.address().port;
    const dBase = `http://127.0.0.1:${dPort}`;
    try {
      // 1) 差量包網址不在白名單時,parseReleaseAssets 略過 appZip,整包照常可用
      dMode = 'evilappurl';
      const relEvil = await remote.checkLatestRelease(100, { apiUrl: `${dBase}/latest`, timeoutMs: 2000, allowLocalHttp: true });
      assert.ok(relEvil);
      assert.equal(relEvil.appZipUrl, undefined);

      // 2) 正常差量更新:只抓 app zip,不抓整包 zip
      dMode = 'ok';
      const relOk = await remote.checkLatestRelease(100, { apiUrl: `${dBase}/latest`, timeoutMs: 2000, allowLocalHttp: true });
      assert.ok(relOk && relOk.appZipUrl && relOk.appZipSha256 === validAppZipSha);
      const installOk = join(root, 'install-ok');
      mkdirSync(join(installOk, 'resources'), { recursive: true });
      writeFileSync(join(installOk, 'app.exe'), 'old-exe-binary!');
      writeFileSync(join(installOk, 'resources/runtime.dll'), pkgFiles['resources/runtime.dll']);
      writeFileSync(join(installOk, 'resources/app.asar'), 'old-asar');
      writeFileSync(join(installOk, 'resources/build.json'), '{}');
      const feedOk = join(root, 'feed-delta-ok');
      hits = [];
      const logsOk = [];
      await remote.downloadAndInstallToFeed(relOk, feedOk, feedOk, () => undefined, { allowLocalHttp: true, timeoutMs: 10000, installDir: installOk, log: m => logsOk.push(m) });
      assert.ok(hits.includes('/entropy-nexus-app-200.zip'), '應下載差量包');
      assert.ok(!hits.includes('/entropy-nexus-build-200.zip'), '成功時不該下載整包');
      assert.equal(readFileSync(join(feedOk, 'build-200/resources/app.asar'), 'utf8'), pkgFiles['resources/app.asar']);
      assert.equal(readFileSync(join(feedOk, 'build-200/resources/runtime.dll'), 'utf8'), pkgFiles['resources/runtime.dll']);
      assert.equal(readFileSync(join(feedOk, 'build-200/app.exe'), 'utf8'), pkgFiles['app.exe']);

      // 3) 缺檔退回整包(不抓 app zip)
      const installMissing = join(root, 'install-missing');
      mkdirSync(installMissing, { recursive: true });
      const feedMiss = join(root, 'feed-delta-miss');
      hits = [];
      const logsMiss = [];
      await remote.downloadAndInstallToFeed(relOk, feedMiss, feedMiss, () => undefined, { allowLocalHttp: true, timeoutMs: 10000, installDir: installMissing, log: m => logsMiss.push(m) });
      assert.ok(!hits.includes('/entropy-nexus-app-200.zip'), '本機缺檔應先略過差量下載');
      assert.ok(hits.includes('/entropy-nexus-build-200.zip'), '應退回整包下載');
      assert.ok(logsMiss.some(m => m.includes('退回整包')));

      // 4) 本機同大小但雜湊不符 → 退回整包
      const installBadHash = join(root, 'install-badhash');
      mkdirSync(join(installBadHash, 'resources'), { recursive: true });
      writeFileSync(join(installBadHash, 'resources/runtime.dll'), 'XXXX-runtime-dll'); // 與 'fake-runtime-dll' 同長度
      const feedHash = join(root, 'feed-delta-hash');
      hits = [];
      const logsHash = [];
      await remote.downloadAndInstallToFeed(relOk, feedHash, feedHash, () => undefined, { allowLocalHttp: true, timeoutMs: 10000, installDir: installBadHash, log: m => logsHash.push(m) });
      assert.ok(hits.includes('/entropy-nexus-build-200.zip'), '雜湊不符應退回整包');
      assert.equal(readFileSync(join(feedHash, 'build-200/resources/runtime.dll'), 'utf8'), pkgFiles['resources/runtime.dll']);
      assert.ok(logsHash.some(m => m.includes('退回整包')));

      // 5) 差量包 HTTP 429 限流 → 退回整包
      dMode = '429';
      const feed429 = join(root, 'feed-delta-429');
      hits = [];
      await remote.downloadAndInstallToFeed(relOk, feed429, feed429, () => undefined, { allowLocalHttp: true, timeoutMs: 10000, installDir: installOk });
      assert.ok(hits.includes('/entropy-nexus-app-200.zip'));
      assert.ok(hits.includes('/entropy-nexus-build-200.zip'), 'HTTP 429 應退回整包');
      assert.equal(readFileSync(join(feed429, 'build-200/resources/app.asar'), 'utf8'), pkgFiles['resources/app.asar']);

      // 6) 差量包夾帶額外檔(evil.dll) → safeExtractZip 擋下並退回整包
      dMode = 'smuggle';
      const relSmug = await remote.checkLatestRelease(100, { apiUrl: `${dBase}/latest`, timeoutMs: 2000, allowLocalHttp: true });
      assert.ok(relSmug && relSmug.appZipUrl);
      const feedSmug = join(root, 'feed-delta-smug');
      hits = [];
      await remote.downloadAndInstallToFeed(relSmug, feedSmug, feedSmug, () => undefined, { allowLocalHttp: true, timeoutMs: 10000, installDir: installOk });
      assert.ok(hits.includes('/entropy-nexus-build-200.zip'), '夾帶額外檔應退回整包');
      assert.equal(existsSync(join(feedSmug, 'build-200/evil.dll')), false);
    } finally {
      dSrv.closeAllConnections?.();
      dSrv.close();
    }
  });

  console.log(`\n全部 ${passed} 項遠端更新測試通過`);
} finally {
  server?.close();
  rmSync(root, { recursive: true, force: true });
}
