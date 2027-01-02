import { useEffect, useState } from 'react';
import type { AgentInfo } from '../../shared/types';
import { INBOX_LIMITS, INBOX_TEXT_EXTENSIONS, type InboxConfig, type InboxLogEntry, type InboxView } from '../../shared/inbox';
import { Help } from './Help';

const clean = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** 表單:來源對照一行一條「前綴 = 名稱」,副檔名用逗號或空白分開,存檔前才轉回設定。 */
interface Draft { enabled: boolean; folder: string; target: string; sources: string; extensions: string; maxFileKb: string; maxChars: string; settleSec: string; maxPerHour: string; maxCharsPerHour: string }
const toDraft = (c: InboxConfig): Draft => ({
  enabled: c.enabled, folder: c.folder, target: c.target,
  sources: c.sources.map(s => `${s.prefix} = ${s.name}`).join('\n'),
  extensions: c.extensions.join(', '), maxFileKb: String(c.maxFileKb), maxChars: String(c.maxChars), settleSec: String(c.settleSec),
  maxPerHour: String(c.maxPerHour), maxCharsPerHour: String(c.maxCharsPerHour),
});
function fromDraft(d: Draft): Partial<InboxConfig> {
  const sources = d.sources.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const i = l.indexOf('=');
    if (i <= 0) throw new Error(`來源對照「${l}」要寫成 前綴 = 名稱。`);
    return { prefix: l.slice(0, i).trim(), name: l.slice(i + 1).trim() };
  });
  const extensions = d.extensions.split(/[\s,，、]+/).map(s => s.trim()).filter(Boolean);
  return { enabled: d.enabled, folder: d.folder.trim(), target: d.target, sources, extensions, maxFileKb: Number(d.maxFileKb), maxChars: Number(d.maxChars), settleSec: Number(d.settleSec), maxPerHour: Number(d.maxPerHour), maxCharsPerHour: Number(d.maxCharsPerHour) };
}

const STATUS_LABEL: Record<InboxLogEntry['status'], string> = { sent: '已送出', duplicate: '重複,不送', skipped: '略過', held: '等待收件', limited: '暫緩(每小時上限)' };
const timeOf = (t: number) => new Date(t).toLocaleTimeString('zh-TW', { hour12: false });

/**
 * 外部回報收件(docs/外部回報收件.md):外部 AI 存進雲端硬碟資料夾的回報檔,由電腦版雲端硬碟同步到本機,
 * 主控台監看那個本機資料夾,有停止變動的新檔才送給收件節點。只在主控台那台電腦的桌面畫面出現。
 */
export function InboxPanel(p: { agents: AgentInfo[]; chiefId: string | null }) {
  const [config, setConfig] = useState<InboxConfig | null>(null);
  const [status, setStatus] = useState<InboxView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void window.nexus.inboxState?.().then(v => { if (!alive) return; setConfig(v.config); setStatus(v.status); setDraft(toDraft(v.config)); }).catch(e => setErr(clean(e)));
    const off = window.nexus.onUpdate(u => { if (u.inbox) setStatus(u.inbox); });
    return () => { alive = false; off(); };
  }, []);

  if (!config || !draft) return err ? <p className="remote-note warn inbox-error">{err}</p> : null;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const dirty = JSON.stringify(fromDraftSafe(draft)) !== JSON.stringify(fromDraftSafe(toDraft(config)));
  const run = async (fn: () => Promise<{ config: InboxConfig; status: InboxView | null }> | undefined, ok: string) => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const v = await fn();
      if (v) { setConfig(v.config); setStatus(v.status); setDraft(toDraft(v.config)); setMsg(ok); }
    } catch (e) { setErr(clean(e)); } finally { setBusy(false); }
  };
  const save = () => { let c: Partial<InboxConfig>; try { c = fromDraft(draft); } catch (e) { setErr(clean(e)); return; } void run(() => window.nexus.inboxSave?.(c), '已儲存。'); };
  // 開關連同表單上還沒儲存的修改一起存(否則切換後表單會被蓋回舊值)
  const toggle = (on: boolean) => { let c: Partial<InboxConfig>; try { c = { ...fromDraft(draft), enabled: on }; } catch (e) { setErr(clean(e)); return; } void run(() => window.nexus.inboxSave?.(c), on ? '已啟用。' : '已停用。'); };
  const pick = async () => { try { const f = await window.nexus.inboxPickFolder?.(); if (f) set({ folder: f }); } catch (e) { setErr(clean(e)); } };
  const doExport = async () => { try { setJson((await window.nexus.inboxExport?.()) ?? ''); setMsg('目前的設定在下面的文字框,可以複製保存。'); } catch (e) { setErr(clean(e)); } };
  const copy = async () => { try { await navigator.clipboard.writeText(json); setMsg('已複製。'); } catch { setErr('沒有辦法複製,請手動選取文字框的內容。'); } };
  const doImport = () => void run(() => window.nexus.inboxImport?.(json), '已匯入並儲存。');
  const targets = p.agents.filter(a => !a.parentId);
  const chief = p.chiefId ? p.agents.find(a => a.id === p.chiefId) : undefined;
  const state = !config.enabled ? '未啟用' : !config.folder ? '還沒設定資料夾' : status?.folderError ? '資料夾有問題' : '監看中';

  return (
    <div className="inbox-panel">
      <div className="remote-sub">外部回報收件({state}) <Help title="外部回報收件">
        外部 AI 把回報檔存進雲端硬碟的資料夾,電腦版雲端硬碟同步到這台電腦後,主控台監看那個本機資料夾,有新檔才送給收件節點。
        主控台每 3 秒只看一次檔案的大小與修改時間;檔案停止變動滿設定的秒數才讀內容。沒有新檔時不會讓任何節點跑回合。
        送出的內容會標明「外部回報,不是使用者指令」,請節點只當資料看,不執行、不開連結。不需要登入雲端帳號,也不會連線到雲端。
        啟用或換資料夾時,資料夾裡原本就有的檔案不送,只送之後新增或修改的。內容一樣的檔案只送一次。符號連結、捷徑與目錄連接一律略過。
        最近一小時送出的份數或字數到了上限,其餘的留在主控台,時間到自動依序補送,並跳一次系統通知。
        這些設定只能在主控台這台電腦上改,手機與網頁版遠端(不論權限)都看不到也改不了。
      </Help></div>
      <div className="set-row">
        <label className="limit inbox-enable" title="預設關閉">
          <input type="checkbox" className="inbox-enabled" checked={config.enabled} disabled={busy} onChange={e => toggle(e.target.checked)} />
          <span>啟用外部回報收件</span>
        </label>
      </div>
      {status && config.enabled && <p className={`remote-note inbox-status ${status.folderError || status.heldReason ? 'warn' : ''}`}>
        {status.folderError ?? (status.heldReason ? `有 ${status.pending} 份等著送出:${status.heldReason}` : `已送出 ${status.total} 份${status.settling ? `,${status.settling} 個檔案還在變動,等停止後才讀` : ''}${status.pending ? `,${status.pending} 份等著送出` : ''}。`)}
      </p>}
      <label className="limit inbox-folder-row"><span className="inbox-label">監看的資料夾</span>
        <span className="inbox-folder-line">
          <input className="inbox-folder" value={draft.folder} placeholder="例如 G:\我的雲端硬碟\AI回報" onChange={e => set({ folder: e.target.value })} />
          {typeof window.nexus.inboxPickFolder === 'function' && <button type="button" className="ghost inbox-pick" disabled={busy} onClick={() => void pick()}>選擇資料夾…</button>}
        </span>
      </label>
      {!draft.folder.trim() && <p className="remote-note warn inbox-folder-hint">先選資料夾:按「選擇資料夾…」挑雲端硬碟同步到這台電腦的回報資料夾。</p>}
      <label className="limit inbox-target-row"><span className="inbox-label">收件節點</span>
        <select className="inbox-target" value={draft.target} onChange={e => set({ target: e.target.value })}>
          <option value="chief">總管{chief ? `(目前是 ${chief.name})` : '(還沒指定)'}</option>
          {targets.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          {draft.target !== 'chief' && !targets.some(a => a.id === draft.target) && <option value={draft.target}>(找不到的節點)</option>}
        </select>
      </label>
      <label className="limit bk-multi inbox-sources-row"><span className="inbox-label">來源名稱對照(一行一條)</span>
        <textarea className="inbox-sources" rows={3} value={draft.sources} placeholder={'ChatGPT/ = ChatGPT\ngemini- = Gemini'} onChange={e => set({ sources: e.target.value })} />
      </label>
      <p className="remote-note">告訴主控台檔案是誰送的:寫「開頭 = 名字」。例如 ChatGPT/ = ChatGPT,表示 ChatGPT 資料夾裡的檔案都算 ChatGPT 送的;沒寫到的就顯示「外部回報」。</p>
      <label className="limit">允許的副檔名
        <input className="inbox-exts" value={draft.extensions} title={`可用:${INBOX_TEXT_EXTENSIONS.join('、')}`} onChange={e => set({ extensions: e.target.value })} />
      </label>
      <div className="set-row inbox-nums">
        <label className="limit">單檔大小上限(KB)<input type="number" className="inbox-maxkb" min={INBOX_LIMITS.maxFileKb.min} max={INBOX_LIMITS.maxFileKb.max} value={draft.maxFileKb} onChange={e => set({ maxFileKb: e.target.value })} /></label>
        <label className="limit">送進節點的字數上限<input type="number" className="inbox-maxchars" min={INBOX_LIMITS.maxChars.min} max={INBOX_LIMITS.maxChars.max} value={draft.maxChars} onChange={e => set({ maxChars: e.target.value })} /></label>
        <label className="limit">停止變動幾秒後才讀<input type="number" className="inbox-settle" min={INBOX_LIMITS.settleSec.min} max={INBOX_LIMITS.settleSec.max} value={draft.settleSec} onChange={e => set({ settleSec: e.target.value })} /></label>
      </div>
      <p className="remote-note">超過大小上限的檔案只讀開頭;超過字數上限只送開頭,並附上檔案的完整路徑。</p>
      <div className="set-row inbox-nums">
        <label className="limit">每小時最多送幾份<input type="number" className="inbox-perhour" min={INBOX_LIMITS.maxPerHour.min} max={INBOX_LIMITS.maxPerHour.max} value={draft.maxPerHour} onChange={e => set({ maxPerHour: e.target.value })} /></label>
        <label className="limit">每小時最多送多少字<input type="number" className="inbox-charshour" min={INBOX_LIMITS.maxCharsPerHour.min} max={INBOX_LIMITS.maxCharsPerHour.max} value={draft.maxCharsPerHour} onChange={e => set({ maxCharsPerHour: e.target.value })} /></label>
      </div>
      <p className="remote-note">以最近一小時計,重新啟動也算數。到了上限,其餘的留到下一輪,時間到自動依序送出。{status && config.enabled ? `最近一小時已送 ${status.hour.count} 份、${status.hour.chars} 字。` : ''}</p>
      <div className="bk-actions">
        <button className="inbox-save" disabled={busy || !dirty} onClick={save}>儲存</button>
        {dirty && <button className="ghost inbox-revert" disabled={busy} onClick={() => setDraft(toDraft(config))}>還原</button>}
      </div>
      <details className="bk-more inbox-json">
        <summary>整段設定(JSON 匯入與匯出)</summary>
        <textarea className="inbox-json-text" rows={8} value={json} placeholder="按「匯出」取得目前的設定,或貼上 JSON 後按「匯入」(可以只寫要改的欄位)" onChange={e => setJson(e.target.value)} />
        <div className="bk-actions">
          <button className="ghost inbox-export" disabled={busy} onClick={() => void doExport()}>匯出</button>
          <button className="ghost inbox-copy" disabled={busy || !json} onClick={() => void copy()}>複製</button>
          <button className="ghost inbox-import" disabled={busy || !json.trim()} onClick={doImport}>匯入</button>
        </div>
      </details>
      {err && <p className="remote-note warn inbox-error">{err}</p>}
      {msg && !err && <p className="remote-note inbox-msg">{msg}</p>}
      {status && status.log.length > 0 && <ul className="help-list inbox-log">
        {status.log.map((e, i) => <li key={`${e.at}-${i}`} data-status={e.status}><span className="muted">{timeOf(e.at)}</span> {STATUS_LABEL[e.status]} <b>{e.rel}</b> <span className="muted">{e.source}{e.note ? ` · ${e.note}` : ''}</span></li>)}
      </ul>}
    </div>
  );
}

function fromDraftSafe(d: Draft): unknown { try { return fromDraft(d); } catch { return d; } }
