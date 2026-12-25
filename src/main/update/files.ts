import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { BuildId, UpdateManifest } from '../../shared/update';
import { alive, getJson, putJson } from './link';

/** 更新程式的檔案工具。更新資料夾:next(核對過的新版)、runner(執行更新畫面用)、backup-*、failed-*、link、journal.json。 */
export const updateDirOf = (installDir: string): string => `${installDir}.en-update`;
export const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

export function buildOf(dir: string): BuildId | null {
  const b = getJson<BuildId>(join(dir, 'resources'), 'build.json');
  return b && Number.isSafeInteger(b.build) ? b : null;
}

const CHUNK = 4 << 20;
/** 每處理一塊就休息的比例:0 全速(使用者正在等);1 表示做多久休多久(背景)。 */
export async function hashFile(path: string, buf: Buffer, rest: number, onBytes?: (n: number) => void): Promise<string> {
  const h = createHash('sha256');
  const f = await open(path, 'r');
  try {
    for (;;) {
      const t = Date.now();
      const { bytesRead } = await f.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead));
      onBytes?.(bytesRead);
      if (rest) await sleep(Math.min(200, (Date.now() - t) * rest));
    }
  } finally { await f.close(); }
  return h.digest('hex');
}
export async function copyFile(from: string, to: string, buf: Buffer, rest: number): Promise<void> {
  const r = await open(from, 'r');
  try {
    const w = await open(to, 'w');
    try {
      for (;;) {
        const t = Date.now();
        const { bytesRead } = await r.read(buf, 0, buf.length, null);
        if (!bytesRead) break;
        await w.write(buf, 0, bytesRead);
        if (rest) await sleep(Math.min(200, (Date.now() - t) * rest));
      }
      await w.sync();
    } finally { await w.close(); }
  } finally { await r.close(); }
}
export const newBuffer = (size = CHUNK): Buffer => Buffer.allocUnsafeSlow(size);

export const walk = (d: string, base = d): string[] => readdirSync(d, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? walk(join(d, e.name), base) : [relative(base, join(d, e.name)).split('\\').join('/')]));

/** 逐檔核對大小與 SHA-256,也不允許多出清單以外的檔案(避免被塞進額外的 DLL)。 */
export async function verifyTree(dir: string, m: UpdateManifest, rest: number, onRatio?: (r: number) => void): Promise<void> {
  const extra = walk(dir).filter(f => !m.files[f]);
  if (extra.length) throw new Error(`多出不在清單裡的檔案:${extra[0]}`);
  const total = Object.values(m.files).reduce((n, f) => n + f.size, 0) || 1;
  const buf = newBuffer(rest === 0 ? 1 << 20 : CHUNK);
  let n = 0;
  for (const [f, want] of Object.entries(m.files)) {
    if (await hashFile(join(dir, f), buf, rest, b => { n += b; onRatio?.(n / total); }) !== want.sha256) throw new Error(`檔案內容和更新資訊不一致:${f}`);
  }
}

/** 防毒或檔案總管可能短暫握住資料夾,改名失敗時重試。 */
export async function rename(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) { try { renameSync(from, to); return; } catch (e) { if (i >= 100) throw e; await sleep(100); } }
}

/** 換檔日誌:每一步之前先寫下來,中斷後靠它和資料夾的實際狀態判斷要接續還是還原。 */
export interface Journal { step: 'verify' | 'close' | 'swap' | 'check' | 'rollback'; pid: number; from: number; to: number; backup: string; /** 寫下這一步的時間(毫秒) */ at?: number }
/**
 * 程序的建立時間(毫秒),讀不到時為 null。結果依 pid 暫存,程序結束後丟掉
 * (主控台在更新畫面不在時每 30 毫秒問一次,不能每次都開 PowerShell)。
 * Windows 用非同步的 PowerShell,不卡住呼叫它的主程序(主控台啟動時的收尾、登入時的更新畫面)。
 */
const started = new Map<number, Promise<number | null>>();
const readStarted = (pid: number): Promise<number | null> => new Promise(done => {
  const ok = (t: number) => done(Number.isFinite(t) ? t : null);
  if (process.platform === 'win32') {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
      { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (e, out) => (e ? done(null) : ok(Date.parse(String(out).trim()))));
    return;
  }
  if (process.platform === 'linux') {
    try {
      // 開機時間 + 程序在開機後第幾個 tick 建立(CLK_TCK 在 Linux 幾乎都是 100)
      const btime = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]);
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      ok(btime * 1000 + ticks * 10);
    } catch { done(null); }
    return;
  }
  done(null);
});
export function startedAt(pid: number): Promise<number | null> {
  if (!alive(pid)) { started.delete(pid); return Promise.resolve(null); }
  let p = started.get(pid);
  if (!p) { p = readStarted(pid); started.set(pid, p); }
  return p;
}
/**
 * 日誌裡的執行程序還在不在。pid 會被別的程序重用(重開機後最常見),只看 pid 會誤判成還在跑:
 * 比對那個 pid 的建立時間,晚於日誌寫下的時間就是別的程序。
 * 不用開機時間判斷:Windows 的快速啟動關機再開機時 uptime 不歸零,系統時鐘往前校正也會誤判。
 * 系統時鐘在執行程序啟動之後、寫日誌之前往回校正超過 2 秒時,會把還在的執行程序判成不在;
 * 那時主控台只是放棄這次更新(執行程序換檔前看到 abort 就停),不會換壞。
 * 讀不到建立時間時只看 pid(寧可多等,不在執行程序還在跑時收尾)。
 */
export const journalAlive = async (j: Journal | null): Promise<boolean> => {
  if (!j || !alive(j.pid)) return false;
  if (!j.at) return true;
  const t = await startedAt(j.pid);
  return t === null || t <= j.at + 2000;
};
export const readJournal = (updateDir: string): Journal | null => getJson<Journal>(updateDir, 'journal.json');
export const writeJournal = (updateDir: string, j: Journal): void => putJson(updateDir, 'journal.json', j);
export const clearJournal = (updateDir: string): void => rmSync(join(updateDir, 'journal.json'), { force: true });

/** 只刪更新程式自己登記過、而且還在自己資料夾裡的備份;保留 keep。 */
export function recordBackup(updateDir: string, name: string): void {
  const list = getJson<string[]>(updateDir, 'backups.json') ?? [];
  if (!list.includes(name)) putJson(updateDir, 'backups.json', [...list, name]);
}
/** 目前安裝的這一版有哪些程式檔:更新成功時記下,下次更新把它跟著舊版存進備份,刪備份時用來分辨使用者檔案。 */
interface FileList { build: number; files: string[] }
export const recordInstalled = (updateDir: string, build: number, files: Record<string, unknown>): void =>
  putJson(updateDir, 'installed-files.json', { build, files: Object.keys(files) } satisfies FileList);
/** 換檔前呼叫:舊版(fromBuild)的檔案清單如果有記下,存成這個備份自己的清單。 */
export function recordBackupFiles(updateDir: string, backup: string, fromBuild: number): void {
  const l = getJson<FileList>(updateDir, 'installed-files.json');
  if (l && l.build === fromBuild && Array.isArray(l.files)) putJson(updateDir, `${backup}.files.json`, l);
}
/**
 * 沒有舊版清單時(用安裝程式裝的第一版)也算程式檔的東西:Electron 與應用程式本身的資料夾、
 * 安裝目錄最上層的 Electron 執行檔案、執行時在安裝目錄裡產生的 Python 快取。這些不會是使用者自己放的檔案。
 */
const PROGRAM = /^(resources|locales|swiftshader)\/|^[^/]+\.(dll|pak|bin|dat)$|(^|\/)__pycache__\/|\.pyc$/i;
/**
 * 刪掉舊的備份。備份是整個舊安裝目錄,使用者自己放進安裝目錄的檔案也在裡面:
 * 不是舊版程式檔的檔案先搬到更新資料夾的 kept-<備份名稱>,只刪程式本身的檔案。
 * 舊版程式檔以備份自己的清單(<備份名稱>.files.json)為準;沒有時用新版清單加上 PROGRAM 的規則。
 * kept-* 不自動清:裡面是那些檔案唯一的一份(新版安裝目錄裡沒有)。
 * 沒有給新版檔案清單時不刪,留到下次更新成功時再處理。
 */
export function pruneBackups(updateDir: string, keep: string, appFiles?: Record<string, unknown>): string[] {
  const list = getJson<string[]>(updateDir, 'backups.json') ?? [];
  const gone: string[] = [];
  if (!appFiles) return gone;
  const installer = (rel: string) => /^Uninstall .+\.exe$/i.test(rel) || rel.toLowerCase() === 'uninstallericon.ico';
  for (const n of list) {
    if (n === keep || n !== basename(n) || !/^backup-\d+-\d+$/.test(n)) continue;
    const from = join(updateDir, n);
    const own = getJson<FileList>(updateDir, `${n}.files.json`);
    const ownSet = own && Array.isArray(own.files) ? new Set(own.files) : null;
    const isApp = (rel: string) => installer(rel) || (ownSet ? ownSet.has(rel) || /(^|\/)__pycache__\/|\.pyc$/i.test(rel) : Boolean(appFiles[rel]) || PROGRAM.test(rel));
    try {
      if (existsSync(from)) {
        for (const rel of walk(from).filter(f => !isApp(f))) {
          const to = join(updateDir, `kept-${n}`, rel);
          mkdirSync(dirname(to), { recursive: true });
          renameSync(join(from, rel), to);
        }
      }
      rmSync(from, { recursive: true, force: true });
      rmSync(join(updateDir, `${n}.files.json`), { force: true });
      gone.push(n);
    } catch { /* 下次再刪 */ }
  }
  putJson(updateDir, 'backups.json', list.filter(n => !gone.includes(n)));
  return gone;
}

/**
 * 換檔期間斷電時,安裝目錄可能暫時不存在,使用者沒有東西可以開;登入時由 RunOnce 叫起更新畫面來還原。
 * 測試環境(NEXUS_UPDATE_DIR)不碰登錄檔,只把命令寫進檔案。
 */
/**
 * 單一開關:換檔期間斷電後,登入時是否自動還原(登記在目前使用者的 RunOnce)。改成 false 就完全不寫登錄檔;
 * 代價是在兩次改名之間斷電時,要手動把 Entropy Nexus.en-update\\backup-* 改回安裝資料夾的名字。
 */
export const LOGIN_RECOVERY: boolean = true;
const RUN_ONCE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce';
export async function setRecovery(updateDir: string, command: string | null): Promise<void> {
  if (command && (!LOGIN_RECOVERY || (__TEST_HOOKS__ && process.env.NEXUS_UPDATE_DIR && process.env.NEXUS_UPDATE_TEST_NO_RUNONCE))) return;
  if (process.env.NEXUS_UPDATE_DIR) {
    if (command) writeFileSync(join(updateDir, 'runonce.txt'), command); else rmSync(join(updateDir, 'runonce.txt'), { force: true });
    return;
  }
  const args = command ? ['add', RUN_ONCE, '/v', '!EntropyNexusUpdate', '/t', 'REG_SZ', '/d', command, '/f'] : ['delete', RUN_ONCE, '/v', '!EntropyNexusUpdate', '/f'];
  await new Promise<void>((ok, no) => execFile('reg.exe', args, { windowsHide: true }, e => (e && command ? no(new Error('無法登記中斷後的還原')) : ok())));
}

/** 主控台一般開啟時收尾:上次更新中斷過,而且執行程序已經不在。 */
export async function settle(updateDir: string, own: number): Promise<string | null> {
  const j = readJournal(updateDir);
  if (!j || await journalAlive(j)) return null;
  clearJournal(updateDir);
  await setRecovery(updateDir, null);
  // 舊備份留到下次更新成功時再刪:這裡沒有新版的檔案清單,分不出使用者放進安裝目錄的檔案
  return own === j.to ? '上次更新中斷,新版已正常開啟' : '上次更新中斷,原本的版本沒有變動';
}
export const readText = (p: string): string => readFileSync(p, 'utf8');
