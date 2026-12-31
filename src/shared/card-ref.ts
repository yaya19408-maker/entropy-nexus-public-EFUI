/**
 * 選項回覆的最後一行帶著「選項卡訊息序號」,用來認出回覆的是哪張卡。
 * 紀錄與送給節點的文字保留這行;畫面顯示時拿掉。
 */
const CARD_REF = /\r?\n選項卡訊息序號：\d+\s*$/;

export const stripCardRef = (text: string): string => text.replace(CARD_REF, '');
/** 原文裡的序號行(含換行);沒有就是空字串。改排隊中的訊息時接回去。 */
export const cardRefOf = (text: string): string => CARD_REF.exec(text)?.[0] ?? '';
