import {
  isBuiltinThemePack,
  isValidThemePackId,
  THEME_VAR_WHITELIST,
  validateThemeVar,
  type BuiltinThemePack,
  type ThemePackPayload,
} from '../../shared/theme-pack';

/**
 * 主題包（Theme Pack）：
 * - 內建：'ef'（預設）、'vh'、'aq'
 * - 外部社群主題包：符合 THEME_PACK_ID_RE 的 ID；版面固定走 EF（data-theme-pack="ef"），
 *   另外標記 data-custom-theme="<id>" 並透過白名單驗證注入 <style id="nexus-theme-pack-vars">。
 *
 * 與深淺主題（nexus.theme / data-theme）獨立存放於 localStorage('nexus.themePack')。
 */
export type ThemePack = BuiltinThemePack | string;

const PACK_KEY = 'nexus.themePack';
const STYLE_ID = 'nexus-theme-pack-vars';
const DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

const listeners = new Set<(pack: ThemePack) => void>();
let activeCustomPayload: ThemePackPayload | null = null;

/** 把任意值收斂成合法的 theme pack ID；未知或不合法一律回 'ef'。 */
export function toThemePack(v: unknown): ThemePack {
  if (isBuiltinThemePack(v)) return v;
  if (isValidThemePackId(v)) return v;
  return 'ef';
}

export function isCustomThemePack(pack: ThemePack): boolean {
  return !isBuiltinThemePack(pack) && isValidThemePackId(pack);
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function loadThemePack(): ThemePack {
  try {
    return toThemePack(localStorage.getItem(PACK_KEY));
  } catch {
    return 'ef';
  }
}

export function getActiveThemePack(): ThemePack {
  try {
    const custom = document.documentElement.dataset.customTheme;
    if (custom && isValidThemePackId(custom)) return custom;
    return toThemePack(document.documentElement.dataset.themePack);
  } catch {
    return 'ef';
  }
}

export function getActiveCustomThemePayload(): ThemePackPayload | null {
  return activeCustomPayload;
}

function removeInjectedStyle(): void {
  try {
    document.getElementById(STYLE_ID)?.remove();
  } catch { /* ignore */ }
}

/** 渲染層再驗證一次白名單（防禦縱深），產生乾淨的 CSS 文字。 */
export function buildCustomThemeCss(payload: ThemePackPayload): string {
  const id = payload.id;
  if (!isValidThemePackId(id)) return '';
  const fmt = (vars: Record<string, string>) => {
    const decls: string[] = [];
    for (const [k, v] of Object.entries(vars)) {
      if (!(k in THEME_VAR_WHITELIST)) continue;
      const safe = validateThemeVar(k, v);
      if (safe !== null) decls.push(`  ${k}: ${safe};`);
    }
    return decls.join('\n');
  };
  const blocks: string[] = [];
  const darkLines = fmt(payload.dark);
  const lightLines = fmt(payload.light);
  const bg = payload.backgroundDataUrl && DATA_URL_RE.test(payload.backgroundDataUrl)
    ? `  --theme-bg-image: url("${payload.backgroundDataUrl}");`
    : '';
  const rootSel = `:root[data-custom-theme="${id}"]`;
  if (darkLines || bg) {
    blocks.push(`${rootSel} {\n${[darkLines, bg].filter(Boolean).join('\n')}\n}`);
  }
  if (lightLines) {
    blocks.push(`${rootSel}[data-theme="light"] {\n${lightLines}\n}`);
  }
  return blocks.join('\n');
}

function injectCustomStyle(payload: ThemePackPayload): void {
  if (typeof document === 'undefined') return;
  const css = buildCustomThemeCss(payload);
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!css) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = css;
}

function notify(pack: ThemePack): void {
  for (const cb of listeners) cb(pack);
}

function persistPack(pack: ThemePack): void {
  try {
    localStorage.setItem(PACK_KEY, pack);
  } catch { /* 存不進去仍維持當前視窗套用 */ }
  try {
    window.nexus?.setThemePack?.(pack);
  } catch { /* 遠端頁或舊版 preload 可略過 */ }
}

export function applyThemePack(pack: ThemePack, persist = false): void {
  const safe = toThemePack(pack);
  if (isBuiltinThemePack(safe)) {
    activeCustomPayload = null;
    removeInjectedStyle();
    delete document.documentElement.dataset.customTheme;
    document.documentElement.dataset.themePack = safe;
    if (persist) persistPack(safe);
    notify(safe);
    return;
  }

  // 外部社群主題包：先用 EF 版面避免白屏，再向主行程讀取已驗證的變數與背景圖
  document.documentElement.dataset.themePack = 'ef';
  if (activeCustomPayload?.id === safe) {
    document.documentElement.dataset.customTheme = safe;
    injectCustomStyle(activeCustomPayload);
    if (persist) persistPack(safe);
    notify(safe);
    return;
  }

  const reader = window.nexus?.themePackRead;
  if (typeof reader !== 'function') {
    activeCustomPayload = null;
    removeInjectedStyle();
    delete document.documentElement.dataset.customTheme;
    document.documentElement.dataset.themePack = 'ef';
    if (persist) persistPack('ef');
    notify('ef');
    return;
  }

  void reader(safe).then(payload => {
    if (!payload || !isValidThemePackId(payload.id)) {
      // 找不到或解析失敗：退回 EF 並清掉設定，不白屏
      activeCustomPayload = null;
      removeInjectedStyle();
      delete document.documentElement.dataset.customTheme;
      document.documentElement.dataset.themePack = 'ef';
      persistPack('ef');
      notify('ef');
      return;
    }
    activeCustomPayload = payload;
    document.documentElement.dataset.themePack = 'ef';
    document.documentElement.dataset.customTheme = payload.id;
    injectCustomStyle(payload);
    if (persist) persistPack(payload.id);
    notify(payload.id);
  }).catch(() => {
    activeCustomPayload = null;
    removeInjectedStyle();
    delete document.documentElement.dataset.customTheme;
    document.documentElement.dataset.themePack = 'ef';
    persistPack('ef');
    notify('ef');
  });
}

/** 套用已從主行程讀出的外部主題包資料（切換按鈕直接使用，少一次 IPC）。 */
export function applyCustomThemePayload(payload: ThemePackPayload, persist = true): void {
  if (!payload || !isValidThemePackId(payload.id)) return;
  activeCustomPayload = payload;
  document.documentElement.dataset.themePack = 'ef';
  document.documentElement.dataset.customTheme = payload.id;
  injectCustomStyle(payload);
  if (persist) persistPack(payload.id);
  notify(payload.id);
}

export function subscribeThemePack(cb: (pack: ThemePack) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** 給沒有獨立狀態的元件讀目前的 theme pack。 */
export function isVhPack(): boolean {
  return document.documentElement.dataset.themePack === 'vh';
}

/** 給沒有獨立狀態的元件讀目前是不是 AQ 主題。 */
export function isAqPack(): boolean {
  return document.documentElement.dataset.themePack === 'aq';
}
