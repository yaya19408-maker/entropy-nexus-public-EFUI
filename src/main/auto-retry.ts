import { isQuotaError } from './quota-resume';

/**
 * 暫時性連線／API 錯誤自動重試(純邏輯,供 core.ts 與單元測試共用)。
 * - 同一回合最多重試 MAX_AUTO_RETRIES 次,間隔遞增(預設 5s → 15s → 30s)。
 * - 不重試項目先判斷(額度/429、認證、授權被拒、內容政策、使用者中斷、休眠/關閉、無效請求等),
 *   再匹配明確的暫時性連線/API 錯誤;未知錯誤預設不重試。
 */

export const MAX_AUTO_RETRIES = 3;
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 30_000];

export interface RetryClassification {
  retryable: boolean;
  reason: string;
}

const NON_RETRYABLE_RULES: ReadonlyArray<{ reason: string; re: RegExp }> = [
  {
    reason: 'quota',
    re: /(^|\b)429(\b|$)|too many requests|rate[ _-]?limit|billing|insufficient[ _-]?credits|credit balance|payment required|\b402\b/i,
  },
  {
    reason: 'auth',
    re: /\b(401|403)\b|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|api[ _-]?key.*(invalid|expired|missing)|authentication[ _-]?(error|fail)|not authenticated|unauthenticated|login required|please (log|sign) in|oauth[ _-]?(error|fail|expired|invalid|token)|invalid[ _-]?grant|token expired|credential|expired token|permission[ _-]?(denied|error)|access denied|自動拒絕了|授權被拒|使用者拒絕|拒絕執行|denied by user/i,
  },
  {
    reason: 'policy',
    re: /content[ _-]?(policy|filter|moderation)|safety[ _-]?(filter|policy|system|check)|policy violation|blocked by.*(policy|safety|filter)|harmful content|prohibited|refus(al|ed)|agent 拒絕繼續|無法協助|違反.*政策|內容政策/i,
  },
  {
    reason: 'aborted_or_state',
    re: /已中斷|使用者中斷|interrupt(ed)?|aborted by user|user cancel|cancelled|canceled|節點休眠|節點已終止|節點關閉|session.*(not found|expired|missing|closed)|不支援接回舊對話|分支失敗/i,
  },
  {
    reason: 'invalid_request',
    re: /context[ _-]?limit|context window|maximum context|max_tokens|max_turn_requests|達到 token 上限|達到單回合的請求上限|invalid[ _-]?request|bad request|\b(400|404)\b|model[ _-]?not[ _-]?found|unsupported model/i,
  },
];

const RETRYABLE_RULES: ReadonlyArray<{ reason: string; re: RegExp }> = [
  {
    reason: 'network',
    re: /ENOTFOUND|EAI_AGAIN|EAI_FAIL|ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|ESOCKETTIMEDOUT|EHOSTUNREACH|ENETUNREACH|getaddrinfo|\bdns\b|could not resolve|no such host|socket hang up|connection (reset|refused|closed|dropped|lost|aborted|terminated|failed)|broken pipe|network (error|is unreachable|change|timeout)|unexpected eof|\beof\b|fetch failed|request failed|transport error|stream (ended|closed|broken|disconnected|reset|error)|tls handshake timeout|handshake timeout|ssl.*timeout|remote end closed|server closed|http2.*(goaway|stream|error)|\bgoaway\b|dial tcp|read tcp|write tcp|i\/o timeout|client\.timeout|context deadline exceeded|timed? ?out|timeout|unreachable/i,
  },
  {
    reason: 'api_5xx',
    re: /(^|[^\d])(500|502|503|504|520|521|522|523|524|529)([^\d]|$)|internal server error|bad gateway|service unavailable|gateway timeout|overloaded|server is busy|temporarily unavailable|upstream (error|timeout|connect)|api[ _-]?error|server[ _-]?error|backend error|try again later|please retry|transient/i,
  },
];

/** 判斷錯誤訊息是否為可自動重試的暫時性連線／API 錯誤。 */
export function classifyRetryError(message: string | undefined | null): RetryClassification {
  const msg = (message ?? '').trim();
  if (!msg) return { retryable: false, reason: 'empty' };
  if (isQuotaError(msg)) return { retryable: false, reason: 'quota' };
  for (const rule of NON_RETRYABLE_RULES) {
    if (rule.re.test(msg)) return { retryable: false, reason: rule.reason };
  }
  for (const rule of RETRYABLE_RULES) {
    if (rule.re.test(msg)) return { retryable: true, reason: rule.reason };
  }
  return { retryable: false, reason: 'unknown' };
}

/** 壓成單行短摘要,供對話說明與通知使用。 */
export function shortRetryError(message: string | undefined | null, max = 180): string {
  const s = (message ?? '').replace(/\s+/g, ' ').trim();
  return (s || '未知錯誤').slice(0, max);
}

/** 解析測試覆寫的重試間隔(毫秒,逗號分隔);無效時退回預設值。 */
export function parseRetryDelays(raw: string | undefined | null): number[] {
  if (!raw?.trim()) return [...DEFAULT_RETRY_DELAYS_MS];
  const nums = raw.split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n) && n >= 1);
  return nums.length ? nums : [...DEFAULT_RETRY_DELAYS_MS];
}

/** 送給節點續做的簡短指令(不重送原指令,避免重複做完的動作)。 */
export function autoRetryPrompt(attempt: number, max = MAX_AUTO_RETRIES): string {
  return `(主控台:上一個回合因暫時性的連線或 API 錯誤中斷,這是第 ${attempt} / ${max} 次自動重試。這不是使用者的新指令。)請從剛才中斷的地方接著做;已經完成的步驟不要重複執行,若其實已經完成,簡短回報結果即可。`;
}

/** 3 次自動重試皆失敗時給總管的通知內容(含節點名稱、工作目錄、最後錯誤摘要)。 */
export function retryExhaustedMessage(agentName: string, cwd: string, lastError: string, max = MAX_AUTO_RETRIES): string {
  return `節點「${agentName}」連續 ${max} 次自動重試仍因連線／API 錯誤失敗,請親自查看。\n- 工作目錄:${cwd}\n- 最後錯誤:${shortRetryError(lastError, 200)}`;
}
