import { useEffect, useState, type ReactNode } from 'react';
import type { AgentInfo, CompanionState, CompanionView } from '../../shared/types';
import { PORTRAIT_MODE_LABEL, type PortraitMode } from '../../shared/l2d';
import { AliasPanel } from './Alias';
import { BackendsPanel } from './Backends';
import { Help } from './Help';
import { InboxPanel } from './Inbox';
import { RemoteSettings } from './Remote';
import { VoicePanel } from './Voice';

/**
 * 頂部「⚙ 設定」抽屜(白板 #251 介面重製):原本散在頂部「?」、「顯示」、「⋯ 更多」、「語音」、「遠端」裡的設定,依頻率分成五個分頁。
 * 只是換位置:每個控制項的呼叫、顯示條件與原本相同。顯示與提示以外的分頁只有完整權限看得到(need-full)。
 */
export type SettingsTab = 'display' | 'exec' | 'voice' | 'remote' | 'integ';

const TABS: Array<{ id: SettingsTab; label: string; full: boolean }> = [
  { id: 'display', label: '顯示與提示', full: false },
  { id: 'exec', label: '執行與額度', full: true },
  { id: 'voice', label: '語音服務與播報', full: true },
  { id: 'remote', label: '遠端與觀察', full: true },
  { id: 'integ', label: '整合與後台', full: true },
];

/** 桌面助手職位狀態的說明(設定面板)。 */
const COMPANION_STATE: Record<CompanionState, string> = {
  off: '未允許連線', unassigned: '未指定節點', absent: '沒有偵測到 Hoshimi 桌面', companion_off: 'Hoshimi 的 AI 對話沒有開啟', actor_off: 'Hoshimi 的桌面角色沒有開啟', connected: '已連線',
};

export interface SettingsProps {
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  onClose: () => void;
  // 顯示與提示
  avatarsOn: boolean; onAvatars: () => void;
  portraitMode: PortraitMode; onPortrait: () => void;
  logOn: boolean; onLog: () => void;
  muted: boolean; onMuted: () => void;
  onKeys: () => void;
  blocksOn: boolean; onBlocks: () => void;
  /** 介面主題、關閉時縮到系統匣(摺疊區塊,內容由 App 提供)。 */
  appearance: ReactNode;
  // 執行與額度:上限、自動調度、排程、閒置休眠的摺疊區塊(內容由 App 提供)
  limits: ReactNode; simulated: boolean; autopilot: boolean;
  // 整合與後台
  companion: CompanionView | null; agents: AgentInfo[]; chiefId: string | null;
  cliAvailable: boolean; onCli: () => void;
}

export function SettingsDrawer(p: SettingsProps) {
  // 分頁切換時不卸載:看過的分頁留著、只是藏起來,打到一半的欄位(語音服務的指令與路徑、後台表單、別名、遠端配對名稱)不會不見
  const [seen, setSeen] = useState<Set<SettingsTab>>(() => new Set([p.tab]));
  useEffect(() => { setSeen(cur => (cur.has(p.tab) ? cur : new Set(cur).add(p.tab))); }, [p.tab]);
  const pane = (id: SettingsTab, body: () => ReactNode) => ((seen.has(id) || p.tab === id) ? <div className="d-pane" data-tab-pane={id} hidden={p.tab !== id}>{body()}</div> : null);
  const { companion } = p;
  return (
    <div className="topbar-pop settings-drawer" role="dialog" aria-label="設定">
      <div className="remote-head"><b>設定</b><span className="spacer" /><button className="ghost" onClick={p.onClose} aria-label="關閉">✕</button></div>
      <div className="drawer-tabs" role="tablist">
        {TABS.map(t => (
          <button key={t.id} role="tab" data-tab={t.id} aria-selected={p.tab === t.id} className={`ghost d-tab ${t.full ? 'need-full' : ''} ${p.tab === t.id ? 'on' : ''}`} onClick={() => p.onTab(t.id)}>{t.label}</button>
        ))}
      </div>
      <div className="drawer-body" data-pane={p.tab}>
        {pane('display', () => <>
          {p.appearance}
          <div className="pop-row">
            <button className={`ghost mute ${p.avatarsOn ? 'on' : ''}`} onClick={p.onAvatars} title="節點頭像顯示角色的 Q 版頭像(角色資料夾裡的 avatar.png);關閉時顯示名字的第一個字">{p.avatarsOn ? '頭像 開' : '頭像 關'}</button>
            <span className="set-label">節點頭像(Q 版)</span>
            <Help title="節點頭像">節點頭像顯示角色的 Q 版頭像;關閉時顯示名字的第一個字。</Help>
          </div>
          <div className="pop-row">
            <button className={`ghost mute portrait-mode ${p.portraitMode === 'off' ? '' : 'on'}`} data-mode={p.portraitMode} onClick={p.onPortrait} title="對話視窗與會議室左側的角色立繪;按一下依序切換 動態(自動)→ 靜態 → 關">立繪 {PORTRAIT_MODE_LABEL[p.portraitMode]}</button>
            <span className="set-label">對話視窗的角色立繪</span>
            <Help title="角色立繪">對話視窗與會議室左側的角色立繪,按鈕依序切換三段。動態(自動):角色資料夾有 l2d 模型時,目前開著的對話視窗或會議室的發言者播放動畫(同時只有一個),載入失敗時顯示靜態圖。靜態:只顯示圖檔。關:不顯示立繪;關閉時對話內容佔滿整個寬度。動態立繪的放法與 manifest.json 的寫法,見立繪資料夾裡的「L2D立繪匯入說明.md」(新增節點面板「角色」旁的「資料夾」按鈕會打開立繪資料夾)。</Help>
          </div>
          <div className="pop-row">
            <button className={`ghost mute ${p.logOn ? 'on' : ''}`} onClick={p.onLog} title="畫面下方的即時紀錄列(狀態變化、工具開始與結束)">{p.logOn ? '紀錄列 開' : '紀錄列 關'}</button>
            <span className="set-label">底部即時紀錄列</span>
            <Help title="即時紀錄列">畫面下方的即時紀錄列;關閉時不佔空間,紀錄照常保存,打開後看得到。</Help>
          </div>
          <div className="pop-row">
            <button className={`ghost mute ${p.muted ? '' : 'on'}`} onClick={p.onMuted} title="待授權與異常時的提示音">{p.muted ? '提示音 關' : '提示音 開'}</button>
            <span className="set-label">待授權與異常提示音</span>
            <Help title="提示音">節點進入待授權或異常時響一聲,其他狀態保持安靜。</Help>
          </div>
          <div className="pop-row">
            <button className={`ghost mute blocks-toggle ${p.blocksOn ? 'on' : ''}`} onClick={p.onBlocks} title="把回覆裡固定格式的選項與流程卡畫成元件;關閉後一律顯示原本的程式碼區塊">{p.blocksOn ? '回覆元件 開' : '回覆元件 關'}</button>
            <span className="set-label">選項與流程卡</span>
            <Help title="回覆元件">把回覆裡固定格式的選項與流程卡畫成元件;關閉時一律照一般 markdown 顯示。</Help>
          </div>
          <div className="pop-row">
            <button className="ghost mute keys-open" onClick={p.onKeys} title="顯示快捷鍵(F1)">快捷鍵</button>
            <span className="set-label">快捷鍵一覽(F1)</span>
          </div>
          <p className="remote-note">朗讀(語音播報)的開關在頂部的「語音」。</p>
        </>)}

        {pane('exec', () => <div className="need-full">
          {p.limits}
          {p.simulated && (
            <div className="set-row">
              <label className="toggle need-full" title="假資料節點在待命時自動收到指令">
                <input type="checkbox" checked={p.autopilot} onChange={e => void window.nexus.setAutopilot(e.target.checked)} />
                模擬自動運作
              </label>
            </div>
          )}
        </div>)}

        {pane('voice', () => <div className="need-full"><VoicePanel embedded onClose={p.onClose} /></div>)}

        {pane('remote', () => <div className="need-full"><RemoteSettings onClose={p.onClose} /></div>)}

        {pane('integ', () => <div className="need-full">
          {companion && window.nexus.setCompanionAllowed && window.nexus.setDesktopAssistant && <>
            <div className="remote-sub first">桌面助手({COMPANION_STATE[companion.state]}) <Help title="桌面助手">
              讓 Hoshimi 的桌面角色跟你指定的一個節點對話:桌面上打字或按住說話,節點的回覆顯示在桌面角色的對話視窗並由它念出來。預設關閉。
              要同時符合:這裡允許連線、指定了節點、Hoshimi 桌面正在執行而且開著 AI 對話與桌面角色。偵測不到 Hoshimi 桌面要連續 30 秒才停用。
              桌面助手不能同時是總管;節點刪除時自動解除。桌面上不能核准授權,需要核准時請到主控台處理(提示音照常)。
              啟用時主控台寫出只有你的帳號能讀的連線檔(本機資料夾的 companion.json),停用時刪除;每次啟用都換新的權杖。
            </Help></div>
            <div className="set-row">
              <label className="limit companion-allow" title="允許 Hoshimi 的桌面角色連到主控台的桌面助手。預設關閉。">
                <input type="checkbox" className="companion-allowed" checked={companion.allowed} onChange={e => void window.nexus.setCompanionAllowed?.(e.target.checked)?.catch(err => console.error('桌面助手設定失敗', err))} />
                <span>允許桌面角色連線</span>
              </label>
              <label className="limit companion-node" title="桌面上說的話送給這個節點;總管不能當桌面助手。">
                <span>桌面助手</span>
                <select className="companion-node-pick" value={companion.nodeId ?? ''} onChange={e => void window.nexus.setDesktopAssistant?.(e.target.value || null)?.catch(err => console.error('指定桌面助手失敗', err))}>
                  <option value="">(未指定)</option>
                  {p.agents.filter(a => !a.parentId && a.id !== p.chiefId).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            </div>
            {companion.allowed && !companion.serviceReady && <p className="remote-note warn">節點互相呼叫的工具服務沒有在聆聽,桌面助手無法啟用。</p>}
          </>}
          {typeof window.nexus.inboxState === 'function' && <InboxPanel agents={p.agents} chiefId={p.chiefId} />}
          {p.cliAvailable && <>
            <div className="remote-sub">AI CLI 的安裝與登入</div>
            <div className="set-row">
              <span className="remote-note">檢查三家 CLI 有沒有裝好;沒裝的可以一鍵執行官方安裝腳本,再開視窗自己登入。</span>
              <button className="ghost cli-open" onClick={p.onCli}>開啟安裝精靈</button>
            </div>
          </>}
          {typeof window.nexus.backendList === 'function' && <BackendsPanel />}
          <AliasPanel />
        </div>)}
      </div>
    </div>
  );
}
