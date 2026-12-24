import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { UpdateInfo, UpdateState } from '../../../shared/update';
import { UpdatePrompt } from './UpdatePrompt';
import { UpdateScreen } from './UpdateScreen';

interface Hello { offer: UpdateInfo | null; started: { info: UpdateInfo; state: UpdateState } | null }
interface UpdateApi { hello(): Promise<Hello | null>; entered(): void; painted(): void; left(): void; on(what: 'enter' | 'leave' | 'cancel', cb: () => void): void; on(what: 'state', cb: (s: UpdateState) => void): void; on(what: 'offer', cb: (i: UpdateInfo) => void): void }

const START: UpdateState = { phase: 'running', stage: 'verify', ratio: 0 };
const makeStart = (info: UpdateInfo | null): UpdateState => (info?.source === 'github'
  ? { phase: 'running', stage: 'download', ratio: 0, remote: true }
  : START);
/** 執行中、規劃中、等授權的節點都會被更新中斷。 */
const BUSY = new Set(['planning', 'working', 'awaiting']);
const CURTAIN_MS = 440, ENTER_MAX_MS = 8000, LEAVE_MS = 1150, READ_ERROR_MS = 3500;
const BOOT_SETTLE_MS = 350;

/** 等進入動效真的播完(電腦忙時會比預定時間久),交接的畫面才會一樣。 */
async function entered(): Promise<void> {
  await new Promise(r => setTimeout(r, 200));
  const run = document.querySelector('.upd')?.getAnimations({ subtree: true }).filter(a => a.effect?.getComputedTiming().iterations !== Infinity) ?? [];
  await Promise.race([Promise.all(run.map(a => a.finished.catch(() => undefined))), new Promise(r => setTimeout(r, ENTER_MAX_MS))]);
}

type Mode = 'prompt' | 'later' | 'curtain' | 'enter' | 'still' | 'leave' | 'off';

/**
 * 主畫面尚未掛上(.topbar 不存在)或開場動畫(.boot)還在畫面時,都視為動畫中:
 * 絕不把更新提示先掛在動畫底下,避免使用者點動畫跳過時誤按看不見的「更新」。
 */
const isBootActive = (): boolean => !document.querySelector('.topbar') || Boolean(document.querySelector('.boot'));
const hasNoBootParam = (): boolean => new URLSearchParams(window.location.search).has('noboot');

/** 按「稍後」之後的小標記:放進頂部列空白區的右邊,點了再打開提示。用獨立的容器,不改 App 的內容。 */
function LaterMark({ info, onOpen }: { info: UpdateInfo; onOpen: () => void }) {
  const [box] = useState(() => { const e = document.createElement('span'); e.style.display = 'contents'; return e; });
  useEffect(() => { document.querySelector('.topbar > .spacer')?.after(box); return () => box.remove(); }, [box]);
  const tip = `有新版 ${info.toLabel},點一下查看`;
  return createPortal(<button type="button" className="updb" onClick={onOpen} title={tip} aria-label={tip}>有新版</button>, box);
}

function UpdateHost({ api, hello }: { api: UpdateApi; hello: Hello }) {
  const bootNow = isBootActive();
  const [mode, setMode] = useState<Mode>(hello.started ? 'still' : hello.offer && !bootNow ? 'prompt' : 'off');
  const [offer, setOffer] = useState<UpdateInfo | null>(hello.offer);
  const [pendingPrompt, setPendingPrompt] = useState<boolean>(Boolean(hello.offer && bootNow));
  const [state, setState] = useState<UpdateState>(hello.started?.state ?? makeStart(hello.offer));
  const [busy, setBusy] = useState<string[]>([]);
  useEffect(() => {
    let curOffer: UpdateInfo | null = hello.offer;
    let curState: UpdateState = hello.started?.state ?? makeStart(hello.offer);
    let has = Boolean(hello.offer);
    const acceptOffer = (i: UpdateInfo) => {
      has = true;
      curOffer = i;
      setOffer(i);
      if (isBootActive()) {
        setPendingPrompt(true);
      } else {
        setMode(m => (m === 'off' || m === 'later' ? 'prompt' : m));
      }
    };
    api.on('state', s => {
      curState = s;
      // 下載失敗尚未動到已安裝版本:保留 offer 與「有新版」標記,讓使用者可重試
      if (s.errorStage === 'download') has = true;
      else if (s.phase !== 'restored') has = false;
      setState(s);
      setMode('still');
    });
    api.on('enter', () => {
      setPendingPrompt(false);
      // 每次開始／重試更新都重置狀態為 0%,不殘留上次失敗的進度(如 32%)
      const fresh = makeStart(curOffer);
      curState = fresh;
      setState(fresh);
      // 提示視窗的黃幕先掃滿,再換成同色的更新畫面
      setMode('curtain');
      setTimeout(() => { setMode('enter'); void entered().then(api.entered); }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 30 : CURTAIN_MS);
    });
    api.on('offer', acceptOffer);
    api.on('cancel', () => setMode(has ? 'later' : 'off'));
    api.on('leave', () => {
      // 還原／失敗時多停一下,讓使用者看完原因
      setTimeout(() => {
        setMode('leave');
        setTimeout(() => {
          setMode(has ? 'later' : 'off');
          api.left();
        }, LEAVE_MS);
      }, curState.phase === 'restored' ? READ_ERROR_MS : 500);
    });
    // 監聽註冊完成後再補問一次 hello(),杜絕快回應伺服器在 mount 期間送出 offer 而遺失的競態
    void api.hello().then(fresh => {
      if (fresh?.offer && !fresh.started) acceptOffer(fresh.offer);
    }).catch(() => undefined);
  }, [api, hello]);
  useEffect(() => {
    if (!pendingPrompt || !offer) return;
    let clearSince = 0;
    const settleMs = hasNoBootParam() ? 0 : BOOT_SETTLE_MS;
    const t = setInterval(() => {
      if (isBootActive()) {
        clearSince = 0;
        return;
      }
      if (clearSince === 0) clearSince = Date.now();
      if (Date.now() - clearSince >= settleMs) {
        setPendingPrompt(false);
        setMode(m => (m === 'off' || m === 'later' ? 'prompt' : m));
      }
    }, 100);
    return () => clearInterval(t);
  }, [pendingPrompt, offer]);
  useEffect(() => {
    if (mode !== 'prompt') return;
    const read = () => void window.nexus.getSnapshot().then(s => setBusy(s.agents.filter(a => BUSY.has(a.state)).map(a => a.name))).catch(() => undefined);
    read();
    const t = setInterval(read, 1000);
    return () => clearInterval(t);
  }, [mode]);

  // 提示與更新畫面蓋著的時候,後面的主控台不接受點擊、焦點與按鍵;黃幕掃出露出的部分就可以用了
  const block = mode === 'prompt' || mode === 'curtain' || mode === 'enter' || mode === 'still';
  useLayoutEffect(() => {
    if (!block) return;
    const app = document.getElementById('root')!, was = document.activeElement;
    app.inert = true;
    return () => { app.inert = false; if (was instanceof HTMLElement && was.isConnected && app.contains(was)) was.focus({ preventScroll: true }); };
  }, [block]);

  if (mode === 'off') return null;
  if (mode === 'later') return <LaterMark info={offer!} onOpen={() => setMode('prompt')} />;
  if (mode === 'prompt' || mode === 'curtain') return <UpdatePrompt info={offer!} busy={busy} onLater={() => setMode('later')} leaving={mode === 'curtain' ? 'go' : null} />;
  const info = hello.started?.info ?? offer!;
  const showState = state.stage === 'verify' && state.ratio === 0 && info.source === 'github' && mode === 'enter'
    ? { ...state, stage: 'download' as const, remote: true }
    : state;
  return (
    <UpdateScreen state={showState} info={info} motion={mode}
      onReady={hello.started ? () => void window.nexus.getSnapshot().then(api.painted) : undefined} />
  );
}

/** 掛在主控台畫面之外的獨立節點,不改動 App。 */
export async function mountUpdate(): Promise<void> {
  const api = (window as unknown as { nexusUpdate?: UpdateApi }).nexusUpdate;
  const hello = await api?.hello().catch(() => null);
  if (!api || !hello) return;
  const el = document.body.appendChild(document.createElement('div'));
  createRoot(el).render(<UpdateHost api={api} hello={hello} />);
}
