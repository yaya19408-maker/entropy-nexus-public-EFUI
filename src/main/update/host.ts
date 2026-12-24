import { app, ipcMain, type BrowserWindow, type BrowserWindowConstructorOptions, type TitleBarOverlayOptions } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UPDATE_YELLOW, type UpdateState } from '../../shared/update';
import { alive, argOf, COVER_ARG, testScale, STARTED_ARG, UpdateLink, type Place, type UpdateJob } from './link';
import { settle } from './files';
import { checkRemoteFeed, feedDir, installDir, own, prepareAgain, runPrepare, stopFeed, updateDir, watchFeed, type Offer } from './feed';
import { downloadAndInstallToFeed } from './remote';
import { boundsOf, placeOf } from './place';

/** 主控台這一側的更新流程:背景準備好才提示、使用者點擊後開始、關閉前交給更新畫面;更新後啟動時接手畫面。 */
const startedDir = argOf(STARTED_ARG);
const started = startedDir ? new UpdateLink(startedDir, 'app') : null;
const startedJob: UpdateJob | null = started?.job() ?? null;
// 透明覆蓋層:避免 Windows 原生標題按鈕區在黃色更新畫面上蓋出一塊 ~135×43 的純色方塊擋住地形紋理
const HIDDEN_BUTTONS: TitleBarOverlayOptions = { color: '#00000000', symbolColor: '#00000000', height: 43 };
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const allowLocalHttp = Boolean(process.env.NEXUS_REMOTE_UPDATE_URL && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(process.env.NEXUS_REMOTE_UPDATE_URL));

/** 更新後第一次啟動:先不顯示,位置大小和更新畫面相同,底色同為黃色。 */
export function updateWindowOptions(): BrowserWindowConstructorOptions {
  return startedJob ? { ...boundsOf(startedJob.place), show: false, backgroundColor: UPDATE_YELLOW, titleBarOverlay: HIDDEN_BUTTONS } : {};
}
export const updateStarted = (): boolean => Boolean(startedJob);

export function attachUpdate(win: BrowserWindow, restore: { backgroundColor: string }): void {
  const wc = win.webContents;
  const shot = async (name: string) => { if (__TEST_HOOKS__ && process.env.NEXUS_UPDATE_SHOTS) writeFileSync(join(process.env.NEXUS_UPDATE_SHOTS, `${name}.png`), (await wc.capturePage()).toPNG()); };
  // 更新畫面在上面時,主題切換要求的視窗按鈕顏色先記著,離開更新畫面再套用
  const setOverlay = win.setTitleBarOverlay.bind(win);
  let held: TitleBarOverlayOptions | null = null;
  let covering = Boolean(startedJob);
  win.setTitleBarOverlay = o => { held = o; if (!covering) setOverlay(o); };
  const uncover = () => { covering = false; win.setBackgroundColor(restore.backgroundColor); if (held) setOverlay(held); };
  const mine = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => e.senderFrame === wc.mainFrame;
  const send = (what: string, v?: unknown) => { if (!win.isDestroyed()) wc.send(`nexus-update:${what}`, v); };
  const log = (m: string) => console.log(`[update] ${m}`);
  let offer: Offer | null = null;

  ipcMain.handle('nexus-update:hello', e => {
    if (!mine(e) || !own) return null;
    const s = started?.state();
    const state: UpdateState = s && (s.phase === 'rollback' || s.phase === 'restored') ? { ...s, phase: 'restored' } : { phase: 'done', stage: 'check', ratio: 1 };
    return { offer: offer?.info ?? null, started: startedJob && { info: startedJob.info, state } };
  });
  const presentOffer = (o: Offer) => {
    // 若已有更新版準備好，不讓舊版蓋過
    if (offer && offer.manifest.build > o.manifest.build) return;
    if (offer && offer.source === 'local' && offer.manifest.build === o.manifest.build) return;
    offer = o;
    send('offer', o.info);
  };
  const watch = () => {
    watchFeed(presentOffer, log);
    checkRemoteFeed(presentOffer, log);
  };
  app.on('before-quit', stopFeed);

  if (started && startedJob) {
    wc.setBackgroundThrottling(false);
    win.setBounds(boundsOf(startedJob.place)); // 建立視窗時的大小會因顯示縮放差幾個像素,再設一次
    ipcMain.once('nexus-update:painted', () => void (async () => {
      started.raise('app-ready');
      const cover = started.read<number>('cover-shown');
      const handed = await started.wait('cover-final', 30_000, () => !alive(cover));
      if (win.isDestroyed()) return;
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
    ipcMain.once('nexus-update:left', () => { uncover(); wc.setBackgroundThrottling(true); started.log('left'); watch(); });
    // 畫面沒有回報也不能讓視窗一直隱藏
    setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show(); }, 240_000).unref();
    return;
  }

  if (own) {
    // 啟動時立即並行檢查遠端 release(與入場動畫並行，絕不擋動畫)
    void settle(updateDir, own.build).then(m => { if (m) log(m); }).catch(e => log(`收尾失敗:${(e as Error).message}`)).finally(watch);
  }

  let busy = false;
  const runInstallHandoff = (curOffer: Extract<Offer, { source: 'local' }>, remote: boolean) => {
    const runner = curOffer.runner;
    if (!existsSync(runner)) { busy = false; uncover(); send('cancel'); return; }
    mkdirSync(updateDir, { recursive: true });
    const link = UpdateLink.create(join(updateDir, 'link'), 'app', {
      info: curOffer.info, manifest: curOffer.manifest, place: placeOf(win), installDir, updateDir, fromBuild: own!.build, oldPid: process.pid, checkMs: 180_000,
    });
    link.log('confirm');
    const back = () => { busy = false; if (!win.isVisible()) win.show(); uncover(); send('cancel'); };
    const env = { ...process.env };
    delete env.NEXUS_TEST_SCRIPT;
    const cover = spawn(runner, [`${COVER_ARG}${link.dir}`, ...testScale()], { cwd: updateDir, detached: true, stdio: 'ignore', env });
    cover.on('error', err => link.log(`cover error ${err.message}`));
    cover.unref();
    const waitAndWatch = () => void (async () => {
      await shot('1-app-last');
      link.raise('old-entered', placeOf(win));
      if (!await link.wait('cover-shown', 180_000, () => !alive(cover.pid))) { link.raise('abort'); link.log('更新畫面沒有開啟'); back(); return; }
      // 更新畫面已經完全蓋住:這個視窗先隱藏,不再和更新程序搶效能;沒有更新成功會再顯示
      await sleep(300);
      win.hide();
      for (;;) {
        if (link.has('please-close')) { link.log('quit'); app.quit(); return; }
        const s = link.state();
        if (s?.phase === 'restored') {
          // 換檔前就失敗:這個主控台從頭到尾都沒有關,用同一個還原畫面接回來
          offer = null;
          send('state', { ...s, remote });
          await link.wait('cover-final', 10_000, () => !alive(cover.pid));
          win.show();
          link.raise('app-shown');
          await link.wait('cover-gone', 5_000, () => !alive(cover.pid));
          ipcMain.once('nexus-update:left', () => { uncover(); busy = false; link.log('left'); prepareAgain(); });
          send('leave');
          return;
        }
        // 更新畫面和執行程序都不在了,也沒有要求關閉:回到主控台
        if (!alive(cover.pid) && !s) { link.raise('abort'); back(); return; }
        await sleep(30);
      }
    })();
    if (remote) waitAndWatch();
    else ipcMain.once('nexus-update:entered', waitAndWatch);
  };

  // 只有 preload 收到真正的使用者點擊才會送出;不在遠端與節點工具共用的方法表裡
  ipcMain.on('nexus-update:confirm', e => {
    if (!mine(e) || busy || !own || !offer) return;
    const curOffer = offer;
    busy = true; covering = true;
    // 顯示縮放不是整數倍時,視窗的實際大小可能落在兩個單位之間;先對齊一次,之後三個視窗才會一樣大
    if (!win.isMaximized() && !win.isFullScreen()) win.setBounds(win.getBounds());
    wc.setBackgroundThrottling(false);
    setOverlay(HIDDEN_BUTTONS);
    send('enter');

    if (curOffer.source === 'local') {
      runInstallHandoff(curOffer, false);
      return;
    }

    // 遠端 Release:使用者按下「更新」才下載到暫存、完整驗證後放入本機 feed,再走既有流程
    ipcMain.once('nexus-update:entered', () => void (async () => {
      try {
        if (!feedDir) throw new Error('無法取得更新資料夾');
        send('state', { phase: 'running', stage: 'download', ratio: 0, remote: true } satisfies UpdateState);
        let lastSent = 0;
        await downloadAndInstallToFeed(
          curOffer.remote,
          feedDir,
          updateDir,
          ratio => {
            const now = Date.now();
            if (ratio < 1 && now - lastSent < 80) return;
            lastSent = now;
            send('state', { phase: 'running', stage: 'download', ratio, remote: true } satisfies UpdateState);
          },
          { allowLocalHttp },
        );
        send('state', { phase: 'running', stage: 'verify', ratio: 0.05, remote: true } satisfies UpdateState);
        const runner = await runPrepare(feedDir, updateDir, process.pid, log);
        const readyOffer: Extract<Offer, { source: 'local' }> = {
          source: 'local',
          manifest: curOffer.manifest,
          info: curOffer.info,
          runner,
        };
        offer = readyOffer;
        runInstallHandoff(readyOffer, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`遠端更新失敗:${msg}`);
        send('state', { phase: 'restored', stage: 'download', ratio: 0.5, remote: true, error: msg } satisfies UpdateState);
        ipcMain.once('nexus-update:left', () => { uncover(); busy = false; wc.setBackgroundThrottling(true); });
        send('leave');
      }
    })());
  });
}
