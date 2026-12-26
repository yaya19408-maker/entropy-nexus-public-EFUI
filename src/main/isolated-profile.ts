/**
 * 這次執行是不是用獨立的資料夾(測試、隱藏桌面自我檢查)。
 *
 * 獨立 profile 不可以碰 Electron 的通知 API:Windows 上第一次呼叫 Notification.isSupported() 或 new Notification(),
 * Electron(45,shell/browser/notifications/win/windows_toast_activator.cc 的 EnsureShortcut / EnsureCLSIDRegistry)
 * 就會把開始功能表的「<產品名稱>.lnk」改指到目前這個執行檔,並在登錄檔寫下啟動路徑。
 * 產品名稱和正式版相同,測試版會蓋掉使用者的捷徑,測試資料夾刪掉後工作列圖示就不見了。
 */
export const isIsolatedProfile = (env: Record<string, string | undefined>, argv: readonly string[]): boolean =>
  Boolean(env.NEXUS_DATA_DIR || env.NEXUS_UPDATE_DIR || argv.some(a => a.startsWith('--user-data-dir=')));
