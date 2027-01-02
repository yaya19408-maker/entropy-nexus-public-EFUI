import type { SpeechSource, TaskFrom } from './types';

/**
 * 訊息分層:不是使用者打的指令(白板通知、節點回報、其他節點交辦、排程……)在動態牆與對話裡標出是誰送的,
 * 不顯示成「你:」。notice 表示只是通知(白板更新通知、節點回報),那個回合不算成任務。
 */
export interface MessageSender {
  name: string;
  notice?: boolean;
}

const SOURCE_NAME: Partial<Record<SpeechSource, string>> = {
  archive: '主控台', case: '判例', draft: '記憶草稿', flow: '協作流程', board: '白板', schedule: '排程喚醒', interop: '其他節點', inbox: '外部回報',
};

/** 只是通知、不算任務的回合:總管收到的白板更新通知(白板送的、沒帶項目),以及節點回報(含通話中沒送出的通知)。 */
export function isNoticeFrom(source: SpeechSource | undefined, from: TaskFrom | undefined): boolean {
  if (!from) return false;
  if (from.id === 'report') return true;
  return source === 'board' && from.id === 'board' && !from.board;
}

/** 使用者自己送的(桌面、遠端、手機通話、模擬自動運作)回傳 null;其他回傳顯示用的送出者。 */
export function senderOf(source: SpeechSource, from?: TaskFrom): MessageSender | null {
  if (source === 'desktop' || source === 'remote' || source === 'call' || source === 'autopilot') return null;
  if (isNoticeFrom(source, from)) return { name: from?.id === 'report' ? '節點回報' : '白板通知', notice: true };
  if (from?.resume) return { name: '額度恢復' };
  if (from?.meeting) return { name: '會議' };
  return { name: from?.name || SOURCE_NAME[source] || '主控台' };
}

/** 舊紀錄沒有 sender 欄位:依主控台加在指令開頭的說明判斷。 */
const NODE_HEAD_RE = /^\(主控台:這則指令來自節點「([^」]{1,40})」/;
export function legacySender(text: string): MessageSender | null {
  if (!text.startsWith('(主控台')) return null;
  const node = NODE_HEAD_RE.exec(text);
  if (node) return { name: node[1] };
  if (text.startsWith('(主控台:白板更新通知')) return { name: '白板通知', notice: true };
  if (text.startsWith('(主控台:節點回報')) return { name: '節點回報', notice: true };
  if (text.startsWith('(主控台:這是一場由節點')) return { name: '會議' };
  return { name: '主控台' };
}

/** 解析訊息的送出者:新紀錄明確寫了 sender(使用者自己送的為 null)就直接用;舊紀錄沒有這個欄位(undefined)才退回 legacySender。 */
export function resolveSender(msg: { text: string; sender?: MessageSender | null }): MessageSender | null {
  return msg.sender !== undefined ? msg.sender : legacySender(msg.text);
}
