import { app, BrowserWindow } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argOf, PROBE_ARG } from './link';

/** 換檔前的試開:不碰使用者資料、不顯示視窗;畫面程序能載入頁面、主程式的檔案能讀到就算通過。 */
const flag = argOf(PROBE_ARG)!;
const tmp = mkdtempSync(join(tmpdir(), 'nexus-probe-'));
app.setPath('userData', tmp);
app.on('quit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* 系統暫存資料夾會自己清 */ } });
void app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await win.loadFile(join(__dirname, '../renderer/update.html'));
  require.resolve('./index.js');
  writeFileSync(flag, 'ok');
  app.exit(0);
}).catch(() => app.exit(1));
