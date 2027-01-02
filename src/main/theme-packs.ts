import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  isBuiltinThemePack,
  isSafeRelativeImagePath,
  isValidThemePackId,
  parseThemeManifest,
  THEME_PACK_IMAGE_EXTS,
  THEME_PACK_MANIFEST_MAX,
  THEME_PACK_MAX_BYTES,
  THEME_PACK_MAX_IMAGE_BYTES,
  THEME_PACK_MAX_IMAGE_DIM,
  type ThemePackInfo,
  type ThemePackListResult,
  type ThemePackManifest,
  type ThemePackPayload,
  type ThemePackPreview,
} from '../shared/theme-pack.ts';

/**
 * 主題包（Theme Pack，第一期）本機資料夾管理。
 * 不依賴 Electron，可由 tests/theme-pack.test.mjs 單獨測試。
 * 存放位置：`<userData>/themes/<id>/theme.json`（與 `backends/` 慣例相同）。
 */

const REMOVED_DIR = '已移除';
const MANIFEST_NAME = 'theme.json';

export function themesDir(userData: string): string {
  return join(userData, 'themes');
}

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** 檢查候選路徑（含所有中間層）是否為符號連結，並確認真實路徑仍在 root 之內。 */
function assertSafeInside(root: string, relPath: string): string {
  const rootReal = realpathSync(root);
  const segs = relPath.split('/').filter(Boolean);
  let cur = rootReal;
  for (const s of segs) {
    cur = join(cur, s);
    const lst = lstatSync(cur);
    if (lst.isSymbolicLink()) {
      throw new Error(`不允許符號連結：${relPath}`);
    }
  }
  const real = realpathSync(cur);
  if (!isInsideDir(rootReal, real)) {
    throw new Error(`路徑超出主題包資料夾：${relPath}`);
  }
  return real;
}

/** 讀取點陣圖片（PNG / JPEG / WebP）的實際格式與寬高，防止副檔名偽裝或超大解碼炸彈。 */
export function sniffRasterImage(buf: Buffer): { mime: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number } | null {
  if (buf.length < 16) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a &&
    buf.subarray(12, 16).toString('ascii') === 'IHDR'
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { mime: 'image/png', width, height } : null;
  }

  // JPEG: FF D8 FF ... SOF0/SOF1/SOF2
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        return width > 0 && height > 0 ? { mime: 'image/jpeg', width, height } : null;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
    return null;
  }

  // WebP: RIFF....WEBP (VP8X / VP8  / VP8L)
  if (buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { mime: 'image/webp', width, height };
    }
    if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { mime: 'image/webp', width, height } : null;
    }
    if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      return { mime: 'image/webp', width, height };
    }
  }

  return null;
}

function extMatchesMime(relPath: string, mime: 'image/png' | 'image/jpeg' | 'image/webp'): boolean {
  const ext = extname(relPath).toLowerCase();
  if (ext === '.png') return mime === 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return mime === 'image/jpeg';
  if (ext === '.webp') return mime === 'image/webp';
  return false;
}

/** 計算資料夾總大小並拒絕過大的檔案或符號連結。 */
function measureFolderBytes(root: string): number {
  let total = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const lst = lstatSync(full);
      if (lst.isSymbolicLink()) continue; // 不跟符號連結，也不計入內容
      if (lst.isDirectory()) walk(full);
      else if (lst.isFile()) total += lst.size;
      if (total > THEME_PACK_MAX_BYTES) {
        throw new Error(`主題包總大小超過上限（${Math.round(THEME_PACK_MAX_BYTES / 1024 / 1024)} MB）。`);
      }
    }
  };
  walk(root);
  return total;
}

function readManifestFile(packDir: string): { manifest: ThemePackManifest; warnings: string[] } {
  const manifestPath = assertSafeInside(packDir, MANIFEST_NAME);
  const st = statSync(manifestPath);
  if (!st.isFile()) throw new Error('theme.json 不是一般檔案。');
  if (st.size > THEME_PACK_MANIFEST_MAX) throw new Error('theme.json 超過 64 KB 上限。');
  const rawText = readFileSync(manifestPath, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText);
  } catch {
    throw new Error('theme.json 不是合法的 JSON。');
  }
  return parseThemeManifest(raw);
}

function readValidatedImage(packDir: string, relPath: string): { dataUrl: string; bytes: number; mime: 'image/png' | 'image/jpeg' | 'image/webp' } {
  if (!isSafeRelativeImagePath(relPath)) {
    throw new Error(`圖片路徑不合法：${relPath}`);
  }
  const abs = assertSafeInside(packDir, relPath);
  const st = statSync(abs);
  if (!st.isFile()) throw new Error(`圖片不是一般檔案：${relPath}`);
  if (st.size > THEME_PACK_MAX_IMAGE_BYTES) {
    throw new Error(`圖片超過單檔上限（${Math.round(THEME_PACK_MAX_IMAGE_BYTES / 1024 / 1024)} MB）：${relPath}`);
  }
  const buf = readFileSync(abs);
  const info = sniffRasterImage(buf);
  if (!info) throw new Error(`圖片不是有效的 PNG/JPEG/WebP 檔案（已擋偽裝檔或 SVG）：${relPath}`);
  if (!extMatchesMime(relPath, info.mime)) {
    throw new Error(`圖片副檔名與實際內容不符：${relPath}`);
  }
  if (info.width > THEME_PACK_MAX_IMAGE_DIM || info.height > THEME_PACK_MAX_IMAGE_DIM) {
    throw new Error(`圖片尺寸超過上限（${THEME_PACK_MAX_IMAGE_DIM}×${THEME_PACK_MAX_IMAGE_DIM}）：${info.width}×${info.height}`);
  }
  return {
    dataUrl: `data:${info.mime};base64,${buf.toString('base64')}`,
    bytes: buf.length,
    mime: info.mime,
  };
}

function toInfo(manifest: ThemePackManifest, warnings: string[], hasBackground: boolean): ThemePackInfo {
  return {
    id: manifest.id,
    name: manifest.name,
    author: manifest.author,
    version: manifest.version,
    license: manifest.license,
    ...(manifest.description ? { description: manifest.description } : {}),
    hasBackground,
    darkCount: Object.keys(manifest.dark).length,
    lightCount: Object.keys(manifest.light).length,
    assets: manifest.assets,
    warnings,
  };
}

/** 掃描 themes/ 資料夾；壞掉的包略過並記入 errors。 */
export function loadThemePacks(dir: string): ThemePackListResult {
  const items: ThemePackInfo[] = [];
  const errors: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return { items, errors };
  }
  for (const name of names) {
    if (name === REMOVED_DIR) continue;
    const packDir = join(dir, name);
    try {
      const lst = lstatSync(packDir);
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue;
      if (isBuiltinThemePack(name) || !isValidThemePackId(name)) {
        throw new Error('資料夾名稱不是合法的主題包 ID');
      }
      measureFolderBytes(packDir);
      const { manifest, warnings } = readManifestFile(packDir);
      if (manifest.id !== name) {
        throw new Error(`theme.json 的 id（${manifest.id}）與資料夾名稱（${name}）不一致`);
      }
      let hasBackground = false;
      if (manifest.background) {
        try {
          readValidatedImage(packDir, manifest.background);
          hasBackground = true;
        } catch (imgErr) {
          warnings.push(`背景圖略過：${(imgErr as Error).message}`);
        }
      }
      items.push(toInfo(manifest, warnings, hasBackground));
    } catch (err) {
      errors.push(`${name}：${(err as Error).message}`);
    }
  }
  return { items, errors };
}

/**
 * 預覽外部資料夾的主題包（不寫入、不複製）。
 * 大小、路徑、ID、格式、圖片偽裝或尺寸違規一律丟出錯誤拒絕整包。
 */
export function previewThemePackFolder(folderPath: string, existingIds: Iterable<string> = []): ThemePackPreview {
  if (!folderPath || typeof folderPath !== 'string') throw new Error('未指定主題包資料夾。');
  const lst = lstatSync(folderPath);
  if (lst.isSymbolicLink() || !lst.isDirectory()) throw new Error('所選位置不是一般資料夾。');
  const totalBytes = measureFolderBytes(folderPath);
  const { manifest, warnings } = readManifestFile(folderPath);

  let backgroundDataUrl: string | null = null;
  let imageBytes = 0;
  if (manifest.background) {
    const img = readValidatedImage(folderPath, manifest.background);
    backgroundDataUrl = img.dataUrl;
    imageBytes = img.bytes;
  }

  const taken = new Set(existingIds);
  return {
    folder: folderPath,
    manifest,
    warnings,
    totalBytes,
    imageBytes,
    backgroundDataUrl,
    replaces: taken.has(manifest.id),
  };
}

/**
 * 匯入外部資料夾的主題包到 `<themesDir>/<id>/`。
 * 只複製驗證後的 `theme.json` 與白名單圖片（絕不複製資料夾內其他 .js/.css/.svg/執行檔）。
 */
export function importThemePackFolder(dir: string, folderPath: string): ThemePackInfo {
  const existing = loadThemePacks(dir).items.map(i => i.id);
  const preview = previewThemePackFolder(folderPath, existing);
  const { manifest, warnings } = preview;

  mkdirSync(dir, { recursive: true });
  const dest = join(dir, manifest.id);
  const tmp = join(dir, `.tmp-${manifest.id}-${Date.now()}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });

  try {
    writeFileSync(join(tmp, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    if (manifest.background) {
      const ext = extname(manifest.background).toLowerCase();
      if (!THEME_PACK_IMAGE_EXTS.has(ext)) throw new Error('背景圖格式不合法。');
      const srcImg = assertSafeInside(folderPath, manifest.background);
      const dstImg = join(tmp, ...manifest.background.split('/'));
      if (!isInsideDir(tmp, dstImg)) throw new Error('目標圖片路徑超出範圍。');
      mkdirSync(dirname(dstImg), { recursive: true });
      copyFileSync(srcImg, dstImg);
    }

    if (existsSync(dest)) {
      const oldLst = lstatSync(dest);
      if (oldLst.isSymbolicLink()) throw new Error('現有主題包目錄異常（符號連結）。');
      const bin = join(dir, REMOVED_DIR);
      mkdirSync(bin, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      renameSync(dest, join(bin, `${manifest.id}-prev-${stamp}`));
    }
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }

  return toInfo(manifest, warnings, !!manifest.background);
}

/** 讀取單一已安裝主題包的完整套用資料（變數＋背景圖 data URL）。背景圖遺失或損壞時只退背景圖。 */
export function readThemePackPayload(dir: string, id: string): ThemePackPayload | null {
  if (!isValidThemePackId(id)) return null;
  const packDir = join(dir, id);
  try {
    const lst = lstatSync(packDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
    measureFolderBytes(packDir);
    const { manifest, warnings } = readManifestFile(packDir);
    if (manifest.id !== id) return null;
    let backgroundDataUrl: string | null = null;
    if (manifest.background) {
      try {
        backgroundDataUrl = readValidatedImage(packDir, manifest.background).dataUrl;
      } catch (imgErr) {
        warnings.push(`背景圖載入失敗，已退回無背景圖：${(imgErr as Error).message}`);
      }
    }
    return {
      ...toInfo(manifest, warnings, !!backgroundDataUrl),
      dark: manifest.dark,
      light: manifest.light,
      backgroundDataUrl,
    };
  } catch {
    return null;
  }
}

/**
 * 移除一個主題包（移到 `已移除/` 留底，不直接刪）。
 * 內建主題與目前啟用中的主題不可移除。
 */
export function removeThemePack(dir: string, id: string, activeId: string, now: number = Date.now()): boolean {
  if (isBuiltinThemePack(id)) throw new Error('內建主題不可移除。');
  if (!isValidThemePackId(id)) return false;
  if (id === activeId) throw new Error('使用中的主題包不可移除，請先切回內建主題。');
  const target = join(dir, id);
  if (!existsSync(target)) return false;
  const lst = lstatSync(target);
  if (lst.isSymbolicLink()) throw new Error('不允許移除符號連結。');
  const bin = join(dir, REMOVED_DIR);
  mkdirSync(bin, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const kept = join(bin, `${id}-${stamp}`);
  renameSync(target, kept);
  return true;
}

// 確保 unused import 不造成 lint 問題
void sep;
