import { app, ipcMain, type BrowserWindow, type BrowserWindowConstructorOptions, type TitleBarOverlayOptions } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UPDATE_YELLOW, type UpdateInfo, type UpdateState } from '../../shared/update';
import { alive, argOf, COVER_ARG, testScale, STARTED_ARG, UpdateLink, type Place, type UpdateJob } from './link';
import { clearJournal, journalAlive, readJournal, setRecovery, settle } from './files';
import { checkRemoteFeed, feedDir, installDir, own, prepareAgain, runDownload, runPrepare, stopFeed, updateDir, watchFeed, type Offer } from './feed';
import { boundsOf, placeOf } from './place';

/** 主控台這一側的更新流程:背景準備好才提示、使用者點擊後開始、關閉前交給更新畫面;更新後啟動時接手畫面。 */
const startedDir = argOf(STARTED_ARG);
const started = startedDir ? new UpdateLink(startedDir, 'app') : null;
const startedJob: UpdateJob | null = started?.job() ?? null;
// 透明覆蓋層:避免 Windows 原生標題按鈕區在黃色更新畫面上蓋出一塊 ~135×43 的純色方塊擋住地形紋理
const HIDDEN_BUTTONS: TitleBarOverlayOptions = { color: '#00000000', symbolColor: '#00000000', height: 43 };
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const log = (m: string) => console.log(`[update] ${m}`);

// 視窗縮到系統匣會銷毀並重建 BrowserWindow;更新狀態與 IPC 改由模組層級只綁定一次,避免重複註冊與漏掉背景偵測到的新版
let currentWin: BrowserWindow | null = null;
let currentRestore: { backgroundColor: string } = { backgroundColor: '#191919' };
let currentSetOverlay: ((o: TitleBarOverlayOptions) => void) | null = null;
let currentOnOffer: ((info: UpdateInfo) => void) | null = null;
let held: TitleBarOverlayOptions | null = null;
let covering = Boolean(startedJob);
let startupLeaving = Boolean(started && startedJob);
let startupHandled = false;
let offer: Offer | null = null;
let busy = false;
let ipcBound = false;
let feedStarted = false;
/** 遠端更新正在下載/準備:這段時間結束主控台,下載到的東西會整個丟掉 */
let downloading: AbortController | null = null;
/** 使用者已經要結束主控台:收尾途中不要再把視窗叫回來 */
let leaving = false;

let currentGetThemePack: (() => 'ef' | 'vh' | 'aq') | null = null;
const getWin = (): BrowserWindow | null => (currentWin && !currentWin.isDestroyed() ? currentWin : null);

/** 更新後第一次啟動:先不顯示,位置大小和更新畫面相同,底色同為黃色。從系統匣重開時不重播交接畫面。 */
export function updateWindowOptions(reopen = false): BrowserWindowConstructorOptions {
  return !reopen && !startupHandled && startedJob ? { ...boundsOf(startedJob.place), show: false, backgroundColor: startedJob.themePack === 'vh' ? '#1a1e1d' : startedJob.themePack === 'aq' ? '#050f2a' : UPDATE_YELLOW, titleBarOverlay: HIDDEN_BUTTONS } : {};
}
export const updateStarted = (): boolean => Boolean(startedJob);
export const isUpdateBusy = (): boolean => busy || startupLeaving;
/** 正在下載時回傳一個訊號(下載結束時觸發),否則回傳 null */
export const downloadSignal = (): AbortSignal | null => downloading?.signal ?? null;
const downloadEnded = (): void => { downloading?.abort(); downloading = null; };

function uncover(): void {
  covering = false;
  const w = getWin();
  if (!w) return;
  w.setBackgroundColor(currentRestore.backgroundColor);
  if (held && currentSetOverlay) currentSetOverlay(held);
}

function send(what: string, v?: unknown): void {
  const w = getWin();
  if (!w) return;
  const wc = w.webContents;
  if (wc.isLoading()) {
    wc.once('did-finish-load', () => {
      if (currentWin === w && !w.isDestroyed()) wc.send(`nexus-update:${what}`, v);
    });
    return;
  }
  wc.send(`nexus-update:${what}`, v);
}

function mine(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const w = getWin();
  return Boolean(w && e.senderFrame === w.webContents.mainFrame);
}

async function shot(name: string): Promise<void> {
  if (!__TEST_HOOKS__ || !process.env.NEXUS_UPDATE_SHOTS) return;
  const w = getWin();
  if (!w) return;
  writeFileSync(join(process.env.NEXUS_UPDATE_SHOTS, `${name}.png`), (await w.webContents.capturePage()).toPNG());
}

function presentOffer(o: Offer): void {
  // 若已有更新版準備好，不讓舊版蓋過
  if (offer && offer.manifest.build > o.manifest.build) return;
  if (offer && offer.source === 'local' && offer.manifest.build === o.manifest.build) return;
  offer = o;
  if (getWin()) send('offer', o.info);
  else currentOnOffer?.(o.info);
}

function startWatch(): void {
  if (feedStarted) return;
  feedStarted = true;
  watchFeed(presentOffer, log);
  checkRemoteFeed(presentOffer, log);
}

/** 更新中按 X 時視窗只是收起來;要交接更新畫面、或要讓使用者看到失敗訊息前,把它叫回來 */
function revealWindow(): void {
  const w = getWin();
  if (!w || leaving) return;
  if (w.isMinimized()) w.restore();
  if (!w.isVisible()) w.show();
}

function runInstallHandoff(curOffer: Extract<Offer, { source: 'local' }>, remote: boolean): void {
  const w = getWin();
  if (!w) { busy = false; covering = false; return; }
  const runner = curOffer.runner;
  if (!existsSync(runner)) { busy = false; uncover(); send('cancel'); return; }
  mkdirSync(updateDir, { recursive: true });
  // 遠端更新交接給 cover 時直接從 verify(32%)起跳,避免重歸 0% 的進度倒退
  const initState: UpdateState = remote
    ? { phase: 'running', stage: 'verify', ratio: 0, remote: true }
    : { phase: 'running', stage: 'verify', ratio: 0 };
  // 舊的工作資料夾放一天後才清(期間被放棄的執行程序可能還在讀它自己的那一份)
  for (const n of readdirSync(updateDir)) {
    if (n !== 'link' && !/^link-\d+$/.test(n)) continue;
    try { if (Date.now() - statSync(join(updateDir, n)).mtimeMs > 86_400_000) rmSync(join(updateDir, n), { recursive: true, force: true }); } catch { /* 下次再清 */ }
  }
  // 每次更新用自己的工作資料夾:上一次被放棄的執行程序如果還在,看得到它自己那份 abort,不會被這次清掉
  const link = UpdateLink.create(join(updateDir, `link-${Date.now()}`), 'app', {
    info: curOffer.info, manifest: curOffer.manifest, place: placeOf(w), installDir, updateDir, fromBuild: own!.build, oldPid: process.pid, checkMs: 180_000, themePack: currentGetThemePack?.() ?? 'ef',
  }, initState);
  link.log('confirm');
  const back = () => {
    busy = false;
    const cw = getWin();
    if (cw) { if (!cw.isVisible()) cw.show(); cw.webContents.setBackgroundThrottling(true); }
    uncover();
    send('cancel');
  };
  const env = { ...process.env };
  delete env.NEXUS_TEST_SCRIPT;
  const cover = spawn(runner, [`${COVER_ARG}${link.dir}`, ...testScale()], { cwd: updateDir, detached: true, stdio: 'ignore', env });
  cover.on('error', err => link.log(`cover error ${err.message}`));
  cover.unref();
  const waitAndWatch = () => void (async () => {
    const cw0 = getWin();
    if (!cw0) { link.raise('abort'); busy = false; return; }
    await shot('1-app-last');
    link.raise('old-entered', placeOf(cw0));
    if (!await link.wait('cover-shown', 180_000, () => !alive(cover.pid))) { link.raise('abort'); link.log('更新畫面沒有開啟'); back(); return; }
    // 更新畫面已經完全蓋住:這個視窗先隱藏,不再和更新程序搶效能;沒有更新成功會再顯示
    await sleep(300);
    const cw1 = getWin();
    if (cw1) cw1.hide();
    for (;;) {
      if (link.has('please-close')) { link.log('quit'); app.quit(); return; }
      const s = link.state();
      if (s?.phase === 'restored') {
        // 換檔前就失敗:這個主控台從頭到尾都沒有關,用同一個還原畫面接回來
        offer = null;
        send('state', { ...s, remote });
        await link.wait('cover-final', 10_000, () => !alive(cover.pid));
        const cw2 = getWin();
        if (cw2) cw2.show();
        link.raise('app-shown');
        await link.wait('cover-gone', 5_000, () => !alive(cover.pid));
        ipcMain.once('nexus-update:left', () => { uncover(); busy = false; link.log('left'); prepareAgain(); });
        send('leave');
        return;
      }
      // 更新畫面和執行程序都不在了,也沒有要求關閉:回到主控台。
      // 狀態檔一開始就寫好了(不會是空的),所以改看兩個程序是否還活著;日誌裡記的是執行程序的 pid
      if (!alive(cover.pid)) {
        const j = readJournal(updateDir);
        if (!(await journalAlive(j))) {
          link.raise('abort');
          link.log('更新畫面與執行程序都已結束');
          // 還沒換檔(舊主控台還開著):收掉日誌與登入時的還原,免得下次登入又跑一次還原
          clearJournal(updateDir);
          void setRecovery(updateDir, null).catch(() => undefined);
          back();
          return;
        }
      }
      await sleep(30);
    }
  })();
  if (remote) waitAndWatch();
  else ipcMain.once('nexus-update:entered', waitAndWatch);
}

function bindUpdateIpc(): void {
  if (ipcBound) return;
  ipcBound = true;
  app.on('before-quit', () => { leaving = true; stopFeed(); });
  // 介面上顯示目前的版本(「⋯」選單底部);開發模式沒有 build.json,只給 package.json 的版本
  ipcMain.handle('nexus:buildInfo', e => (mine(e) ? { version: app.getVersion(), build: own?.build ?? null, commit: own?.commit ?? null, builtAt: own?.builtAt ?? null } : null));
  ipcMain.handle('nexus-update:hello', e => {
    if (!mine(e) || !own) return null;
    const s = started?.state();
    const state: UpdateState = s && (s.phase === 'rollback' || s.phase === 'restored') ? { ...s, phase: 'restored' } : { phase: 'done', stage: 'check', ratio: 1 };
    return { offer: offer?.info ?? null, started: !startupHandled && startedJob ? { info: startedJob.info, state } : null };
  });
  // 只有 preload 收到真正的使用者點擊才會送出;不在遠端與節點工具共用的方法表裡
  ipcMain.on('nexus-update:confirm', e => {
    const w = getWin();
    if (!w || !mine(e) || busy || startupLeaving || !own || !offer) return;
    const wc = w.webContents;
    const curOffer = offer;
    busy = true; covering = true;
    // 顯示縮放不是整數倍時,視窗的實際大小可能落在兩個單位之間;先對齊一次,之後三個視窗才會一樣大
    if (!w.isMaximized() && !w.isFullScreen()) w.setBounds(w.getBounds());
    wc.setBackgroundThrottling(false);
    currentSetOverlay?.(HIDDEN_BUTTONS);
    send('enter');

    if (curOffer.source === 'local') {
      runInstallHandoff(curOffer, false);
      return;
    }

    // 遠端 Release:使用者按下「更新」才在獨立 Node 程序(noAsar=true)下載與驗證,
    // 進度全程單調映射在 download 階段:下載+解壓+驗證(0→0.72) → prepare(0.72→1.0) → cover verify(32%+)
    // 從按下更新就算下載中(進場動畫那一下按 X 或結束也要問)
    downloading = new AbortController();
    ipcMain.once('nexus-update:entered', () => void (async () => {
      try {
        if (!feedDir) throw new Error('無法取得更新資料夾');
        send('state', { phase: 'running', stage: 'download', ratio: 0, remote: true } satisfies UpdateState);
        await runDownload(
          curOffer.remote,
          feedDir,
          process.pid,
          r => send('state', { phase: 'running', stage: 'download', ratio: r * 0.72, remote: true } satisfies UpdateState),
          log,
        );
        send('state', { phase: 'running', stage: 'download', ratio: 0.72, remote: true } satisfies UpdateState);
        const runner = await runPrepare(
          feedDir,
          updateDir,
          process.pid,
          log,
          r => send('state', { phase: 'running', stage: 'download', ratio: 0.72 + r * 0.28, remote: true } satisfies UpdateState),
        );
        const readyOffer: Extract<Offer, { source: 'local' }> = {
          source: 'local',
          manifest: curOffer.manifest,
          info: curOffer.info,
          runner,
        };
        offer = readyOffer;
        send('state', { phase: 'running', stage: 'verify', ratio: 0, remote: true } satisfies UpdateState);
        downloadEnded();
        revealWindow();
        runInstallHandoff(readyOffer, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`遠端更新失敗:${msg}`);
        downloadEnded();
        // 尚未動到已安裝版本:保留 curOffer 讓使用者可從「有新版」重試,並標記 errorStage='download'
        revealWindow();
        send('state', { phase: 'restored', stage: 'download', ratio: 1, remote: true, errorStage: 'download', error: msg } satisfies UpdateState);
        ipcMain.once('nexus-update:left', () => { uncover(); busy = false; getWin()?.webContents.setBackgroundThrottling(true); });
        send('leave');
      }
    })());
  });
}

export function attachUpdate(
  win: BrowserWindow,
  restore: { backgroundColor: string },
  opts?: { reopen?: boolean; onOffer?: (info: UpdateInfo) => void; getThemePack?: () => 'ef' | 'vh' | 'aq' },
): void {
  const wc = win.webContents;
  currentWin = win;
  currentRestore = restore;
  currentOnOffer = opts?.onOffer ?? currentOnOffer;
  currentGetThemePack = opts?.getThemePack ?? currentGetThemePack;
  // 更新畫面在上面時,主題切換要求的視窗按鈕顏色先記著,離開更新畫面再套用
  const setOverlay = win.setTitleBarOverlay.bind(win);
  currentSetOverlay = setOverlay;
  if (opts?.reopen) {
    covering = false;
    startupLeaving = false;
    startupHandled = true;
    held = null;
  }
  win.setTitleBarOverlay = o => { held = o; if (!covering && !win.isDestroyed()) setOverlay(o); };
  win.on('closed', () => {
    if (currentWin === win) {
      currentWin = null;
      currentSetOverlay = null;
    }
  });
  bindUpdateIpc();

  // 更新後啟動時保留 startupLeaving 狀態,直到離場 'left' 完成才開放第二次更新確認,避免干擾 covering/link/overlay
  if (started && startedJob && !opts?.reopen && !startupHandled) {
    wc.setBackgroundThrottling(false);
    win.setBounds(boundsOf(startedJob.place)); // 建立視窗時的大小會因顯示縮放差幾個像素,再設一次
    // 畫面沒有回報也不能讓視窗一直隱藏(接手顯示後清除,避免影響後續第二次更新)
    const showTimer = setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show(); }, 240_000);
    showTimer.unref();
    ipcMain.once('nexus-update:painted', () => void (async () => {
      started.raise('app-ready');
      const cover = started.read<number>('cover-shown');
      const handed = await started.wait('cover-final', 30_000, () => !alive(cover));
      if (win.isDestroyed()) return;
      clearTimeout(showTimer);
      // 更新途中螢幕或縮放可能變過:以更新畫面最後的實際位置為準
      const place = started.read<Place>('cover-final') ?? startedJob.place;
      win.setBounds(boundsOf(place));
      if (place.maximized) win.maximize(); else win.show();
      win.moveTop();
      started.raise('app-shown');
      await shot('4-app-first');
      if (handed) await started.wait('cover-gone', 3_000, () => !alive(cover));
      win.focus();
      send('leave');
    })());
    ipcMain.once('nexus-update:left', () => {
      clearTimeout(showTimer);
      startupLeaving = false;
      startupHandled = true;
      uncover();
      getWin()?.webContents.setBackgroundThrottling(true);
      started.log('left');
      startWatch();
    });
  } else if (own && !feedStarted) {
    startupLeaving = false;
    startupHandled = true;
    // 啟動時立即並行檢查遠端 release(與入場動畫並行，絕不擋動畫)
    void settle(updateDir, own.build).then(m => { if (m) log(m); }).catch(e => log(`收尾失敗:${(e as Error).message}`)).finally(startWatch);
  }
}
