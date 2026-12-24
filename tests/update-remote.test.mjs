// 單元／整合測試：GitHub Releases 檢查、安全下載、雜湊與 Zip-Slip 防護、dry-run 發布腳本稽核。
// 用法：node tests/update-remote.test.mjs（會先用 esbuild/tsc 產出 out/main/*.js？不，直接透過 node --test 或動態轉譯測試 build:test 產物）
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

  await test('make-release.mjs dry-run: 正常套件通過、含私鑰/字型/信箱/app.asar機密時阻擋(#3,#12)', async () => {
    const fakeApp = join(root, 'relapp');
    mkdirSync(join(fakeApp, 'resources'), { recursive: true });
    writeFileSync(join(fakeApp, 'Entropy Nexus.exe'), 'clean-exe');
    writeFileSync(join(fakeApp, 'resources/app.asar'), 'clean-asar-no-hooks');
    const relOut = join(root, 'relout');
    execFileSync(process.execPath, [
      join(repo, 'tools/make-release.mjs'),
      '--app', fakeApp, '--out', relOut, '--build', '300', '--commit', 'abc1234', '--skip-git-check', '--note', 'dry-run test',
    ], { stdio: 'pipe' });
    assert.ok(existsSync(join(relOut, 'entropy-nexus-build-300.zip')));
    assert.ok(existsSync(join(relOut, 'manifest.json')));
    assert.ok(existsSync(join(relOut, 'SHA256SUMS.txt')));
    assert.ok(existsSync(join(relOut, 'RELEASE_NOTES.md')));

    // 缺少遠端更新標記且未 --skip-git-check -> 必須阻擋(#3)
    let staleBlocked = false;
    try {
      execFileSync(process.execPath, [
        join(repo, 'tools/make-release.mjs'),
        '--app', fakeApp, '--out', join(root, 'relout-stale'), '--build', '303', '--commit', 'deadbee',
      ], { stdio: 'pipe' });
    } catch { staleBlocked = true; }
    assert.equal(staleBlocked, true);

    // app.asar 含疑似金鑰 -> 必須阻擋(#12)
    writeFileSync(join(fakeApp, 'resources/app.asar'), 'leaked ghp_123456789012345678901234567890');
    let secretBlocked = false;
    try {
      execFileSync(process.execPath, [
        join(repo, 'tools/make-release.mjs'),
        '--app', fakeApp, '--out', join(root, 'relout-sec'), '--build', '304', '--skip-git-check',
      ], { stdio: 'pipe' });
    } catch { secretBlocked = true; }
    assert.equal(secretBlocked, true);
    writeFileSync(join(fakeApp, 'resources/app.asar'), 'clean-asar-no-hooks');

    // 加入禁帶的 .ttf 字型檔 -> 必須阻擋
    writeFileSync(join(fakeApp, 'bad.ttf'), 'font');
    let blocked = false;
    try {
      execFileSync(process.execPath, [
        join(repo, 'tools/make-release.mjs'),
        '--app', fakeApp, '--out', join(root, 'relout-bad'), '--build', '301', '--skip-git-check', '--commit', 'abc1234',
      ], { stdio: 'pipe' });
    } catch { blocked = true; }
    assert.equal(blocked, true);

    // 移除 .ttf 改加私人信箱 -> 必須阻擋
    rmSync(join(fakeApp, 'bad.ttf'));
    let mailBlocked = false;
    try {
      execFileSync(process.execPath, [
        join(repo, 'tools/make-release.mjs'),
        '--app', fakeApp, '--out', join(root, 'relout-mail'), '--build', '302', '--skip-git-check', '--commit', 'abc1234', '--note', 'contact me@gmail.com',
      ], { stdio: 'pipe' });
    } catch { mailBlocked = true; }
    assert.equal(mailBlocked, true);

    // #2: ??????? C:\Users\user?D:/EntropicRegression?gho_??????voice-server ???
    const shouldBlock = (label, setup, extraArgs = []) => {
      const d = join(root, 'rel-blk-' + label);
      mkdirSync(join(d, 'resources/voice-server'), { recursive: true });
      writeFileSync(join(d, 'Entropy Nexus.exe'), 'clean-exe');
      writeFileSync(join(d, 'resources/app.asar'), 'clean-asar-no-hooks');
      setup(d);
      let blockedNow = false;
      try {
        execFileSync(process.execPath, [join(repo, 'tools/make-release.mjs'), '--app', d, '--out', join(root, 'rel-out-' + label), '--build', '305', '--skip-git-check', ...extraArgs], { stdio: 'pipe' });
      } catch { blockedNow = true; }
      assert.equal(blockedNow, true, label + ' ?????');
    };
    shouldBlock('userpath', d => writeFileSync(join(d, 'resources/app.asar'), 'C:\\Users\\user\\secret.txt'));
    shouldBlock('fwdslash', d => writeFileSync(join(d, 'resources/app.asar'), 'D:/EntropicRegression/foo'));
    shouldBlock('gho', d => writeFileSync(join(d, 'resources/app.asar'), 'gho_123456789012345678901234567890'));
    shouldBlock('corpemail', d => writeFileSync(join(d, 'resources/app.asar'), 'dev@acme-corp.io'));
    shouldBlock('voicesrv', d => writeFileSync(join(d, 'resources/voice-server/leak.py'), 'TOKEN="ghp_123456789012345678901234567890"'));
  });

  console.log(`\n全部 ${passed} 項遠端更新測試通過`);
} finally {
  server?.close();
  rmSync(root, { recursive: true, force: true });
}
