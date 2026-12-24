import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GITHUB_RELEASE_API,
  isAllowedDownloadUrl,
  MAX_UPDATE_BYTES,
  parseManifest,
  parseReleaseAssets,
  parseSha256Sum,
  safeZipEntry,
  type UpdateManifest,
} from '../../shared/update';
import { verifyTree } from './files';

/** GitHub Releases 遠端更新檢查與安全下載。只在主行程執行，不放寬 CSP。 */
export interface RemoteRelease {
  manifest: UpdateManifest;
  manifestRaw: string;
  zipUrl: string;
  zipName: string;
  zipSize: number;
  zipSha256: string;
  tagName: string;
}

const DEFAULT_TIMEOUT_MS = 6000;
const MAX_REDIRECTS = 5;
const UA = 'Entropy-Nexus-Updater';

async function fetchWithTimeout(url: string, timeoutMs: number, allowLocalHttp: boolean, accept?: string): Promise<Response> {
  let cur = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedDownloadUrl(cur, allowLocalHttp)) throw new Error('不允許的下載網址');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { 'User-Agent': UA };
      if (accept) headers.Accept = accept;
      const res = await fetch(cur, { headers, redirect: 'manual', signal: ctrl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('轉址缺少目標網址');
        cur = new URL(loc, cur).toString();
        continue;
      }
      return res;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('轉址次數過多');
}

async function readTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel(); throw new Error('回應內容過大'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * 查詢使用者 fork 的 latest release。
 * 離線、逾時、403/429/404、格式錯誤、網址不符、編號不比自己新時一律回傳 null。
 */
export async function checkLatestRelease(
  ownBuild: number,
  opts?: { apiUrl?: string; timeoutMs?: number; allowLocalHttp?: boolean; log?: (m: string) => void },
): Promise<RemoteRelease | null> {
  const apiUrl = opts?.apiUrl || GITHUB_RELEASE_API;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const allowLocalHttp = Boolean(opts?.allowLocalHttp);
  const log = opts?.log ?? (() => undefined);

  try {
    const res = await fetchWithTimeout(apiUrl, timeoutMs, allowLocalHttp, 'application/vnd.github+json');
    if (res.status === 403 || res.status === 429 || res.status === 404 || !res.ok) {
      log(`遠端更新檢查略過(HTTP ${res.status})`);
      return null;
    }
    const relRaw = JSON.parse(await readTextCapped(res, 1 << 20)) as unknown;
    const refs = parseReleaseAssets(relRaw, allowLocalHttp);
    if (!refs) {
      log('遠端 release 缺少必要附件或格式不符,略過');
      return null;
    }

    const mfRes = await fetchWithTimeout(refs.manifestUrl, timeoutMs, allowLocalHttp);
    if (!mfRes.ok) { log(`遠端 manifest 讀取失敗(HTTP ${mfRes.status})`); return null; }
    const manifestRaw = await readTextCapped(mfRes, 4 << 20);
    const manifest = parseManifest(JSON.parse(manifestRaw));

    // 安裝版 commit 和 fork 不同，只用遞增 build 號比較新舊
    if (manifest.build <= ownBuild) return null;
    if (refs.zipName.toLowerCase() !== `entropy-nexus-build-${manifest.build}.zip`) {
      log('遠端壓縮檔名稱和 manifest build 號不符,略過');
      return null;
    }

    const sumsRes = await fetchWithTimeout(refs.sumsUrl, timeoutMs, allowLocalHttp);
    if (!sumsRes.ok) { log(`遠端 SHA256SUMS 讀取失敗(HTTP ${sumsRes.status})`); return null; }
    const sumsText = await readTextCapped(sumsRes, 64 << 10);
    const zipSha256 = parseSha256Sum(sumsText, refs.zipName);
    const manifestSha256 = parseSha256Sum(sumsText, 'manifest.json');
    if (!zipSha256 || !manifestSha256) { log('SHA256SUMS 缺少必要雜湊,略過'); return null; }
    const actualManifestSha = createHash('sha256').update(manifestRaw, 'utf8').digest('hex');
    if (actualManifestSha !== manifestSha256) { log('manifest.json SHA-256 不符,略過'); return null; }

    return { manifest, manifestRaw, zipUrl: refs.zipUrl, zipName: refs.zipName, zipSize: refs.zipSize, zipSha256, tagName: refs.tagName };
  } catch (e) {
    const msg = e instanceof Error ? (e.name === 'AbortError' ? '逾時' : e.message) : String(e);
    log(`遠端更新檢查略過:${msg}`);
    return null;
  }
}

/** 呼叫系統內建 .NET ZipFile，先逐項檢查所有 entry 路徑與總大小(防 Zip-Slip)，再解壓縮。 */
async function safeExtractZip(zipPath: string, destDir: string, manifest: UpdateManifest): Promise<void> {
  const prefix = `${manifest.dir}/`.toLowerCase();
  const allowedJson = JSON.stringify(Object.keys(manifest.files));
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = $env:EN_ZIP_PATH
$destDir = [IO.Path]::GetFullPath($env:EN_ZIP_DEST)
$prefix = $env:EN_ZIP_PREFIX
$maxBytes = [int64]$env:EN_ZIP_MAX
$allowed = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach ($f in ($env:EN_ZIP_ALLOWED | ConvertFrom-Json)) { [void]$allowed.Add([string]$f) }
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  [int64]$total = 0
  foreach ($e in $archive.Entries) {
    $raw = $e.FullName.Replace('\\', '/')
    if ($raw.EndsWith('/')) { continue }
    if ($raw.StartsWith('/') -or $raw -match '^[a-zA-Z]:' -or $raw.Contains('..') -or $raw -match '[:*?"<>|]') { throw "不安全的壓縮路徑: $raw" }
    if (-not $raw.ToLowerInvariant().StartsWith($prefix)) { throw "壓縮檔含意外根目錄: $raw" }
    $rel = $raw.Substring($prefix.Length)
    if (-not $allowed.Contains($rel)) { throw "壓縮檔含不在 manifest 內的檔案: $rel" }
    if (-not $seen.Add($rel)) { throw "壓縮檔含重複路徑: $rel" }
    $total += [int64]$e.Length
    if ($total -gt $maxBytes) { throw '壓縮檔解壓後超過上限' }
    $out = [IO.Path]::GetFullPath((Join-Path $destDir $rel))
    if (-not $out.StartsWith($destDir + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw "路徑跳出目標目錄: $rel" }
  }
  foreach ($e in $archive.Entries) {
    $raw = $e.FullName.Replace('\\', '/')
    if ($raw.EndsWith('/')) { continue }
    $rel = $raw.Substring($prefix.Length)
    $out = [IO.Path]::GetFullPath((Join-Path $destDir $rel))
    $parent = [IO.Path]::GetDirectoryName($out)
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $out, $true)
  }
} finally {
  $archive.Dispose()
}
`;
  await new Promise<void>((ok, no) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        windowsHide: true,
        timeout: 120_000,
        env: {
          ...process.env,
          EN_ZIP_PATH: zipPath,
          EN_ZIP_DEST: destDir,
          EN_ZIP_PREFIX: prefix,
          EN_ZIP_MAX: String(MAX_UPDATE_BYTES),
          EN_ZIP_ALLOWED: allowedJson,
        },
      },
      (err, _stdout, stderr) => {
        if (err) no(new Error(stderr?.trim() || err.message));
        else ok();
      },
    );
  });
}

/** 檢查所有 manifest 檔案路徑都符合 safeZipEntry(給單元測試與前置檢查共用)。 */
export function validateZipEntryList(entries: string[], manifest: UpdateManifest): void {
  const prefix = `${manifest.dir}/`.toLowerCase();
  const allowed = new Set(Object.keys(manifest.files).map(k => k.toLowerCase()));
  const seen = new Set<string>();
  for (const raw of entries) {
    const norm = raw.replace(/\\/g, '/');
    if (norm.endsWith('/')) continue;
    const safe = safeZipEntry(norm);
    if (!safe) throw new Error(`不安全的壓縮路徑:${raw}`);
    if (!safe.toLowerCase().startsWith(prefix)) throw new Error(`壓縮檔含意外根目錄:${safe}`);
    const rel = safe.slice(prefix.length);
    if (!allowed.has(rel.toLowerCase())) throw new Error(`壓縮檔含不在 manifest 內的檔案:${rel}`);
    if (seen.has(rel.toLowerCase())) throw new Error(`壓縮檔含重複路徑:${rel}`);
    seen.add(rel.toLowerCase());
  }
}

/**
 * 下載更新壓縮檔到暫存資料夾,完整驗證大小、SHA-256、解壓路徑安全與逐檔雜湊後,
 * 才移入本機 feed 資料夾(先資料夾、最後 manifest.json)。
 */
export async function downloadAndInstallToFeed(
  offer: RemoteRelease,
  feedDir: string,
  tempParentDir: string,
  onProgress: (ratio: number) => void,
  opts?: { allowLocalHttp?: boolean; timeoutMs?: number },
): Promise<string> {
  const allowLocalHttp = Boolean(opts?.allowLocalHttp);
  const timeoutMs = opts?.timeoutMs ?? 60_000;
  const tmpRoot = join(feedDir, `.dl-tmp-${offer.manifest.build}-${Date.now()}`);
  const zipPath = join(tmpRoot, offer.zipName);
  const extractDir = join(tmpRoot, 'extracted');
  mkdirSync(extractDir, { recursive: true });
  void tempParentDir;

  try {
    // 1. 串流下載到暫存檔並同步計算 SHA-256
    const res = await fetchWithTimeout(offer.zipUrl, timeoutMs, allowLocalHttp);
    if (!res.ok || !res.body) throw new Error(`下載失敗(HTTP ${res.status})`);
    const hasher = createHash('sha256');
    const out = createWriteStream(zipPath);
    const reader = res.body.getReader();
    let got = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.byteLength;
        if (got > offer.zipSize || got > MAX_UPDATE_BYTES) {
          await reader.cancel();
          throw new Error('下載檔案大小超過預期');
        }
        hasher.update(value);
        if (!out.write(value)) await new Promise<void>(r => out.once('drain', r));
        onProgress(Math.min(0.75, (got / offer.zipSize) * 0.75));
      }
      await new Promise<void>((ok, no) => { out.end(() => ok()); out.on('error', no); });
    } catch (e) {
      out.destroy();
      throw e;
    }

    // 2. 驗證下載檔大小與 SHA-256
    if (got !== offer.zipSize) throw new Error(`下載大小不符(${got} !== ${offer.zipSize})`);
    const gotSha = hasher.digest('hex');
    if (gotSha !== offer.zipSha256) throw new Error('下載檔 SHA-256 驗證失敗');
    onProgress(0.78);

    // 3. 安全解壓縮(防 Zip-Slip 與額外檔案)
    await safeExtractZip(zipPath, extractDir, offer.manifest);
    onProgress(0.86);

    // 4. 逐檔核對 SHA-256 與大小(與既有 verifyTree 同一套)
    await verifyTree(extractDir, offer.manifest, 0, r => onProgress(0.86 + r * 0.12));

    // 5. 全部通過後才放進本機 feed:先放 build-<n> 資料夾,最後原子改名 manifest.json
    mkdirSync(feedDir, { recursive: true });
    const targetDir = join(feedDir, offer.manifest.dir);
    if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
    renameSync(extractDir, targetDir);
    const mfTmp = join(feedDir, `manifest.json.${process.pid}.tmp`);
    writeFileSync(mfTmp, offer.manifestRaw, 'utf8');
    renameSync(mfTmp, join(feedDir, 'manifest.json'));
    onProgress(1);
    return feedDir;
  } finally {
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 暫存資料夾盡力清除 */ }
  }
}
