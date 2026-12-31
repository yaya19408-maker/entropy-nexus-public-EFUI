import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateInfo, UpdateManifest, UpdateState } from '../../shared/update';

export interface Rect { x: number; y: number; width: number; height: number }
/** 視窗位置用實際像素記錄:更新途中顯示縮放改變時,各程序才會換算到同一個位置。 */
export interface Place { phys: Rect; maximized: boolean }

export interface UpdateJob {
  info: UpdateInfo;
  place: Place;
  installDir: string;
  /** 更新程式自己的資料夾(安裝目錄旁邊、同一個磁碟),裡面的東西才可以由更新程式刪除。 */
  updateDir: string;
  manifest: UpdateManifest;
  fromBuild: number;
  oldPid: number;
  /** 啟動新版要多久內回報正常(毫秒)。 */
  checkMs: number;
  themePack?: 'ef' | 'vh' | 'aq';
}
export type Flag = 'old-entered' | 'cover-shown' | 'please-close' | 'cover-final' | 'app-ready' | 'app-shown' | 'cover-gone' | 'abort';

export const COVER_ARG = '--nexus-update-cover=';
/** 換檔前先試開一次新版:確認開得起來,也讓防毒先掃完,正式重開時才不用等。 */
export const PROBE_ARG = '--nexus-update-probe=';
/** 只給測試用:讓更新畫面與新版以另一種顯示縮放啟動,模擬更新途中縮放改變。 */
export const testScale = (): string[] => (__TEST_HOOKS__ && process.env.NEXUS_UPDATE_DIR && process.env.NEXUS_UPDATE_TEST_SCALE ? [`--force-device-scale-factor=${process.env.NEXUS_UPDATE_TEST_SCALE}`] : []);
export const STARTED_ARG = '--nexus-updated=';
export const argOf = (prefix: string): string | null => process.argv.find(a => a.startsWith(prefix))?.slice(prefix.length) || null;

export const alive = (pid: number | null | undefined): boolean => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
/** 先寫暫存檔再改名,斷電時不會留下寫到一半的內容。 */
export const putJson = (dir: string, name: string, v: unknown): void => {
  const t = join(dir, `${name}.${process.pid}.tmp`);
  writeFileSync(t, JSON.stringify(v), { flush: true });
  for (let i = 0; ; i++) { try { renameSync(t, join(dir, name)); return; } catch (e) { if (i >= 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); } }
};
export const getJson = <T>(dir: string, name: string): T | null => { try { return JSON.parse(readFileSync(join(dir, name), 'utf8')) as T; } catch { return null; } };

/**
 * 更新期間各程序(舊版主控台、更新畫面、執行程序、新版主控台)用一個工作資料夾互相通知。
 * 用檔案而不用管線:任何一個程序結束或當掉,其他程序都不受影響,紀錄也會留下來。
 */
export class UpdateLink {
  constructor(readonly dir: string, readonly who: string) {}
  static create(dir: string, who: string, job: UpdateJob, initialState?: UpdateState): UpdateLink {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    putJson(dir, 'job.json', job);
    if (initialState) putJson(dir, 'state.json', initialState);
    return new UpdateLink(dir, who);
  }
  job(): UpdateJob | null { return getJson<UpdateJob>(this.dir, 'job.json'); }
  state(): UpdateState | null { return getJson<UpdateState>(this.dir, 'state.json'); }
  setState(s: UpdateState): void { try { putJson(this.dir, 'state.json', s); } catch { /* 等下一次進度 */ } }
  raise(f: Flag, v: unknown = true): void { putJson(this.dir, `${f}.flag`, v); this.log(f); }
  read<T>(f: Flag): T | null { return getJson<T>(this.dir, `${f}.flag`); }
  has(f: Flag): boolean { return existsSync(join(this.dir, `${f}.flag`)); }
  clear(...f: Flag[]): void { for (const x of f) rmSync(join(this.dir, `${x}.flag`), { force: true }); }
  async wait(f: Flag, ms: number, stop?: () => boolean): Promise<boolean> {
    const end = Date.now() + ms;
    while (!this.has(f)) { if (Date.now() > end || stop?.()) return false; await new Promise(r => setTimeout(r, 15)); }
    return true;
  }
  log(msg: string): void { try { appendFileSync(join(this.dir, 'log.txt'), `${Date.now()} ${this.who} ${msg}\n`); } catch { /* 紀錄寫不進去不影響更新 */ } }
}
