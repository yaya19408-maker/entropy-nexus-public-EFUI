import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateStageId } from '../../shared/update';
import { alive, COVER_ARG, putJson, STARTED_ARG, testScale, UpdateLink } from './link';
import { buildOf, clearJournal, pruneBackups, readJournal, recordBackup, recordBackupFiles, recordInstalled, rename, setRecovery, sleep, verifyTree, writeJournal, type Journal } from './files';

/**
 * 執行更新(以 Node 模式執行,沒有視窗)。更新畫面當掉也會繼續做完或還原。
 * 參數:工作資料夾、recover(上次在換檔途中中斷,接續或還原)。
 */
process.noAsar = true; // app.asar 要當成一般檔案處理
const link = new UpdateLink(process.argv[2], 'executor');
const job = link.job()!;
const isRemote = job.info?.source === 'github';
const dir = job.updateDir, install = job.installDir, next = join(dir, 'next');
let stage: UpdateStageId = 'verify';
let lastAt = 0;
const progress = (s: UpdateStageId, ratio: number) => {
  if (s === stage && ratio > 0 && ratio < 1 && Date.now() - lastAt < 60) return;
  if (s !== stage || ratio === 0) link.log(`stage ${s}`);
  stage = s; lastAt = Date.now();
  link.setState({ phase: 'running', stage: s, ratio, ...(isRemote ? { remote: true } : {}) });
};
const base = { pid: process.pid, from: job.fromBuild, to: job.manifest.build };
let journal: Journal = readJournal(dir) ?? { ...base, step: 'verify', backup: `backup-${job.fromBuild}-${Date.now()}` };
const step = (s: Journal['step']) => { journal = { ...journal, ...base, step: s, at: Date.now() }; writeJournal(dir, journal); };
/** 只給測試用:在指定的位置直接結束自己,模擬斷電或程序被砍。 */
const die = (at: string) => { if (__TEST_HOOKS__ && process.env.NEXUS_UPDATE_DIR && process.env.NEXUS_UPDATE_TEST_DIE === at && process.argv[3] !== 'recover') { link.log(`TEST die ${at}`); if (process.env.NEXUS_UPDATE_TEST_POWER) { link.log('TEST power-loss'); process.kill(link.read<number>('cover-shown')!, 'SIGKILL'); } process.kill(process.pid, 'SIGKILL'); } };

const launch = (): number => {
  link.clear('app-ready');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const p = spawn(join(install, job.manifest.exe), [`${STARTED_ARG}${link.dir}`, ...testScale()], { cwd: install, detached: true, stdio: 'ignore', env });
  p.on('error', e => link.log(`launch error ${e.message}`));
  p.unref();
  return p.pid ?? 0;
};
/** 結束這個程序自己啟動的新版主控台(含它的子程序)。 */
const killTree = (pid: number) => new Promise<void>(r => { const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); k.on('exit', () => r()); k.on('error', () => r()); });
/**
 * 結束已經要求關閉但逾時的舊主控台:只結束那一個程序,不帶 /T。
 * 更新畫面是舊主控台啟動的,這個執行程序又是更新畫面啟動的,帶 /T 會連更新畫面與自己一起結束,換檔做到一半。
 * 舊主控台啟動的 CLI 子程序不會跟著結束,可能還握著安裝目錄裡的檔案;之後的改名會重試,真的改不動就還原。
 */
const killOnly = (pid: number) => new Promise<void>(r => { const k = spawn('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true }); k.on('exit', () => r()); k.on('error', () => r()); });
/** 舊主控台被強制結束後,最多等這麼久讓它真的消失;還在就放棄換檔、還原。 */
const GONE_MS = 15_000;
/** 主控台已經放棄這次更新(更新畫面沒開起來等):停在這裡,不要求關閉、不強制結束、不換檔。 */
class Aborted extends Error {}
const checkAbort = () => { if (link.has('abort')) throw new Aborted('主控台已經取消這次更新'); };
const ready = async (pid: number) => link.wait('app-ready', job.checkMs, () => !alive(pid));

/** 啟動已經換上的新版並等它回報正常。 */
async function check(): Promise<void> {
  step('check');
  progress('check', 0);
  const pid = launch();
  const t = Date.now();
  // 沒有真實百分比可量:用較平順的漸近曲線(最高停在 0.96,等 app-ready 再滑進 100%)
  const bar = setInterval(() => progress('check', Math.min(0.96, 1 - Math.exp(-(Date.now() - t) / 6500))), 120);
  const ok = await ready(pid);
  clearInterval(bar);
  if (!ok) { const quit = !alive(pid); await killTree(pid); throw new Error(quit ? '新版啟動後自己結束' : '新版沒有在時間內回報正常'); }
  die('checked');
  clearJournal(dir);
  await setRecovery(dir, null);
  link.setState({ phase: 'done', stage: 'check', ratio: 1, ...(isRemote ? { remote: true } : {}) });
  link.log('done');
  rmSync(join(dir, 'ready.json'), { force: true });
  recordInstalled(dir, job.manifest.build, job.manifest.files);
  const gone = pruneBackups(dir, journal.backup, job.manifest.files);
  if (gone.length) link.log(`pruned ${gone.join(',')}`);
}

async function rollback(error: string, blame: boolean): Promise<void> {
  link.log(`failed ${error}`);
  link.setState({ phase: 'rollback', stage, ratio: 0.5, error, ...(isRemote ? { remote: true } : {}) });
  step('rollback');
  const backup = join(dir, journal.backup);
  // 以資料夾的實際內容為準:備份還在,才表示安裝目錄被動過
  if (existsSync(backup)) {
    if (existsSync(install)) await rename(install, join(dir, `failed-${Date.now()}`));
    die('rollback-mid');
    await rename(backup, install);
  }
  // 開不起來的版本不要每次開主控台都再問一次;放了新的一版才會再提示
  if (blame) putJson(dir, 'blocked.json', { build: job.manifest.build, asar: job.manifest.files['resources/app.asar'].sha256, error });
  rmSync(join(dir, 'ready.json'), { force: true });
  clearJournal(dir);
  await setRecovery(dir, null);
  if (!alive(job.oldPid) && !await ready(launch())) link.log('原本的版本沒有回報正常');
  link.setState({ phase: 'restored', stage, ratio: 0.5, error, ...(isRemote ? { remote: true } : {}) });
  link.log('restored');
}

async function apply(): Promise<void> {
  // 晚到的執行程序(主控台早就放棄了)在寫日誌之前就停,不覆寫之後那次更新的日誌
  checkAbort();
  step('verify');
  progress('verify', 0);
  await verifyTree(next, job.manifest, 0, r => progress('verify', r));
  die('verified');
  checkAbort();
  // 先登記還原方式再關閉:之後任何時候斷電,登入時都會有程序來收尾
  await setRecovery(dir, `"${process.execPath}" "${COVER_ARG}${link.dir}"`);
  step('close');
  progress('close', 0);
  checkAbort();
  link.raise('please-close');
  const t = Date.now();
  while (alive(job.oldPid)) {
    // 主控台在要求關閉之前就放棄了(看不到這個旗標),這時它還開著,不能強制結束
    checkAbort();
    if (Date.now() - t > 90_000) {
      checkAbort();
      link.log('force close old');
      await killOnly(job.oldPid);
      const g = Date.now();
      while (alive(job.oldPid) && Date.now() - g < GONE_MS) await sleep(100);
      if (alive(job.oldPid)) throw new Error('舊版主控台關不掉');
      break;
    }
    progress('close', 1 - Math.exp(-(Date.now() - t) / 5000));
    await sleep(30);
  }
  die('closed');
  // 移除程式是安裝時產生的,不在新版檔案裡;帶過去,Windows 的「移除」才照常可用
  for (const f of readdirSync(install)) if (/^Uninstall .+\.exe$/i.test(f) || f.toLowerCase() === 'uninstallericon.ico') copyFileSync(join(install, f), join(next, f));
  progress('backup', 0);
  checkAbort();
  recordBackup(dir, journal.backup);
  recordBackupFiles(dir, journal.backup, job.fromBuild);
  step('swap');
  die('before-backup');
  await rename(install, join(dir, journal.backup));
  die('between');
  progress('install', 0);
  await rename(next, install);
  die('swapped');
  await check();
}

async function recover(): Promise<void> {
  const now = buildOf(install)?.build ?? null, hasBackup = existsSync(join(dir, journal.backup));
  link.log(`recover step=${journal.step} install=${now} backup=${hasBackup}`);
  link.setState({ phase: 'running', stage: 'check', ratio: 0, ...(isRemote ? { remote: true } : {}) });
  // 新版已經換上、只差檢查:接續做完。其他情況一律還原。
  if (journal.step !== 'rollback' && now === job.manifest.build && hasBackup) { await check(); return; }
  await rollback('更新途中中斷', false);
}

/**
 * 主控台取消了:還沒動到安裝目錄,把狀態標成已取消後結束。
 * 日誌與登入時的還原是整個更新資料夾共用的:只在日誌還是自己寫的時候才收掉,
 * 這個被放棄的執行程序晚到時,不會清掉下一次更新的日誌與還原登記。
 */
async function aborted(e: Aborted): Promise<void> {
  link.log(`aborted ${e.message}`);
  if (readJournal(dir)?.pid === process.pid) {
    clearJournal(dir);
    await setRecovery(dir, null);
  }
  link.clear('please-close');
  link.setState({ phase: 'restored', stage, ratio: 0, error: e.message, ...(isRemote ? { remote: true } : {}) });
}

void (async () => {
  try { await (process.argv[3] === 'recover' ? recover() : apply()); } catch (e) {
    if (e instanceof Aborted) { await aborted(e).catch(() => undefined); return; }
    const error = e instanceof Error ? e.message : String(e);
    try { await rollback(error, (stage as UpdateStageId) === 'check'); } catch (e2) { link.log(`還原失敗 ${e2 instanceof Error ? e2.message : String(e2)}`); process.exit(2); }
  }
})();
