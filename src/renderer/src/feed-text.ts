import type { NexusEvent } from '../../shared/types';
import { legacySender } from '../../shared/sender.ts';

export const CODE_ONLY_LABEL = '(僅程式碼)';

/**
 * 去掉使用者指令的 Markdown 格式符號(圍欄標記、反引號、行首標題 # 與引用 >、
 * ** / ~~ / 成對 * / 非識別字邊界的 __ / _、連結語法),但保留指令文字本身:
 * 行內程式碼與圍欄內文、檔名/識別字底線(foo_bar.ts、__init__.py)、#180 / #ff0000 / C# 全部保留。
 */
export function stripUserMarkdown(raw: string): string {
  if (!raw) return '';
  let s = raw.replace(/\r\n/g, '\n');

  // 先把圍欄內文與行內程式碼內容抽成佔位符,避免底線、星號、# 等被誤刪
  const slots: string[] = [];
  const stash = (text: string) => `\uE000${slots.push(text) - 1}\uE001`;

  // 圍欄程式碼區塊:去掉圍欄行標記(```lang / ``` / ~~~),保留內文
  s = s.replace(/^[ \t]*(?:```+|~~~+)[^\n]*\n([\s\S]*?)^[ \t]*(?:```+|~~~+)[ \t]*$/gm, (_m, body: string) => stash(body));
  // 未閉合圍欄:只拿掉圍欄行
  s = s.replace(/^[ \t]*(?:```+|~~~+)[^\n]*$/gm, ' ');
  // 行內程式碼:去掉反引號,保留內容
  s = s.replace(/`([^`]+)`/g, (_m, body: string) => stash(body)).replace(/`/g, '');

  // 行首標題(# .. ###### 後面接空白)與引用(>)與清單星號(* )
  s = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  s = s.replace(/^[ \t]*(?:>[ \t]?)+/gm, '');
  s = s.replace(/^[ \t]*\*[ \t]+/gm, '');

  // Markdown 圖片與連結只保留文字
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  // 粗體 / 刪除線(保留 2**3 這種數字算式)
  s = s.replace(/(?<![A-Za-z0-9])\*\*|\*\*(?![A-Za-z0-9])/g, '');
  s = s.replace(/~~/g, '');

  // 成對底線粗斜體(僅在非英數底線邊界匹配,保留 foo_bar.ts / snake_case)
  s = s.replace(/(?<![A-Za-z0-9_])__(?=\S)([^_\n]*?\S)__(?![A-Za-z0-9_])/g, '$1');
  s = s.replace(/(?<![A-Za-z0-9_])_(?=\S)([^_\n]*?\S)_(?![A-Za-z0-9_])/g, '$1');

  // 成對單星斜體(不誤傷 *.ts 或 2 * 3)
  s = s.replace(/(?<![A-Za-z0-9_])\*(?=\S)([^\*\n]*?\S)\*(?![A-Za-z0-9_])/g, '$1');

  // 還原程式碼內容(保留原始字元,不含反引號/圍欄)
  s = s.replace(/\uE000(\d+)\uE001/g, (_m, idx: string) => slots[Number(idx)] ?? '');

  return s.replace(/\s+/g, ' ').trim();
}

export interface FeedEntry {
  text: string;
  ts: number;
  isAgent: boolean;
  codeOnly: boolean;
  /** 不是使用者打的指令(白板通知、其他節點交辦……)時的送出者;畫面顯示「送出者:」而不是「你:」。 */
  sender?: string;
}

const HAS_CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

// ===== 唯一允許整行刪除「含中文字」的規則(PR-E7 總原則)=====
// 1. 中括號 log 標籤(不誤傷 Markdown 連結 [文字](url))
const BRACKET_LOG_RE = /^\s*\[(?:test|info|warn|error|debug|client|log|system|tool)\](?:\s|$)/i;
// 2. 中文工具標籤
const CJK_TOOL_TAG_RE = /^\s*(?:工具輸出|工具呼叫|系統訊息)\s*[:：]/;
// 3. 同時含字母和數字的 git hash 開頭(不誤傷純數字 20261224 / 1234567 或純英文 deadbeef / facade)
const GIT_HASH_LINE_RE = /^\s*(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,12}\s+\S/;
// 結構性純括號行
const JSON_ONLY_BRACE_RE = /^\s*[{}[\]]\s*,?\s*$/;
// 工具狀態行(如「Bash · 執行 git push origin main」):執行後面含中文則視為對話保留(「Bash · 執行 這段我手動跑過了」)
const TOOL_STATUS_PREFIX_RE = /^\s*(?:Bash|Read|Write|Edit|MultiEdit|Grep|Glob|LS|WebFetch|WebSearch|NotebookEdit|Task)\s*·\s*執行\s+(.*)$/;

// ===== 僅在無中文字(!hasCjk)時套用的機器輸出／程式碼規則 =====
const SHELL_PROMPT_RE = /^\s*(?:\$\s+(?:git|npm|pnpm|yarn|node|npx|cd|ls|rm|cp|mv|mkdir|cat|echo|grep|rg|find|curl|wget|python|python3|pip|docker|ssh|chmod|chown|touch|make|cargo|go|tsc|vite)\b|PS\s+[A-Za-z]:[^\s>]*>\s+\S)/i;
const NPM_OUTPUT_RE = /^\s*(?:>\s+(?:[\w@./-]+@\d+\.\d+|(?:electron-)?vite\b|tsc\b|npm\b|pnpm\b|yarn\b|node\b)|✓\s+built\s+in\s+|✔\s+built\s+in\s+)/;
const GIT_OUTPUT_RE = /^\s*(?:On branch \S+|Changes not staged for commit:|Changes to be committed:|Untracked files:|nothing to commit,|(?:modified|deleted|new file|renamed):\s+\S+)/;
const DIFF_BARE_LINE_RE = /^[+-]\s{2,}\S/;
const PATH_LINE_RE = /^(?:[-*+]\s+|[AMDR?]{1,2}\s+)?(?:[A-Za-z]:\\|\/(?:[^/\s]+\/)+[^/\s]+\/?$|(?:\.{1,2}[/\\])?(?:[\w.\u4e00-\u9fff-]+[/\\])+[\w.\u4e00-\u9fff-]+\.\w+(?::\d+(?::\d+)?)?\s*$)/;
const MD_LINK_START_RE = /^\s*!?\[[^\]]+\]\([^)]*\)/;
const JSON_LINE_RE = /^\s*(?:[{}\]](?!$)|\{\s*$|^\s*\[\s*(?:\]|[{["'\d-]|true\b|false\b|null\b)|["'][\w.-]+["']\s*:)/;

// 收窄英文 log／錯誤／結果／stack 規則(不誤刪 Output:/Exit:/Error:/Result: 英文對話與 at least (mostly) done)
const STACK_LINE_RE = /^\s*at\s+[\w$.<>]+\s*\([^)]*(?::\d+(?::\d+)?|\bnative\b)\)/i;
const MACHINE_PREFIX_RE = /^\s*(?:(?:tool\s+output|tool\s+call|stdout|stderr|exit\s+code)\s*[:：=]|(?:typeerror|syntaxerror|referenceerror|rangeerror)\s*:|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})/i;
const ERROR_LINE_RE = /^\s*Error\s*:\s*(.*)$/i;
const ERROR_MACHINE_BODY_RE = /(?:\b[A-Z]{2,}(?:_[A-Z0-9]+)*\b|\d+\.\d+\.\d+\.\d+:\d+|[A-Za-z]:\\|\/[\w.-]+\/[\w.-]+)/;
const ERROR_JS_BODY_RE = /\b(?:cannot|undefined|is not a function|is not defined|unexpected token|enoent|econnrefused|etimedout|eperm|eacces)\b/i;
const RESULT_LINE_RE = /^\s*(?:Result|Output)\s*:\s*(.*)$/i;
const RESULT_MACHINE_BODY_RE = /(?:\b\d+\s+(?:passed|failed|skipped|errors?)\b|\bexit\s+code\b|^\s*\{)/i;
const EXIT_LINE_RE = /^\s*Exit\s*:\s*(?:\d+|code\s+\d+)\s*$/i;

// 箭頭函式／宣告／單行程式(HTML/CSS/Python/SQL)
const CODE_ARROW_RE = /(?:\([^)]*\)\s*=>|\b[a-z_$][\w$]*\s*=>\s*(?:[{("'`[]|[a-z_$][\w$]*\.[a-z_$]))/;
const CODE_DECL_RE = /^\s*(?:export\s+)?(?:default\s+|async\s+)?(?:(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*[:=]|function\s+[A-Za-z_$][\w$]*\s*\(|class\s+[A-Za-z_$][\w$]*\s*(?:extends|implements|\{)|import\s+(?:type\s+)?(?:[{*'"]|[A-Za-z_$][\w$]*\s+from\s+)|export\s+(?:\{|default\s|type\s|interface\s))/;
const SINGLE_LINE_CODE_RE = /^\s*(?:<[a-zA-Z][\w-]*(?:\s+[^>]*)?>.*<\/[a-zA-Z][\w-]*>\s*$|(?:[.#][a-zA-Z_][\w-]*|[a-zA-Z-]+)\s*\{[^}]*:\s*[^}]*\}\s*$|def\s+[A-Za-z_]\w*\s*\([^)]*\)\s*:\s*$|return\b(?:.*;\s*$|.*[()+\-*/'"])|(?:SELECT\s+(?:\*|[a-zA-Z_][\w., ]*)\s+FROM\s+[a-zA-Z_]\w*|INSERT\s+INTO\s+[a-zA-Z_]\w*|UPDATE\s+[a-zA-Z_]\w*\s+SET\s+|DELETE\s+FROM\s+[a-zA-Z_]\w*|CREATE\s+TABLE\s+[a-zA-Z_]\w*)\b(?:.*;\s*$|.*\s=\s*[\d'"?]))/;

function isWholeJson(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try { JSON.parse(t); return true; } catch { /* 不是合法 JSON,改走逐行過濾 */ }
  }
  return false;
}

function isMachineColonLine(trimmed: string): boolean {
  if (MACHINE_PREFIX_RE.test(trimmed) || STACK_LINE_RE.test(trimmed) || EXIT_LINE_RE.test(trimmed)) return true;
  const errM = ERROR_LINE_RE.exec(trimmed);
  if (errM) {
    const body = errM[1];
    if (ERROR_MACHINE_BODY_RE.test(body) || ERROR_JS_BODY_RE.test(body)) return true;
  }
  const resM = RESULT_LINE_RE.exec(trimmed);
  if (resM && RESULT_MACHINE_BODY_RE.test(resM[1])) return true;
  return false;
}

/**
 * 剔除程式碼區塊、行內程式碼、縮排程式碼、JSON、工具輸出、diff、路徑清單、log、系統訊息與 Markdown 符號,
 * 只保留適合顯示於動態牆卡片的對話文字。
 * 原則(PR-E7):含中文字的行除「中括號 log / 中文工具標籤 / 英數混雜 git hash」外一律不整行刪除。
 */
export function extractDialogue(raw: string): string {
  if (!raw) return '';
  let s = raw.replace(/\r\n/g, '\n');

  // 1. 移除圍欄程式碼區塊(```...``` 與 ~~~...~~~,含未閉合結尾)
  s = s.replace(/```[\s\S]*?```/g, '\n');
  s = s.replace(/```[\s\S]*$/g, '\n');
  s = s.replace(/~~~[\s\S]*?~~~/g, '\n');
  s = s.replace(/~~~[\s\S]*$/g, '\n');

  if (isWholeJson(s)) return '';

  // 2. 逐行過濾
  const outLines: string[] = [];
  let inDiff = false;
  let inHunk = false;
  for (const line of s.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inDiff && !inHunk) inDiff = false;
      else if (inHunk) { inHunk = false; }
      continue;
    }

    // 先算 hasCjk(PR-E7 總原則:位於所有行規則之前)
    const hasCjk = HAS_CJK_RE.test(trimmed);

    // 明確的 diff 區塊狀態機
    if (/^diff --git\s/.test(trimmed)) { inDiff = true; inHunk = false; continue; }
    if (inDiff) {
      if (/^@@\s/.test(trimmed)) { inHunk = true; continue; }
      if (/^(?:index [0-9a-f]+\.\.|---\s|(?:\+\+\+)\s|new file mode|deleted file mode|similarity index|rename (?:from|to))/.test(trimmed)) continue;
      if (inHunk && (line.startsWith('+') || line.startsWith('-') || line.startsWith(' '))) continue;
      if (inHunk && trimmed.startsWith('\\')) continue;
      inDiff = false;
      inHunk = false;
    }
    if (/^(?:@@\s*-?\d+|---\s+a\/|\+\+\+\s+b\/|index\s+[0-9a-f]{6,}\.\.)/.test(trimmed)) continue;
    // 結構性純括號行
    if (JSON_ONLY_BRACE_RE.test(trimmed)) continue;
    // 水平線
    if (/^[-*_]{3,}$/.test(trimmed)) continue;

    // 僅允許這三類規則整行刪除含中文字的行
    if (BRACKET_LOG_RE.test(trimmed)) continue;
    if (CJK_TOOL_TAG_RE.test(trimmed)) continue;
    if (GIT_HASH_LINE_RE.test(trimmed)) continue;

    // 工具狀態行(僅當「執行 」後方不含中文字時刪除,避免誤傷「Bash · 執行 這段我手動跑過了」)
    const tsM = TOOL_STATUS_PREFIX_RE.exec(trimmed);
    if (tsM && !HAS_CJK_RE.test(tsM[1])) continue;

    // 其餘整行剔除規則一律不碰含中文字的行
    if (!hasCjk) {
      if (line.startsWith('\t') || /^ {4,}/.test(line)) continue;
      if (DIFF_BARE_LINE_RE.test(trimmed)) continue;
      if (SHELL_PROMPT_RE.test(trimmed)) continue;
      if (NPM_OUTPUT_RE.test(trimmed)) continue;
      if (GIT_OUTPUT_RE.test(trimmed)) continue;
      if (!MD_LINK_START_RE.test(trimmed) && JSON_LINE_RE.test(trimmed)) continue;
      if (isMachineColonLine(trimmed)) continue;
      if (PATH_LINE_RE.test(trimmed)) continue;
    }

    // 3. 移除行內程式碼(連同內容;含中文行照樣執行),並清理留下的空括號與孤立標點
    const hadInlineCode = line.includes('`');
    let clean = line.replace(/`[^`]*`/g, ' ');
    clean = clean.replace(/`.*$/g, ' ');
    if (hadInlineCode) {
      for (let pass = 0; pass < 2; pass++) {
        clean = clean
          .replace(/\(\s*[,，、;；:：]*\s*\)|（\s*[,，、;；:：]*\s*）/g, ' ')
          .replace(/([(\uff08])\s*[,，、;；:：]+\s*/g, '$1')
          .replace(/\s*[,，、;；:：]+\s*([)\uff09])/g, '$1')
          .replace(/([(\uff08])\s+/g, '$1')
          .replace(/\s+([)\uff09])/g, '$1')
          .replace(/\s+([,，、;；:：。！？])/g, '$1');
      }
      clean = clean.replace(/,\s*,+/g, ',').replace(/，\s*，+/g, '，');
    }

    // 僅無中文字且語法明確為程式碼的行才整行剔除
    if (!HAS_CJK_RE.test(clean) && (CODE_ARROW_RE.test(clean) || CODE_DECL_RE.test(clean) || SINGLE_LINE_CODE_RE.test(clean))) continue;

    // 4. 移除 Markdown 符號與行內 JSON 括號內容(整行「{ 這是我的註記 }」類純中文註記僅移除括號保留文字)
    if (hasCjk && /^\s*\{[^{}:"]*\}\s*$/.test(clean)) {
      clean = clean.replace(/[{}]/g, ' ');
    } else {
      clean = clean.replace(/\{[^{}]*\}/g, ' ').replace(/[{}`]/g, ' ');
    }
    clean = clean
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*(?:>\s?)+/, '')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/^\s*\d+\.\s+/, '')
      .replace(/(\*\*|__|~~|\*)/g, '')
      .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '');

    clean = clean.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    outLines.push(clean);
  }

  return outLines.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 將單則訊息合併進既有動態牆紀錄(初次讀取與 onUpdate 共用):
 * - 顯示最新的對話訊息(不論 user 或 agent);使用者的指令比節點回覆新時,isAgent=false(畫面加「你:」前綴)。
 * - 剔除程式碼後為空的訊息不覆蓋既有對話(往前回溯);僅在完全沒有任何對話紀錄時標示「(僅程式碼)」。
 * - 時間戳完全相同時偏好節點回覆。
 */
export function mergeFeedEntry(
  cur: FeedEntry | null | undefined,
  msg: { role: string; text: string; ts: number; sender?: { name: string } },
): FeedEntry | null {
  const isAgent = msg.role === 'agent';
  const sender = isAgent ? null : (msg.sender ?? legacySender(msg.text));
  // 主控台加在開頭的說明(「(主控台:……)」)不是對話內容,拿掉再取摘要
  const cleaned = extractDialogue(sender ? msg.text.replace(LEAD_RE, '') : msg.text);
  if (!cleaned) {
    if (cur && !cur.codeOnly) return cur;
    if (cur && cur.codeOnly && cur.ts >= msg.ts) return cur;
    return { text: CODE_ONLY_LABEL, ts: msg.ts, isAgent: true, codeOnly: true };
  }
  if (cur && !cur.codeOnly) {
    if (msg.ts < cur.ts) return cur;
    if (msg.ts === cur.ts && cur.isAgent && !isAgent) return cur;
  }
  return { text: cleaned, ts: msg.ts, isAgent, codeOnly: false, ...(sender ? { sender: sender.name } : {}) };
}

/** 主控台加在指令開頭、整段用全形括號包住的說明。 */
const LEAD_RE = /^\(主控台(?:[^()]|\([^()]*\))*\)\s*/;

/**
 * 依序套用 mergeFeedEntry,取最新一則有對話文字的訊息(user 或 agent);
 * 若有訊息但全部僅含程式碼/工具輸出,回傳「(僅程式碼)」。
 */
export function pickLatestMessage(events: NexusEvent[]): FeedEntry | null {
  let best: FeedEntry | null = null;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.type !== 'message') continue;
    best = mergeFeedEntry(best, e);
  }
  return best;
}
