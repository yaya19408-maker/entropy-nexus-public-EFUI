import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildLabels, parseManifest, type BuildId, type UpdateInfo, type UpdateManifest } from '../../shared/update';
import { getJson } from './link';
import { buildOf, updateDirOf } from './files';
import { checkLatestRelease, cleanupStaleDownloads, type RemoteRelease } from './remote';

/**
 * 新版來源:本機固定資料夾裡的 manifest.json，以及使用者 fork 的 GitHub Releases latest。
 * 測試用的主控台(NEXUS_DATA_DIR)預設不看正式的更新資料夾也不連 GitHub。
 * NEXUS_REMOTE_UPDATE_URL 僅在 __TEST_HOOKS__(build:test / 開發模式)有效，正式版寫死為 GitHub fork。
 */
export const installDir = dirname(process.execPath);
export const updateDir = updateDirOf(installDir);
export const own: BuildId | null = app.isPackaged ? buildOf(installDir) : null;
export const feedDir = process.env.NEXUS_UPDATE_DIR || (process.env.NEXUS_DATA_DIR || !process.env.LOCALAPPDATA ? '' : join(process.env.LOCALAPPDATA, 'Entropy Nexus Updates'));
const FIRST_MS = process.env.NEXUS_UPDATE_DIR ? 1000 : 20_000, EVERY_MS = 5 * 60_000;
const remoteApiUrl = __TEST_HOOKS__ ? (process.env.NEXUS_REMOTE_UPDATE_URL || '') : '';
const allowRemote = Boolean(remoteApiUrl) || (!process.env.NEXUS_DATA_DIR && process.env.NEXUS_NO_REMOTE_UPDATE !== '1');
export const allowLocalHttp = Boolean(__TEST_HOOKS__ && remoteApiUrl && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(remoteApiUrl));

export type Offer =
  | { source: 'local'; manifest: UpdateManifest; info: UpdateInfo; /** 執行更新畫面的那一份 */ runner: string }
  | { source: 'github'; manifest: UpdateManifest; info: UpdateInfo; remote: RemoteRelease };

export function infoOf(m: UpdateManifest, from: BuildId, source: 'local' | 'github' = 'local'): UpdateInfo {
  const [fromLabel, toLabel] = buildLabels(from, m);
  return { fromLabel, toLabel, version: m.version, notes: m.notes, source };
}

/** 互斥鎖:避免本機 prepare 與遠端 download 同時改寫 next/feed。 */
let activeOp: 'prepare' | 'download' | null = null;
let worker: ChildProcess | null = null;
let seen = '', failures = 0;
let latestLocalBuild = 0;
let lookNow: () => void = () => undefined;
/** 更新沒有成功而且主控台還開著:原本準備好的那份不能再用,重新複製與核對,通過才會再提示。 */
export const prepareAgain = (): void => { seen = ''; setTimeout(() => lookNow(), 5000).unref(); };

const waitIdle = async (timeoutMs = 120_000): Promise<void> => {
  const end = Date.now() + timeoutMs;
  while (activeOp !== null) {
    if (Date.now() > end) throw new Error('等待其他更新作業逾時');
    await new Promise(r => setTimeout(r, 100));
  }
};

/** 執行獨立下載子程序(download.js, process.noAsar = true)。 */
export async function runDownload(
  rel: RemoteRelease,
  targetFeedDir: string,
  parentPid: number,
  onProgress: (ratio: number) => void,
  log: (m: string) => void,
): Promise<void> {
  await waitIdle();
  activeOp = 'download';
  try {
    await new Promise<void>((resolve, reject) => {
      const w = spawn(
        process.execPath,
        [join(__dirname, 'download.js'), targetFeedDir, String(parentPid), allowLocalHttp ? '1' : '0', installDir],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          cwd: dirname(installDir),
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      worker = w;
      let buf = '';
      let errBuf = '';
      let finished = false;
      w.stdout.on('data', chunk => {
        buf += chunk.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as { progress?: boolean; ratio?: number; log?: string; ok?: boolean; error?: string };
            if (msg.progress && typeof msg.ratio === 'number') onProgress(msg.ratio);
            else if (typeof msg.log === 'string') log(msg.log);
            else if (msg.ok === true) { finished = true; resolve(); }
            else if (msg.ok === false) { finished = true; reject(new Error(msg.error ?? '下載失敗')); }
          } catch { /* ignore non-JSON */ }
        }
      });
      w.stderr.on('data', chunk => { errBuf += chunk.toString('utf8'); });
      w.on('error', e => { if (!finished) { finished = true; reject(e); } });
      w.on('close', code => {
        worker = null;
        if (!finished) {
          finished = true;
          reject(new Error(errBuf.trim() || `下載程序意外結束(exit ${code})`));
        }
      });
      w.stdin.write(JSON.stringify(rel));
      w.stdin.end();
    });
    log(`遠端下載與驗證完成 build=${rel.manifest.build}`);
  } finally {
    worker = null;
    activeOp = null;
  }
}

/** 執行既有的 prepare.js(複製到 next、核對、硬連結 runner、試開)。 */
export async function runPrepare(
  srcFeed: string,
  targetUpdateDir: string,
  parentPid: number,
  log: (m: string) => void,
  onProgress?: (ratio: number) => void,
): Promise<string> {
  await waitIdle();
  activeOp = 'prepare';
  try {
    return await new Promise<string>((resolve, reject) => {
      let buf = '';
      let lastResult: { ready?: boolean; error?: string; manifest?: unknown; runner?: string } & Record<string, unknown> | null = null;
      const w = spawn(process.execPath, [join(__dirname, 'prepare.js'), srcFeed, targetUpdateDir, String(parentPid)], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: dirname(installDir), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
      worker = w;
      w.stdout.on('data', d => {
        buf += d.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as { progress?: boolean; ratio?: number; ready?: boolean; error?: string; manifest?: unknown; runner?: string } & Record<string, unknown>;
            if (msg.progress && typeof msg.ratio === 'number') onProgress?.(msg.ratio);
            else lastResult = msg;
          } catch { /* ignore */ }
        }
      });
      w.on('error', e => { log(`背景準備無法啟動:${e.message}`); reject(e); });
      w.on('close', () => {
        worker = null;
        try {
          if (buf.trim()) {
            try { lastResult = JSON.parse(buf.trim()) as typeof lastResult; } catch { /* ignore */ }
          }
          const r = lastResult ?? {};
          if (!r.ready || !r.runner) throw new Error(r.error ?? '背景準備中斷');
          const { manifest: _m, ...times } = r;
          log(`背景準備完成 ${JSON.stringify(times)}`);
          resolve(join(targetUpdateDir, r.runner, parseManifest(r.manifest).exe));
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    });
  } finally {
    worker = null;
    activeOp = null;
  }
}

/**
 * 查使用者 fork 的 latest release:啟動 20 秒後一次,之後每 5 分鐘一次(和本機更新資料夾同一個節奏)。
 * 啟動時沒有網路也會在之後重查;同一版只提示一次。動畫絕不等它,失敗安靜略過。
 */
let remoteTimer: ReturnType<typeof setInterval> | null = null;
let remoteOffered = 0;
let remoteBusy = false;
export function checkRemoteFeed(onReady: (o: Offer) => void, log: (m: string) => void): void {
  if (!own || !allowRemote || !feedDir) return;
  const look = () => { if (!remoteBusy) void checkRemoteOnce(onReady, log); };
  setTimeout(look, FIRST_MS).unref();
  if (!remoteTimer) { remoteTimer = setInterval(look, EVERY_MS); remoteTimer.unref(); }
}
async function checkRemoteOnce(onReady: (o: Offer) => void, log: (m: string) => void): Promise<void> {
  if (!own || !feedDir) return;
  remoteBusy = true;
  try {
    const rel = await checkLatestRelease(own.build, {
      apiUrl: remoteApiUrl || undefined,
      timeoutMs: 6000,
      allowLocalHttp,
      log,
    });
    if (!rel) return;
    const bad = getJson<{ build: number; asar: string }>(updateDir, 'blocked.json');
    if (bad?.build === rel.manifest.build && bad.asar === rel.manifest.files['resources/app.asar'].sha256) return;
    // 若本機 feed 已有同版或更新版，保留本機 feed 優先
    try {
      const localMf = parseManifest(getJson(feedDir, 'manifest.json'));
      if (localMf.build >= rel.manifest.build) return;
    } catch { /* no valid local manifest */ }
    if (latestLocalBuild >= rel.manifest.build) return;
    if (remoteOffered >= rel.manifest.build) return;
    remoteOffered = rel.manifest.build;
    log(`發現 GitHub Release 新版 ${rel.manifest.build} (${rel.tagName})`);
    onReady({ source: 'github', manifest: rel.manifest, info: infoOf(rel.manifest, own, 'github'), remote: rel });
  } finally { remoteBusy = false; }
}

/** 有比自己新的版本時,在背景複製、核對、試開,全部通過才回報。 */
export function watchFeed(onReady: (o: Offer) => void, log: (m: string) => void): void {
  if (!own || !feedDir) return;
  // 啟動時先清除先前異常關閉殘留的遠端下載暫存
  const cleaned = cleanupStaleDownloads(feedDir);
  if (cleaned > 0) log(`已清除 ${cleaned} 個殘留的下載暫存檔`);
  const file = join(feedDir, 'manifest.json');
  const look = () => {
    if (activeOp !== null) return;
    let sig: string;
    let build: number;
    let manifest: UpdateManifest;
    try {
      const st = statSync(file);
      sig = `${st.mtimeMs}:${st.size}`;
      if (sig === seen) return;
      if (st.size > 4 << 20) throw new Error('更新資訊太大');
      manifest = parseManifest(getJson(feedDir, 'manifest.json'));
      build = manifest.build;
      const bad = getJson<{ build: number; asar: string }>(updateDir, 'blocked.json');
      if (build <= own.build || (bad?.build === build && bad.asar === manifest.files['resources/app.asar'].sha256)) { seen = sig; return; }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log(`更新資訊讀取失敗:${(e as Error).message}`);
      return;
    }
    seen = sig;
    log(`發現新版 ${build},開始背景準備`);
    void runPrepare(feedDir, updateDir, process.pid, log)
      .then(runner => {
        failures = 0;
        latestLocalBuild = Math.max(latestLocalBuild, build);
        onReady({ source: 'local', manifest, info: infoOf(manifest, own!, 'local'), runner });
      })
      .catch(e => {
        log(`背景準備沒有通過:${e instanceof Error ? e.message : String(e)}`);
        if (++failures < 3) seen = ''; /* 下一輪再試,最多三次 */
      });
  };
  lookNow = look;
  setTimeout(look, FIRST_MS).unref();
  setInterval(look, EVERY_MS).unref();
}
export const stopFeed = (): void => { worker?.kill(); };
