import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UPDATE_YELLOW } from '../../shared/update';
import { alive, argOf, COVER_ARG, UpdateLink, type Place } from './link';
import { journalAlive, readJournal, setRecovery } from './files';
import { boundsOf, placeOf } from './place';

/** 獨立的更新畫面:從新版的副本執行,蓋住主控台關閉到重開的過程。只顯示狀態,安裝由執行程序負責。 */
const link = new UpdateLink(argOf(COVER_ARG)!, 'cover');
const tmp = mkdtempSync(join(tmpdir(), 'nexus-update-'));
app.setPath('userData', tmp);
app.on('quit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* 系統暫存資料夾會自己清 */ } });
// 和主控台同一個 AppUserModelID,工作列圖示才會留在同一格
if (process.platform === 'win32') app.setAppUserModelId('com.entropynexus.app');
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

void app.whenReady().then(async () => {
  const job = link.job();
  const journal = job && readJournal(job.updateDir);
  // 登入時被叫起來(上次換檔途中斷電):日誌還在、執行程序已經不在
  const resume = Boolean(journal && !(await journalAlive(journal)) && link.has('cover-shown'));
  if (!job || (link.has('cover-shown') && !resume)) { app.quit(); return; }
  if (resume) link.clear('cover-shown', 'cover-final', 'app-ready', 'app-shown', 'cover-gone', 'please-close', 'abort');
  const win = new BrowserWindow({
    ...boundsOf(job.place), show: false, backgroundColor: job.themePack === 'vh' ? '#1a1e1d' : job.themePack === 'aq' ? '#050f2a' : UPDATE_YELLOW, title: 'Entropy Nexus', autoHideMenuBar: true,
    // 外框樣式要和主控台一樣(resizable 會改變邊框),不然大小會差 2 像素
    titleBarStyle: 'hidden',
    webPreferences: { preload: join(__dirname, '../preload/cover.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  let done = false;
  win.on('will-resize', e => e.preventDefault());
  win.on('close', e => { if (!done) e.preventDefault(); });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('render-process-gone', (_e, d) => { link.log(`renderer gone ${d.reason}`); if (!done) win.webContents.reload(); });
  screen.on('display-metrics-changed', (_e, _d, what) => link.log(`display changed ${what.join(',')}`));
  const shot = async (name: string) => { if (__TEST_HOOKS__ && process.env.NEXUS_UPDATE_SHOTS) writeFileSync(join(process.env.NEXUS_UPDATE_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const quit = () => { done = true; win.destroy(); app.quit(); };
  const painted = new Promise<void>(r => ipcMain.once('cover:painted', () => r()));
  ipcMain.on('cover:session', e => { e.returnValue = { info: job.info, state: link.state(), themePack: job.themePack }; });
  void win.loadFile(join(__dirname, '../renderer/update.html'));
  await Promise.race([painted, sleep(60_000)]);
  link.log('painted');
  if (!resume && (!await link.wait('old-entered', 180_000, () => link.has('abort')) || link.has('abort'))) { quit(); return; }
  // 先以全透明顯示,等合成器真的有畫面再變成不透明,避免一格只有底色
  const place = link.read<Place>('old-entered') ?? job.place;
  win.setBounds(boundsOf(place));
  win.setOpacity(0);
  if (place.maximized) win.maximize();
  win.show();
  await sleep(120);
  // 主控台等太久已經放棄:不要再蓋上去,也不開始安裝
  if (link.has('abort')) { quit(); return; }
  win.setOpacity(1);
  await sleep(50);
  link.raise('cover-shown', process.pid);
  await shot('2-cover-first');

  let executor = 0, tries = 0;
  const run = (recover: boolean) => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const p = spawn(process.execPath, [join(__dirname, 'executor.js'), link.dir, ...(recover ? ['recover'] : [])], { detached: true, stdio: 'ignore', env, cwd: job.updateDir, windowsHide: true });
    p.on('error', e => link.log(`executor error ${e.message}`));
    p.unref();
    executor = p.pid ?? 0;
    link.log(`executor ${recover ? 'recover' : 'start'} ${executor}`);
  };
  run(resume);

  let last = '', final = false;
  while (!final) {
    await sleep(40);
    const s = link.state();
    const j = JSON.stringify(s);
    if (s && j !== last) { last = j; win.webContents.send('cover:state', s); }
    final = s?.phase === 'done' || s?.phase === 'restored';
    // 執行程序中途消失:這裡還活著就直接叫起復原,不必等到下次登入
    if (!final && !alive(executor)) {
      if (link.state()?.phase === 'done' || link.state()?.phase === 'restored') continue;
      if (tries++ >= 2) {
        // RunOnce 在登入叫起這個畫面時就被系統刪掉了:日誌還在(換檔沒收尾)就重新登記,下次登入才會再來收尾
        if (readJournal(job.updateDir)) await setRecovery(job.updateDir, `"${process.execPath}" "${COVER_ARG}${link.dir}"`).catch(e => link.log(`重新登記還原失敗 ${(e as Error).message}`));
        link.log('復原失敗,留待下次登入');
        break;
      }
      link.clear('please-close');
      run(true);
    }
  }
  await sleep(400); // 進度條走到底
  await shot('3-cover-last');
  // 交接的短時間內維持在最上層:新視窗在底下先畫好,更新畫面離開時露出的就是同一格畫面
  if (win.isFocused()) win.setAlwaysOnTop(true);
  link.raise('cover-final', placeOf(win));
  await link.wait('app-shown', final ? 60_000 : 3_000);
  await sleep(250);
  done = true;
  win.destroy();
  link.raise('cover-gone');
  app.quit();
});
app.on('window-all-closed', () => undefined);
