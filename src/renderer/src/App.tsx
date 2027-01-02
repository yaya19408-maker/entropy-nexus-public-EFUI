import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  backendLabel, STATE_LABEL, systemVoiceAllowed, type AgentInfo, type AgentState, type Backend, type BackendUsage, type CallView, type ChiefHandoffRecord, type Capability, type ContinuableNode, type CompanionView, type DirInfo, type DispatchEntry, type LinkInfo, type MeetingView, type NexusEvent, type ObservedSession, type PermissionMode, type TaskInfo,
} from '../../shared/types';
import { CliSetup } from './CliSetup';
import { SettingsDrawer, type SettingsTab } from './Settings';
import type { DashboardData } from '../../shared/dashboard';
import type { FlowRunView } from '../../shared/flow';
import { isNoticeFrom, resolveSender } from '../../shared/sender';
import { Dashboard, DashboardFull } from './Dashboard';
import { HoverCard } from './Hover';
import { VoiceQuick } from './Voice';
import { OldSessions } from './OldSessions';
import { PersonaEditor } from './PersonaEditor';
import { RemoteQuick } from './Remote';
import { Review } from './Review';
import { History } from './History';
import { TaskPanel } from './Tasks';
import { TodoSection } from './TodoSection';
import { FlowApply, FlowDetail } from './Flow';
import { Dialog, MeetingDialog } from './Dialog';
import { AgyAllowEditor } from './AgyAllow';
import { BoardDrawer, BoardFull, BoardSide, SideTabs, boardAvailable, useBoard } from './TaskBoard';
import { ScheduleContext, SchedulePanel, scheduleAvailable, useSchedules } from './Schedule';
import { OverviewPage, overviewAvailable } from './Overview';
import { Ring } from './Ring';
import { DialogRail } from './Rail';
import { ThemeToggle } from './ThemeToggle';
import { ThemePackSwitch } from './ThemePackSwitch';
import { startLiquidGlass, type GlassTarget } from './liquid-glass';
import { RosterModal, groupSiblingsOf } from './RosterModal';
import { sortSiblingsByState } from './roster-logic';
import { applyThemePack, getActiveThemePack, subscribeThemePack, toThemePack } from './theme-pack';
import { setDialogBlocksOn, useDialogBlocksOn } from './dialog-blocks-pref';
import { chime, enqueueSpeech, initSpeech, isMuted, setMuted, setSpeechSystemFallback, stopSpeaking } from './sound';
import { backendColorNum, registerCaps, hex } from './theme';
import { setPortraitMode, usePortraitMode } from './portrait-mode';
import { nextPortraitMode } from '../../shared/l2d';
import { AvatarBadge } from './AvatarBadge';
import { Boot, shouldBoot } from './Boot';
import { StageBackdrop } from './StageBackdrop';
import { BrandLogo } from './BrandLogo';
import { CODE_ONLY_LABEL, extractDialogue, stripUserMarkdown } from './feed-text';
import { TrayQuota } from './QuotaRing';
import { QuotaToast, useQuotaRefill } from './QuotaToast';
import { nextResetMs, quotaGroups } from './quota';

const MAX_EVENTS = 80;
// Alt+N 依序跳到需要你的節點:待授權的排最前面
const ATTENTION: Record<AgentState, number> = { awaiting: 0, error: 1, lost: 1, working: 2, planning: 2, idle: 3, sleeping: 4 };

/** 瀏覽器版的遠端裝置可能不是完整權限(操作或唯讀);桌面視窗一律是完整。 */
const fullAccess = !window.nexus.access || window.nexus.access.role === 'full';
/** 協作流程只在桌面畫面提供:瀏覽器版的 window.nexus 沒有流程的方法(完整角色的遠端裝置仍會收到流程更新,不能因此顯示流程介面)。 */
const flowsAvailable = typeof window.nexus.flowStart === 'function';

/** 畫面保留的流程:未結束的全部留著,已結束的只留最近 50 筆(主行程仍有完整紀錄)。 */
function capFlows(list: FlowRunView[]): FlowRunView[] {
  const done = list.filter(r => r.status === 'halted' || r.status === 'stopped' || r.status === 'completed');
  if (done.length <= 50) return list;
  const keep = new Set(done.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50).map(r => r.id));
  return list.filter(r => !(r.status === 'halted' || r.status === 'stopped' || r.status === 'completed') || keep.has(r.id));
}

/** 流程詳情裡有正在輸入或還沒送出的內容(手動補報表單、裁示欄、提交訊息):Esc 不要關掉詳情。 */
function flowPanelBusy(): boolean {
  const panel = document.querySelector('.flow-detail');
  if (!panel) return false;
  const active = document.activeElement;
  if (active && panel.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return true;
  if (panel.querySelector('.flow-manual, .flow-force, .flow-reassign')) return true;
  return [...panel.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[type="text"], input:not([type])')].some(x => x.value.trim() !== '');
}

/** 頂部列在窄視窗用的短名稱 */
const CHIP_SHORT: Partial<Record<Backend, string>> = { claude: 'Claude', codex: 'Codex', antigravity: 'Agy' };

function LimitSection({ id, title, status, active, num, open, onToggle, children }: {
  id: string;
  title: string;
  status: string;
  active?: boolean;
  num?: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const panelId = `limit-sec-${id}`;
  return (
    <section className={`lim-sec ${open ? 'open' : ''}`} data-limit-sec={id}>
      <button type="button" className="lim-head" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        <span className="lim-title">{title}</span>
        <span className={`lim-val ${active ? 'on' : ''} ${num ? 'num' : ''}`}>{status}</span>
        <svg className="lim-chev" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" />
        </svg>
      </button>
      <div className="lim-body" id={panelId} aria-hidden={!open}>
        <div className="lim-body-inner">{children}</div>
      </div>
    </section>
  );
}

/** AQ 主題套 Liquid Glass 的面板：只挑外層大塊玻璃，內層卡片不重疊 backdrop-filter。 */
const AQ_GLASS_TARGETS: GlassTarget[] = [
  { selector: '.shell .ops > .dash', options: { band: 26, strength: 1.2, after: 'blur(4px) contrast(1.08) brightness(1.05) saturate(150%)' } },
  { selector: '.shell .rv2-feed', options: { band: 28, strength: 1.2, after: 'blur(10px) contrast(1.05) saturate(160%)' } },
];

/** 維多利亞港的對話視窗掛在 .shell 上、疊在作業區之上;變更與歷史也要掛到同一層才看得到。其他主題留在原位。 */
const aboveDialog = (panel: ReactElement) => {
  const host = document.documentElement.dataset.themePack === 'vh' ? document.querySelector('.shell') : null;
  return host ? createPortal(panel, host, 'above-dialog') : panel;
};

export function App() {
  const [boot, setBoot] = useState(shouldBoot);
  const [themePack, setThemePack] = useState(getActiveThemePack);
  const [bootOpaque, setBootOpaque] = useState(shouldBoot);
  const [showRoster, setShowRoster] = useState(false);
  const [vhFromRoster, setVhFromRoster] = useState(false);
  const [vhPausedCard, setVhPausedCard] = useState<{ agentId: string; persona?: string } | null>(null);
  // VH 封面上的簡介要記是哪個節點的:從圓環、任務欄、快捷鍵換節點時才不會沿用上一個
  const [vhDialogPersonaOf, setVhDialogPersonaOf] = useState({ id: '', text: '' });
  const [vhDialogSiblings, setVhDialogSiblings] = useState<AgentInfo[]>([]);
  useEffect(() => subscribeThemePack(p => { setThemePack(p); }), []);
  // AQ 主題：面板邊緣的 Liquid Glass 折射（只在 Chromium 生效，其他環境維持 CSS 毛玻璃）
  useEffect(() => {
    if (themePack !== 'aq') return;
    return startLiquidGlass(document.body, AQ_GLASS_TARGETS);
  }, [themePack]);
  const endBootOpaque = useCallback(() => setBootOpaque(false), []);
  const endBoot = useCallback(() => { setBootOpaque(false); setBoot(false); }, []);
  const [agents, setAgents] = useState<Record<string, AgentInfo>>({});
  const [events, setEvents] = useState<NexusEvent[]>([]);
  const [caps, setCaps] = useState<Capability[]>([]);
  // CLI 安裝精靈(白板 #245):第一次開啟時自動跳出;只在主控台那台電腦的桌面畫面
  const [cliOpen, setCliOpen] = useState(false);
  // 遠端的瀏覽器版沒有這組方法
  const cliAvailable = typeof (window.nexus as { cliSetup?: unknown }).cliSetup === 'function';
  useEffect(() => { void window.nexus.cliSetup?.().then(v => { if (v.firstRun) setCliOpen(true); }).catch(() => {}); }, []);
  const [autopilot, setAutopilot] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const vhDialogPersona = vhDialogPersonaOf.id === selectedId ? vhDialogPersonaOf.text : '';
  // 對話視窗:展開到佔滿作業區(設定會記住)、關閉時先播退出動效再拿掉、從另一個節點切過來時換一種進場
  const [dlgFull, setDlgFull] = useState(() => localStorage.getItem('nexus.dlgFull') === '1');
  const [dlgResizing, setDlgResizing] = useState(false);
  const [dlgClosing, setDlgClosing] = useState(false);
  const resizeT = useRef<number | undefined>(undefined);
  const closeT = useRef<number | undefined>(undefined);
  const toggleDlgFull = () => {
    setDlgFull(v => { localStorage.setItem('nexus.dlgFull', v ? '0' : '1'); return !v; });
    setDlgResizing(true);
    window.clearTimeout(resizeT.current);
    resizeT.current = window.setTimeout(() => setDlgResizing(false), 460);
  };
  const closeDialog = () => {
    if (dlgClosing) return;
    if (themePack === 'vh') {
      setSelectedId(null);
      setVhPausedCard(null);
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setSelectedId(null); return; }
    setDlgClosing(true);
    window.clearTimeout(closeT.current);
    closeT.current = window.setTimeout(() => { setDlgClosing(false); setSelectedId(null); }, 240);
  };
  const [prevSel, setPrevSel] = useState<string | null>(null);
  const [dlgSwap, setDlgSwap] = useState(false);
  if (selectedId !== prevSel) { setDlgSwap(prevSel !== null && selectedId !== null); setPrevSel(selectedId); if (dlgClosing && selectedId) { window.clearTimeout(closeT.current); setDlgClosing(false); } }
  const [adding, setAdding] = useState(false);
  /** 新增節點面板是不是從總管區塊的「+」打開的(新增後指定為總管,也可以直接指定現有節點)。 */
  const [addingChief, setAddingChief] = useState(false);
  const [chiefId, setChiefId] = useState<string | null>(null);
  /** 桌面助手(只有桌面畫面的快照有;瀏覽器版是 null,不顯示設定)。 */
  const [companion, setCompanion] = useState<CompanionView | null>(null);
  /** 主面板節點的排列順序(白板 #180)。 */
  const [nodeOrder, setNodeOrder] = useState<string[]>([]);
  const nodeOrderRef = useRef<string[]>([]);
  nodeOrderRef.current = nodeOrder;
  const saveNodeOrder = useCallback((ids: string[]) => {
    const prev = nodeOrderRef.current;
    setNodeOrder(ids);
    void window.nexus.setNodeOrder(ids).catch(e => {
      console.error('節點順序存不進去', e);
      setNodeOrder(prev);
    });
  }, []);
  const [call, setCall] = useState<CallView | null>(null);
  const [links, setLinks] = useState<LinkInfo[]>([]);
  // 進行中的會議(主面板的會議室虛擬節點)、打開旁聽的會議室,以及它散會時最後的樣子(顯示「會議已結束」後關閉)
  const [meetings, setMeetings] = useState<MeetingView[]>([]);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [roomEnded, setRoomEnded] = useState<MeetingView | null>(null);
  const roomLast = useRef<MeetingView | null>(null);
  const [dispatches, setDispatches] = useState<DispatchEntry[]>([]);
  const [maxActive, setMaxActive] = useState(4);
  const [quotaStop, setQuotaStop] = useState(0);
  const [quotaResume, setQuotaResume] = useState(false);
  const [autoTag, setAutoTag] = useState(false);
  const closeToTrayAvailable = typeof window.nexus.getCloseToTray === 'function';
  const [closeToTray, setCloseToTray] = useState(false);
  useEffect(() => { if (!closeToTrayAvailable) return; void window.nexus.getCloseToTray?.().then(v => setCloseToTray(Boolean(v))).catch(() => {}); }, [closeToTrayAvailable]);
  const [quotaShift, setQuotaShift] = useState(20);
  const [chiefHandoffs, setChiefHandoffs] = useState<ChiefHandoffRecord[]>([]);
  // 自動調度門檻的輸入草稿:失焦或按 Enter 才送,清空不送(驗收第 5 項;0 代表關閉,不能因為清空就關掉)
  const [shiftDraft, setShiftDraft] = useState<string | null>(null);
  const commitShiftDraft = (value: string) => { setShiftDraft(null); const n = Number(value); if (value.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 100 && n !== quotaShift) void window.nexus.setQuotaShift(n); };
  const [idleSleep, setIdleSleep] = useState({ on: false, minutes: 60 });
  // 分鐘數輸入用本地草稿:打字過程不夾限,失焦或按 Enter 才送出(核心會夾到 15 以上)
  const [idleDraft, setIdleDraft] = useState<string | null>(null);
  // 讀欄位當下的值(輸入後馬上離開欄位時 idleDraft 可能還沒更新);和目前設定相同就不送
  const commitIdleDraft = (value: string) => { setIdleDraft(null); const n = Math.round(Number(value)); if (value.trim() !== '' && Number.isFinite(n) && n !== idleSleep.minutes) void window.nexus.setIdleSleep({ minutes: n }); };
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [usage, setUsage] = useState<Partial<Record<Backend, BackendUsage>>>({});
  const [reviewId, setReviewId] = useState<string | null>(null);
  // git 歷史視窗(#247):哪個節點的工作目錄
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  // 頂部列的浮動面板(白板 #251):「語音」「遠端」的快速面板,同時只開一個;「⚙ 設定」抽屜記得上次的分頁
  const [topPop, setTopPop] = useState<'voice' | 'remote' | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const lastTab = useRef<SettingsTab>('display');
  const openSettings = (tab: SettingsTab) => { lastTab.current = tab; setTopPop(null); setSettingsTab(tab); };
  // 快速面板蓋在設定抽屜上面,不關抽屜(抽屜裡打到一半的內容留著)
  const togglePop = (pop: 'voice' | 'remote') => setTopPop(cur => (cur === pop ? null : pop));
  useEffect(() => { if (!settingsTab) setOpenLimitSec(null); }, [settingsTab]);
  const [openLimitSec, setOpenLimitSec] = useState<string | null>(null);
  const toggleLimitSec = (id: string) => setOpenLimitSec(cur => (cur === id ? null : id));
  // 頂部列的「更多」選單:視窗窄的時候,較少用的按鈕收進這裡(寬度夠時這些按鈕直接排在頂部列,見 styles.css)
  const [showMore, setShowMore] = useState(false);
  const [buildInfo, setBuildInfo] = useState<{ version: string; build: number | null; commit: string | null } | null>(null);
  useEffect(() => { void window.nexus.buildInfo?.().then(b => setBuildInfo(b)).catch(() => {}); }, []);
  const moreRef = useRef<HTMLDivElement>(null);
  const [observed, setObserved] = useState<Record<string, ObservedSession>>({});
  // 總覽儀表:需要資料庫才算得出來的部分(預算、花費、任務統計)由主行程推送;showDash 是完整內容有沒有展開
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [showDash, setShowDash] = useState(false);
  // 側邊面板(排程、語音、遠端、上限說明、快捷鍵、顯示、總覽展開)一次只開一個:開新的就收起舊的
  const prevSheets = useRef<Record<string, boolean>>({});
  // Windows 的視窗按鈕(最小化、最大化、關閉)疊在命令列右端:量出它們佔的寬度,命令列右邊留出這段
  useEffect(() => {
    const wco = (navigator as Navigator & { windowControlsOverlay?: EventTarget & { visible: boolean; getTitlebarAreaRect: () => DOMRect } }).windowControlsOverlay;
    const set = () => {
      const fake = Number(localStorage.getItem('nexus.fakeWco') || 0);
      const r = wco?.visible ? wco.getTitlebarAreaRect() : null;
      const px = r && r.width > 0 ? Math.max(0, window.innerWidth - (r.x + r.width)) : fake;
      document.documentElement.style.setProperty('--wco', `${Math.round(px)}px`);
    };
    set();
    wco?.addEventListener('geometrychange', set);
    window.addEventListener('resize', set);
    return () => { wco?.removeEventListener('geometrychange', set); window.removeEventListener('resize', set); };
  }, []);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  // 協作流程(M4):只有桌面畫面的快照附上 flows;null 表示這個畫面沒有流程功能(遠端或功能沒啟用),不顯示流程的操作
  const [flows, setFlows] = useState<FlowRunView[] | null>(null);
  const [flowOpen, setFlowOpen] = useState<string | null>(null);
  const [flowApply, setFlowApply] = useState(false);
  const [muted, setMutedState] = useState(isMuted());
  // 主面板的節點頭像顯示角色的 Q 版頭像(角色資料夾裡有 avatar 圖檔時);預設開啟,設定會記住
  const [avatarsOn, setAvatarsOn] = useState(() => localStorage.getItem('nexus.avatars') !== '0');
  const blocksOn = useDialogBlocksOn();
  // 畫面下方的即時紀錄列:預設開啟,設定會記住。關閉時事件照收進 eventsRef(不遺失),但不更新 state、不重繪,打開時再一次補上
  const [logOn, setLogOn] = useState(() => localStorage.getItem('nexus.log') !== '0');
  // 標籤篩選(動態牆與任務面板共用):專案簡稱或完整標籤;空字串不篩。只在這次開啟期間有效,每次開啟都顯示全部
  const [tagFilter, setTagFilter] = useState('');
  // 對話視窗(與會議室)左側的立繪:關/靜態/動態(自動),預設動態,設定會記住(portrait-mode.ts)。關閉時對話內容佔滿整個寬度
  const portraitMode = usePortraitMode();
  const logOnRef = useRef(logOn);
  const eventsRef = useRef<NexusEvent[]>([]);
  const toggleLog = () => {
    const next = !logOn;
    localStorage.setItem('nexus.log', next ? '1' : '0');
    logOnRef.current = next;
    setLogOn(next);
    if (next) setEvents(eventsRef.current);
  };
  // 三個可收合托盤（總覽、右側任務欄、下方紀錄）：各自獨立記憶
  const [trayTop, setTrayTop] = useState(() => localStorage.getItem('nexus.tray.top') !== '0');
  const [traySide, setTraySide] = useState(() => localStorage.getItem('nexus.tray.side') !== '0');
  const [trayLog, setTrayLog] = useState(() => localStorage.getItem('nexus.tray.log') !== '0');
  const toggleTrayTop = useCallback(() => {
    setTrayTop(v => { localStorage.setItem('nexus.tray.top', v ? '0' : '1'); return !v; });
  }, []);
  const toggleTraySide = useCallback(() => {
    setTraySide(v => { localStorage.setItem('nexus.tray.side', v ? '0' : '1'); return !v; });
  }, []);
  const toggleTrayLog = useCallback(() => {
    setTrayLog(v => { localStorage.setItem('nexus.tray.log', v ? '0' : '1'); return !v; });
  }, []);
  const openAdd = useCallback((chief = false) => {
    setTraySide(true);
    localStorage.setItem('nexus.tray.side', '1');
    setAddingChief(chief);
    setAdding(true);
    // 新增節點表單和頂部的側邊面板不疊在一起:打開表單時收起面板(排程有自己的關閉方式)
    setTopPop(null); setSettingsTab(null); setShowKeys(false); setShowMore(false);
  }, []);
  const opsRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLElement>(null);
  const [winSize, setWinSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [trayBase, setTrayBase] = useState<Record<string, number>>(() => {
    try { const raw = JSON.parse(localStorage.getItem('nexus.tray.base') || '{}'); return raw && typeof raw === 'object' ? raw : {}; } catch { return {}; }
  });
  const trayRef = useRef({ top: trayTop, side: traySide, log: trayLog, logOn });
  trayRef.current = { top: trayTop, side: traySide, log: trayLog, logOn };
  useEffect(() => {
    const onWin = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onWin);
    return () => window.removeEventListener('resize', onWin);
  }, []);
  useEffect(() => {
    if (boot) return;
    const t = window.setTimeout(() => {
      const w = window.innerWidth, h = window.innerHeight;
      const tb = h <= 760 ? 'top_s' : 'top_t';
      const lb = h <= 760 ? 'log_s' : 'log_t';
      const sb = w <= 1240 ? 'side_n' : 'side_w';
      const updates: Record<string, number> = {};
      if (trayRef.current.top) {
        const el = opsRef.current?.querySelector<HTMLElement>('.dash');
        if (el) {
          const cs = getComputedStyle(el);
          const tot = Math.round(el.getBoundingClientRect().height + parseFloat(cs.marginTop || '0') + parseFloat(cs.marginBottom || '0'));
          if (tot > 48) updates[tb] = tot;
        }
      }
      if (trayRef.current.log && trayRef.current.logOn && logRef.current) {
        const tot = Math.round(logRef.current.getBoundingClientRect().height);
        if (tot > 40) updates[lb] = tot;
      }
      if (trayRef.current.side && sideRef.current) {
        const tot = Math.round(sideRef.current.getBoundingClientRect().width);
        if (tot >= 260) updates[sb] = tot;
      }
      if (Object.keys(updates).length) {
        setTrayBase(prev => {
          let changed = false;
          const next = { ...prev };
          for (const [k, v] of Object.entries(updates)) {
            if (Math.abs((prev[k] ?? 0) - v) >= 2) { next[k] = v; changed = true; }
          }
          if (!changed) return prev;
          try { localStorage.setItem('nexus.tray.base', JSON.stringify(next)); } catch {}
          return next;
        });
      }
    }, 380);
    return () => window.clearTimeout(t);
  }, [boot, trayTop, traySide, trayLog, logOn, winSize.w, winSize.h, events.length]);
  const stageBaseline = useMemo(() => {
    const shortH = winSize.h <= 760;
    const narrowW = winSize.w <= 1240;
    const topH = trayBase[shortH ? 'top_s' : 'top_t'] ?? (shortH ? 118 : 134);
    const logH = logOn ? (trayBase[shortH ? 'log_s' : 'log_t'] ?? (shortH ? 78 : 112)) : 0;
    const sideW = trayBase[narrowW ? 'side_n' : 'side_w'] ?? (narrowW ? 300 : 340);
    return { w: Math.max(1, winSize.w - sideW), h: Math.max(1, winSize.h - 56 - topH - logH) };
  }, [winSize.w, winSize.h, trayBase, logOn]);
  const [speaking, setSpeaking] = useState(false);
  // 總任務白板(只有桌面畫面):右側欄停在哪個分頁、大白板有沒有展開
  const sched = useSchedules();
  const board = useBoard(Object.values(agents).filter(a => !a.parentId).map(a => `${a.id}|${a.cwd}`).sort().join(','));
  const [sideTab, setSideTab] = useState<'tasks' | 'board'>('tasks');
  const [boardFull, setBoardFull] = useState(false);
  const [showOverview, setShowOverview] = useState(false);
  // 語音播報播之前要用最新的節點狀態確認:授權或提問還在等、故障還沒恢復
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  // 已經處理掉的授權與提問。播報通知可能比節點狀態的更新先到,所以用「是否已處理」判斷,不看畫面上的狀態
  const resolvedRef = useRef(new Set<string>());

  // 語音播報(Phase 2a):主行程判斷什麼時候該念、算好摘要,這裡排隊播放
  useEffect(() => {
    void window.nexus.speechSettings().then(r => setSpeechSystemFallback(systemVoiceAllowed(r.settings))).catch(() => {});
    initSpeech({
      onChange: setSpeaking,
      isPending: n => {
        const a = agentsRef.current[n.agentId];
        if (n.kind === 'approval' || n.kind === 'question') return !resolvedRef.current.has(n.requestId) && (!a || a.state !== 'sleeping');
        // 故障:剛發生的照念;排了一陣子才輪到的,節點已經恢復就不念
        if (n.kind === 'failed' && n.reason !== 'quota' && n.reason !== 'budget' && Date.now() - n.ts > 3000) return !!a && (a.state === 'error' || a.state === 'lost');
        return true;
      },
    });
    return window.nexus.onSpeech(n => enqueueSpeech(n));
  }, []);

  useEffect(() => {
    let alive = true;
    void window.nexus.getSnapshot().then(s => {
      if (!alive) return;
      setAgents(Object.fromEntries(s.agents.map(a => [a.id, a])));
      eventsRef.current = s.events.slice(-MAX_EVENTS);
      if (logOnRef.current) setEvents(eventsRef.current);
      registerCaps(s.capabilities);
      setCaps(s.capabilities);
      setAutopilot(s.autopilot);
      setMaxActive(s.maxActive);
      setQuotaStop(s.quotaStop);
      setQuotaResume(!!s.quotaResume);
      setAutoTag(!!s.autoTag);
      if (typeof s.quotaShift === 'number') setQuotaShift(s.quotaShift);
      setChiefHandoffs(s.chiefHandoffs ?? []);
      if (s.idleSleep) setIdleSleep(s.idleSleep);
      setChiefId(s.chiefId ?? null);
      setCompanion(s.companion ?? null);
      setNodeOrder(s.nodeOrder ?? []);
      setCall(s.call ?? null);
      setLinks(s.links ?? []);
      setMeetings(s.meetings ?? []);
      setDispatches(s.dispatches ?? []);
      setTasks(s.tasks);
      setUsage(Object.fromEntries(s.usage.map(u => [u.backend, u])));
      setObserved(Object.fromEntries((s.observed ?? []).map(o => [o.sessionId, o])));
      setDash(prev => prev ?? s.dashboard ?? null);
      if (Array.isArray(s.flows)) setFlows(capFlows(s.flows));
    });
    const off = window.nexus.onUpdate(u => {
      if (u.agent) { const a = u.agent; setAgents(prev => ({ ...prev, [a.id]: a })); }
      if (u.removedId) {
        const id = u.removedId;
        setAgents(prev => { const next = { ...prev }; delete next[id]; return next; });
        setSelectedId(cur => (cur === id ? null : cur));
      }
      if (u.event) {
        const e = u.event;
        eventsRef.current = [...eventsRef.current, e].slice(-MAX_EVENTS);
        if (logOnRef.current) setEvents(eventsRef.current);
        if (e.type === 'approval_resolved' || e.type === 'question_resolved') {
          resolvedRef.current.add(e.requestId);
          if (resolvedRef.current.size > 500) resolvedRef.current = new Set([...resolvedRef.current].slice(-200));
        }
        // 提示音只留給待授權與異常
        if (e.type === 'state' && e.state === 'awaiting') chime('ask');
        else if (e.type === 'state' && (e.state === 'error' || e.state === 'lost')) chime('fault');
      }
      if (u.maxActive !== undefined) setMaxActive(u.maxActive);
      if (u.quotaStop !== undefined) setQuotaStop(u.quotaStop);
      if (u.quotaResume !== undefined) setQuotaResume(u.quotaResume);
      if (u.autoTag !== undefined) setAutoTag(u.autoTag);
      if (u.quotaShift !== undefined) setQuotaShift(u.quotaShift);
      if (u.chiefHandoffs) setChiefHandoffs(u.chiefHandoffs);
      if (u.idleSleep) setIdleSleep(u.idleSleep);
      if (u.task) { const t = u.task; setTasks(prev => (prev.some(x => x.id === t.id) ? prev.map(x => (x.id === t.id ? t : x)) : [...prev, t])); }
      if (u.tasks) setTasks(u.tasks);
      if (u.usage) { const x = u.usage; setUsage(prev => ({ ...prev, [x.backend]: x })); }
      if (u.dashboard) setDash(u.dashboard);
      if (u.flow) { const f = u.flow; setFlows(prev => { const list = prev ?? []; return capFlows(list.some(x => x.id === f.id) ? list.map(x => (x.id === f.id ? f : x)) : [f, ...list]); }); }
      if (u.links) setLinks(u.links);
      if (u.meetings) setMeetings(u.meetings);
      if (u.dispatches) setDispatches(u.dispatches);
      if (u.autopilot !== undefined) setAutopilot(u.autopilot);
      if (u.chiefId !== undefined) setChiefId(u.chiefId);
      if (u.capabilities) { registerCaps(u.capabilities); setCaps(u.capabilities); }
      if (u.companion) setCompanion(u.companion);
      if (u.nodeOrder) setNodeOrder(u.nodeOrder);
      if (u.call !== undefined) setCall(u.call);
      if (u.observed) {
        const o = u.observed;
        // 外部節點進入待授權也響一聲;授權要到外部的終端機處理
        setObserved(prev => { if (o.state === 'awaiting' && prev[o.sessionId]?.state !== 'awaiting') chime('ask'); return { ...prev, [o.sessionId]: o }; });
      }
      if (u.observedRemovedId) { const id = u.observedRemovedId; setObserved(prev => { const next = { ...prev }; delete next[id]; return next; }); }
    });
    return () => { alive = false; off(); };
  }, []);

  // 頂部的快速面板(語音、遠端、說明)打開時,點它們以外的地方就收起來(打開它們的頂部按鈕、「?」說明與選單不算外面)。
  // 這些面板沒有文字欄位,收起來不會丟掉打到一半的內容。設定抽屜不因點外面而關(和原本的設定面板一樣),只用 ✕、⚙、上限膠囊或 Esc 關
  const quickOpen = topPop !== null;
  useEffect(() => {
    if (!quickOpen) return;
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('.quick-pop, .topbar-help, [data-top-toggle], .help-pop, .float-menu')) return;
      setTopPop(null);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [quickOpen]);

  const list = useMemo(() => Object.values(agents), [agents]);
  // 篩選中的標籤被總管改掉或清掉了:自動取消篩選(總管自己的標籤不算)
  useEffect(() => {
    if (!tagFilter || !list.length) return;
    const has = list.some(a => !a.parentId && a.id !== chiefId && (a.tags ?? []).some(t => t === tagFilter || t.split('/')[0] === tagFilter));
    if (!has) setTagFilter('');
  }, [list, chiefId, tagFilter]);
  const observedList = useMemo(() => Object.values(observed).sort((a, b) => a.startedAt - b.startedAt), [observed]);
  // 自我檢查用:依名稱(或 id)打開節點的對話視窗,效果和在主面板上點那個節點相同
  useEffect(() => {
    const dbg = window as unknown as Record<string, unknown>;
    dbg.__nexusSelect = (key: string) => {
      const a = agentsRef.current[key] ?? Object.values(agentsRef.current).find(x => x.name === key) ?? Object.values(agentsRef.current).find(x => x.name.includes(key));
      if (a) setSelectedId(a.id);
      return !!a;
    };
    // 自我檢查用:直接打開某個流程的詳情(任務面板的流程卡可能因為清單太長被收起來)
    dbg.__nexusFlowOpen = (id: string) => { setShowDash(false); setFlowApply(false); setFlowOpen(id); return true; };
    // 自我檢查用:走正式路徑切主題包(applyThemePack 會通知 listener,App 狀態跟著變),
    // 不要直接改 data-theme-pack,否則 Dialog 版面要等下一次 rerender 才換,量測會量到舊 DOM。
    dbg.__nexusThemePack = (pack: string) => { applyThemePack(toThemePack(pack)); return true; };
    return () => { delete dbg.__nexusSelect; delete dbg.__nexusFlowOpen; delete dbg.__nexusThemePack; };
  }, []);
  // Alt+N 的順序:需要你的排最前面;子節點緊跟在呼叫它的節點後面
  const roster = useMemo(() => {
    const roots = list.filter(a => !a.parentId || !agents[a.parentId]).sort((a, b) => ATTENTION[a.state] - ATTENTION[b.state] || a.createdAt - b.createdAt);
    return roots.flatMap(r => [r, ...list.filter(a => a.parentId === r.id).sort((a, b) => a.createdAt - b.createdAt)]);
  }, [list, agents]);
  const selected = selectedId ? agents[selectedId] ?? null : null;
  // 會議室和節點的對話視窗同時只開一個:打開節點就關掉會議室
  useEffect(() => { if (selectedId) { setRoomId(null); setRoomEnded(null); } }, [selectedId]);
  // 流程的浮動面板會蓋住對話視窗的右半部:打開節點的對話視窗時關掉流程詳情與套用流程對話框
  useEffect(() => { if (selectedId) { setFlowOpen(null); setFlowApply(false); } }, [selectedId]);
  const openRoom = (id: string) => { setSelectedId(null); setRoomEnded(null); setRoomId(id); };
  const liveRoom = roomId ? meetings.find(m => m.id === roomId) ?? null : null;
  if (liveRoom) roomLast.current = liveRoom;
  // 旁聽中的會議散會了:會議室在面板上立刻消失;旁聽視窗留下最後的內容、顯示「會議已結束」,稍後自動關閉
  useEffect(() => {
    if (!roomId || liveRoom || roomEnded) return;
    if (roomLast.current?.id === roomId) setRoomEnded(roomLast.current); else setRoomId(null);
  }, [roomId, liveRoom, roomEnded]);
  useEffect(() => {
    if (!roomEnded) return;
    const t = setTimeout(() => { setRoomId(cur => (cur === roomEnded.id ? null : cur)); setRoomEnded(null); }, 1800);
    return () => clearTimeout(t);
  }, [roomEnded]);
  const room = liveRoom ?? (roomEnded && roomEnded.id === roomId ? roomEnded : null);
  // 額度:圓環內的扇區看不到時(打開對話、總管在開會、會議室開著),改在右側收合列顯示
  // 重置時間一到就重算一次(用量資料常常要等下一個回合才更新):對最近的重置時間設一次性計時器
  const [quotaTick, setQuotaTick] = useState(0);
  const quota = useMemo(() => quotaGroups(usage, Date.now()), [usage, quotaTick]);
  useEffect(() => {
    const at = nextResetMs(usage, Date.now());
    if (at === null) return;
    const t = window.setTimeout(() => setQuotaTick(n => n + 1), Math.min(2 ** 31 - 1, at - Date.now() + 500));
    return () => window.clearTimeout(t);
  }, [usage, quotaTick]);
  const chiefInMeeting = !!chiefId && meetings.some(m => m.hostId === chiefId || m.participants.some(p => p.id === chiefId));
  const quotaInTray = !!selected || chiefInMeeting || !!room || showRoster;
  const refill = useQuotaRefill(quota);
  const closeRoom = () => { setRoomId(null); setRoomEnded(null); };
  // 快捷鍵。終端機模式下按鍵都交給原生 CLI,只保留 F1
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F1') { e.preventDefault(); setShowKeys(v => !v); return; }
      const cur = selectedId ? agents[selectedId] ?? null : null;
      if (cur?.terminal) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && !e.altKey && !e.shiftKey && k === 'n') { e.preventDefault(); if (fullAccess) openAdd(false); return; }
      if (e.ctrlKey && !e.altKey && !e.shiftKey && k === 'o') { e.preventDefault(); if (fullAccess) setShowOld(true); return; }
      if (e.key === 'Escape' && !reviewId && !historyId && !showOld) {
        // 新增節點的面板開著時,Esc 不要關掉底下的對話視窗或會議室(面板要按「取消」關)
        // 套用流程的對話框開著時 Esc 不關(避免打到一半的主題不見),要按「取消」或 ✕
        if (showMore) setShowMore(false); else if (showKeys) setShowKeys(false); else if (topPop) setTopPop(null); else if (settingsTab) { const f = document.activeElement; if (f instanceof HTMLElement && f.closest('.settings-drawer') && f.matches('input, textarea, select')) f.blur(); else setSettingsTab(null); } else if (selectedId) closeDialog(); else if (showRoster) setShowRoster(false); else if (flowApply) return; else if (flowOpen) { if (!flowPanelBusy()) setFlowOpen(null); } else if (showDash) setShowDash(false); else if (adding) return; else if (roomId) closeRoom(); else if (showOverview) setShowOverview(false); else if (boardFull) setBoardFull(false);
        return;
      }
      if (!e.altKey || e.ctrlKey) return;
      if (k === 'n') {
        e.preventDefault();
        const waiting = roster.filter(a => a.state === 'awaiting' || a.state === 'error' || a.state === 'lost');
        if (waiting.length) setSelectedId(waiting[(waiting.findIndex(a => a.id === selectedId) + 1) % waiting.length].id);
      } else if (cur?.pendingApproval && (k === 'a' || k === 's' || k === 'd')) {
        e.preventDefault();
        if (k === 's' && !cur.pendingApproval.canAllowSession) return;
        void window.nexus.respondApproval(cur.id, cur.pendingApproval.requestId, k === 'a' ? 'allow' : k === 's' ? 'allow_session' : 'deny');
      } else if (k === 'i' && cur && (cur.state === 'planning' || cur.state === 'working' || cur.state === 'awaiting')) {
        e.preventDefault();
        void window.nexus.interrupt(cur.id);
      } else if (k === 'w' && selectedId) {
        e.preventDefault();
        setSelectedId(null);
      } else if (k === 'w' && roomId) {
        e.preventDefault();
        closeRoom();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [agents, roster, selectedId, roomId, reviewId, historyId, showOld, showKeys, showMore, showDash, topPop, settingsTab, showRoster, themePack, adding, flowApply, flowOpen, boardFull, showOverview]);
  const reviewTask = reviewId ? tasks.find(t => t.id === reviewId) ?? null : null;
  // 對話視窗的「變更」按鈕:這個節點最近一個有變更資料的任務
  const latestTask = (agentId: string) => tasks.filter(t => t.agentId === agentId && t.changes).sort((a, b) => b.startedAt - a.startedAt)[0]?.id ?? null;
  const needYou = list.filter(a => a.state === 'awaiting' || a.state === 'error' || a.state === 'lost').length + sched.pending;
  // 白板卡片的「任務 ↗」:打開承辦節點的對話視窗
  const openAgent = (id: string) => { if (agentsRef.current[id]) setSelectedId(id); };
  const activeTaskCount = tasks.filter(t => t.endedAt === null && !isNoticeFrom(t.source, t.from)).length;
  const logAlerts = useMemo(() => {
    let ask = 0, err = 0;
    for (const e of events) { if (e.type === 'approval_request') ask++; else if (e.type === 'error') err++; }
    return { ask, err };
  }, [events]);
  const lastLogEvent = events.length ? events[events.length - 1] : null;
  const sideTabs = boardAvailable ? <SideTabs tab={sideTab} onTab={setSideTab} taskCount={activeTaskCount} pending={board.pending} /> : undefined;

  const sheets: Record<string, boolean> = { sched: !!sched.panel, pop: topPop !== null, settings: settingsTab !== null, keys: showKeys, dash: showDash };
  useEffect(() => {
    const prev = prevSheets.current;
    const opened = Object.keys(sheets).filter(k => sheets[k] && !prev[k]);
    prevSheets.current = sheets;
    if (!opened.length) return;
    const keep = opened[opened.length - 1];
    const close: Record<string, () => void> = { sched: () => sched.close(), pop: () => setTopPop(null), settings: () => setSettingsTab(null), keys: () => setShowKeys(false), dash: () => setShowDash(false) };
    // 「語音」「遠端」快速面板蓋在設定抽屜上面,不關抽屜(抽屜裡打到一半的內容留著)
    for (const k of Object.keys(sheets)) if (k !== keep && sheets[k] && !(keep === 'pop' && k === 'settings')) close[k]();
  });
  return (
    <ScheduleContext.Provider value={scheduleAvailable ? sched : null}>
    <div className={`shell ${boot ? 'booting' : ''} ${bootOpaque ? 'boot-opaque' : ''} ${logOn ? '' : 'log-off'} ${portraitMode === 'off' ? 'portrait-off' : ''} ${trayTop ? '' : 'tray-top-shut'} ${traySide ? '' : 'tray-side-shut'} ${trayLog ? '' : 'tray-log-shut'}`} data-tray-top={trayTop ? 'open' : 'shut'} data-tray-side={traySide ? 'open' : 'shut'} data-tray-log={trayLog ? 'open' : 'shut'}>
      {boot && <Boot onDone={endBoot} onRevealReady={endBootOpaque} />}

      {/* VH 不透明全螢幕開場播放期間暫不掛載主畫面（避免等高線、圓環動畫與多節點頭像解碼搶佔影片首幀），於 100% READY 靜態定格期再掛載以確保退場揭示零跳動 */}
      {!bootOpaque && <>
      {cliOpen && <CliSetup onClose={() => setCliOpen(false)} />}
      <header className="topbar">
        <BrandLogo quota={quota} />
        {/* 頂部導覽:主面板與幾個常用的面板;開著的那一個是黃塊 */}
        <nav className="nav" aria-label="面板">
          <button className={`nav-item ${needYou > 0 ? 'has-badge' : ''} ${!boardFull && !showOverview ? 'on' : ''}`} onClick={() => { setBoardFull(false); setShowOverview(false); }} aria-current={!boardFull && !showOverview ? 'page' : undefined} title="主面板:所有節點的狀態">
            <b>主面板</b><em>NODES</em>{needYou > 0 && <i className="nav-badge" aria-label={`${needYou} 項需要你`}>{needYou}</i>}
          </button>
          {boardAvailable && <button className={`nav-item bd-top ${board.pending ? 'has-badge' : ''} ${boardFull ? 'on' : ''}`} onClick={() => { setShowOverview(false); setBoardFull(true); }} title={board.pending ? `總任務白板:${board.pending} 項等你處理(待驗收、卡住);按一下展開或收合` : '總任務白板:展開或收合'}>
            <b>白板</b><em>BOARD</em>{board.pending ? <i className="nav-badge bd-badge">{board.pending}</i> : null}
          </button>}
          {overviewAvailable && <button className={`nav-item need-full ov-top ${showOverview ? 'on' : ''}`} onClick={() => { setBoardFull(false); setSelectedId(null); setShowOverview(true); }} aria-current={showOverview ? 'page' : undefined} title="專案總覽:每個專案一張卡片,看進度、卡住的事與相依">
            <b>專案</b><em>PROJECTS</em>
          </button>}
          {scheduleAvailable && <button className={`nav-item need-full sc-top sheet ${sched.pending ? 'has-badge' : ''} ${sched.panel ? 'sheet-on' : ''}`} onClick={() => (sched.panel ? sched.close() : sched.open())} title={sched.pending ? `排程喚醒:${sched.pending} 筆沒有觸發或錯過,等你處理` : '排程喚醒:設定時間,到時喚醒節點並送出提示'}>
            <b>排程</b><em>SCHEDULE</em>{sched.pending ? <i className="nav-badge bd-badge">{sched.pending}</i> : null}
          </button>}
          <button className={`nav-item need-full sheet ${topPop === 'voice' ? 'sheet-on' : ''}`} data-top-toggle onClick={() => togglePop('voice')} title="語音:朗讀(語音播報)開關,以及語音輸入(實驗性)的設定"><b>語音</b><em>VOICE</em></button>
          <button className={`nav-item need-full sheet ${topPop === 'remote' ? 'sheet-on' : ''}`} data-top-toggle onClick={() => togglePop('remote')} title="遠端:讓手機或另一台電腦的瀏覽器連進來操作,以及觀察在主控台以外執行的 Claude Code"><b>遠端</b><em>REMOTE</em></button>
        </nav>
        <div className="spacer" />
        <div className="caps" aria-label="後台 CLI">
          {caps.map(c => {
            const status = c.simulated ? '模擬' : c.available ? c.version ?? '已連線' : '未安裝';
            // 視窗窄的時候換成短名稱(Claude、Codex、Agy),狀態改從提示文字看
            return (
              <span key={c.backend} className={`chip ${c.simulated || c.available ? '' : 'off'}`} title={`${backendLabel(c.backend)}:${status}${c.note ? `
${c.note}` : ''}`}>
                <i style={{ background: hex(backendColorNum(c.backend)) }} />
                <span className="chip-text">{backendLabel(c.backend)}</span>
                <span className="chip-short">{CHIP_SHORT[c.backend] ?? backendLabel(c.backend)}</span>
                <em>{status}</em>
              </span>
            );
          })}
        </div>
        <div className="limits need-full">
          <label className="limit" title="同時執行中的節點數上限(1 到 32)。計入規劃中、執行中、等待授權的頂層節點;子代理不計。已達上限時,新送出的指令會排進節點的佇列,有名額時自動送出。按右邊的齒輪(設定)看完整說明。">
            <span className="limit-row"><span>同時<span className="tb-long">上限</span></span>
            <input type="number" min={1} max={32} value={maxActive} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 32) void window.nexus.setMaxActive(n); }} /></span>
          </label>
          <label className="limit" title="某家後台的額度用到這個百分比,就不再對它的節點送出新指令,排隊中的指令會暫停(0 表示不限制)。按右邊的齒輪(設定)看完整說明。">
            <span className="limit-row"><span>額度<span className="tb-long">上限</span></span>
            <input type="number" min={0} max={100} value={quotaStop} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 0 && n <= 100) void window.nexus.setQuotaStop(n); }} />%</span>
          </label>
        </div>
        <button className={`ghost limit-btn need-full ${settingsTab === 'exec' ? 'on' : ''}`} data-top-toggle onClick={() => (settingsTab === 'exec' ? setSettingsTab(null) : openSettings('exec'))} title={`同時上限 ${maxActive}、額度上限 ${quotaStop === 0 ? '不限制' : `${quotaStop}%`}。按一下打開說明與設定`} aria-label="上限:說明與設定">
          <em>上限</em><b>{maxActive} · {quotaStop === 0 ? '不限' : `${quotaStop}%`}</b>
        </button>
        <button className={`ghost help settings-btn ${settingsTab ? 'on' : ''}`} data-top-toggle onClick={() => (settingsTab ? setSettingsTab(null) : openSettings(lastTab.current))} title="設定:顯示與提示、執行與額度、語音服務、遠端與觀察、整合與後台" aria-label="設定">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="miter" aria-hidden="true">
            <path d="M6.8 1.5h2.4l.35 1.9 1.1.46 1.6-1.1 1.7 1.7-1.1 1.6.46 1.1 1.9.35v2.4l-1.9.35-.46 1.1 1.1 1.6-1.7 1.7-1.6-1.1-1.1.46-.35 1.9H6.8l-.35-1.9-1.1-.46-1.6 1.1-1.7-1.7 1.1-1.6-.46-1.1-1.9-.35V6.8l1.9-.35.46-1.1-1.1-1.6 1.7-1.7 1.6 1.1 1.1-.46Z" />
            <circle cx="8" cy="8" r="2.2" />
          </svg>
        </button>
        {speaking && <button className="ghost mute stop-speak" onClick={() => { stopSpeaking(); setSpeaking(false); }} title="停止目前的朗讀(並清空還沒念的)">停止朗讀</button>}
        <div className={`topbar-more ${showMore ? 'open' : ''}`} ref={moreRef}>
          <button className={`ghost mute more-btn ${showMore || showKeys ? 'on' : ''}`} onClick={() => setShowMore(v => !v)} title="更多:快捷鍵、顯示與提示" aria-label="更多" aria-haspopup="menu" aria-expanded={showMore}>⋯</button>
          <div className="more-items" role="group" aria-label="更多" onClick={e => { if ((e.target as HTMLElement).closest('button')) setShowMore(false); }}>
            <button className={`ghost mute ${showKeys ? 'on' : ''}`} onClick={() => setShowKeys(v => !v)} title="顯示快捷鍵(F1)">快捷鍵</button>
            <button className={`ghost mute ${settingsTab === 'display' ? 'on' : ''}`} data-top-toggle onClick={() => (settingsTab === 'display' ? setSettingsTab(null) : openSettings('display'))} title="顯示與提示:節點頭像、紀錄列、提示音">顯示</button>
            {caps.some(c => c.simulated) && (
              <label className="toggle need-full" title="假資料節點在待命時自動收到指令">
                <input type="checkbox" checked={autopilot} onChange={e => void window.nexus.setAutopilot(e.target.checked)} />
                模擬自動運作
              </label>
            )}
            {buildInfo && <div className="more-ver" title={buildInfo.commit ? `commit ${buildInfo.commit}` : '開發模式'}>v{buildInfo.version}{buildInfo.build ? ` · build ${buildInfo.build}` : ' · 開發版'}</div>}
          </div>
        </div>
        <ThemeToggle />
      </header>

      {flowApply && flows && fullAccess && flowsAvailable && <FlowApply agents={list} onClose={() => setFlowApply(false)} onStarted={id => { setFlowApply(false); setFlowOpen(id); }} />}
      {!flowApply && flowOpen && flows && fullAccess && flowsAvailable && (() => { const r = flows.find(x => x.id === flowOpen); return r ? <FlowDetail key={r.id} run={r} agents={list} onClose={() => setFlowOpen(null)} /> : null; })()}
      {showDash && <DashboardFull dispatches={dispatches} tasks={tasks} agents={list} caps={caps} usage={usage} data={dash} quotaStop={quotaStop} observed={observedList} onClose={() => setShowDash(false)} onSelect={setSelectedId} />}
      {boardAvailable && <BoardDrawer ctl={board} agents={list} onOpenAgent={openAgent} />}
      {scheduleAvailable && sched.panel && <SchedulePanel key={JSON.stringify(sched.panel)} ctl={sched} agents={list} />}
      {showRoster && <RosterModal agents={list} chiefId={chiefId} pausedCard={vhPausedCard} dialogOpen={!!selected} onClearPaused={() => setVhPausedCard(null)} onOpenDialog={(id, sibs, persona) => { if (themePack === 'vh') setVhFromRoster(true); else setShowRoster(false); setVhPausedCard(null); setVhDialogSiblings(sibs); setVhDialogPersonaOf({ id, text: persona }); setSelectedId(id); }} onClose={() => { setShowRoster(false); setVhFromRoster(false); setVhPausedCard(null); }} />}
      {topPop === 'voice' && <VoiceQuick onClose={() => setTopPop(null)} onFull={() => openSettings('voice')} />}
      {topPop === 'remote' && <RemoteQuick onClose={() => setTopPop(null)} onFull={() => openSettings('remote')} />}
      {settingsTab && (
        <SettingsDrawer tab={settingsTab} onTab={openSettings} onClose={() => setSettingsTab(null)}
          appearance={<div className="lim-list">
            <LimitSection id="theme-pack" title="介面主題" status={themePack === 'vh' ? 'VH 綠' : themePack === 'aq' ? 'AQ 藍' : themePack === 'ef' ? 'EF 黃' : '社群主題'} active open={openLimitSec === 'theme-pack'} onToggle={() => toggleLimitSec('theme-pack')}>
              <p className="remote-note">切換主控台視覺主題（EF 黃／VH 綠／AQ 藍）。選好主題後，按「確定套用」才會生效並播放轉場動畫。</p>
              <ThemePackSwitch />
            </LimitSection>
            {closeToTrayAvailable && (
              <LimitSection id="close-to-tray" title="關閉時縮到系統匣" status={closeToTray ? '開啟' : '關閉'} active={closeToTray} open={openLimitSec === 'close-to-tray'} onToggle={() => toggleLimitSec('close-to-tray')}>
                <p className="remote-note">開啟後按視窗關閉鈕會銷毀視窗以釋放畫面與繪圖記憶體,主程序、節點與手機遠端照常執行。從系統匣圖示左鍵開啟、右鍵選「開啟／結束」。重開時還原視窗位置與大小,不重播開場動畫。預設關閉。</p>
                <label className="limit close-to-tray" title="開啟後按關閉鈕會縮到系統匣並釋放視窗記憶體,背景節點與手機遠端繼續執行。預設關閉。">
                  <input type="checkbox" className="close-to-tray-on" checked={closeToTray} onChange={e => { const next = e.target.checked; setCloseToTray(next); void window.nexus.setCloseToTray?.(next).then(v => setCloseToTray(Boolean(v))).catch(() => setCloseToTray(!next)); }} />
                  <span>關閉時縮到系統匣</span>
                </label>
              </LimitSection>
            )}
          </div>}
          limits={<div className="lim-list">
            <LimitSection id="max-active" title="同時上限" status={String(maxActive)} num open={openLimitSec === 'max-active'} onToggle={() => toggleLimitSec('max-active')}>
              <p className="remote-note">同時「執行中」的節點最多幾個(1 到 32,預設 4),用來避免一次開太多節點把訂閱額度用完。</p>
              <ul className="help-list">
                <li>計入:規劃中、執行中、等待你授權的頂層節點,以及正在送出第一句的節點。子代理不計;待命、休眠、失聯、出錯的節點不計。</li>
                <li>已達上限時,你再對待命的節點送指令,不會送出,而是排進那個節點的佇列(對話裡會出現「已達同時執行上限」),等有節點停下來空出名額時,依排入時間先後自動送出。</li>
                <li>已在執行的節點中途插話不受影響。模擬自動運作的指令達上限時直接略過,不排隊。</li>
              </ul>
              <label className="limit" title="同時執行中的節點數上限(1 到 32)">
                <span>同時上限</span>
                <input type="number" className="max-active-at" min={1} max={32} value={maxActive} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 32) void window.nexus.setMaxActive(n); }} />
              </label>
            </LimitSection>
            <LimitSection id="quota-stop" title="額度上限" status={quotaStop === 0 ? '不限制' : `${quotaStop}%`} active={quotaStop > 0} num={quotaStop > 0} open={openLimitSec === 'quota-stop'} onToggle={() => toggleLimitSec('quota-stop')}>
              <p className="remote-note">某家後台的額度用到這個百分比,主控台就不再對那家後台的節點送出新指令。0 表示不限制(範圍 0 到 100)。</p>
              <ul className="help-list">
                <li>看的是該後台各額度視窗(例如每五小時、每週)裡用量最高的一個;依模型分組的額度只看節點使用的模型所屬的那一組;還沒有額度資料的後台不受限制。</li>
                <li>已達上限時:你直接送出的指令不會送出,對話裡顯示錯誤;排隊中的指令留在佇列並暫停,調高上限或等額度重置後,按佇列的「繼續」才會恢復。</li>
                <li>只擋新指令,已經在執行的回合不會被中斷;其他後台不受影響。</li>
              </ul>
              <label className="limit" title="某家後台的額度用到這個百分比,就不再對它的節點送出新指令(0 表示不限制)">
                <span>額度上限</span>
                <input type="number" className="quota-stop-at" min={0} max={100} value={quotaStop} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 0 && n <= 100) void window.nexus.setQuotaStop(n); }} />%
              </label>
            </LimitSection>
            <LimitSection id="quota-resume" title="額度恢復後自動繼續" status={quotaResume ? '開啟' : '關閉'} active={quotaResume} open={openLimitSec === 'quota-resume'} onToggle={() => toggleLimitSec('quota-resume')}>
              <p className="remote-note">開啟後,因為額度停下的節點會在額度重置後自動接著做:被額度上限暫停的佇列自動恢復;回合因為後台額度用完而中斷的,自動送一句「接著剛才中斷的工作繼續」。預設關閉。</p>
              <ul className="help-list">
                <li>重置時間讀自各後台回報的額度資料(或錯誤訊息);讀不到時,等額度資料更新顯示已恢復,最晚 5 小時後試一次。重置後再等 2 分鐘才動作。</li>
                <li>只接續你自己交辦、遠端或白板交辦的任務;協作流程、會議、通話、節點互相呼叫的不接。同一家後台一次只放一個節點,並遵守同時執行上限。</li>
                <li>接續的回合又因額度中斷就不再自動重試。你自己送出下一句、按佇列的「繼續」、鎖定休眠或關掉這個開關,都會取消等待;白板項目已經改派或不在卡住狀態時也不接續。</li>
              </ul>
              <label className="limit quota-resume" title="因為額度停下的節點,在額度重置後自動繼續。預設關閉。">
                <input type="checkbox" className="quota-resume-on" checked={quotaResume} onChange={e => void window.nexus.setQuotaResume(e.target.checked)} />
                <span>額度恢復後自動繼續</span>
              </label>
            </LimitSection>
            <LimitSection id="quota-shift" title="依額度自動調度" status={quotaShift === 0 ? '關閉' : `剩不到 ${quotaShift}%`} active={quotaShift > 0} num={quotaShift > 0} open={openLimitSec === 'quota-shift'} onToggle={() => toggleLimitSec('quota-shift')}>
              <p className="remote-note">某家後台的 5 小時或每週額度剩不到這個百分比時,先暫停它的排程,新工作改派其他家。0 表示關閉,預設 20。</p>
              <ul className="help-list">
                <li>排程:到期時留在待觸發,等到那家額度預計重置(再加 10 分鐘)就自動送出,排程面板顯示預計時間;不知道重置時間時最多等 5 小時,等過期限才改標「未觸發」,交給你補觸發或取消。你按「補觸發」不受這裡擋。</li>
                <li>總管用 ask_node 交辦、在白板分派或建議時,不能派給額度偏低的節點,主控台會列出其他家可接手的節點讓它改派;list_nodes 也會標出額度偏低的節點。</li>
                <li>白板「解鎖後自動派出」的預定承辦節點額度偏低時,改派給同專案裡其他家的成員(優先待命中的),紀錄寫明原因;沒有人可接就先不派,之後自動再試。</li>
                <li>總管額度偏低且沒有進行中的回合時,自動交給對話脈絡最多的節點(休眠的會先喚醒),條件是主要額度(5 小時,沒有就看最短週期)至少剩「40% 與上面門檻兩者中較大的值」;沒有合格節點就只通知你。你手動指定的總管若當下額度已偏低,恢復前不會自動轉走。</li>
                <li>你自己送給節點的指令、在白板親手分派的不受影響,只由上面的「額度上限」把關。</li>
              </ul>
              <label className="limit quota-shift" title="5 小時或每週額度剩不到這個百分比時自動調度。0 表示關閉。">
                <span>剩不到</span>
                <input type="number" className="quota-shift-at" min={0} max={100} value={shiftDraft ?? quotaShift} onChange={e => setShiftDraft(e.target.value)} onBlur={e => commitShiftDraft(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { e.stopPropagation(); setShiftDraft(null); } }} />
                <span>% 時自動調度</span>
              </label>
              <div className="chief-handoffs">
                <h4>總管轉交紀錄</h4>
                {chiefHandoffs.length === 0
                  ? <p className="remote-note">還沒有轉交過。</p>
                  : <ol>{chiefHandoffs.slice().reverse().map(r => (
                      <li key={`${r.ts}-${r.toId}`}>
                        <time>{new Date(r.ts).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</time>
                        <b>{r.failed ? `接手失敗:${r.fromName}` : `${r.fromName} → ${r.toName}`}</b>
                        <span>{r.reason}</span>
                      </li>
                    ))}</ol>}
              </div>
            </LimitSection>
            {scheduleAvailable && (
              <LimitSection id="schedule-nodes" title="排程喚醒" status={sched.nodesAllowed ? '節點可設定' : '僅你能設定'} active={sched.nodesAllowed} open={openLimitSec === 'schedule-nodes'} onToggle={() => toggleLimitSec('schedule-nodes')}>
                <p className="remote-note">在頂部的「排程」、節點對話視窗或白板項目詳情設定時間,到時主控台把提示送進節點的佇列(休眠的先喚醒)。額度到上限時等額度恢復後自動觸發;其他原因(鎖定休眠、佇列暫停……)標成「未觸發」,主控台沒開著時到期的標成「錯過」,都不補跑,交給你補觸發或取消。</p>
                <ul className="help-list">
                  <li>節點(含總管)用 schedule_act 設定:每個節點最多 3 筆待觸發、至少 10 分鐘後、最遠 7 天;在排程喚醒的回合裡再排下一次最多連續 3 次;全主控台每小時最多觸發 10 次。總管替其他節點設定要開著「總管可以喚醒/休眠節點」。</li>
                  <li>排程回合不會改動白板項目的狀態,節點做完仍要自己回報。關聯的白板項目刪除或完成時,排程自動取消。</li>
                </ul>
                <label className="limit schedule-nodes" title="關掉後節點與總管不能用 schedule_act 設定排程;你自己仍可以設定。預設開啟。">
                  <input type="checkbox" className="schedule-nodes-on" checked={sched.nodesAllowed} onChange={e => void window.nexus.setScheduleNodes(e.target.checked)} />
                  <span>允許節點自行設定排程喚醒</span>
                </label>
              </LimitSection>
            )}
            <LimitSection id="idle-sleep" title="閒置休眠" status={idleSleep.on ? `開啟 · ${idleSleep.minutes} 分` : '關閉'} active={idleSleep.on} num={idleSleep.on} open={openLimitSec === 'idle-sleep'} onToggle={() => toggleLimitSec('idle-sleep')}>
              <p className="remote-note">開啟後,待命超過門檻(分鐘,至少 15,預設 60)的節點自動休眠,省下常駐的行程。總管、通話或開會中、有排隊指令、等授權、有進行中的節點互相呼叫、終端機模式、被鎖定休眠的節點不會;白板派工會自動喚醒休眠的節點。預設關閉。</p>
              <label className="limit idle-sleep" title="開啟後,待命超過這段時間(分鐘,至少 15,預設 60)的節點會自動休眠;總管、通話或開會中、有排隊指令、等授權、終端機模式、被鎖定休眠的節點不會。白板派工會自動喚醒休眠的節點。預設關閉。">
                <input type="checkbox" className="idle-sleep-on" checked={idleSleep.on} onChange={e => void window.nexus.setIdleSleep({ on: e.target.checked })} />
                <span>閒置休眠</span>
                <input type="number" className="idle-sleep-min" min={15} step={5} value={idleDraft ?? idleSleep.minutes} disabled={!idleSleep.on} onChange={e => setIdleDraft(e.target.value)} onBlur={e => commitIdleDraft(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { e.stopPropagation(); setIdleDraft(null); } }} />分
              </label>
            </LimitSection>
            <LimitSection id="auto-tag" title="新節點無標籤提醒總管(試用)" status={autoTag ? '開啟' : '關閉'} active={autoTag} open={openLimitSec === 'auto-tag'} onToggle={() => toggleLimitSec('auto-tag')}>
              <p className="remote-note">開啟後,新建立的節點與使用者對話滿 5 輪仍沒有標籤時,會提醒總管依工作目錄或對話用 node_tag 貼標籤(不含對話內容)。總管與子代理不提醒,每個節點只提醒一次。預設關閉。</p>
              <label className="limit auto-tag" title="試用:開啟後新建立的節點對話滿 5 輪仍無標籤時提醒總管貼標籤。預設關閉。">
                <input type="checkbox" className="auto-tag-on" checked={autoTag} onChange={e => void window.nexus.setAutoTag(e.target.checked)} />
                <span>新節點滿 5 輪無標籤提醒總管(試用)</span>
              </label>
            </LimitSection>
          </div>}
          avatarsOn={avatarsOn} onAvatars={() => { localStorage.setItem('nexus.avatars', avatarsOn ? '0' : '1'); setAvatarsOn(!avatarsOn); }}
          portraitMode={portraitMode} onPortrait={() => setPortraitMode(nextPortraitMode(portraitMode))}
          logOn={logOn} onLog={toggleLog}
          blocksOn={blocksOn} onBlocks={() => setDialogBlocksOn(!blocksOn)}
          muted={muted} onMuted={() => { setMuted(!muted); setMutedState(!muted); }}
          onKeys={() => { setSettingsTab(null); setShowKeys(v => !v); }}
          simulated={caps.some(c => c.simulated)} autopilot={autopilot}
          companion={companion} agents={list} chiefId={chiefId}
          cliAvailable={cliAvailable} onCli={() => { setSettingsTab(null); setCliOpen(true); }} />
      )}
      {showKeys && (
        <div className="keys">
          <b>快捷鍵</b>
          <div><span>跳到下一個需要你的節點</span><kbd>Alt+N</kbd></div>
          <div><span>允許</span><kbd>Alt+A</kbd></div>
          <div><span>本次 session 都允許</span><kbd>Alt+S</kbd></div>
          <div><span>拒絕</span><kbd>Alt+D</kbd></div>
          <div><span>中斷</span><kbd>Alt+I</kbd></div>
          <div><span>關閉對話視窗</span><kbd>Esc</kbd> <kbd>Alt+W</kbd></div>
          <div><span>對話視窗展開到滿 / 還原</span><kbd>Alt+F</kbd></div>
          <div><span>輸入框展開 / 收回(展開時 Ctrl+Enter 送出)</span><kbd>Alt+E</kbd></div>
          <div><span>新增節點</span><kbd>Ctrl+N</kbd></div>
          <div><span>開啟舊 session</span><kbd>Ctrl+O</kbd></div>
          <div><span>送出指令 / 換行</span><kbd>Enter</kbd> <kbd>Shift+Enter</kbd></div>
          <div><span>排進佇列(回合完成後自動送出)</span><kbd>Alt+Enter</kbd></div>
          <div><span>顯示這張表</span><kbd>F1</kbd></div>
        </div>
      )}
      <div className="ops" ref={opsRef}>
        <Dashboard agents={list} caps={caps} usage={usage} data={dash} quotaStop={quotaStop} observed={observedList} selectedId={selectedId} open={showDash} onToggle={() => { setShowDash(v => !v); setFlowOpen(null); setFlowApply(false); }} onSelect={setSelectedId} collapsed={!trayTop} onCollapseToggle={toggleTrayTop} />
      <main className={`stage ${selected ? 'has-dlg' : ''} ${selected || (room && dlgFull) ? 'dim' : ''} ${room && !selected && !dlgFull ? 'room-split' : ''}`}>
        <StageBackdrop />
        <Ring tagFilter={tagFilter} onTagFilter={setTagFilter} agents={call ? list.map(a => (a.id === call.agentId && a.state !== 'awaiting' && a.state !== 'error' ? { ...a, detail: `通話中(${call.deviceName})` } : a)) : list} selectedId={selectedId} avatars={avatarsOn} chiefId={chiefId} order={nodeOrder} canReorder={fullAccess} onReorder={saveNodeOrder} links={links} meetings={meetings} meetingOnly={!!room && !selected && !dlgFull} roomId={room ? room.id : null} onRoom={openRoom} onSelect={setSelectedId} onHover={setHover} onAddChief={() => { if (fullAccess) openAdd(true); }} onOpenRoster={() => { setVhPausedCard(null); setShowRoster(true); }} usage={usage} quota={quota} stageBaseline={stageBaseline} />
        {boardAvailable && boardFull && <BoardFull ctl={board} agents={list} onClose={() => setBoardFull(false)} onOpenAgent={openAgent} />}
        {overviewAvailable && showOverview && <OverviewPage agents={list} chiefId={chiefId} onClose={() => setShowOverview(false)} />}
        {hover && agents[hover.id] && <HoverCard agent={agents[hover.id]} usage={usage[agents[hover.id].backend]} x={hover.x} y={hover.y} />}
        {selected && themePack !== 'vh' && <DialogRail agents={list} order={nodeOrder} chiefId={chiefId} selectedId={selected.id} avatars={avatarsOn} closing={dlgClosing} onSelect={id => { window.clearTimeout(closeT.current); setDlgClosing(false); setSelectedId(id); }} />}
        {selected && <Dialog key={selected.id} agent={selected} cap={caps.find(c => c.backend === selected.backend)} parentName={selected.parentId ? agents[selected.parentId]?.name ?? '' : ''} reviewTaskId={latestTask(selected.id)} onReview={setReviewId} onHistory={typeof window.nexus.gitHistory === 'function' ? () => setHistoryId(selected.id) : undefined} onClose={closeDialog} onOpen={id => { if (themePack === 'vh') { setVhDialogSiblings(groupSiblingsOf(list, chiefId, id)); setVhDialogPersonaOf({ id: '', text: '' }); } setSelectedId(id); }} isChief={selected.id === chiefId} desktop={companion && companion.allowed && companion.nodeId === selected.id ? { active: companion.active } : null} call={call && call.agentId === selected.id ? call : null}
          full={dlgFull} onFull={toggleDlgFull} motion={`${dlgClosing ? 'closing' : ''} ${dlgSwap ? 'swap' : ''} ${dlgResizing ? 'resizing' : ''}`}
          siblings={themePack === 'vh' ? (vhDialogSiblings.some(s => s.id === selected.id) ? sortSiblingsByState(vhDialogSiblings.flatMap(s => agents[s.id] ?? [])) : groupSiblingsOf(list, chiefId, selected.id)) : undefined}
          personaText={themePack === 'vh' ? vhDialogPersona : undefined}
          onBackToCard={themePack === 'vh' && vhFromRoster ? () => { const backId = selected.id; const backPersona = vhDialogPersona; setSelectedId(null); setShowRoster(true); setVhPausedCard({ agentId: backId, persona: backPersona || undefined }); } : undefined} />}
        {room && !selected && <MeetingDialog key={room.id} meeting={room} agents={agents} ended={roomEnded?.id === room.id} onClose={closeRoom} full={dlgFull} onFull={toggleDlgFull} />}
        {reviewTask && aboveDialog(<Review key={reviewTask.id} task={reviewTask} agents={list} onClose={() => setReviewId(null)} />)}
        {historyId && agents[historyId] && aboveDialog(<History key={`history-${historyId}`} agent={agents[historyId]} onClose={() => setHistoryId(null)} />)}
        {showOld && <OldSessions onOpened={id => { setShowOld(false); setSelectedId(id); }} onClose={() => setShowOld(false)} />}
        <QuotaToast toasts={refill.toasts} onDismiss={refill.dismiss} />
      </main>
      {logOn && <footer ref={logRef} className={`log ${trayLog ? 'tray-open' : 'tray-shut'}`} aria-label="即時紀錄" data-tray="log" data-tray-state={trayLog ? 'open' : 'shut'}>
        <div id="tray-log-body" className="tray-log-body" aria-hidden={!trayLog}>
          <div className="tray-log-body-in">
            <div className="tray-log-grid">
              <div className="log-head">
                <div className="tray-log-head-row">
                  <em>LOG</em>
                  <button type="button" className="ghost tray-collapse-btn" data-tray-toggle="log" tabIndex={trayLog ? 0 : -1} onClick={toggleTrayLog} aria-expanded={trayLog} aria-controls="tray-log-body" title="收合紀錄列" aria-label="收合紀錄列">▾</button>
                </div>
                <b>紀錄</b>
              </div>
              {events.slice(-5).map(e => (
                <div key={e.seq} className={`log-line t-${e.type}`}>
                  <time>{new Date(e.ts).toLocaleTimeString('zh-TW', { hour12: false })}</time>
                  <b>{agents[e.agentId]?.name ?? '已移除'}</b>
                  <span>{describe(e)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="tray-log-handle" aria-hidden={trayLog}>
          <div className="tray-log-handle-in">
            <button type="button" className="ghost tray-handle-btn" data-tray-toggle="log" tabIndex={trayLog ? -1 : 0} onClick={toggleTrayLog} aria-expanded={trayLog} aria-controls="tray-log-body" title="展開紀錄列" aria-label="展開紀錄列">
              <span className="tray-chev" aria-hidden="true">▴</span>
              <em className="tray-en">LOG</em>
              <b className="tray-zh">紀錄</b>
            </button>
            {logAlerts.ask > 0 && <span className="tray-badge signal" data-tray-log-stat="approval">待授權 {logAlerts.ask}</span>}
            {logAlerts.err > 0 && <span className="tray-badge fault" data-tray-log-stat="error">異常 {logAlerts.err}</span>}
            {lastLogEvent && (
              <span className="tray-log-preview">
                <time>{new Date(lastLogEvent.ts).toLocaleTimeString('zh-TW', { hour12: false })}</time>
                <b>{agents[lastLogEvent.agentId]?.name ?? '已移除'}</b>
                <span>{describe(lastLogEvent)}</span>
              </span>
            )}
          </div>
        </div>
      </footer>}
      </div>

      {/* 右側欄:最上面是常駐的總覽儀表(原本節點清單的位置),下面是任務面板與新增節點 */}
      <aside ref={sideRef} className={`sidebar ${traySide ? 'tray-open' : 'tray-shut'}`} data-tray="side" data-tray-state={traySide ? 'open' : 'shut'}>
        <div id="tray-side-body" className="tray-side-open" aria-hidden={!traySide}>
          <div className="tray-side-head">
            <em className="tray-en">{boardAvailable ? 'TASKS · BOARD' : 'TASKS'}</em>
            <button type="button" className="ghost tray-collapse-btn" data-tray-toggle="side" tabIndex={traySide ? 0 : -1} onClick={toggleTraySide} aria-expanded={traySide} aria-controls="tray-side-body" title="收合右側任務欄" aria-label="收合右側任務欄">▸</button>
          </div>
          {quotaInTray && <TrayQuota groups={quota} wide />}
          {!adding && <TodoSection agents={list} onSelectAgent={openAgent} />}
          {!adding && sideTab === 'board' && sideTabs && <BoardSide ctl={board} agents={list} tabs={sideTabs} onExpand={() => { setShowOverview(false); setBoardFull(true); }} onOpenAgent={openAgent} />}
          {!adding && (sideTab === 'tasks' || !sideTabs) && <TaskPanel tabs={sideTabs} tasks={tasks} tagFilter={tagFilter} chiefId={chiefId} agents={agents} selectedId={selectedId} onSelect={setSelectedId} onReview={setReviewId}
            flows={fullAccess && flowsAvailable ? flows : null} onOpenFlow={id => { setSelectedId(null); setShowDash(false); setFlowApply(false); setFlowOpen(id); }} onApplyFlow={() => { setSelectedId(null); setShowDash(false); setFlowOpen(null); setFlowApply(true); }} />}
          {adding ? <AddNode key={addingChief ? 'chief' : 'node'} caps={caps} agents={list} chief={addingChief} onDone={() => { setAdding(false); setAddingChief(false); }} /> : (
            <div className="add-row">
              <button className="add need-full" tabIndex={traySide ? 0 : -1} onClick={() => openAdd(false)}>+ 新增節點</button>
              <button className="add old need-full" tabIndex={traySide ? 0 : -1} onClick={() => setShowOld(true)} title="接回終止過的節點,或三家 CLI 留在這台電腦上的舊對話">開啟舊 session</button>
            </div>
          )}
        </div>
        <div className="tray-side-rail" aria-hidden={traySide}>
          <button type="button" className="ghost tray-side-expand" data-tray-toggle="side" tabIndex={traySide ? -1 : 0} onClick={toggleTraySide} aria-expanded={traySide} aria-controls="tray-side-body" title="展開右側任務欄" aria-label="展開右側任務欄">
            <span className="tray-chev" aria-hidden="true">◂</span>
            <span className="tray-side-vlabel">{boardAvailable ? '任務·白板' : '任務'}</span>
          </button>
          {quotaInTray && <TrayQuota groups={quota} />}
          <div className="tray-side-stats" aria-label="任務與白板統計">
            <span className={`tray-side-stat ${activeTaskCount ? 'has' : ''}`} data-tray-side-stat="tasks" title={`${activeTaskCount} 項進行中任務`}>
              <em>任</em><b>{activeTaskCount}</b>
            </span>
            {boardAvailable && (
              <span className={`tray-side-stat ${board.pending ? 'signal' : ''}`} data-tray-side-stat="board" title={`${board.pending} 項白板等你處理`}>
                <em>板</em><b>{board.pending}</b>
              </span>
            )}
            {needYou > 0 && (
              <span className="tray-side-stat signal" data-tray-side-stat="need" title={`${needYou} 項等你處理`}>
                <em>!</em><b>{needYou}</b>
              </span>
            )}
          </div>
          {fullAccess && (
            <div className="tray-side-actions">
              <button type="button" className="ghost tray-rail-action add need-full" data-tray-action="add-node" tabIndex={traySide ? -1 : 0} onClick={() => openAdd(false)} title="新增節點 (Ctrl+N)" aria-label="新增節點">+</button>
              <button type="button" className="ghost tray-rail-action old need-full" data-tray-action="old-sessions" tabIndex={traySide ? -1 : 0} onClick={() => setShowOld(true)} title="開啟舊 session (Ctrl+O)" aria-label="開啟舊 session">
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" aria-hidden="true">
                  <path d="M2.5 8a5.5 5.5 0 1 0 1.7-4" />
                  <path d="M2.2 2.5v3.2h3.2" />
                  <path d="M8 5v3.2l2.4 1.4" />
                </svg>
              </button>
            </div>
          )}
        </div>
      </aside>
      </>}


    </div>
    </ScheduleContext.Provider>
  );
}

function describe(e: NexusEvent): string {
  switch (e.type) {
    case 'state': return `狀態 → ${STATE_LABEL[e.state]}${e.detail ? `(${e.detail})` : ''}`;
    // 回覆去掉 Markdown 符號與程式碼區塊;使用者指令只去 Markdown 符號,保留程式碼與 # 編號等內容
    case 'message': {
      const from = e.role === 'user' ? resolveSender(e) : null;
      return `${e.role === 'user' ? (from ? (from.notice ? from.name : `${from.name}交辦`) : '指令') : '回覆'}:${(e.role === 'user' ? stripUserMarkdown(e.text) : extractDialogue(e.text) || CODE_ONLY_LABEL).replace(/\s+/g, ' ').slice(0, 160)}`;
    }
    case 'tool': return `工具${e.phase === 'start' ? '開始' : '結束'}:${e.name} · ${e.summary}`;
    case 'approval_request': return `請求授權:${e.tool} · ${e.summary}`;
    case 'approval_resolved': return `授權結果:${e.decision === 'deny' ? '拒絕' : '允許'}`;
    case 'session': return `session ${e.sessionId}`;
    case 'usage': return '用量更新';
    case 'note': return e.text;
    case 'image': return `圖片:${e.caption || e.path}`;
    case 'delta': return '';
    case 'question': return `提問:${e.questions[0]?.question ?? ''}`;
    case 'question_resolved': return e.answers ? `已回答:${Object.values(e.answers).flat().join('、')}` : '略過提問';
    case 'plan': return `更新計畫:${e.steps.filter(s => s.status === 'done').length}/${e.steps.length} 個步驟完成`;
    case 'subagent': return e.phase === 'start' ? `啟動子代理:${e.name}` : `子代理結束:${e.name}${e.failed ? '(失敗)' : ''}`;
    case 'error': return `錯誤:${e.message}`;
  }
}

function AddNode({ caps, agents, chief = false, onDone }: { caps: Capability[]; agents: AgentInfo[]; chief?: boolean; onDone: () => void }) {
  // 總管的預設建議(tests/chief-real 的實測:Claude Code 的 sonnet 最快、回覆最精簡):有就預選,沒有就照一般節點
  const chiefClaude = chief ? caps.find(c => c.backend === 'claude' && c.available) : undefined;
  const firstUsable = chiefClaude?.backend ?? caps.find(c => c.available)?.backend ?? 'claude';
  const [name, setName] = useState('');
  const [character, setCharacter] = useState('');
  const [characters, setCharacters] = useState<string[]>([]);
  // 每次打開面板都重新讀取立繪資料夾,剛放進去的角色馬上選得到
  useEffect(() => { void window.nexus.getSnapshot().then(s => setCharacters(s.characters)); }, []);
  const [backend, setBackend] = useState<Backend>(firstUsable);
  const [cwd, setCwd] = useState('');
  const [mode, setMode] = useState<PermissionMode>('ask');
  const [model, setModel] = useState(chiefClaude?.models.includes('sonnet') ? 'sonnet' : '');
  const [isolate, setIsolate] = useState(false);
  const [dir, setDir] = useState<DirInfo | null>(null);
  // 資料夾改變後查一下它是不是 git 版本庫,決定能不能用獨立工作區
  useEffect(() => {
    if (!cwd.trim()) { setDir(null); setIsolate(false); return; }
    let alive = true;
    const t = setTimeout(() => { void window.nexus.inspectDir(cwd.trim()).then(d => { if (alive) { setDir(d); if (!d.isRepo || !d.hasCommit) setIsolate(false); } }); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [cwd]);
  const [error, setError] = useState('');
  // 名稱對得上封存的記憶時問要不要接回(刪除節點時歸檔的工作履歷)。只比對節點名稱:角色可以被好幾個節點共用,
  // 舊節點剛好以角色命名時會把不相干的新節點配上(2026-11-24 新開的「可用的CLAUDE」因為角色是 claude 被接上舊 claude 的封存)
  const [archive, setArchive] = useState<{ path: string; date: string; name: string } | null>(null);
  const [attach, setAttach] = useState(true);
  useEffect(() => {
    let alive = true;
    const names = [name.trim()].filter(Boolean);
    if (!names.length) { setArchive(null); return; }
    const t = setTimeout(() => { void window.nexus.findMemoryArchive(names).then(r => { if (alive) setArchive(r); }).catch(() => { if (alive) setArchive(null); }); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [name]);
  // 同名的已終止節點(2.0 白板 #240):可以選「延續這個角色」(沿用節點 ID)或「開新角色」(預設，和以前一樣)
  const [prevNodes, setPrevNodes] = useState<ContinuableNode[]>([]);
  const [continueId, setContinueId] = useState('');
  useEffect(() => {
    let alive = true;
    const n = name.trim();
    if (!n) { setPrevNodes([]); setContinueId(''); return; }
    const t = setTimeout(() => { void window.nexus.findContinuable(n).then(r => { if (alive) { setPrevNodes(r); setContinueId(id => (r.some(p => p.id === id) ? id : '')); } }).catch(() => { if (alive) { setPrevNodes([]); setContinueId(''); } }); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [name]);
  const cap = caps.find(c => c.backend === backend);
  // 同一個資料夾已有節點時提醒:它們會互相覆寫,變更檢視也分不出是誰改的
  const norm = (p: string) => p.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
  const sameDir = cwd.trim() ? agents.filter(a => !a.parentId && norm(a.cwd) === norm(cwd)) : [];
  const create = async () => {
    try {
      const made = await window.nexus.createAgent({ isolate, name, character, model, backend, cwd, permissionMode: mode, ...(chief ? { chief: true } : {}), ...(continueId ? { continueFrom: continueId } : {}) });
      // 接回封存的記憶失敗不影響節點建立;延續角色時側寫本來就是同一份，不必接回
      if (archive && attach && !continueId) await window.nexus.attachMemoryArchive(made.id, archive.path).catch(() => null);
      onDone();
    } catch (e) {
      setError(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };
  const pickChief = async (id: string) => {
    try { await window.nexus.setChief(id); onDone(); } catch (e) { setError(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  };
  const candidates = agents.filter(a => !a.parentId);
  return (
    <div className={`addform ${chief ? 'chief' : ''}`}>
      <div className="panel-title">{chief ? '指定總管節點' : '新增節點'}</div>
      {/* 欄位放在自己的捲動區;標題、錯誤訊息和「取消、新增」固定在外面,視窗再矮也按得到 */}
      <div className="addform-body">
      {chief && <>
        <p className="note">總管負責接收你交代的事(可以在它的對話視窗用語音說),判斷交給哪個節點,再用節點互相呼叫分派出去。建議用「每次詢問」模式:每次分派前會先問你。</p>
        <p className="note">預設建議:Claude Code 搭配 sonnet 模型。實測(tests/chief-real)它是反應最快、回覆最精簡的組合,適合只負責判斷與分派的總管;已為你預選,可以自行更換。</p>
        {candidates.length > 0 && <div className="chief-pick">
          <span className="note">直接指定現有節點:</span>
          {candidates.map(a => <button key={a.id} onClick={() => void pickChief(a.id)} title={`${a.name} · ${backendLabel(a.backend)}${a.model ? ` · ${a.model}` : ''}`}><AvatarBadge name={a.name} character={a.character} backend={a.backend} state={a.state} size={20} showState /><span>{a.name}</span></button>)}
        </div>}
        <div className="note">或新增一個節點當總管:</div>
      </>}
      <label>名稱<input value={name} onChange={e => setName(e.target.value)} placeholder="例如 Sirius" autoFocus /></label>
      <label>角色
        <span className="pick">
          <select value={character} onChange={e => setCharacter(e.target.value)}>
            <option value="">預設([REDACTED])</option>
            {characters.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <button onClick={() => void window.nexus.openPortraitsFolder()} title="開啟立繪資料夾,放入自己的角色圖檔">資料夾</button>
        </span>
        {characters.length === 0 && <span className="note">還沒有自訂立繪。按「資料夾」看放置方式。</span>}
      </label>
      {character && <PersonaEditor character={character} />}
      {prevNodes.length > 0 && <div className="addform-continue">
        <span className="note">之前有叫「{prevNodes[0].name}」的節點，已終止。要延續它，還是開一個新角色?</span>
        {prevNodes.map(p => <label key={p.id} className="check" title={`節點 ID ${p.id}`}>
          <span><input type="radio" name="addform-continue" checked={continueId === p.id} onChange={() => setContinueId(p.id)} /> 延續這個角色({backendLabel(p.backend)},{new Date(p.removedAt).toLocaleDateString()} 終止):沿用原本的節點 ID,統計、側寫與經歷接著累計;對話是新的一段</span>
        </label>)}
        <label className="check">
          <span><input type="radio" name="addform-continue" checked={!continueId} onChange={() => setContinueId('')} /> 開新角色：新的節點 ID</span>
        </label>
      </div>}
      {archive && !continueId && <label className="check addform-archive" title="封存是刪除節點時存進記憶庫的工作履歷">
        <span><input type="checkbox" checked={attach} onChange={e => setAttach(e.target.checked)} /> 找到之前也叫「{archive.name}」的節點的封存記憶({archive.date}),要接回嗎?</span>
        <span className="note">接回後,那個舊節點封存裡的特長與解決問題的流程會複製進新節點的側寫。不是同一個節點延續下來的話,請取消勾選。</span>
      </label>}
      <label>後台 CLI
        <select value={backend} onChange={e => { setBackend(e.target.value as Backend); setModel(''); }}>
          {caps.map(c => (
            <option key={c.backend} value={c.backend} disabled={!c.available}>
              {backendLabel(c.backend)}{c.simulated ? '(模擬)' : c.available ? '' : '(無法使用)'}
            </option>
          ))}
        </select>
        {cap && <span className="note">{cap.note}</span>}
      </label>
      {backend === 'antigravity' && <AgyAllowEditor />}
      <label>模型
        <input list="model-options" value={model} onChange={e => setModel(e.target.value)} placeholder="預設(使用 CLI 的設定)" />
        <datalist id="model-options">{(cap?.models ?? []).map(m => <option key={m} value={m} />)}</datalist>
        <span className="note">留空用 CLI 的預設;可從清單選或自行輸入模型代號。</span>
      </label>
      <label>工作目錄
        <span className="pick">
          <input value={cwd} onChange={e => setCwd(e.target.value)} placeholder="選擇資料夾" />
          <button onClick={async () => { const d = await window.nexus.pickDirectory(); if (d) setCwd(d); }}>瀏覽</button>
        </span>
      </label>
      <label className="check" title="每個節點在自己的 git worktree 與分支上工作,互不覆寫">
        <span><input type="checkbox" checked={isolate} disabled={!dir?.isRepo || !dir.hasCommit} onChange={e => setIsolate(e.target.checked)} /> 獨立工作區(git worktree)</span>
        <span className="note">{!cwd.trim() ? '先選工作目錄。' : !dir ? '檢查資料夾中…' : !dir.exists ? '資料夾不存在。' : !dir.isRepo ? '這個資料夾不是 git 版本庫,無法使用。' : !dir.hasCommit ? '版本庫還沒有任何提交,無法使用。' : isolate ? `會從 ${dir.branch} 建立新分支,在另一個資料夾工作。新的工作區只有已提交的檔案,沒有 node_modules 與 .env。` : `目前分支 ${dir.branch}。勾選後節點不會直接改這個資料夾。`}</span>
      </label>
      {sameDir.length > 0 && !isolate && <div className="form-warn">這個資料夾已有節點「{sameDir.map(a => a.name).join('、')}」。多個節點同時修改同一個資料夾會互相覆寫,變更檢視也會混在一起。</div>}
      {cap?.approvals === false
        ? (
          <label>呼叫節點與開會
            <select value={mode} onChange={e => setMode(e.target.value as PermissionMode)}>
              <option value="ask">每次詢問</option>
              <option value="auto">自動(不先問你)</option>
            </select>
            <span className="note warn">這個後台不支援在視窗內授權:它自己的動作照「允許的工具」白名單,其餘自動拒絕。這裡只決定它呼叫其他節點或召開會議前要不要先問你。</span>
            {chief && mode === 'auto' && <span className="note warn">總管會在不問你的情況下,把工作交給其他節點執行。建議維持「每次詢問」,分派前先由你確認。</span>}
          </label>
        )
        : (
          <label>權限模式
            <select value={mode} onChange={e => setMode(e.target.value as PermissionMode)}>
              <option value="ask">每次詢問</option>
              <option value="auto">自動執行</option>
            </select>
            {mode === 'auto' && <span className="note warn">修改檔案與一般指令不會再詢問,只有判斷為有風險或超出工作目錄的動作才會擋下或詢問。節點上會標示 AUTO。</span>}
            {chief && mode === 'auto' && <span className="note warn">總管會在不問你的情況下,把工作交給其他節點執行。建議維持「每次詢問」,分派前先由你確認。</span>}
          </label>
        )}
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="addform-actions">
        <button onClick={onDone}>取消</button>
        <button className="primary" disabled={!name.trim() || !cwd.trim() || !cap?.available} onClick={() => void create()}>{chief ? '新增並指定為總管' : '新增'}</button>
      </div>
    </div>
  );
}
