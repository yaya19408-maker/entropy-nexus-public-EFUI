import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import {
  INBOX_ATTACH_IMAGE_EXTS,
  INBOX_ATTACH_IMAGE_MAX_BYTES,
  INBOX_ATTACH_MAX_COUNT,
  INBOX_ATTACH_PDF_EXTS,
  INBOX_ATTACH_PDF_MAX_BYTES,
  INBOX_ATTACH_TOTAL_MAX_BYTES,
  type InboxPdfRef,
} from '../shared/inbox.ts';

/** 圖片附件（buf 用來存進媒體資料夾，讓對話內直接看得到）。 */
export interface InboxImageAttachment {
  rel: string;
  path: string;
  size: number;
  mime: 'image/png' | 'image/jpeg';
  buf: Buffer;
}

export interface InboxAttachmentsResult {
  images: InboxImageAttachment[];
  pdfs: InboxPdfRef[];
  skipped: string[];
}

const IMAGE_EXT_SET = new Set<string>(INBOX_ATTACH_IMAGE_EXTS);
const PDF_EXT_SET = new Set<string>(INBOX_ATTACH_PDF_EXTS);
const ALL_CAND_EXT = /\.(png|jpe?g|pdf|docx|svg|gif|webp|zip|exe)$/i;

/** 從 Markdown 與內文找出提及的相對附件路徑（排除外部 URL）。 */
function extractMentionedPaths(text: string): string[] {
  const found: string[] = [];
  // Markdown 連結／圖片：[...](path) 或 ![...](path)
  const mdRe = /!?\[[^\]]*]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const m of text.matchAll(mdRe)) {
    const raw = m[1].trim();
    if (!raw || /^[a-z]+:/i.test(raw) || raw.startsWith('#')) continue;
    found.push(raw);
  }
  // 純文字相對檔名／路徑（含英文、數字、底線、連字號、點、斜線、中文）
  const plainRe = /(?:^|[\s"'`（(,:：])([\w.\-/\\\u4e00-\u9fff]+\.(?:png|jpe?g|pdf|docx|svg))(?=$|[\s"'`）),.;:!?，。；：！？])/gim;
  for (const m of text.matchAll(plainRe)) {
    const raw = m[1].trim();
    if (!raw || /^[a-z]+:/i.test(raw)) continue;
    found.push(raw);
  }
  return found;
}

function isInsideRoot(rootReal: string, target: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = relative(norm(rootReal), norm(target));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** 檢查候選路徑（安全字串、非絕對、無 ..、無符號連結、realpath 在監看資料夾內）。 */
function resolveSafeInside(rootReal: string, reportDirPosix: string, rawRef: string): { ok: true; rel: string; real: string; size: number } | { ok: false; reason: string } {
  const cleaned = rawRef.replace(/\\/g, '/').trim();
  if (!cleaned || cleaned.length > 512 || /[\0\r\n]/.test(cleaned)) return { ok: false, reason: `${rawRef}（路徑不合法）` };
  if (/^[a-z]+:\/\//i.test(cleaned) || /^[a-z]:/i.test(cleaned) || cleaned.startsWith('/') || cleaned.startsWith('//')) {
    return { ok: false, reason: `${rawRef}（不收外部或絕對路徑）` };
  }
  // 拒絕任何含 .. 的原始引用，避免跳出監看資料夾
  const parts = cleaned.split('/');
  if (parts.some(p => p === '..' || p === '')) return { ok: false, reason: `${rawRef}（禁止路徑跳脫）` };
  const rel = reportDirPosix && reportDirPosix !== '.'
    ? posix.normalize(posix.join(reportDirPosix, cleaned))
    : posix.normalize(cleaned);
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return { ok: false, reason: `${rawRef}（禁止路徑跳脫）` };

  const segs = rel.split('/').filter(Boolean);
  let cur = rootReal;
  for (const s of segs) {
    cur = join(cur, s);
    let lst;
    try { lst = lstatSync(cur); } catch { return { ok: false, reason: `${rel}（找不到檔案）` }; }
    if (lst.isSymbolicLink()) return { ok: false, reason: `${rel}（不跟符號連結）` };
  }
  let real: string;
  try { real = realpathSync(cur); } catch { return { ok: false, reason: `${rel}（無法解析實際路徑）` }; }
  if (!isInsideRoot(rootReal, real)) return { ok: false, reason: `${rel}（實際路徑在監看資料夾外）` };
  const st = statSync(real);
  if (!st.isFile()) return { ok: false, reason: `${rel}（不是一般檔案）` };
  return { ok: true, rel, real, size: st.size };
}

function readHead(file: string, len: number): Buffer {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    const n = readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, n);
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}

function hasPngMagic(b: Buffer): boolean {
  return b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
}

function hasJpegMagic(b: Buffer): boolean {
  return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function hasPdfMagic(b: Buffer): boolean {
  return b.length >= 5 && b.subarray(0, 5).toString('ascii') === '%PDF-';
}

/**
 * 找出並驗證一則外部回報對應的附件（內文提及或同名）。
 * - 圖片（png/jpg/jpeg）：核對檔頭後讀入 Buffer。
 * - PDF（pdf）：核對檔頭後只回傳路徑與檔名（不讀全文）。
 * - 其他副檔名（docx/svg 等）：略過並記錄。
 */
export function collectInboxAttachments(rootReal: string, reportRel: string, reportText: string): InboxAttachmentsResult {
  const images: InboxImageAttachment[] = [];
  const pdfs: InboxPdfRef[] = [];
  const skipped: string[] = [];

  const normReport = reportRel.replace(/\\/g, '/');
  const reportDirPosix = posix.dirname(normReport);
  const reportBase = posix.basename(normReport, posix.extname(normReport));

  const candidates: Array<{ raw: string; explicit: boolean }> = [];
  // 1) 同名附件（例如 report.md → report.png / report.jpg / report.jpeg / report.pdf）
  for (const ext of [...INBOX_ATTACH_IMAGE_EXTS, ...INBOX_ATTACH_PDF_EXTS]) {
    const absCheck = join(rootReal, ...(reportDirPosix === '.' ? [] : reportDirPosix.split('/')), `${reportBase}${ext}`);
    if (existsSync(absCheck)) candidates.push({ raw: `${reportBase}${ext}`, explicit: false });
  }
  // 2) 內文提及的相對路徑
  for (const raw of extractMentionedPaths(reportText)) {
    candidates.push({ raw, explicit: true });
  }

  const seenRel = new Set<string>();
  let totalBytes = 0;

  for (const { raw, explicit } of candidates) {
    // 檔案若提到明確的絕對路徑或路徑跳脫，即使副檔名合法也要記錄略過
    const ext = extname(raw).toLowerCase();
    if (!IMAGE_EXT_SET.has(ext) && !PDF_EXT_SET.has(ext)) {
      if (explicit && ALL_CAND_EXT.test(raw)) skipped.push(`${raw}（不支援的附件格式）`);
      continue;
    }

    const r = resolveSafeInside(rootReal, reportDirPosix, raw);
    if (!r.ok) {
      // 同名探測找不到不算錯；明確提及但失敗則記錄原因
      if (explicit) skipped.push(r.reason);
      continue;
    }
    if (seenRel.has(r.rel)) continue;
    seenRel.add(r.rel);

    if (images.length + pdfs.length >= INBOX_ATTACH_MAX_COUNT) {
      skipped.push(`${r.rel}（超過單則回報 ${INBOX_ATTACH_MAX_COUNT} 個附件上限）`);
      continue;
    }

    if (IMAGE_EXT_SET.has(ext)) {
      if (r.size <= 0 || r.size > INBOX_ATTACH_IMAGE_MAX_BYTES) {
        skipped.push(`${r.rel}（圖片超過 ${Math.round(INBOX_ATTACH_IMAGE_MAX_BYTES / 1024 / 1024)} MB 上限）`);
        continue;
      }
      if (totalBytes + r.size > INBOX_ATTACH_TOTAL_MAX_BYTES) {
        skipped.push(`${r.rel}（附件總量超過 ${Math.round(INBOX_ATTACH_TOTAL_MAX_BYTES / 1024 / 1024)} MB 上限）`);
        continue;
      }
      const head = readHead(r.real, 12);
      const isPng = ext === '.png' && hasPngMagic(head);
      const isJpg = (ext === '.jpg' || ext === '.jpeg') && hasJpegMagic(head);
      if (!isPng && !isJpg) {
        skipped.push(`${r.rel}（檔頭與副檔名不符）`);
        continue;
      }
      const buf = readFileSync(r.real);
      totalBytes += buf.length;
      images.push({ rel: r.rel, path: r.real, size: buf.length, mime: isPng ? 'image/png' : 'image/jpeg', buf });
      continue;
    }

    if (PDF_EXT_SET.has(ext)) {
      if (r.size <= 0 || r.size > INBOX_ATTACH_PDF_MAX_BYTES) {
        skipped.push(`${r.rel}（PDF 超過 ${Math.round(INBOX_ATTACH_PDF_MAX_BYTES / 1024 / 1024)} MB 上限）`);
        continue;
      }
      if (totalBytes + r.size > INBOX_ATTACH_TOTAL_MAX_BYTES) {
        skipped.push(`${r.rel}（附件總量超過 ${Math.round(INBOX_ATTACH_TOTAL_MAX_BYTES / 1024 / 1024)} MB 上限）`);
        continue;
      }
      const head = readHead(r.real, 8);
      if (!hasPdfMagic(head)) {
        skipped.push(`${r.rel}（檔頭不是有效的 PDF）`);
        continue;
      }
      totalBytes += r.size;
      pdfs.push({ rel: r.rel, path: r.real, size: r.size });
    }
  }

  return { images, pdfs, skipped };
}

// 確保未用 import 不影響型別檢查
void dirname;
void resolve;
void sep;
