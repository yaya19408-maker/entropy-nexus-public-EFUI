import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildLabels, parseManifest, type BuildId, type UpdateInfo, type UpdateManifest } from '../../shared/update';
import { getJson } from './link';
import { buildOf, updateDirOf } from './files';
import { checkLatestRelease, type RemoteRelease } from './remote';

/**
 * 新版來源:本機固定資料夾裡的 manifest.json，以及使用者 fork 的 GitHub Releases latest。
 * 測試用的主控台(NEXUS_DATA_DIR)預設不看正式的更新資料夾也不連 GitHub,要另外指定 NEXUS_UPDATE_DIR / NEXUS_REMOTE_UPDATE_URL。
 */
export const installDir = dirname(process.execPath);
export const updateDir = updateDirOf(installDir);
export const own: BuildId | null = app.isPackaged ? buildOf(installDir) : null;
export const feedDir = process.env.NEXUS_UPDATE_DIR || (process.env.NEXUS_DATA_DIR || !process.env.LOCALAPPDATA ? '' : join(process.env.LOCALAPPDATA, 'Entropy Nexus Updates'));
const FIRST_MS = process.env.NEXUS_UPDATE_DIR ? 1000 : 20_000, EVERY_MS = 5 * 60_000;
const remoteApiUrl = process.env.NEXUS_REMOTE_UPDATE_URL || '';
const allowRemote = Boolean(remoteApiUrl) || (!process.env.NEXUS_DATA_DIR && process.env.NEXUS_NO_REMOTE_UPDATE !== '1');
const allowLocalHttp = Boolean(remoteApiUrl && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(remoteApiUrl));

export type Offer =
  | { source: 'local'; manifest: UpdateManifest; info: UpdateInfo; /** 執行更新畫面的那一份 */ runner: string }
  | { source: 'github'; manifest: UpdateManifest; info: UpdateInfo; remote: RemoteRelease };

export function infoOf(m: UpdateManifest, from: BuildId, source: 'local' | 'github' = 'local'): UpdateInfo {
  const [fromLabel, toLabel] = buildLabels(from, m);
  return { fromLabel, toLabel, version: m.version, notes: m.notes, source };
}

let worker: ChildProcess | null = null;
let seen = '', failures = 0;
let latestLocalBuild = 0;
let lookNow: () => void = () => undefined;
/** 更新沒有成功而且主控台還開著:原本準備好的那份不能再用,重新複製與核對,通過才會再提示。 */
export const prepareAgain = (): void => { seen = ''; setTimeout(() => lookNow(), 5000).unref(); };

/** 執行既有的 prepare.js(複製到 next、核對、硬連結 runner、試開)。 */
export function runPrepare(srcFeed: string, targetUpdateDir: string, parentPid: number, log: (m: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    const w = spawn(process.execPath, [join(__dirname, 'prepare.js'), srcFeed, targetUpdateDir, String(parentPid)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: dirname(installDir), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    worker = w;
    w.stdout.on('data', d => { out += d; });
    w.on('error', e => { worker = null; log(`背景準備無法啟動:${e.message}`); reject(e); });
    w.on('close', () => {
      worker = null;
      try {
        const r = JSON.parse(out.trim().split('\n').pop() || '{}') as { ready?: boolean; error?: string; manifest?: unknown; runner?: string } & Record<string, unknown>;
        if (!r.ready || !r.runner) throw new Error(r.error ?? '背景準備中斷');
        const { manifest: _m, ...times } = r;
        log(`背景準備完成 ${JSON.stringify(times)}`);
        resolve(join(targetUpdateDir, r.runner, parseManifest(r.manifest).exe));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
}

/** 啟動時並行查一次使用者 fork 的 latest release(動畫絕不等它;失敗安靜略過)。 */
export function checkRemoteFeed(onReady: (o: Offer) => void, log: (m: string) => void): void {
  if (!own || !allowRemote || !feedDir) return;
  void (async () => {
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
    if (latestLocalBuild >= rel.manifest.build) return;
    log(`發現 GitHub Release 新版 ${rel.manifest.build} (${rel.tagName})`);
    onReady({ source: 'github', manifest: rel.manifest, info: infoOf(rel.manifest, own, 'github'), remote: rel });
  })();
}

/** 有比自己新的版本時,在背景複製、核對、試開,全部通過才回報。 */
export function watchFeed(onReady: (o: Offer) => void, log: (m: string) => void): void {
  if (!own || !feedDir) return;
  const file = join(feedDir, 'manifest.json');
  const look = () => {
    if (worker) return;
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
