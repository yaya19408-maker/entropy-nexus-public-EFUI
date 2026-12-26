/** 程式內更新:更新畫面、執行程序與主控台共用的型別、階段與更新資訊檢查。 */
export const UPDATE_YELLOW = '#f5df00';
/** 固定的使用者 fork(絕不查詢朋友的原版 repo)。 */
export const GITHUB_RELEASE_REPO = 'yaya19408-maker/entropy-nexus-public-EFUI';
export const GITHUB_RELEASE_API = `https://api.github.com/repos/${GITHUB_RELEASE_REPO}/releases/latest`;
/** 只允許從 GitHub 官方網域透過 HTTPS 下載更新檔。 */
export const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);

/** 進度依真實階段推進;weight 是該階段佔總進度的百分比,階段內的進度由執行程序回報。 */
export const UPDATE_STAGES = [
  { id: 'verify', label: '核對新版', weight: 40 },
  { id: 'close', label: '關閉主控台', weight: 10 },
  { id: 'backup', label: '備份目前版本', weight: 5 },
  { id: 'install', label: '換上新版', weight: 5 },
  { id: 'check', label: '啟動並檢查', weight: 40 },
] as const;
export const UPDATE_STAGES_REMOTE = [
  { id: 'download', label: '下載新版', weight: 32 },
  { id: 'verify', label: '核對新版', weight: 22 },
  { id: 'close', label: '關閉主控台', weight: 7 },
  { id: 'backup', label: '備份目前版本', weight: 4 },
  { id: 'install', label: '換上新版', weight: 4 },
  { id: 'check', label: '啟動並檢查', weight: 31 },
] as const;
export type UpdateStageId = typeof UPDATE_STAGES_REMOTE[number]['id'];

export interface UpdateState {
  phase: 'running' | 'done' | 'rollback' | 'restored';
  stage: UpdateStageId;
  /** 目前階段內的完成比例 0–1。 */
  ratio: number;
  /** 本次更新是否包含遠端下載階段。 */
  remote?: boolean;
  /** 失敗發生在下載階段(尚未動到已安裝版本)。 */
  errorStage?: 'download';
  /** 失敗原因:只寫進紀錄,不顯示在畫面上。 */
  error?: string;
}

/** 畫面上顯示的內容。fromLabel / toLabel 是打包的日期時間,畫面會在前面標「目前」「新版」。 */
export interface UpdateInfo { fromLabel: string; toLabel: string; version: string; notes: string[]; source?: 'local' | 'github' }

export interface BuildId { build: number; version: string; commit: string; builder: string; builtAt: string }
const two = (n: number) => String(n).padStart(2, '0');
/** 使用者看得懂的版本:打包的日期時間(本機時區),例如「12/24 19:39」。新舊仍以遞增編號判斷,這裡只管顯示。 */
export function buildLabels(from: BuildId, to: BuildId): [string, string] {
  const a = new Date(from.builtAt), b = new Date(to.builtAt);
  const ok = (d: Date) => Number.isFinite(d.getTime());
  const both = ok(a) && ok(b);
  const year = both && a.getFullYear() !== b.getFullYear();
  const show = (d: Date, sec: boolean) => `${year ? `${d.getFullYear()}/` : ''}${d.getMonth() + 1}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}${sec ? `:${two(d.getSeconds())}` : ''}`;
  // 同一分鐘打包的兩份才加秒數;沒有打包時間的就退回編號
  const sec = both && show(a, false) === show(b, false);
  return [ok(a) ? show(a, sec) : `編號 ${from.build}`, ok(b) ? show(b, sec) : `編號 ${to.build}`];
}

export interface UpdateManifest extends BuildId {
  schema: 1;
  /** 新版檔案放在更新資料夾底下的哪個子資料夾。 */
  dir: string;
  exe: string;
  notes: string[];
  files: Record<string, { sha256: string; size: number }>;
}

const MAX_BYTES = 2 * 1024 ** 3;
export const MAX_UPDATE_BYTES = MAX_BYTES;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, max) : '');
/** 相對路徑不能跳出資料夾,也不能有磁碟代號、替代資料流或 Windows 保留名稱。 */
export const safeRel = (p: string): boolean => p.length > 0 && p.length < 240 && !/[:*?"<>|\u0000-\u001f]/.test(p)
  && p.split('/').every(s => s !== '' && s !== '.' && s !== '..' && !/[. ]$/.test(s) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) && !p.includes('\\');

/** 檢查下載網址是否為允許的 HTTPS 網域(測試可傳入額外 allowLocalHttp)。 */
export function isAllowedDownloadUrl(raw: string, allowLocalHttp = false): boolean {
  try {
    const u = new URL(raw);
    if (allowLocalHttp && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
    return u.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** 檢查壓縮檔內的相對路徑,防止 Zip-Slip 跳出目標資料夾。 */
export function safeZipEntry(rawName: string): string | null {
  const norm = rawName.replace(/\\/g, '/');
  if (!norm || norm.endsWith('/')) return null;
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return null;
  return safeRel(norm) ? norm : null;
}

/** 差量更新包固定包含的應用程式層檔案(佔每次日常更新絕大多數變動;其餘檔案未變時由本機複製並逐檔核對 SHA-256)。 */
export const APP_DELTA_FILES = ['resources/app.asar', 'resources/build.json'] as const;
/** 實際差量包檔案清單:Electron 會把 app.asar 完整性雜湊寫進執行檔,所以 app.asar 一變 exe 必須一起進差量包。 */
export const appDeltaFilesOf = (exe: string): string[] => [exe, ...APP_DELTA_FILES];
export const appDeltaName = (build: number): string => `entropy-nexus-app-${build}.zip`;

export interface ReleaseAssetRefs {
  manifestUrl: string;
  manifestSize: number;
  sumsUrl: string;
  sumsSize: number;
  zipUrl: string;
  zipName: string;
  zipSize: number;
  /** 可選的應用程式層差量包(entropy-nexus-app-<n>.zip);缺少或網址/大小不合規定時略過,自動退回整包。 */
  appZipUrl?: string;
  appZipName?: string;
  appZipSize?: number;
  tagName: string;
}

interface GitHubAsset { name?: unknown; browser_download_url?: unknown; size?: unknown }
interface GitHubRelease { draft?: unknown; prerelease?: unknown; tag_name?: unknown; assets?: unknown }

/** 解析 GitHub Releases latest JSON,選出 manifest.json、SHA256SUMS.txt 與更新壓縮檔。 */
export function parseReleaseAssets(raw: unknown, allowLocalHttp = false): ReleaseAssetRefs | null {
  const rel = raw as GitHubRelease | null;
  if (!rel || typeof rel !== 'object' || rel.draft === true || rel.prerelease === true) return null;
  if (!Array.isArray(rel.assets)) return null;
  const assets = rel.assets as GitHubAsset[];
  const find = (pred: (name: string) => boolean) => assets.find(a => typeof a?.name === 'string' && pred(a.name));
  const mf = find(n => n === 'manifest.json');
  const sums = find(n => n === 'SHA256SUMS.txt');
  const zip = find(n => /^entropy-nexus-build-\d+\.zip$/i.test(n));
  if (!mf || !sums || !zip) return null;
  const manifestUrl = String(mf.browser_download_url ?? '');
  const sumsUrl = String(sums.browser_download_url ?? '');
  const zipUrl = String(zip.browser_download_url ?? '');
  const manifestSize = Number(mf.size);
  const sumsSize = Number(sums.size);
  const zipSize = Number(zip.size);
  if (!isAllowedDownloadUrl(manifestUrl, allowLocalHttp) || !isAllowedDownloadUrl(sumsUrl, allowLocalHttp) || !isAllowedDownloadUrl(zipUrl, allowLocalHttp)) return null;
  if (!Number.isSafeInteger(manifestSize) || manifestSize <= 0 || manifestSize > 4 << 20) return null;
  if (!Number.isSafeInteger(sumsSize) || sumsSize <= 0 || sumsSize > 64 << 10) return null;
  if (!Number.isSafeInteger(zipSize) || zipSize <= 0 || zipSize > MAX_BYTES) return null;
  const appZip = find(n => /^entropy-nexus-app-\d+\.zip$/i.test(n));
  let appFields: { appZipUrl?: string; appZipName?: string; appZipSize?: number } = {};
  if (appZip) {
    const appZipUrl = String(appZip.browser_download_url ?? '');
    const appZipSize = Number(appZip.size);
    if (isAllowedDownloadUrl(appZipUrl, allowLocalHttp) && Number.isSafeInteger(appZipSize) && appZipSize > 0 && appZipSize <= MAX_BYTES) {
      appFields = { appZipUrl, appZipName: String(appZip.name), appZipSize };
    }
  }
  return {
    manifestUrl,
    manifestSize,
    sumsUrl,
    sumsSize,
    zipUrl,
    zipName: String(zip.name),
    zipSize,
    ...appFields,
    tagName: text(rel.tag_name, 40),
  };
}

/** 從 SHA256SUMS.txt 解析指定檔名的 SHA-256。 */
export function parseSha256Sum(textContent: string, fileName: string): string | null {
  for (const line of textContent.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
    if (m && m[2] === fileName) return m[1].toLowerCase();
  }
  return null;
}

/** 檢查更新資訊;不合格就丟出原因,整份不採用。 */
export function parseManifest(raw: unknown): UpdateManifest {
  const m = raw as Partial<UpdateManifest> | null;
  if (!m || m.schema !== 1) throw new Error('更新資訊的格式版本不符');
  if (!Number.isSafeInteger(m.build) || m.build! <= 0) throw new Error('更新資訊的編號不正確');
  // 資料夾名稱固定是 build-<編號>(make-update.mjs 這樣產生);下載後會先刪掉同名資料夾再放進去,不能指到別的地方
  if (typeof m.dir !== 'string' || m.dir !== `build-${m.build}`) throw new Error('更新資訊的資料夾不正確');
  if (!m.files || typeof m.files !== 'object') throw new Error('更新資訊沒有檔案清單');
  const names = Object.keys(m.files);
  if (!names.length || names.length > 5000) throw new Error('更新資訊的檔案數不正確');
  let total = 0;
  const seen = new Set<string>();
  const files: UpdateManifest['files'] = {};
  for (const n of names) {
    const f = m.files[n];
    if (!safeRel(n) || seen.has(n.toLowerCase())) throw new Error(`更新資訊的檔案路徑不正確:${n}`);
    if (!/^[0-9a-f]{64}$/.test(String(f?.sha256)) || !Number.isSafeInteger(f?.size) || f.size < 0) throw new Error(`更新資訊的檔案雜湊不正確:${n}`);
    seen.add(n.toLowerCase()); total += f.size; files[n] = { sha256: f.sha256, size: f.size };
  }
  if (total > MAX_BYTES) throw new Error('更新檔案太大');
  if (typeof m.exe !== 'string' || !files[m.exe] || m.exe.includes('/') || !files['resources/app.asar'] || !files['resources/build.json']) throw new Error('更新檔案不完整');
  const notes = (Array.isArray(m.notes) ? m.notes : []).map(n => text(n, 120)).filter(Boolean).slice(0, 8);
  return { schema: 1, build: m.build!, version: text(m.version, 20), commit: text(m.commit, 40), builder: text(m.builder, 60), builtAt: text(m.builtAt, 40), dir: m.dir, exe: m.exe, notes, files };
}

export function updateStageList(remote?: boolean) {
  return remote ? UPDATE_STAGES_REMOTE : UPDATE_STAGES;
}

export function updatePercent(s: UpdateState): number {
  if (s.phase === 'done') return 100;
  const list = updateStageList(s.remote || s.stage === 'download');
  let sum = 0;
  for (const st of list) {
    if (st.id === s.stage) return Math.min(99, Math.round(sum + st.weight * Math.min(1, Math.max(0, s.ratio))));
    sum += st.weight;
  }
  return 0;
}
