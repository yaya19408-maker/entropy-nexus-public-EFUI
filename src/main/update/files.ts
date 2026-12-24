import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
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
export interface Journal { step: 'verify' | 'close' | 'swap' | 'check' | 'rollback'; pid: number; from: number; to: number; backup: string }
export const readJournal = (updateDir: string): Journal | null => getJson<Journal>(updateDir, 'journal.json');
export const writeJournal = (updateDir: string, j: Journal): void => putJson(updateDir, 'journal.json', j);
export const clearJournal = (updateDir: string): void => rmSync(join(updateDir, 'journal.json'), { force: true });

/** 只刪更新程式自己登記過、而且還在自己資料夾裡的備份;保留 keep。 */
export function recordBackup(updateDir: string, name: string): void {
  const list = getJson<string[]>(updateDir, 'backups.json') ?? [];
  if (!list.includes(name)) putJson(updateDir, 'backups.json', [...list, name]);
}
export function pruneBackups(updateDir: string, keep: string): string[] {
  const list = getJson<string[]>(updateDir, 'backups.json') ?? [];
  const gone: string[] = [];
  for (const n of list) {
    if (n === keep || n !== basename(n) || !/^backup-\d+-\d+$/.test(n)) continue;
    try { rmSync(join(updateDir, n), { recursive: true, force: true }); gone.push(n); } catch { /* 下次再刪 */ }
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
  if (!j || alive(j.pid)) return null;
  clearJournal(updateDir);
  await setRecovery(updateDir, null);
  if (own === j.to && existsSync(join(updateDir, j.backup))) pruneBackups(updateDir, j.backup);
  return own === j.to ? '上次更新中斷,新版已正常開啟' : '上次更新中斷,原本的版本沒有變動';
}
export const readText = (p: string): string => readFileSync(p, 'utf8');
