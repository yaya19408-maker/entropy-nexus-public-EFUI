import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  appDeltaFilesOf,
  appDeltaName,
  GITHUB_RELEASE_API,
  isAllowedDownloadUrl,
  MAX_UPDATE_BYTES,
  parseManifest,
  parseReleaseAssets,
  parseSha256Sum,
  safeZipEntry,
  type UpdateManifest,
} from '../../shared/update';
import { copyFile, hashFile, newBuffer, verifyTree } from './files';

/** GitHub Releases 遠端更新檢查與安全下載。只在主行程／獨立 Node 下載程序執行，不放寬 CSP。 */
export interface RemoteRelease {
  manifest: UpdateManifest;
  manifestRaw: string;
  zipUrl: string;
  zipName: string;
  zipSize: number;
  zipSha256: string;
  /** 可選的應用程式層差量包(entropy-nexus-app-<n>.zip);任一步失敗自動退回整包 zip。 */
  appZipUrl?: string;
  appZipName?: string;
  appZipSize?: number;
  appZipSha256?: string;
  tagName: string;
}

const DEFAULT_META_TIMEOUT_MS = 6000;
const DEFAULT_STALL_TIMEOUT_MS = 20_000;
// ? 20 ???????;?????? 60 ??,??????(? <4.4Mbps)?? 166MB ???
const DEFAULT_TOTAL_DL_TIMEOUT_MS = 60 * 60_000;
const MAX_REDIRECTS = 5;
const UA = 'Entropy-Nexus-Updater';

function newAbortGroup(parentSignal?: AbortSignal): { ctrl: AbortController; arm: (ms: number) => void; clear: () => void } {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onParent = () => ctrl.abort(parentSignal?.reason ?? new Error('已取消'));
  if (parentSignal) {
    if (parentSignal.aborted) onParent();
    else parentSignal.addEventListener('abort', onParent, { once: true });
  }
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const arm = (ms: number) => {
    clear();
    timer = setTimeout(() => ctrl.abort(new Error('連線逾時或停滯')), ms);
  };
  return { ctrl, arm, clear };
}

/**
 * 支援白名單轉址、標頭逾時與「回應內文停滯逾時」的 fetch。
 * 回傳的 cleanup 必須在整個 body 讀完後才呼叫，避免標頭收到後內文卡死。
 */
async function fetchWithWatchdog(
  url: string,
  timeoutMs: number,
  allowLocalHttp: boolean,
  accept?: string,
  parentSignal?: AbortSignal,
): Promise<{ res: Response; arm: (ms: number) => void; done: () => void }> {
  let cur = url;
  const g = newAbortGroup(parentSignal);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedDownloadUrl(cur, allowLocalHttp)) throw new Error('不允許的下載網址');
      g.arm(timeoutMs);
      const headers: Record<string, string> = { 'User-Agent': UA };
      if (accept) headers.Accept = accept;
      const res = await fetch(cur, { headers, redirect: 'manual', signal: g.ctrl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('轉址缺少目標網址');
        cur = new URL(loc, cur).toString();
        continue;
      }
      // 保留 watchdog 給呼叫端讀 body 時繼續看守
      return { res, arm: g.arm, done: g.clear };
    }
    throw new Error('轉址次數過多');
  } catch (e) {
    g.clear();
    throw e;
  }
}

async function readTextCapped(
  res: Response,
  maxBytes: number,
  arm: (ms: number) => void,
  stallMs: number,
  done: () => void,
): Promise<string> {
  try {
    if (!res.body) return '';
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      arm(stallMs);
      const { done: eof, value } = await reader.read();
      if (eof) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); throw new Error('回應內容過大'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    done();
  }
}

/** 啟動時清除先前異常關閉殘留的 .dl-tmp-* 與半套 manifest.json.*.tmp。 */
export function cleanupStaleDownloads(feedDir: string): number {
  if (!feedDir || !existsSync(feedDir)) return 0;
  let removed = 0;
  for (const name of readdirSync(feedDir)) {
    if (!/^\.dl-tmp-\d+-\d+$/.test(name) && !/^manifest\.json\.\d+\.tmp$/.test(name)) continue;
    try { rmSync(join(feedDir, name), { recursive: true, force: true }); removed++; } catch { /* 盡力清除 */ }
  }
  return removed;
}

/**
 * 查詢使用者 fork 的 latest release。
 * 離線、逾時、停滯、403/429/404、格式錯誤、網址不符、編號不比自己新時一律回傳 null。
 */
export async function checkLatestRelease(
  ownBuild: number,
  opts?: { apiUrl?: string; timeoutMs?: number; allowLocalHttp?: boolean; log?: (m: string) => void },
): Promise<RemoteRelease | null> {
  const apiUrl = opts?.apiUrl || GITHUB_RELEASE_API;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_META_TIMEOUT_MS;
  const allowLocalHttp = Boolean(opts?.allowLocalHttp);
  const log = opts?.log ?? (() => undefined);

  try {
    const r1 = await fetchWithWatchdog(apiUrl, timeoutMs, allowLocalHttp, 'application/vnd.github+json');
    if (r1.res.status === 403 || r1.res.status === 429 || r1.res.status === 404 || !r1.res.ok) {
      r1.done();
      log(`遠端更新檢查略過(HTTP ${r1.res.status})`);
      return null;
    }
    const relRaw = JSON.parse(await readTextCapped(r1.res, 1 << 20, r1.arm, timeoutMs, r1.done)) as unknown;
    const refs = parseReleaseAssets(relRaw, allowLocalHttp);
    if (!refs) {
      log('遠端 release 缺少必要附件或格式不符,略過');
      return null;
    }

    const r2 = await fetchWithWatchdog(refs.manifestUrl, timeoutMs, allowLocalHttp);
    if (!r2.res.ok) { r2.done(); log(`遠端 manifest 讀取失敗(HTTP ${r2.res.status})`); return null; }
    const manifestRaw = await readTextCapped(r2.res, 4 << 20, r2.arm, timeoutMs, r2.done);
    const manifest = parseManifest(JSON.parse(manifestRaw));

    // 安裝版 commit 和 fork 不同，只用遞增 build 號比較新舊
    if (manifest.build <= ownBuild) return null;
    if (refs.zipName.toLowerCase() !== `entropy-nexus-build-${manifest.build}.zip`) {
      log('遠端壓縮檔名稱和 manifest build 號不符,略過');
      return null;
    }

    const r3 = await fetchWithWatchdog(refs.sumsUrl, timeoutMs, allowLocalHttp);
    if (!r3.res.ok) { r3.done(); log(`遠端 SHA256SUMS 讀取失敗(HTTP ${r3.res.status})`); return null; }
    const sumsText = await readTextCapped(r3.res, 64 << 10, r3.arm, timeoutMs, r3.done);
    const zipSha256 = parseSha256Sum(sumsText, refs.zipName);
    const manifestSha256 = parseSha256Sum(sumsText, 'manifest.json');
    if (!zipSha256 || !manifestSha256) { log('SHA256SUMS 缺少必要雜湊,略過'); return null; }
    const actualManifestSha = createHash('sha256').update(manifestRaw, 'utf8').digest('hex');
    if (actualManifestSha !== manifestSha256) { log('manifest.json SHA-256 不符,略過'); return null; }

    let appDelta: { appZipUrl?: string; appZipName?: string; appZipSize?: number; appZipSha256?: string } = {};
    if (refs.appZipUrl && refs.appZipName && refs.appZipSize && refs.appZipName.toLowerCase() === appDeltaName(manifest.build)) {
      const appSha = parseSha256Sum(sumsText, refs.appZipName);
      if (appSha) appDelta = { appZipUrl: refs.appZipUrl, appZipName: refs.appZipName, appZipSize: refs.appZipSize, appZipSha256: appSha };
    }
    return { manifest, manifestRaw, zipUrl: refs.zipUrl, zipName: refs.zipName, zipSize: refs.zipSize, zipSha256, ...appDelta, tagName: refs.tagName };
  } catch (e) {
    const msg = e instanceof Error ? (e.name === 'AbortError' ? '逾時' : e.message) : String(e);
    log(`遠端更新檢查略過:${msg}`);
    return null;
  }
}

/** 呼叫系統內建 .NET ZipFile，強制 UTF-8 錯誤輸出，先逐項檢查所有 entry 路徑與總大小(防 Zip-Slip)，再解壓縮。 */
async function safeExtractZip(zipPath: string, destDir: string, manifest: UpdateManifest): Promise<void> {
  const prefix = `${manifest.dir}/`.toLowerCase();
  const allowedJson = JSON.stringify(Object.keys(manifest.files));
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
try {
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
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;
  await new Promise<void>((ok, no) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        windowsHide: true,
        timeout: 120_000,
        encoding: 'buffer',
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
        if (err) {
          const msg = Buffer.isBuffer(stderr) ? stderr.toString('utf8').trim() : String(stderr ?? '').trim();
          no(new Error(msg || err.message));
        } else ok();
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

function readExistingFeedBuild(feedDir: string): number {
  try {
    const mf = parseManifest(JSON.parse(readFileSync(join(feedDir, 'manifest.json'), 'utf8')));
    return mf.build;
  } catch {
    return 0;
  }
}

/**
 * 下載更新壓縮檔到 feed 同磁碟暫存資料夾,完整驗證空間、大小、停滯逾時、SHA-256、
 * 解壓路徑安全與逐檔雜湊後,才移入本機 feed(絕不覆蓋本機較新的版本)。
 * 呼叫端若在主行程執行，應透過 download.ts 子程序並設 process.noAsar = true，避免把 app.asar 當資料夾。
 */
async function downloadVerifiedFile(
  url: string,
  destPath: string,
  expectedSize: number,
  expectedSha256: string,
  opts: { allowLocalHttp: boolean; stallMs: number; parentSignal: AbortSignal; onProgress: (ratio: number) => void },
): Promise<void> {
  const { allowLocalHttp, stallMs, parentSignal, onProgress } = opts;
  let out: ReturnType<typeof createWriteStream> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const dl = await fetchWithWatchdog(url, stallMs, allowLocalHttp, undefined, parentSignal);
  if (!dl.res.ok || !dl.res.body) { dl.done(); throw new Error(`下載失敗(HTTP ${dl.res.status})`); }
  const hasher = createHash('sha256');
  out = createWriteStream(destPath);
  let writeErr: Error | null = null;
  const onWriteErr = new Promise<never>((_res, rej) => {
    out!.on('error', err => { writeErr = err; rej(err); });
  });
  onWriteErr.catch(() => undefined);
  reader = dl.res.body.getReader();
  let got = 0;
  try {
    for (;;) {
      if (writeErr) throw writeErr;
      dl.arm(stallMs);
      const { done, value } = await Promise.race([reader.read(), onWriteErr]);
      if (done) break;
      got += value.byteLength;
      if (got > expectedSize || got > MAX_UPDATE_BYTES) {
        await reader.cancel();
        throw new Error('下載檔案大小超過預期');
      }
      hasher.update(value);
      if (!out.write(value)) {
        await Promise.race([
          new Promise<void>((res, rej) => {
            const onDrain = () => { out!.removeListener('error', onErr); res(); };
            const onErr = (e: Error) => { out!.removeListener('drain', onDrain); rej(e); };
            out!.once('drain', onDrain);
            out!.once('error', onErr);
          }),
          onWriteErr,
        ]);
      }
      onProgress(Math.min(1, got / expectedSize));
    }
    await Promise.race([
      new Promise<void>((ok, no) => {
        out!.once('finish', ok);
        out!.once('error', no);
        out!.end();
      }),
      onWriteErr,
    ]);
  } catch (e) {
    try { await reader?.cancel(); } catch { /* ignore */ }
    try { out?.destroy(); } catch { /* ignore */ }
    throw e;
  } finally {
    dl.done();
    try { out?.destroy(); } catch { /* ignore */ }
  }
  if (got !== expectedSize) throw new Error(`下載大小不符(${got} !== ${expectedSize})`);
  const gotSha = hasher.digest('hex');
  if (gotSha !== expectedSha256) throw new Error('下載檔 SHA-256 驗證失敗');
}

async function tryAppDeltaToExtractDir(
  offer: RemoteRelease,
  installDir: string,
  extractDir: string,
  tmpRoot: string,
  onProgress: (ratio: number) => void,
  opts: { allowLocalHttp: boolean; stallMs: number; parentSignal: AbortSignal; unpackedBytes: number; feedDir: string },
): Promise<boolean> {
  if (!offer.appZipUrl || !offer.appZipName || !offer.appZipSize || !offer.appZipSha256) return false;
  if (offer.appZipName.toLowerCase() !== appDeltaName(offer.manifest.build)) return false;
  if (!isAllowedDownloadUrl(offer.appZipUrl, opts.allowLocalHttp)) return false;
  const deltaFiles = appDeltaFilesOf(offer.manifest.exe);
  const packSet = new Set<string>(deltaFiles);
  const appFiles: UpdateManifest['files'] = {};
  for (const rel of deltaFiles) {
    const ent = offer.manifest.files[rel];
    if (!ent) return false;
    appFiles[rel] = ent;
  }
  const baseEntries = Object.entries(offer.manifest.files).filter(([rel]) => !packSet.has(rel));
  if (!baseEntries.length) return false;

  // Pre-flight: verify every non-pack file exists in installDir with exact size before downloading anything
  for (const [rel, want] of baseEntries) {
    const src = join(installDir, rel);
    if (!existsSync(src)) throw new Error('DELTA_MISSING_LOCAL:' + rel);
    if (statSync(src).size !== want.size) throw new Error('DELTA_SIZE_DIFF:' + rel);
  }
  const fsInfo = statfsSync(opts.feedDir);
  if (fsInfo.bavail * fsInfo.bsize < offer.appZipSize + opts.unpackedBytes + (256 << 20)) {
    throw new Error('DELTA_NO_SPACE');
  }

  // Copy every unchanged file from installDir and verify SHA-256 against target manifest
  const buf = newBuffer(1 << 20);
  const baseTotal = baseEntries.reduce((n, [, f]) => n + f.size, 0) || 1;
  let copied = 0;
  for (const [rel, want] of baseEntries) {
    const src = join(installDir, rel);
    const dst = join(extractDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    await copyFile(src, dst, buf, 0);
    const gotSha = await hashFile(dst, buf, 0);
    if (gotSha !== want.sha256) throw new Error('DELTA_HASH_MISMATCH:' + rel);
    copied += want.size;
    onProgress(Math.min(0.35, (copied / baseTotal) * 0.35));
  }

  // Download app-layer delta pack using identical security gates
  const appZipPath = join(tmpRoot, offer.appZipName);
  try {
    await downloadVerifiedFile(offer.appZipUrl, appZipPath, offer.appZipSize, offer.appZipSha256, {
      allowLocalHttp: opts.allowLocalHttp,
      stallMs: opts.stallMs,
      parentSignal: opts.parentSignal,
      onProgress: r => onProgress(0.35 + r * 0.45),
    });
    const subsetManifest: UpdateManifest = { ...offer.manifest, files: appFiles };
    await safeExtractZip(appZipPath, extractDir, subsetManifest);
    onProgress(0.86);
    await verifyTree(extractDir, offer.manifest, 0, r => onProgress(0.86 + r * 0.12));
    return true;
  } finally {
    try { rmSync(appZipPath, { force: true }); } catch { /* ignore */ }
  }
}

export async function downloadAndInstallToFeed(
  offer: RemoteRelease,
  feedDir: string,
  _tempParentDir: string,
  onProgress: (ratio: number) => void,
  opts?: { allowLocalHttp?: boolean; timeoutMs?: number; stallTimeoutMs?: number; installDir?: string; log?: (m: string) => void },
): Promise<string> {
  const allowLocalHttp = Boolean(opts?.allowLocalHttp);
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TOTAL_DL_TIMEOUT_MS;
  const stallMs = opts?.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const log = opts?.log ?? (() => undefined);

  const existingBuild = readExistingFeedBuild(feedDir);
  if (existingBuild > offer.manifest.build) {
    throw new Error(`本機已有更新版(${existingBuild} > ${offer.manifest.build})`);
  }
  if (existingBuild === offer.manifest.build) {
    try {
      await verifyTree(join(feedDir, offer.manifest.dir), offer.manifest, 0, r => onProgress(r));
      const mfTmp = join(feedDir, 'manifest.json.' + process.pid + '.tmp');
      writeFileSync(mfTmp, offer.manifestRaw, 'utf8');
      renameSync(mfTmp, join(feedDir, 'manifest.json'));
      onProgress(1);
      return feedDir;
    } catch { /* fall through to re-download */ }
  }

  mkdirSync(feedDir, { recursive: true });
  const unpackedBytes = Object.values(offer.manifest.files).reduce((n, f) => n + f.size, 0);
  const tmpRoot = join(feedDir, '.dl-tmp-' + offer.manifest.build + '-' + Date.now());
  const zipPath = join(tmpRoot, offer.zipName);
  const extractDir = join(tmpRoot, 'extracted');
  mkdirSync(extractDir, { recursive: true });

  const totalCtrl = new AbortController();
  const totalTimer = setTimeout(() => totalCtrl.abort(new Error('下載逾時')), timeoutMs);

  try {
    let usedDelta = false;
    if (opts?.installDir && offer.appZipUrl && offer.appZipSha256) {
      try {
        usedDelta = await tryAppDeltaToExtractDir(offer, opts.installDir, extractDir, tmpRoot, onProgress, {
          allowLocalHttp,
          stallMs,
          parentSignal: totalCtrl.signal,
          unpackedBytes,
          feedDir,
        });
        if (usedDelta) log(`差量更新下載與逐檔核對完成 build=${offer.manifest.build}`);
      } catch (err) {
        log(`差量更新失敗,退回整包下載:${err instanceof Error ? err.message : String(err)}`);
        usedDelta = false;
        try { rmSync(extractDir, { recursive: true, force: true }); } catch { /* ignore */ }
        mkdirSync(extractDir, { recursive: true });
      }
    }

    if (!usedDelta) {
      const needBytes = offer.zipSize + unpackedBytes + (256 << 20);
      const fsInfo = statfsSync(feedDir);
      if (fsInfo.bavail * fsInfo.bsize < needBytes) {
        throw new Error('磁碟空間不足,無法下載更新');
      }
      await downloadVerifiedFile(offer.zipUrl, zipPath, offer.zipSize, offer.zipSha256, {
        allowLocalHttp,
        stallMs,
        parentSignal: totalCtrl.signal,
        onProgress: r => onProgress(r * 0.75),
      });
      onProgress(0.78);
      const extractStart = Date.now();
      const extractTick = setInterval(() => {
        const p = 0.78 + 0.075 * (1 - Math.exp(-(Date.now() - extractStart) / 6000));
        onProgress(Math.min(0.855, p));
      }, 250);
      try {
        await safeExtractZip(zipPath, extractDir, offer.manifest);
      } finally {
        clearInterval(extractTick);
      }
      onProgress(0.86);
      await verifyTree(extractDir, offer.manifest, 0, r => onProgress(0.86 + r * 0.12));
    }

    const latestNow = readExistingFeedBuild(feedDir);
    if (latestNow > offer.manifest.build) {
      throw new Error(`本機已有更新版(${latestNow} > ${offer.manifest.build})`);
    }

    const targetDir = join(feedDir, offer.manifest.dir);
    if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
    renameSync(extractDir, targetDir);
    const mfTmp = join(feedDir, 'manifest.json.' + process.pid + '.tmp');
    writeFileSync(mfTmp, offer.manifestRaw, 'utf8');
    renameSync(mfTmp, join(feedDir, 'manifest.json'));
    onProgress(1);
    return feedDir;
  } finally {
    clearTimeout(totalTimer);
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
