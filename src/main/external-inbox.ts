import { createHash, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { clipChars, inboxPrompt, sourceOf, type InboxConfig, type InboxLogEntry, type InboxReport, type InboxView } from '../shared/inbox.ts';
import { parseNeedYouItems, type InboxTodoItem } from '../shared/todo.ts';
import { collectInboxAttachments, type InboxImageAttachment } from './inbox-attachments.ts';

/**
 * 外部回報收件(docs/外部回報收件.md):每隔幾秒看一次監看資料夾裡檔案的大小與修改時間(只看目錄與檔案屬性,不讀內容),
 * 檔案停止變動滿設定的秒數才讀,讀到的內容包成「外部回報,不是使用者指令」交給收件節點的佇列。
 * - 沒有新檔時不呼叫任何模型:只有 deliver 會讓節點跑回合,而只有讀到新內容才呼叫它。
 * - 不跟隨符號連結與 Windows 的目錄連接(junction):lstat 看到連結一律略過;讀檔前再確認實際路徑還在監看資料夾裡。
 *   Windows 的捷徑(.lnk)不是允許的副檔名,不會被讀。
 * - 分隔標記的代號每次送出都用隨機值,檔案內容無法事先寫出一樣的結束標記。
 * - 同一份內容不重複送:送過的內容雜湊記在狀態檔;同一個檔案沒變(大小與修改時間相同)不再讀。
 * - 第一次啟用、停用後再啟用或換了監看資料夾時,資料夾裡原本就有的檔案只記下、不送,之後新增或修改的才送
 *   (停用時清掉狀態裡的資料夾,重新啟用就重新建立基準;停用期間放進來的也算原本就有)。
 * - 收件節點在忙時排進它的佇列;收件節點不能收(沒有總管、額度到上限、佇列暫停、已有幾份在排隊)時留在這裡,下一輪再試。
 * - 最近一小時送出的份數與字數有上限(設定的 maxPerHour、maxCharsPerHour,重新啟動也算數);到了上限就留到下一輪,
 *   設定畫面顯示原因與可以再送的時間,並發一次系統通知提示使用者。
 * 這個檔案不依賴 Electron,可以單獨測試(tests/external-inbox.test.mjs)。
 */

export interface InboxSeenFile { size: number; mtime: number; hash: string }

export interface InboxState {
  /** 狀態屬於哪個監看資料夾(換資料夾時重新建立基準)。 */
  folder: string;
  /** 已處理過的檔案(相對路徑 → 大小、修改時間、內容雜湊;基準檔的雜湊是空字串)。 */
  files: Record<string, InboxSeenFile>;
  /** 送過的內容雜湊 → 送出時間;同一份內容換了檔名也不再送。 */
  sent: Record<string, number>;
  /** 累計送出份數。 */
  total: number;
  /** 最近一小時送出的紀錄(送出時間、字數),每小時上限用;舊狀態檔沒有這欄。 */
  recent?: InboxSent[];
}

export interface InboxSent { at: number; chars: number }

export interface InboxDeps {
  config(): InboxConfig;
  /** 排進收件節點的佇列;送不出去回傳原因(留著下一輪再試)。 */
  deliver(target: string, text: string, rel: string, extra?: { images?: InboxImageAttachment[]; todos?: InboxTodoItem[] }): { ok: true; agentName: string } | { ok: false; reason: string };
  loadState(): InboxState | null;
  saveState(s: InboxState): void;
  changed(view: InboxView): void;
  /** 到了每小時上限、開始暫緩時提示使用者一次(系統通知)。 */
  alert?(text: string): void;
  now?(): number;
}

/** 一輪最多看幾個項目、往下幾層(避免監看到整顆硬碟)。 */
export const INBOX_SCAN_MAX = 5000;
export const INBOX_SCAN_DEPTH = 6;
/** 讀好但還沒送出的最多留幾份;超過的等前面的送出後再讀(檔案還在,不會漏)。 */
export const INBOX_PENDING_MAX = 50;
const SENT_KEEP = 5000;
const HOUR_MS = 60 * 60 * 1000;
const LOG_KEEP = 20;

/** 雲端硬碟與編輯器寫到一半的暫存檔。 */
const TEMP_NAME = /^(~\$|\.~|~)|\.(tmp|temp|part|partial|crdownload|download|swp|swx)$/i;

interface Candidate { size: number; mtime: number; since: number }
interface Pending { rel: string; hash: string; size: number; mtime: number; text: string }

export class InboxService {
  private d: InboxDeps;
  private state: InboxState;
  private candidates = new Map<string, Candidate>();
  private pending: Pending[] = [];
  private log: InboxLogEntry[] = [];
  private heldReason: string | null = null;
  private folderError: string | null = null;
  private lastScanAt: number | null = null;
  private lastSentAt: number | null = null;
  private limitedUntil: number | null = null;
  private busy = false;

  constructor(d: InboxDeps) {
    this.d = d;
    const s = d.loadState();
    const recent = s && Array.isArray(s.recent) ? s.recent.filter(r => r && Number.isFinite(r.at) && Number.isFinite(r.chars)).map(r => ({ at: Number(r.at), chars: Number(r.chars) })) : [];
    this.state = s && typeof s === 'object' && s.files && s.sent ? { folder: String(s.folder ?? ''), files: { ...s.files }, sent: { ...s.sent }, total: Number(s.total) || 0, recent } : { folder: '', files: {}, sent: {}, total: 0, recent: [] };
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }

  /** 最近一小時送出的紀錄(順便丟掉一小時以前的)。 */
  private hourly(): InboxSent[] {
    const from = this.now() - HOUR_MS;
    const r = (this.state.recent ?? []).filter(x => x.at > from);
    this.state.recent = r;
    return r;
  }

  /**
   * 這一份送出去會不會超過每小時上限:超過時回傳原因與可以再送的時間(最早的幾筆滿一小時之後)。
   * 一份的字數不會超過 maxChars,而 maxCharsPerHour 不小於 maxChars,所以等得夠久一定送得出去。
   */
  private overLimit(chars: number, c: InboxConfig): { reason: string; until: number } | null {
    const r = [...this.hourly()].sort((a, b) => a.at - b.at);
    const clock = (t: number) => new Date(t).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
    if (r.length >= c.maxPerHour) {
      const until = r[r.length - c.maxPerHour].at + HOUR_MS;
      return { reason: `已達每小時 ${c.maxPerHour} 份的上限,${clock(until)} 以後再送`, until };
    }
    let sum = r.reduce((n, x) => n + x.chars, 0);
    if (sum + chars > c.maxCharsPerHour) {
      let i = 0;
      while (i < r.length && sum + chars > c.maxCharsPerHour) sum -= r[i++].chars;
      const until = (i > 0 ? r[i - 1].at : this.now()) + HOUR_MS;
      return { reason: `已達每小時 ${c.maxCharsPerHour} 字的上限,${clock(until)} 以後再送`, until };
    }
    return null;
  }

  view(): InboxView {
    const c = this.d.config();
    const hour = this.hourly();
    return {
      enabled: c.enabled, folder: c.folder, watching: c.enabled && !!c.folder && !this.folderError, folderError: c.enabled ? this.folderError : null,
      pending: this.pending.length, settling: this.candidates.size, heldReason: this.pending.length ? this.heldReason : null,
      limitedUntil: this.pending.length ? this.limitedUntil : null, hour: { count: hour.length, chars: hour.reduce((n, x) => n + x.chars, 0) },
      total: this.state.total, lastScanAt: this.lastScanAt, lastSentAt: this.lastSentAt, log: [...this.log],
    };
  }

  /** 設定改了:換資料夾或關掉時清掉暫存的候選與待送(檔案還在資料夾裡,重新啟用後照規則重看)。 */
  configChanged(): void {
    const c = this.d.config();
    if (!c.enabled || c.folder !== this.state.folder) { this.candidates.clear(); this.pending = []; this.heldReason = null; this.limitedUntil = null; }
    if (!c.enabled) this.forgetFolder();
    this.folderError = null;
    this.d.changed(this.view());
  }

  /** 停用時:清掉狀態記的資料夾,重新啟用時重新建立基準(停用期間放進來的檔案不送)。送過的內容雜湊與每小時紀錄保留。 */
  private forgetFolder(): void {
    if (!this.state.folder) return;
    this.state = { ...this.state, folder: '', files: {} };
    this.save();
  }

  private note(e: Omit<InboxLogEntry, 'at'>): void {
    this.log.unshift({ at: this.now(), ...e });
    if (this.log.length > LOG_KEEP) this.log.length = LOG_KEEP;
  }

  private save(): void {
    const keys = Object.keys(this.state.sent);
    if (keys.length > SENT_KEEP) {
      const keep = keys.sort((a, b) => this.state.sent[b] - this.state.sent[a]).slice(0, SENT_KEEP);
      this.state.sent = Object.fromEntries(keep.map(k => [k, this.state.sent[k]]));
    }
    this.d.saveState(this.state);
  }

  /** 檢查監看資料夾本身:要是絕對路徑、存在、是資料夾、不是連結。回傳實際路徑。 */
  private rootOf(folder: string): string {
    if (!isAbsolute(folder)) throw new Error('監看資料夾要是完整路徑。');
    let st;
    try { st = lstatSync(folder); } catch { throw new Error('監看資料夾不存在(雲端硬碟還沒同步或路徑打錯)。'); }
    if (st.isSymbolicLink()) throw new Error('監看資料夾是捷徑或符號連結,請改填實際的資料夾。');
    if (!st.isDirectory()) throw new Error('監看的路徑不是資料夾。');
    return realpathSync(folder);
  }

  /** 走訪資料夾,列出符合副檔名的一般檔案(相對路徑 → 大小、修改時間)。連結、隱藏資料夾、暫存檔略過。 */
  private list(root: string, c: InboxConfig): Map<string, { size: number; mtime: number }> {
    const out = new Map<string, { size: number; mtime: number }>();
    let seen = 0;
    const walk = (dir: string, depth: number) => {
      if (depth > INBOX_SCAN_DEPTH) return;
      let names: string[];
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names.sort()) {
        if (++seen > INBOX_SCAN_MAX) return;
        if (name.startsWith('.')) continue;
        const full = join(dir, name);
        let st;
        try { st = lstatSync(full); } catch { continue; }
        // 符號連結、目錄連接(junction):不跟過去
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) { walk(full, depth + 1); continue; }
        if (!st.isFile() || TEMP_NAME.test(name)) continue;
        const dot = name.lastIndexOf('.');
        const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
        if (!c.extensions.includes(ext)) continue;
        out.set(relative(root, full).split(sep).join('/'), { size: st.size, mtime: Math.round(st.mtimeMs) });
      }
    };
    walk(root, 0);
    return out;
  }

  /** 讀一個檔案:最多讀單檔上限的位元組,讀之前確認實際路徑還在監看資料夾裡。回傳 null 表示這輪不處理(要再等或略過)。 */
  private read(root: string, rel: string, c: InboxConfig): { buf: Buffer; size: number; mtime: number } | { skip: string } | null {
    const full = join(root, ...rel.split('/'));
    let real: string;
    try { real = realpathSync(full); } catch { return null; }
    if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) return { skip: '實際位置在監看資料夾外面' };
    let st;
    try { st = lstatSync(full); } catch { return null; }
    if (st.isSymbolicLink() || !st.isFile()) return { skip: '不是一般檔案' };
    const limit = c.maxFileKb * 1024;
    const n = Math.min(st.size, limit);
    const buf = Buffer.alloc(n);
    let fd = -1;
    try {
      fd = openSync(full, 'r');
      let off = 0;
      while (off < n) { const r = readSync(fd, buf, off, n - off, off); if (r <= 0) break; off += r; }
      const after = statSync(full);
      // 讀的時候檔案又被改了:下一輪重新等
      if (after.size !== st.size || Math.round(after.mtimeMs) !== Math.round(st.mtimeMs)) return null;
      return { buf: off < n ? buf.subarray(0, off) : buf, size: st.size, mtime: Math.round(st.mtimeMs) };
    } catch {
      return null;
    } finally {
      if (fd >= 0) try { closeSync(fd); } catch { /* 關不掉就算了 */ }
    }
  }

  /** 一輪:看資料夾 → 讀停止變動的新檔 → 試著送出待送的。 */
  tick(): void {
    if (this.busy) return;
    this.busy = true;
    try { this.run(); } finally { this.busy = false; }
  }

  private run(): void {
    const c = this.d.config();
    const before = JSON.stringify(this.view());
    if (!c.enabled) this.forgetFolder();
    if (!c.enabled || !c.folder) { this.candidates.clear(); if (JSON.stringify(this.view()) !== before) this.d.changed(this.view()); return; }
    const now = this.now();
    let root: string;
    try { root = this.rootOf(c.folder); this.folderError = null; } catch (err) {
      this.folderError = (err as Error).message;
      this.candidates.clear();
      if (JSON.stringify(this.view()) !== before) this.d.changed(this.view());
      return;
    }
    this.lastScanAt = now;
    const files = this.list(root, c);
    // 第一次監看這個資料夾:原本就有的檔案只記下,不送
    if (this.state.folder !== c.folder) {
      this.state = { folder: c.folder, files: Object.fromEntries([...files].map(([rel, f]) => [rel, { ...f, hash: '' }])), sent: this.state.sent, total: this.state.total, recent: this.state.recent ?? [] };
      this.save();
      this.d.changed(this.view());
      return;
    }
    // 刪掉的檔案:不再記(之後同名新檔會當成新的)
    let dirty = false;
    for (const rel of Object.keys(this.state.files)) if (!files.has(rel)) { delete this.state.files[rel]; dirty = true; }
    for (const rel of [...this.candidates.keys()]) if (!files.has(rel)) this.candidates.delete(rel);
    const settleMs = c.settleSec * 1000;
    for (const [rel, f] of files) {
      const known = this.state.files[rel];
      if (known && known.size === f.size && known.mtime === f.mtime) { this.candidates.delete(rel); continue; }
      if (this.pending.some(p => p.rel === rel && p.size === f.size && p.mtime === f.mtime)) continue;
      const cand = this.candidates.get(rel);
      if (!cand || cand.size !== f.size || cand.mtime !== f.mtime) { this.candidates.set(rel, { ...f, since: now }); continue; }
      if (now - cand.since < settleMs) continue;
      if (this.pending.length >= INBOX_PENDING_MAX) continue;
      const got = this.read(root, rel, c);
      if (!got) { this.candidates.delete(rel); continue; }
      this.candidates.delete(rel);
      const source = sourceOf(rel, c.sources);
      if ('skip' in got) {
        this.state.files[rel] = { ...f, hash: '' }; dirty = true;
        this.note({ rel, source, status: 'skipped', note: got.skip });
        continue;
      }
      if (got.buf.includes(0)) {
        this.state.files[rel] = { size: got.size, mtime: got.mtime, hash: '' }; dirty = true;
        this.note({ rel, source, status: 'skipped', note: '看起來不是文字檔' });
        continue;
      }
      const hash = createHash('sha256').update(got.buf).update(`\0${got.size}`).digest('hex');
      if (this.state.sent[hash] || this.pending.some(p => p.hash === hash)) {
        this.state.files[rel] = { size: got.size, mtime: got.mtime, hash }; dirty = true;
        this.note({ rel, source, status: 'duplicate', note: '內容和送過的一樣,不再送' });
        continue;
      }
      let text = got.buf.toString('utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      this.pending.push({ rel, hash, size: got.size, mtime: got.mtime, text });
    }
    if (dirty) this.save();
    this.flush(root, c);
    if (JSON.stringify(this.view()) !== before) this.d.changed(this.view());
  }

  /** 依序送出待送的;前面的送不出去就停(保持順序),下一輪再試。 */
  private flush(root: string, c: InboxConfig): void {
    while (this.pending.length) {
      const p = this.pending[0];
      const source = sourceOf(p.rel, c.sources);
      const bySize = p.size > c.maxFileKb * 1024;
      const clip = clipChars(p.text, c.maxChars);
      const at = this.now();
      const att = collectInboxAttachments(root, p.rel, p.text);
      const todos = parseNeedYouItems(p.text, { rel: p.rel, source, at });
      const report: InboxReport = { rel: p.rel, path: join(root, ...p.rel.split('/')), source, size: p.size, mtime: p.mtime, text: clip.text, truncated: bySize ? 'size' : clip.clipped ? 'chars' : null, ...(att.pdfs.length ? { pdfs: att.pdfs } : {}), ...(att.skipped.length ? { skippedAttachments: att.skipped } : {}) };
      const chars = Array.from(clip.text).length;
      const limit = this.overLimit(chars, c);
      if (limit) {
        // 到了每小時上限:留在待送清單(順序不變),下一輪再看;開始暫緩時記一筆並提示使用者一次
        if (this.heldReason !== limit.reason) {
          const waiting = this.limitedUntil === null;
          this.note({ rel: p.rel, source, status: 'limited', note: limit.reason });
          if (waiting) this.d.alert?.(`${limit.reason}。還沒送的回報留在主控台,時間到會自動依序送出。`);
        }
        this.heldReason = limit.reason;
        this.limitedUntil = limit.until;
        return;
      }
      this.limitedUntil = null;
      const when = new Date(p.mtime).toLocaleString('zh-TW', { hour12: false });
      const r = this.d.deliver(c.target, inboxPrompt(report, randomBytes(6).toString('hex'), when), p.rel, { images: att.images, todos });
      if (!r.ok) {
        if (this.heldReason !== r.reason) this.note({ rel: p.rel, source, status: 'held', note: r.reason });
        this.heldReason = r.reason;
        return;
      }
      this.heldReason = null;
      this.pending.shift();
      this.state.files[p.rel] = { size: p.size, mtime: p.mtime, hash: p.hash };
      this.state.sent[p.hash] = at;
      this.state.total++;
      this.state.recent = [...this.hourly(), { at, chars }];
      this.lastSentAt = at;
      this.note({ rel: p.rel, source, status: 'sent', note: `已排進「${r.agentName}」的佇列${report.truncated ? '(只送開頭)' : ''}` });
      this.save();
    }
  }
}
