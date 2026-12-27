/**
 * 複製文字到剪貼簿,回傳有沒有成功。遠端頁面走 http(非安全環境)時沒有 navigator.clipboard,改用選取複製;
 * 選取複製要在使用者點擊的同一個呼叫裡做,所以沒有 API 時不能先 await。
 * host 是暫時放文字框的地方:放在按鈕旁邊,在對話框裡也選得到。
 */
export function copyText(text: string, host: HTMLElement = document.body): Promise<boolean> {
  const fallback = (): boolean => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.readOnly = true;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    host.appendChild(ta);
    try { ta.select(); return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
  };
  const api = navigator.clipboard;
  if (!api?.writeText) return Promise.resolve(fallback());
  return api.writeText(text).then(() => true, fallback);
}
