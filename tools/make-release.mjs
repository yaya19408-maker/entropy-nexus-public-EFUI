// 打包 GitHub Releases 附件並做全套隱私／安全／一致性檢查（預設只做 dry run，絕不自動上傳、不建 Release、不推送）。
// 用法：
//   node tools/make-release.mjs --app <win-unpacked> --out <輸出資料夾> --build <編號> --commit <sha> [--builder "..."] [--note "..."]
//   [--allow-existing] [--skip-git-check]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const opt = { note: [], dryRun: true };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].slice(2);
  if (k === 'dry-run') opt.dryRun = true;
  else if (k === 'note') opt.note.push(process.argv[++i]);
  else if (k === 'allow-existing') opt.allowExisting = true;
  else if (k === 'skip-git-check') opt.skipGitCheck = true;
  else opt[k] = process.argv[++i];
}

const build = Number(opt.build);
if (!opt.app || !opt.out || !Number.isSafeInteger(build) || build <= 0) {
  console.error('用法：node tools/make-release.mjs --app <win-unpacked> --out <輸出資料夾> --build <編號> [--commit <sha>] [--builder "..."] [--note "..."]');
  process.exit(1);
}
if (!existsSync(opt.app)) {
  console.error(`找不到打包目錄：${opt.app}`);
  process.exit(1);
}

process.noAsar = true;
const repoRoot = join(import.meta.dirname, '..');
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const sha256File = p => createHash('sha256').update(readFileSync(p)).digest('hex');

// 0. 提交一致性檢查：避免把舊提交的 win-unpacked 包成新版 Release
if (!opt.skipGitCheck) {
  const head = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain', '--', 'src/'], { encoding: 'utf8' }).trim();
  if (dirty) {
    console.error('【檢查失敗】src/ 有未提交的改動，請先提交再打包 Release');
    process.exit(1);
  }
  if (opt.commit && !head.startsWith(opt.commit) && !opt.commit.startsWith(head)) {
    console.error(`【檢查失敗】--commit (${opt.commit}) 與目前 HEAD (${head}) 不符`);
    process.exit(1);
  }
  if (!opt.commit) opt.commit = head;
}

// 1. 禁止測試掛鉤 + 確認產物真的含遠端更新功能(阻擋舊建置)
const asarPath = join(opt.app, 'resources', 'app.asar');
if (!existsSync(asarPath)) {
  console.error('缺少 resources/app.asar');
  process.exit(1);
}
const asarBuf = readFileSync(asarPath);
if (asarBuf.includes('sendInputEvent')) {
  console.error('【檢查失敗】這是測試建置（含 sendInputEvent 測試掛鉤），請用正式版 npm run build 重新建置');
  process.exit(1);
}
if (!opt.skipGitCheck && (!asarBuf.includes('entropy-nexus-public-EFUI') || !asarBuf.includes('download.js'))) {
  console.error('【檢查失敗】app.asar 缺少遠端更新檢查／download.js，疑似使用了舊版產物，請重新建置打包');
  process.exit(1);
}

// 2. 全附件隱私與安全稽核（包含整個 win-unpacked 的所有文字檔與 voice-server，以及 app.asar 內容）
const violations = [];
const warnings = [];
const FORBIDDEN_EXT = /\.(ttf|otf|ttc|woff|woff2|pem|key|p12|pfx|jks|log|sqlite|sqlite3|db)$/i;
const FORBIDDEN_NAME = /(^|\/)(\.env(\..+)?|id_rsa|id_ed25519|credentials\.json|secrets\.json)$/i;
const TEXT_SCAN_EXT = /\.(py|txt|md|json|js|cjs|mjs|ts|css|html|yml|yaml|toml|ini|cfg|conf|sh|ps1|bat|cmd)$/i;
// 涵蓋 PEM 私鑰與各類常見 token（ghp_/gho_/ghu_/ghs_/ghr_/github_pat_/sk-/AKIA）
const SECRET_RE = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/g;
// 明確已知的無害測試假字串白名單（不放行萬用樣式）
const ALLOW_SECRET_FIXTURES = new Set([
  'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
]);
// 同時抓反斜線與正斜線的本機路徑（包含 C:\Users\user 與 C:/Users/user 與 D:/EntropicRegression）
const USER_PATH_RE = /([A-Za-z]:[\\/]Users[\\/]([^\\/"'\s<>|*?]+)|D:[\\/]EntropicRegression|\/(?:Users|home)\/([^/\s"'<>|*?]+))/gi;
// 嚴格白名單：不含 'user'（因為使用者本機帳號名就是 user）！
const ALLOW_PATH_EXACT = new Set([
  'C:\\Users\\example',
  'C:/Users/example',
  'C:\\Users\\RUNNER~1',
  'C:/Users/RUNNER~1',
  'C:\\Users\\x',
]);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const ALLOW_EMAIL_DOMAINS = new Set(['users.noreply.github.com', 'example.com']);
const ALLOW_EXACT_EMAILS = new Set([
  'self@wyattbaldwin.com', // dijkstrajs (qrcode ??) MIT ????
  'flow@entropy-nexus.local', // ?? flow git committer ????
]);

const checkTextPrivacy = (label, content, isAsar = false) => {
  for (const m of content.matchAll(SECRET_RE)) {
    if (isAsar && ALLOW_SECRET_FIXTURES.has(m[1])) continue;
    violations.push(`${label} 疑似含金鑰或 token (${m[1].slice(0, 6)}…)`);
  }
  for (const m of content.matchAll(USER_PATH_RE)) {
    const hit = m[1];
    if (isAsar && (ALLOW_PATH_EXACT.has(hit) || /^\/home\/,/.test(hit))) continue;
    violations.push(`${label} 含本機使用者路徑：${hit}`);
  }
  for (const m of content.matchAll(EMAIL_RE)) {
    const full = m[0];
    const domain = m[1].toLowerCase();
    if (ALLOW_EMAIL_DOMAINS.has(domain)) continue;
    if (ALLOW_EXACT_EMAILS.has(full.toLowerCase())) continue;
    // 阻擋所有未列白名單的信箱（含私人與公司網域）
    violations.push(`${label} 含未核准信箱：${full}`);
  }
};

// 掃描整個 opt.app 附件（檔案副檔名／檔名＋文字檔內容，涵蓋 voice-server/**）
for (const f of walk(opt.app)) {
  const rel = relative(opt.app, f).split('\\').join('/');
  if (FORBIDDEN_NAME.test(rel)) violations.push(`敏感檔案：${rel}`);
  if (FORBIDDEN_EXT.test(rel)) {
    if (/^resources\/app\.asar$/i.test(rel)) continue;
    violations.push(`禁止附帶的檔案類型：${rel}`);
    continue;
  }
  if (/^resources\/app\.asar$/i.test(rel)) continue;
  if (TEXT_SCAN_EXT.test(rel) && statSync(f).size <= (4 << 20)) {
    // 排除 Chromium 內建 LICENSES/vk_swiftshader_icd 等外部標準資源
    if (/^locales\//i.test(rel) || /^LICENSES\.chromium\.html$/i.test(rel) || /^vk_swiftshader_icd\.json$/i.test(rel)) continue;
    checkTextPrivacy(rel, readFileSync(f, 'utf8'), false);
  }
}

// 掃描 app.asar 字型與文字內容
const asarUtf8 = asarBuf.toString('utf8');
const asarLatin = asarBuf.toString('latin1');
const fontMatches = [...new Set(asarLatin.match(/[A-Za-z0-9._-]+\.(?:ttf|otf|ttc|woff2?)/gi) ?? [])];
for (const fn of fontMatches) {
  if (/^saira-latin(-[A-Za-z0-9_-]+)?\.woff2$/i.test(fn)) {
    warnings.push(`app.asar 內含上游既有的 Saira 退回字型：${fn}（非系統字型 HarmonyOS / Novecento / Iosevka）`);
  } else if (/harmony|novecento|iosevka/i.test(fn)) {
    violations.push(`app.asar 內含禁止散布的系統字型檔參照：${fn}`);
  }
}
checkTextPrivacy('app.asar', asarUtf8, true);

// 3. 產生暫存目錄並呼叫 make-update.mjs 產生標準 build-<n> 與 manifest.json
if (existsSync(opt.out) && !opt.allowExisting) {
  console.error(`輸出資料夾已存在：${opt.out}（如需覆蓋請加 --allow-existing）`);
  process.exit(1);
}
rmSync(opt.out, { recursive: true, force: true });
mkdirSync(opt.out, { recursive: true });
const stageFeed = join(opt.out, '_stage_feed');
mkdirSync(stageFeed, { recursive: true });

const makeUpdate = join(import.meta.dirname, 'make-update.mjs');
const args = [makeUpdate, '--app', opt.app, '--feed', stageFeed, '--build', String(build)];
if (opt.version) args.push('--version', opt.version);
if (opt.commit) args.push('--commit', opt.commit);
if (opt.builder) args.push('--builder', opt.builder);
if (opt.at) args.push('--at', opt.at);
for (const n of opt.note) args.push('--note', n);
execFileSync(process.execPath, args, { stdio: 'inherit' });

const manifestSrc = join(stageFeed, 'manifest.json');
const manifestText = readFileSync(manifestSrc, 'utf8');
const manifest = JSON.parse(manifestText);
checkTextPrivacy('manifest.json', manifestText);

const notesMd = [
  `# Entropy Nexus v${manifest.version} (build ${manifest.build})`,
  '',
  ...(manifest.notes.length ? manifest.notes.map(n => `- ${n}`) : ['- 例行更新']),
  '',
  `- 建置時間：${manifest.builtAt}`,
  ...(manifest.commit ? [`- 來源提交：\`${manifest.commit}\``] : []),
  '',
  '## 驗證',
  '- 請一併保留 `manifest.json`、`SHA256SUMS.txt` 與壓縮檔附件，主控台下載時會自動核對大小、SHA-256 與解壓路徑安全性。',
  '',
].join('\n');
checkTextPrivacy('RELEASE_NOTES.md', notesMd);

if (violations.length) {
  console.error('【稽核未通過，中止打包】');
  for (const v of [...new Set(violations)]) console.error('  -', v);
  rmSync(stageFeed, { recursive: true, force: true });
  process.exit(2);
}

// 4. 打包成 POSIX 路徑的 zip：entropy-nexus-build-<n>.zip（根目錄為 build-<n>/）
const zipName = `entropy-nexus-build-${manifest.build}.zip`;
const zipPath = join(opt.out, zipName);
const psZip = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$srcRoot = [IO.Path]::GetFullPath($env:EN_REL_SRC)
$zipPath = [IO.Path]::GetFullPath($env:EN_REL_ZIP)
$dirName = $env:EN_REL_DIR
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$fs = [IO.File]::Open($zipPath, [IO.FileMode]::CreateNew)
$zip = New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create, $false)
try {
  $files = Get-ChildItem -LiteralPath $srcRoot -Recurse -File
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($srcRoot.Length).TrimStart('\\', '/').Replace('\\', '/')
    $entryName = "$dirName/$rel"
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $entryName, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally {
  $zip.Dispose()
  $fs.Dispose()
}
`;
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psZip], {
  env: { ...process.env, EN_REL_SRC: join(stageFeed, manifest.dir), EN_REL_ZIP: zipPath, EN_REL_DIR: manifest.dir },
  stdio: 'inherit',
});

// 5. 寫出 manifest.json、SHA256SUMS.txt、RELEASE_NOTES.md，清掉暫存 _stage_feed
const manifestOut = join(opt.out, 'manifest.json');
writeFileSync(manifestOut, manifestText, 'utf8');
const notesOut = join(opt.out, 'RELEASE_NOTES.md');
writeFileSync(notesOut, notesMd, 'utf8');
const zipSha = sha256File(zipPath);
const mfSha = sha256File(manifestOut);
const sumsText = `${zipSha}  ${zipName}\n${mfSha}  manifest.json\n`;
writeFileSync(join(opt.out, 'SHA256SUMS.txt'), sumsText, 'utf8');
rmSync(stageFeed, { recursive: true, force: true });

console.log('\n=== DRY RUN 完成（未上傳、未建立 Release、未推送） ===');
console.log(`輸出目錄：${opt.out}`);
console.log(`- ${zipName} (${(statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB) SHA-256: ${zipSha}`);
console.log(`- manifest.json (${statSync(manifestOut).size} bytes) SHA-256: ${mfSha}`);
console.log(`- SHA256SUMS.txt`);
console.log(`- RELEASE_NOTES.md`);
if (warnings.length) {
  console.log('\n提醒：');
  for (const w of warnings) console.log('  -', w);
}
console.log('\n=== 發布第一版 Release 步驟（需使用者確認後手動執行） ===');
console.log('1. 登入 GitHub（擇一）：');
console.log('   - CLI：執行 `gh auth login` 並以 yaya19408-maker 帳號授權（repo 權限）。');
console.log('   - 或直接用瀏覽器開啟 https://github.com/yaya19408-maker/entropy-nexus-public-EFUI/releases/new');
console.log('2. 建立 Tag（指向 endfield-ui 分支，絕不動 main），例如：');
console.log(`   gh release create v${manifest.version}-b${manifest.build} \\`);
console.log(`     "${zipPath}" "${manifestOut}" "${join(opt.out, 'SHA256SUMS.txt')}" \\`);
console.log(`     --repo yaya19408-maker/entropy-nexus-public-EFUI \\`);
console.log(`     --target endfield-ui --title "v${manifest.version} (build ${manifest.build})" \\`);
console.log(`     --notes-file "${notesOut}"`);
