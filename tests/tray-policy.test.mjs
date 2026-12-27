// 驗收:系統匣策略、視窗位置還原純函式與無視窗路徑契約檢查。
// 用法:node --no-warnings tests/tray-policy.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseWindowBounds, resolveWindowBounds, shouldCloseToTray, closeAction } from '../src/main/tray-policy.ts';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

const FALLBACK = { width: 1440, height: 900, minWidth: 960, minHeight: 560 };
const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 };
const SECOND = { x: 1920, y: 0, width: 1280, height: 720 };

test('關閉行為:預設關閉、結束中、更新交接中一律不攔截進系統匣', () => {
  assert.equal(shouldCloseToTray({ enabled: false, quitting: false, updateBusy: false }), false);
  assert.equal(shouldCloseToTray({ enabled: true, quitting: true, updateBusy: false }), false);
  assert.equal(shouldCloseToTray({ enabled: true, quitting: false, updateBusy: true }), false);
  assert.equal(shouldCloseToTray({ enabled: true, quitting: true, updateBusy: true }), false);
  assert.equal(shouldCloseToTray({ enabled: true, quitting: false, updateBusy: false }), true);
});

test('關閉鈕:更新中不結束也不銷毀視窗(開了系統匣就藏起來,否則縮到工作列),主程式結束中照常關', () => {
  assert.equal(closeAction({ enabled: true, quitting: false, updateBusy: true }), 'hide');
  assert.equal(closeAction({ enabled: false, quitting: false, updateBusy: true }), 'minimize');
  assert.equal(closeAction({ enabled: true, quitting: false, updateBusy: false }), 'tray');
  assert.equal(closeAction({ enabled: false, quitting: false, updateBusy: false }), 'close');
  for (const enabled of [true, false]) for (const updateBusy of [true, false]) assert.equal(closeAction({ enabled, quitting: true, updateBusy }), 'close');
});

test('系統匣結束:下載中先確認(預設繼續),更新程序要求的關閉不經過對話框', () => {
  const src = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  assert.ok(/label: '結束', click: \(\) => \{ quitFromTray\(\); \}/.test(src));
  assert.ok(/buttons: \['繼續下載', '仍要結束'\], defaultId: 0, cancelId: 0/.test(src));
  assert.ok(/if \(downloadDone\.aborted\) return;\s+if \(response === 1\) app\.quit\(\);\s+else onStay\(\);/.test(src));
  assert.ok(/if \(action === 'minimize'\) \{[\s\S]{0,200}askQuitWhileDownloading\(downloadDone, w, \(\) => \{ if \(!w\.isDestroyed\(\)\) w\.minimize\(\); \}\);\s+else w\.minimize\(\);/.test(src), '沒開系統匣時下載中按 X 要先問');
  const beforeQuit = src.slice(src.indexOf("app.on('before-quit'"));
  assert.ok(!beforeQuit.includes('showMessageBox') && !beforeQuit.includes('quitFromTray'));
});

test('parseWindowBounds:合法、最大化、損毀與不合理值', () => {
  assert.deepEqual(parseWindowBounds('{"x":100.4,"y":50.6,"width":1200,"height":800}'), { x: 100, y: 51, width: 1200, height: 800 });
  assert.deepEqual(parseWindowBounds('{"x":10,"y":20,"width":1000,"height":700,"maximized":true}'), { x: 10, y: 20, width: 1000, height: 700, maximized: true });
  assert.equal(parseWindowBounds(null), null);
  assert.equal(parseWindowBounds(''), null);
  assert.equal(parseWindowBounds('{bad json'), null);
  assert.equal(parseWindowBounds('{"x":0,"y":0,"width":0,"height":700}'), null);
  assert.equal(parseWindowBounds('{"x":0,"y":0,"width":1000,"height":-10}'), null);
  assert.equal(parseWindowBounds('{"x":"0","y":0,"width":1000,"height":700}'), null);
});

test('resolveWindowBounds:原螢幕內正常還原與最大化保留', () => {
  assert.deepEqual(
    resolveWindowBounds({ x: 120, y: 80, width: 1280, height: 760 }, [PRIMARY], FALLBACK),
    { x: 120, y: 80, width: 1280, height: 760, maximized: false },
  );
  assert.deepEqual(
    resolveWindowBounds({ x: 2000, y: 40, width: 1000, height: 650, maximized: true }, [PRIMARY, SECOND], FALLBACK),
    { x: 2000, y: 40, width: 1000, height: 650, maximized: true },
  );
});

test('resolveWindowBounds:視窗超出可用範圍時夾回螢幕內', () => {
  assert.deepEqual(
    resolveWindowBounds({ x: 1200, y: 600, width: 1200, height: 700 }, [PRIMARY], FALLBACK),
    { x: 720, y: 340, width: 1200, height: 700, maximized: false },
  );
  assert.deepEqual(
    resolveWindowBounds({ x: 0, y: 0, width: 1600, height: 900 }, [{ x: 0, y: 0, width: 1093, height: 580 }], FALLBACK),
    { x: 0, y: 0, width: 1093, height: 580, maximized: false },
  );
});

test('resolveWindowBounds:外接螢幕拔除或幾乎看不到時退回預設大小(不帶舊座標)', () => {
  assert.deepEqual(
    resolveWindowBounds({ x: 2200, y: 100, width: 1200, height: 720 }, [PRIMARY], FALLBACK),
    { width: 1440, height: 900, maximized: false },
  );
  assert.deepEqual(
    resolveWindowBounds({ x: 1890, y: 100, width: 1200, height: 720 }, [PRIMARY], FALLBACK),
    { width: 1440, height: 900, maximized: false },
  );
  assert.deepEqual(resolveWindowBounds(null, [PRIMARY], FALLBACK), { width: 1440, height: 900, maximized: false });
  assert.deepEqual(resolveWindowBounds({ x: 10, y: 10, width: 1200, height: 720 }, [], FALLBACK), { width: 1440, height: 900, maximized: false });
});

test('靜態契約:index.ts 與 update/host.ts 處理所有無視窗與重建視窗路徑', () => {
  const indexSrc = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  const hostSrc = readFileSync(new URL('../src/main/update/host.ts', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8');

  // 系統匣圖示走打包內嵌的 ?asset(build/ 不會進 app.asar)
  assert.ok(indexSrc.includes("import trayIconPath from './pwa-icon-180.png?asset'"), 'index.ts 應從 ?asset 載入系統匣圖示');
  // 關閉進系統匣是銷毀 BrowserWindow 而非只 hide
  assert.ok(indexSrc.includes('inTray = true;') && indexSrc.includes('w.destroy()'), '縮到系統匣應銷毀 BrowserWindow');
  // window-all-closed 在 inTray 時不結束主程序
  assert.ok(/window-all-closed[\s\S]{0,80}if \(quitting \|\| !inTray\) app\.quit\(\)/.test(indexSrc), 'window-all-closed 應判斷 inTray');
  // before-quit 必須清掉系統匣圖示
  assert.ok(/before-quit[\s\S]{0,220}destroyTray\(\)/.test(indexSrc), 'before-quit 應銷毀系統匣圖示');
  // second-instance 與 handleWake 可從無視窗狀態重建視窗
  assert.ok(/second-instance[\s\S]{0,200}showOrCreateWindow\(\)/.test(indexSrc), 'second-instance 應呼叫 showOrCreateWindow');
  assert.ok(/async function handleWake[\s\S]{0,250}showOrCreateWindow\(\)/.test(indexSrc), 'handleWake 應呼叫 showOrCreateWindow');
  // 從系統匣重開時不重播開場動畫
  assert.ok(/noBoot = reopen \|\| hasBooted/.test(indexSrc), '重開視窗應帶 noboot');
  // 通知不應因 !win 就提早 return(舊寫法已全部統一成 showSysNotification)
  assert.ok(!indexSrc.includes('!win || win.isFocused()'), '通知路徑不應再因 !win 提早跳過');
  // update/host.ts IPC 只綁一次、更新交接中不進系統匣、重開不重播更新覆蓋層、無視窗時有 onOffer 通知
  assert.ok(hostSrc.includes('if (ipcBound) return;'), 'host.ts IPC 必須只綁定一次');
  assert.ok(hostSrc.includes('export const isUpdateBusy ='), 'host.ts 應匯出 isUpdateBusy');
  assert.ok(hostSrc.includes('!reopen && !startupHandled && startedJob'), 'updateWindowOptions 應跳過重開');
  assert.ok(hostSrc.includes('currentOnOffer?.(o.info)'), '無視窗時偵測到新版應觸發 onOffer');
  // 設定預設關閉
  assert.ok(appSrc.includes('useState(false)') && appSrc.includes('close-to-tray-on'), '設定面板應有預設關閉的系統匣開關');
  // 視窗開著時 app.quit() 不能在資料庫已關閉後再讀 closeToTray 設定
  assert.ok(/function closeToTrayEnabled\(\): boolean \{[\s\S]{0,120}if \(quitting \|\| !store\) return false;[\s\S]{0,120}try \{ return store\.getSetting\('closeToTray'\) === '1'; \} catch \{ return false; \}/.test(indexSrc), 'closeToTrayEnabled 應防護 quitting 與已關閉資料庫');
  assert.ok(/w\.on\('close', e => \{[\s\S]{0,120}const action = closeAction\(\{ enabled: closeToTrayEnabled\(\), quitting, updateBusy: isUpdateBusy\(\) \}\);/.test(indexSrc), '視窗 close 應交給 closeAction(含 quitting 與更新狀態)');
  assert.ok(/const s = store; store = null; s\?\.close\(\); app\.quit\(\);/.test(indexSrc), 'before-quit 關閉資料庫前應先清空 store 參照');
});

console.log(`tray-policy:${passed}/${passed} 通過`);
