/**
 * 可插拔主題包（Theme Pack，第一期）的共用型別與白名單驗證。
 *
 * 原則（docs/theme-pack-plan.md）：
 * - 主題包視為不可信資料，只含 theme.json 與選填圖片（png/jpg/webp），不含任何 CSS/JS/SVG。
 * - 外部主題包套用 EF 版面並覆寫白名單內的 CSS 變數與背景圖，不動版面結構、不放寬 CSP、不打包字型、不改 logo。
 * - 路徑／ID／大小／格式違規整包拒絕；單一變數值驗證不過則忽略並記錄在 warnings。
 */

export const THEME_PACK_FORMAT = 'nexus.theme/1';
export const BUILTIN_THEME_PACKS = ['ef', 'vh', 'aq'] as const;
export type BuiltinThemePack = (typeof BUILTIN_THEME_PACKS)[number];

/** 主題包 ID：小寫英文開頭、2–32 字元，只允許小寫英文、數字、連字號。 */
export const THEME_PACK_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

/** 大小與尺寸上限。 */
export const THEME_PACK_MANIFEST_MAX = 64 * 1024;
export const THEME_PACK_MAX_BYTES = 20 * 1024 * 1024;
export const THEME_PACK_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const THEME_PACK_MAX_IMAGE_DIM = 4096;

/** 只允許點陣圖片；SVG 一律拒絕（可內嵌腳本）。 */
export const THEME_PACK_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export type ThemeVarKind = 'color' | 'rgb' | 'length' | 'number' | 'font' | 'ease';

/**
 * 第一期允許覆寫的 CSS 變數白名單。
 * 鍵為 CSS 自訂屬性名稱，值為其型別約束。
 */
export const THEME_VAR_WHITELIST: Readonly<Record<string, ThemeVarKind>> = {
  // 色彩
  '--bg': 'color',
  '--panel': 'color',
  '--chip': 'color',
  '--line': 'color',
  '--line-soft': 'color',
  '--accent': 'color',
  '--text': 'color',
  '--dim': 'color',
  '--signal': 'color',
  '--on-signal': 'color',
  '--trace': 'color',
  '--warn': 'color',
  '--bad': 'color',
  '--danger': 'color',
  '--bar': 'color',
  '--chief': 'color',
  '--well': 'color',
  '--mute': 'color',
  '--mute-2': 'color',
  '--edge': 'color',
  '--tri-a': 'color',
  '--tri-b': 'color',
  '--tri-c': 'color',
  // RGB 三元組（給 rgb(var(--x-rgb) / alpha) 用）
  '--bg-rgb': 'rgb',
  '--ink-rgb': 'rgb',
  '--panel-rgb': 'rgb',
  '--trace-rgb': 'rgb',
  // 字體（限系統安全字體與通用族名）
  '--font': 'font',
  '--font-text': 'font',
  '--font-num': 'font',
  '--code': 'font',
  // 形狀
  '--cut': 'length',
  '--radius-sm': 'length',
  '--radius-md': 'length',
  '--radius-lg': 'length',
  '--border-w': 'length',
  // 效果
  '--blur': 'number',
  '--motion-scale': 'number',
  '--ease': 'ease',
};

/** 系統安全字體名稱與通用族名白名單（小寫比對）。 */
const SAFE_FONTS = new Set([
  'en sans',
  'en num',
  'en mono',
  'saira variable',
  'segoe ui',
  'microsoft jhenghei',
  'noto sans tc',
  'noto sans cjk tc',
  'pingfang tc',
  'arial',
  'helvetica',
  'helvetica neue',
  'inter',
  'roboto',
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'ui-sans-serif',
  'ui-monospace',
  'cascadia mono',
  'consolas',
  'courier new',
  'georgia',
  'verdana',
  'tahoma',
]);

export interface ThemePackAsset {
  path: string;
  source: string;
  license: string;
}

export interface ThemePackManifest {
  format: typeof THEME_PACK_FORMAT;
  id: string;
  name: string;
  author: string;
  version: string;
  license: string;
  description?: string;
  dark: Record<string, string>;
  light: Record<string, string>;
  background?: string;
  assets: ThemePackAsset[];
}

export interface ThemePackInfo {
  id: string;
  name: string;
  author: string;
  version: string;
  license: string;
  description?: string;
  hasBackground: boolean;
  darkCount: number;
  lightCount: number;
  assets: ThemePackAsset[];
  warnings: string[];
}

export interface ThemePackPayload extends ThemePackInfo {
  dark: Record<string, string>;
  light: Record<string, string>;
  backgroundDataUrl: string | null;
}

export interface ThemePackPreview {
  folder: string;
  manifest: ThemePackManifest;
  warnings: string[];
  totalBytes: number;
  imageBytes: number;
  backgroundDataUrl: string | null;
  replaces: boolean;
}

export interface ThemePackListResult {
  items: ThemePackInfo[];
  errors: string[];
}

export function isBuiltinThemePack(id: unknown): id is BuiltinThemePack {
  return id === 'ef' || id === 'vh' || id === 'aq';
}

export function isValidThemePackId(id: unknown): id is string {
  return typeof id === 'string' && THEME_PACK_ID_RE.test(id) && !isBuiltinThemePack(id);
}

/** 擋任何可能造成 CSS 注入、外連或跳脫的字元。 */
const FORBIDDEN_VALUE_RE = /[;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|javascript:|https?:|data:|file:|[\r\n\0]/i;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGBA_COLOR_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i;
const RGB_TRIPLET_RE = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/;
const LENGTH_PX_RE = /^(\d{1,3}(?:\.\d{1,2})?)px$/;
const NUMBER_RE = /^(\d{1,3}(?:\.\d{1,2})?)$/;
const EASE_KEYWORDS = new Set(['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear']);
const CUBIC_BEZIER_RE = /^cubic-bezier\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)$/i;

const inByte = (n: string) => { const v = Number(n); return Number.isInteger(v) && v >= 0 && v <= 255; };

/**
 * 驗證單一白名單變數。回傳正規化後的字串，不合法回傳 null。
 */
export function validateThemeVar(name: string, raw: unknown): string | null {
  const kind = THEME_VAR_WHITELIST[name];
  if (!kind || typeof raw !== 'string') return null;
  const v = raw.trim();
  if (!v || v.length > 160 || FORBIDDEN_VALUE_RE.test(v)) return null;

  if (kind === 'color') {
    if (HEX_COLOR_RE.test(v)) return v.toLowerCase();
    const m = v.match(RGBA_COLOR_RE);
    if (!m) return null;
    if (!inByte(m[1]) || !inByte(m[2]) || !inByte(m[3])) return null;
    if (m[4] !== undefined) {
      const a = Number(m[4]);
      if (!Number.isFinite(a) || a < 0 || a > 1) return null;
      return `rgba(${Number(m[1])}, ${Number(m[2])}, ${Number(m[3])}, ${a})`;
    }
    return `rgb(${Number(m[1])}, ${Number(m[2])}, ${Number(m[3])})`;
  }

  if (kind === 'rgb') {
    const m = v.match(RGB_TRIPLET_RE);
    if (!m || !inByte(m[1]) || !inByte(m[2]) || !inByte(m[3])) return null;
    return `${Number(m[1])} ${Number(m[2])} ${Number(m[3])}`;
  }

  if (kind === 'length') {
    if (v === '0') return '0px';
    const m = v.match(LENGTH_PX_RE);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n < 0 || n > 48) return null;
    return `${n}px`;
  }

  if (kind === 'number') {
    const m = v.match(NUMBER_RE);
    if (!m) return null;
    const n = Number(m[1]);
    if (name === '--blur') return n >= 0 && n <= 40 ? String(n) : null;
    if (name === '--motion-scale') return n >= 0 && n <= 3 ? String(n) : null;
    return n >= 0 && n <= 100 ? String(n) : null;
  }

  if (kind === 'font') {
    const parts = v.split(',').map(p => p.trim()).filter(Boolean);
    if (!parts.length || parts.length > 6) return null;
    const out: string[] = [];
    for (const part of parts) {
      const unquoted = part.replace(/^["']|["']$/g, '').trim();
      const key = unquoted.toLowerCase();
      if (!SAFE_FONTS.has(key)) return null;
      out.push(/[\s]/.test(unquoted) ? `"${unquoted}"` : unquoted);
    }
    return out.join(', ');
  }

  if (kind === 'ease') {
    const low = v.toLowerCase();
    if (EASE_KEYWORDS.has(low)) return low;
    const m = v.match(CUBIC_BEZIER_RE);
    if (!m) return null;
    const [x1, y1, x2, y2] = m.slice(1).map(Number);
    if ([x1, y1, x2, y2].some(x => !Number.isFinite(x))) return null;
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1 || y1 < -2 || y1 > 2 || y2 < -2 || y2 > 2) return null;
    return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
  }

  return null;
}

/**
 * 檢查圖片相對路徑是否安全：只允許包內相對路徑、禁止 .. / 絕對路徑 / 磁碟代號 / URL / SVG。
 */
export function isSafeRelativeImagePath(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const p = raw.trim();
  if (!p || p.length > 120) return false;
  if (/[\0\r\n\\:]/.test(p)) return false;
  if (p.startsWith('/') || p.startsWith('~') || p.startsWith('.')) return false;
  if (/^[a-z]+:\/\//i.test(p)) return false;
  const segs = p.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) return false;
  const last = segs[segs.length - 1].toLowerCase();
  const dot = last.lastIndexOf('.');
  if (dot <= 0) return false;
  const ext = last.slice(dot);
  return THEME_PACK_IMAGE_EXTS.has(ext);
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeVarTable(raw: unknown, label: string, warnings: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push(`${label} 不是物件，已忽略`);
    return out;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(k in THEME_VAR_WHITELIST)) {
      warnings.push(`${label}.${k} 不在白名單，已忽略`);
      continue;
    }
    const ok = validateThemeVar(k, v);
    if (ok === null) {
      warnings.push(`${label}.${k} 格式不合法，已忽略`);
      continue;
    }
    out[k] = ok;
  }
  return out;
}

/**
 * 解析並驗證 theme.json 物件。結構性違規（format、id、必填欄位、圖片路徑）丟出錯誤；
 * 單一變數格式不合法則略過並記入 warnings。
 */
export function parseThemeManifest(raw: unknown): { manifest: ThemePackManifest; warnings: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('theme.json 必須是 JSON 物件。');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== THEME_PACK_FORMAT) {
    throw new Error(`不認得的主題包格式「${String(obj.format ?? '')}」（需要 ${THEME_PACK_FORMAT}）。`);
  }
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (isBuiltinThemePack(id)) {
    throw new Error(`主題包 ID「${id}」不可與內建主題重複。`);
  }
  if (!THEME_PACK_ID_RE.test(id)) {
    throw new Error('主題包 ID 需以小寫英文開頭，長度 2–32，只含小寫英文、數字與連字號。');
  }
  const name = cleanText(obj.name, 48);
  const author = cleanText(obj.author, 64);
  const version = cleanText(obj.version, 24) || '1.0.0';
  const license = cleanText(obj.license, 48);
  const description = cleanText(obj.description, 200) || undefined;
  if (!name) throw new Error('缺少必填欄位：name（主題名稱）。');
  if (!author) throw new Error('缺少必填欄位：author（作者）。');
  if (!license) throw new Error('缺少必填欄位：license（授權，例如 MIT 或自訂）。');

  const warnings: string[] = [];
  const dark = sanitizeVarTable(obj.dark, 'dark', warnings);
  const light = sanitizeVarTable(obj.light, 'light', warnings);

  let background: string | undefined;
  if (obj.background !== undefined && obj.background !== null && obj.background !== '') {
    if (!isSafeRelativeImagePath(obj.background)) {
      throw new Error(`background 圖片路徑不合法（只接受包內相對路徑且限 png/jpg/webp，不收 svg 或外部網址）：${String(obj.background)}`);
    }
    background = obj.background.trim();
  }

  const assets: ThemePackAsset[] = [];
  if (Array.isArray(obj.assets)) {
    for (const item of obj.assets.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const a = item as Record<string, unknown>;
      const ap = cleanText(a.path, 120);
      const src = cleanText(a.source, 120);
      const lic = cleanText(a.license, 64);
      if (ap && isSafeRelativeImagePath(ap)) {
        assets.push({ path: ap, source: src || '未標明', license: lic || '未標明' });
      }
    }
  }

  return {
    manifest: {
      format: THEME_PACK_FORMAT,
      id,
      name,
      author,
      version,
      license,
      ...(description ? { description } : {}),
      dark,
      light,
      ...(background ? { background } : {}),
      assets,
    },
    warnings,
  };
}
