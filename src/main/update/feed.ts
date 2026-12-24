import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildLabels, parseManifest, type BuildId, type UpdateInfo, type UpdateManifest } from '../../shared/update';
import { getJson } from './link';
import { buildOf, updateDirOf } from './files';

/**
 * 新版來源:本機固定資料夾裡的 manifest.json,不連外網。
 * 測試用的主控台(NEXUS_DATA_DIR)預設不看正式的更新資料夾,要另外指定 NEXUS_UPDATE_DIR。
 */
export const installDir = dirname(process.execPath);
export const updateDir = updateDirOf(installDir);
export const own: BuildId | null = app.isPackaged ? buildOf(installDir) : null;
const feedDir = process.env.NEXUS_UPDATE_DIR || (process.env.NEXUS_DATA_DIR || !process.env.LOCALAPPDATA ? '' : join(process.env.LOCALAPPDATA, 'Entropy Nexus Updates'));
const FIRST_MS = process.env.NEXUS_UPDATE_DIR ? 1000 : 20_000, EVERY_MS = 5 * 60_000;

export interface Offer { manifest: UpdateManifest; info: UpdateInfo; /** 執行更新畫面的那一份 */ runner: string }
export function infoOf(m: UpdateManifest, from: BuildId): UpdateInfo {
  const [fromLabel, toLabel] = buildLabels(from, m);
  return { fromLabel, toLabel, version: m.version, notes: m.notes };
}

let worker: ChildProcess | null = null;
let seen = '', failures = 0;
let lookNow: () => void = () => undefined;
/** 更新沒有成功而且主控台還開著:原本準備好的那份不能再用,重新複製與核對,通過才會再提示。 */
export const prepareAgain = (): void => { seen = ''; setTimeout(() => lookNow(), 5000).unref(); };

/** 有比自己新的版本時,在背景複製、核對、試開,全部通過才回報。 */
export function watchFeed(onReady: (o: Offer) => void, log: (m: string) => void): void {
  if (!own || !feedDir) return;
  const file = join(feedDir, 'manifest.json');
  const look = () => {
    if (worker) return;
    let sig: string;
    let build: number;
    try {
      const st = statSync(file);
      sig = `${st.mtimeMs}:${st.size}`;
      if (sig === seen) return;
      if (st.size > 4 << 20) throw new Error('更新資訊太大');
      const m = parseManifest(getJson(feedDir, 'manifest.json'));
      build = m.build;
      const bad = getJson<{ build: number; asar: string }>(updateDir, 'blocked.json');
      if (build <= own.build || (bad?.build === build && bad.asar === m.files['resources/app.asar'].sha256)) { seen = sig; return; }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log(`更新資訊讀取失敗:${(e as Error).message}`);
      return;
    }
    seen = sig;
    log(`發現新版 ${build},開始背景準備`);
    let out = '';
    const w = spawn(process.execPath, [join(__dirname, 'prepare.js'), feedDir, updateDir, String(process.pid)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: dirname(installDir), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    worker = w;
    w.stdout.on('data', d => { out += d; });
    w.on('error', e => log(`背景準備無法啟動:${e.message}`));
    w.on('close', () => {
      worker = null;
      try {
        const r = JSON.parse(out.trim().split('\n').pop() || '{}') as { ready?: boolean; error?: string; manifest?: unknown; runner?: string } & Record<string, unknown>;
        if (!r.ready || !r.runner) throw new Error(r.error ?? '背景準備中斷');
        const { manifest, ...times } = r;
        log(`背景準備完成 ${JSON.stringify(times)}`);
        const m = parseManifest(manifest);
        failures = 0;
        onReady({ manifest: m, info: infoOf(m, own!), runner: join(updateDir, r.runner, m.exe) });
      } catch (e) { log(`背景準備沒有通過:${(e as Error).message}`); if (++failures < 3) seen = ''; /* 下一輪再試,最多三次 */ }
    });
  };
  lookNow = look;
  setTimeout(look, FIRST_MS).unref();
  setInterval(look, EVERY_MS).unref();
}
export const stopFeed = (): void => { worker?.kill(); };
