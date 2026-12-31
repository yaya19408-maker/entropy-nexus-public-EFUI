// 打包 GitHub Releases 附件並做全套隱私／安全／一致性檢查（預設只做 dry run，絕不自動上傳、不建 Release、不推送）。
// 用法：
//   node tools/make-release.mjs --app <win-unpacked> --out <輸出資料夾> --build <編號> --commit <sha> [--builder "..."] [--note "..."]
//   [--allow-existing] [--skip-git-check]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

const violations = [];
const warnings = [];

// 1b. 版本與來源提交要和實際產物一致,也不能和已發布的版本重複或倒退
{
  // app.asar 的格式:前 16 位元組是長度,接著是 JSON 目錄;根目錄的 package.json 是打包時的版本
  const asarPkg = (() => {
    try {
      const hdrSize = asarBuf.readUInt32LE(4), jsonLen = asarBuf.readUInt32LE(12);
      const header = JSON.parse(asarBuf.subarray(16, 16 + jsonLen).toString('utf8'));
      const ent = header.files?.['package.json'];
      if (!ent || ent.unpacked) return null;
      const start = 8 + hdrSize + Number(ent.offset);
      return JSON.parse(asarBuf.subarray(start, start + ent.size).toString('utf8'));
    } catch { return null; }
  })();
  const repoVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
  const wantVersion = opt.version ?? repoVersion;
  if (!asarPkg?.version) {
    console.error('【檢查失敗】讀不到 app.asar 裡的 package.json 版本');
    process.exit(1);
  }
  if (asarPkg.version !== wantVersion) {
    console.error(`【檢查失敗】產物的版本 ${asarPkg.version} 和要發布的版本 ${wantVersion} 不符`);
    process.exit(1);
  }
  // 產物要比來源最後一次改動新:app.asar 的修改時間早於最後一個動到 src/、package.json 的提交,表示是舊提交建置的。
  // 只看這兩處:建置後才提交的 CHANGELOG、文件,以及 amend、rebase 不影響產物,不算
  if (opt.commit && !opt.skipGitCheck) {
    let commitAt = NaN;
    try {
      commitAt = Number(execFileSync('git', ['-C', repoRoot, 'log', '-1', '--format=%ct', opt.commit, '--', 'src', 'package.json'], { encoding: 'utf8' }).trim()) * 1000;
    } catch (e) {
      console.error(`【檢查失敗】讀不到提交 ${opt.commit} 的時間(${e instanceof Error ? e.message.split('\n')[0] : String(e)});確認 --commit 是這個 repo 的提交,或加 --skip-git-check`);
      process.exit(1);
    }
    if (Number.isFinite(commitAt) && commitAt > 0 && statSync(asarPath).mtimeMs + 60_000 < commitAt) {
      console.error(`【檢查失敗】app.asar 比 ${opt.commit} 最後一次改動 src/、package.json 的提交還舊,疑似用舊的建置打包`);
      process.exit(1);
    }
  }
  // 已發布的版本:編號不能重複或倒退(查不到 GitHub 時只提醒)
  try {
    const res = await fetch('https://api.github.com/repos/yaya19408-maker/entropy-nexus-public-EFUI/releases?per_page=50', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'entropy-nexus-make-release' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tags = (await res.json()).map(r => String(r.tag_name ?? ''));
    const builds = tags.map(t => Number(/-b(\d+)$/.exec(t)?.[1] ?? 0)).filter(n => n > 0);
    const top = builds.length ? Math.max(...builds) : 0;
    if (top >= build) {
      console.error(`【檢查失敗】GitHub 上已經有 build ${top} 的 Release,這次的 build ${build} 要比它大`);
      process.exit(1);
    }
  } catch (e) {
    warnings.push(`查不到已發布的 Release,沒有比對編號(${e instanceof Error ? e.message : String(e)})`);
  }
}

// 2. 全附件隱私與安全稽核（包含整個 win-unpacked 的所有文字檔與 voice-server，以及 app.asar 內容）
const FORBIDDEN_EXT = /\.(ttf|otf|ttc|woff|woff2|pem|key|p12|pfx|jks|log|sqlite|sqlite3|db)$/i;
const FORBIDDEN_NAME = /(^|\/)(\.env(\..+)?|id_rsa|id_ed25519|credentials\.json|secrets\.json)$/i;
const TEXT_SCAN_EXT = /\.(py|txt|md|json|js|cjs|mjs|ts|css|html|yml|yaml|toml|ini|cfg|conf|sh|ps1|bat|cmd|map)$/i;
/** 二進位但常夾帶原始路徑的檔案:只用 latin1 掃路徑與金鑰(信箱在二進位裡誤報太多) */
const BINARY_SCAN_EXT = /\.(pyc|pyo)$/i;
/** 執行檔與 Chromium 資源不掃(第三方二進位,只看檔名) */
const SKIP_SCAN_EXT = /\.(exe|dll|node|pak|bin|dat|so|dylib|png|jpe?g|gif|ico|webp|wav|mp3|ogg|mp4|onnx|pt|safetensors)$/i;
/**
 * 大檔分段讀(每段 8 MB,多讀 1 KB 重疊,路徑不會剛好被切斷)。
 * 第三個參數是這一段自己的範圍(字元數):從重疊區開始的比對留給下一段報,同一處不報兩次。
 */
const forChunks = (file, enc, fn) => {
  const CH = 8 << 20, OV = 1024, size = statSync(file).size;
  const fd = openSync(file, 'r');
  try {
    for (let pos = 0; pos < size; pos += CH) {
      const len = Math.min(CH + OV, size - pos), buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, pos);
      fn(buf.toString(enc), pos, pos + CH < size ? buf.subarray(0, CH).toString(enc).length : Infinity);
    }
  } finally { closeSync(fd); }
};
// 涵蓋 PEM 私鑰與各類常見 token（ghp_/gho_/ghu_/ghs_/ghr_/github_pat_/sk-/AKIA）
const SECRET_RE = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/g;
// 明確已知的無害測試假字串白名單（不放行萬用樣式）
const ALLOW_SECRET_FIXTURES = new Set([
  'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
]);
// 同時抓反斜線與正斜線的本機路徑（包含 C:\Users\user、C:/Users/user、JSON 跳脫後的 C:\\Users\\user 與 D:/EntropicRegression）
// 分隔符一律用 [\\/]+:JSON、原始碼字串與 source map 裡的反斜線常是兩個
const USER_PATH_RE = /([A-Za-z]:[\\/]+Users[\\/]+([^\\/"'\s<>|*?]+)|D:[\\/]+EntropicRegression|\/(?:Users|home)\/+([^/\s"'<>|*?]+))/gi;
/** 比對白名單前先把連續的分隔符收成一個反斜線 */
const normPath = p => p.replace(/[\\/]+/g, '\\');
// 嚴格白名單：不含 'user'（因為使用者本機帳號名就是 user）！
const ALLOW_PATH_EXACT = new Set([
  'C:\\Users\\example',
  'C:\\Users\\RUNNER~1',
  'C:\\Users\\x',
].map(normPath));
const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const ALLOW_EMAIL_DOMAINS = new Set(['users.noreply.github.com', 'example.com']);
const ALLOW_EXACT_EMAILS = new Set([
  'self@wyattbaldwin.com', // dijkstrajs (qrcode ??) MIT ????
  'jonasschievink@gmail.com', // adler2 (psd2live-player) 0BSD 授權聲明的版權行,授權要求保留
  'flow@entropy-nexus.local', // ?? flow git committer ????
]);

/** 影音類副檔名:這些檔案的內容是二進位,不做信箱比對(金鑰與路徑仍照掃) */
const MEDIA_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|mp4|webm|mov|m4v|mkv|mp3|wav|ogg|oga|m4a|aac|flac|opus)$/i;
/**
 * 給信箱比對用的 app.asar 內容:目錄裡影音檔的位元組換成空白,其他照原樣。
 * 目錄讀不懂時整包照掃(寧可誤報,不放過)。
 */
const asarEmailText = buf => {
  try {
    const hdrSize = buf.readUInt32LE(4), jsonLen = buf.readUInt32LE(12);
    const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'));
    const base = 8 + hdrSize;
    const ranges = [];
    const visit = (files, dir) => {
      for (const [name, ent] of Object.entries(files ?? {})) {
        const path = dir ? `${dir}/${name}` : name;
        if (ent && typeof ent === 'object' && ent.files) { visit(ent.files, path); continue; }
        if (!ent || ent.unpacked || !MEDIA_EXT.test(name)) continue;
        const start = base + Number(ent.offset), size = Number(ent.size);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size <= 0 || start < base || start + size > buf.length) continue;
        ranges.push([start, start + size]);
      }
    };
    visit(header.files, '');
    if (!ranges.length) return buf.toString('utf8');
    const copy = Buffer.from(buf);
    for (const [a, b] of ranges) copy.fill(0x20, a, b);
    return copy.toString('utf8');
  } catch {
    return buf.toString('utf8');
  }
};

const checkTextPrivacy = (label, content, isAsar = false, emails = true, limit = Infinity) => {
  for (const m of content.matchAll(SECRET_RE)) {
    if (m.index >= limit) continue;
    if (isAsar && ALLOW_SECRET_FIXTURES.has(m[1])) continue;
    violations.push(`${label} 疑似含金鑰或 token (${m[1].slice(0, 6)}…)`);
  }
  for (const m of content.matchAll(USER_PATH_RE)) {
    if (m.index >= limit) continue;
    const hit = m[1];
    if (isAsar && (ALLOW_PATH_EXACT.has(normPath(hit)) || /^\/home\/,/.test(hit))) continue;
    violations.push(`${label} 含本機使用者路徑：${hit}`);
  }
  if (!emails) return;
  for (const m of content.matchAll(EMAIL_RE)) {
    if (m.index >= limit) continue;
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
  // 排除 Chromium 內建 LICENSES/vk_swiftshader_icd 等外部標準資源
  if (/^locales\//i.test(rel) || /^LICENSES\.chromium\.html$/i.test(rel) || /^vk_swiftshader_icd\.json$/i.test(rel)) continue;
  if (SKIP_SCAN_EXT.test(rel)) continue;
  const name = rel.split('/').pop();
  // 文字檔、source map、沒有副檔名的檔案都當文字掃(大檔分段);.pyc 這類只掃路徑與金鑰
  if (TEXT_SCAN_EXT.test(rel) || !name.includes('.')) forChunks(f, 'utf8', (t, pos, lim) => checkTextPrivacy(pos ? `${rel}@${pos}` : rel, t, false, true, lim));
  else if (BINARY_SCAN_EXT.test(rel)) forChunks(f, 'latin1', (t, pos, lim) => checkTextPrivacy(pos ? `${rel}@${pos}` : rel, t, false, false, lim));
  else warnings.push(`沒有掃描內容的檔案類型:${rel}`);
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
// 金鑰與本機路徑照舊掃整個 app.asar;信箱只略過 app.asar 目錄裡登記為影音類副檔名的檔案內容
// (隨機位元組常湊出像 a@b.xx 的字串),文字檔、目錄本身與目錄外的位元組照掃。
checkTextPrivacy('app.asar', asarUtf8, true, false);
checkTextPrivacy('app.asar', asarEmailText(asarBuf), true, true);

// 3. 產生暫存目錄並呼叫 make-update.mjs 產生標準 build-<n> 與 manifest.json
if (existsSync(opt.out) && !opt.allowExisting) {
  console.error(`輸出資料夾已存在：${opt.out}（如需覆蓋請加 --allow-existing）`);
  process.exit(1);
}
// --allow-existing 只覆蓋這支腳本自己產生的檔案,不刪整個資料夾;裡面有別的東西就停下來
const OUR_OUTPUTS = new Set(['manifest.json', 'SHA256SUMS.txt', 'RELEASE_NOTES.md', '_stage_feed']);
if (existsSync(opt.out)) {
  const others = readdirSync(opt.out).filter(n => !OUR_OUTPUTS.has(n) && !/^entropy-nexus-(build|app)-\d+\.zip$/.test(n));
  if (others.length) {
    console.error(`輸出資料夾裡有不是這支腳本產生的檔案:${others.slice(0, 5).join('、')}${others.length > 5 ? ' 等' : ''};請換一個空的資料夾`);
    process.exit(1);
  }
  for (const n of readdirSync(opt.out)) rmSync(join(opt.out, n), { recursive: true, force: true });
}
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
  # -Force:連隱藏檔與系統檔一起放進壓縮檔(manifest 的檔案清單包含它們,少了會驗證失敗)
  $files = Get-ChildItem -LiteralPath $srcRoot -Recurse -File -Force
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

// 4b. 產生應用程式層差量包 entropy-nexus-app-<n>.zip（含執行檔、resources/app.asar 與 resources/build.json，舊版仍讀整包 zip）
const appZipName = `entropy-nexus-app-${manifest.build}.zip`;
const appZipPath = join(opt.out, appZipName);
const appDeltaFiles = [manifest.exe, 'resources/app.asar', 'resources/build.json'];
const psAppZip = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$srcRoot = [IO.Path]::GetFullPath($env:EN_REL_SRC)
$zipPath = [IO.Path]::GetFullPath($env:EN_REL_APP_ZIP)
$dirName = $env:EN_REL_DIR
$deltaFiles = ConvertFrom-Json $env:EN_REL_APP_FILES
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$fs = [IO.File]::Open($zipPath, [IO.FileMode]::CreateNew)
$zip = New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create, $false)
try {
  foreach ($rel in $deltaFiles) {
    $full = Join-Path $srcRoot $rel.Replace('/', '\\')
    if (-not (Test-Path -LiteralPath $full)) { throw "差量包缺少必要檔案: $rel" }
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $full, "$dirName/$rel", [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally {
  $zip.Dispose()
  $fs.Dispose()
}
`;
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psAppZip], {
  env: { ...process.env, EN_REL_SRC: join(stageFeed, manifest.dir), EN_REL_APP_ZIP: appZipPath, EN_REL_DIR: manifest.dir, EN_REL_APP_FILES: JSON.stringify(appDeltaFiles) },
  stdio: 'inherit',
});

// 5. 寫出 manifest.json、SHA256SUMS.txt、RELEASE_NOTES.md，清掉暫存 _stage_feed
const manifestOut = join(opt.out, 'manifest.json');
writeFileSync(manifestOut, manifestText, 'utf8');
const notesOut = join(opt.out, 'RELEASE_NOTES.md');
writeFileSync(notesOut, notesMd, 'utf8');
const zipSha = sha256File(zipPath);
const appZipSha = sha256File(appZipPath);
const mfSha = sha256File(manifestOut);
const sumsText = `${zipSha}  ${zipName}\n${mfSha}  manifest.json\n${appZipSha}  ${appZipName}\n`;
writeFileSync(join(opt.out, 'SHA256SUMS.txt'), sumsText, 'utf8');
rmSync(stageFeed, { recursive: true, force: true });

console.log('\n=== DRY RUN 完成（未上傳、未建立 Release、未推送） ===');
console.log(`輸出目錄：${opt.out}`);
console.log(`- ${zipName} (${(statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB) SHA-256: ${zipSha}`);
console.log(`- ${appZipName} (${(statSync(appZipPath).size / 1024 / 1024).toFixed(1)} MB) SHA-256: ${appZipSha}`);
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
console.log(`     "${zipPath}" "${appZipPath}" "${manifestOut}" "${join(opt.out, 'SHA256SUMS.txt')}" \\`);
console.log(`     --repo yaya19408-maker/entropy-nexus-public-EFUI \\`);
console.log(`     --target endfield-ui --title "v${manifest.version} (build ${manifest.build})" \\`);
console.log(`     --notes-file "${notesOut}"`);
