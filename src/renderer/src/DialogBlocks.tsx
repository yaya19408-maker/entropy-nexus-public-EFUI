import { createContext, useContext, useState } from 'react';
import { choiceReply, type ChoicesBlock, type FlowBlock, type StepState } from '../../shared/dialog-blocks';
import './dialog-blocks.css';

/** 由對話視窗提供;沒有提供的地方(會議、角色卡)選項只能看。 */
export interface ChoiceHost {
  /** 目前能不能送出(節點離線、子代理、終端機模式時不行)。 */
  canReply: boolean;
  /** 送出或排進佇列(節點忙碌時);失敗時可以重試。 */
  reply: (text: string) => Promise<'sent' | 'queued'>;
  /** 使用者送過的指令 → 最後一次的事件序號,用來認出哪張卡已經回覆過。 */
  replied: ReadonlyMap<string, number>;
}
export const ChoiceContext = createContext<ChoiceHost | null>(null);
/** 目前這則回覆的事件序號;生成中的回覆沒有。 */
export const MessageSeq = createContext<number | null>(null);

const Check = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M2.6 7.2 L5.6 10.2 L11.4 4" /></svg>
);

export function ChoicesCard({ block }: { block: ChoicesBlock }) {
  const host = useContext(ChoiceContext);
  const seq = useContext(MessageSeq);
  const [picked, setPicked] = useState<string | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 這則回覆之後,使用者送過哪一個選項
  let past: string | null = null;
  let at = -1;
  if (host && seq !== null) for (const o of block.options) {
    const s = host.replied.get(choiceReply(block, o)) ?? -1;
    if (s > seq && s > at) { at = s; past = o.id; }
  }
  const sent = local ?? past;
  // 排在佇列裡、紀錄上還看不到時照實寫「排隊中」
  const waiting = queued && local !== past;
  const selected = picked ?? sent;
  const usable = !!host && host.canReply && seq !== null;
  const pending = picked !== null && picked !== sent;
  const submit = () => {
    const choice = block.options.find(o => o.id === picked);
    if (!choice || !usable || busy || !pending) return;
    setBusy(true);
    setError('');
    host.reply(choiceReply(block, choice))
      .then(how => { setLocal(choice.id); setQueued(how === 'queued'); setPicked(null); })
      .catch(e => setError(String((e as Error).message ?? e)))
      .finally(() => setBusy(false));
  };
  const sentChoice = block.options.find(o => o.id === sent);
  return (
    <div className="dblk dblk-choices">
      <p className="dblk-title">{block.prompt}</p>
      <div className="dblk-options" role="group" aria-label={block.prompt}>
        {block.options.map(o => {
          const on = selected === o.id;
          return (
            <button key={o.id} type="button" className={`dblk-option ${on ? 'is-selected' : ''}`} aria-pressed={on} disabled={!usable || busy}
              onClick={() => setPicked(cur => (cur === o.id || o.id === sent ? null : o.id))}>
              <span className="dblk-id">{on ? <Check /> : o.id}</span>
              <span className="dblk-text"><b>{o.label}</b>{o.note && <span>{o.note}</span>}</span>
              {on && <span className="dblk-badge">{o.id !== sent ? '已選' : waiting ? '排隊中' : '已送出'}</span>}
            </button>
          );
        })}
      </div>
      {sentChoice && !pending && <div className="dblk-status" role="status">{waiting ? '已排進佇列' : '已以此選項回覆'}:{sentChoice.id} · {sentChoice.label}{usable ? '(仍可改選或在下方打字)' : ''}</div>}
      {usable && pending && (
        <div className="dblk-actions">
          <button type="button" className="primary" disabled={busy} onClick={submit}>送出</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => setPicked(null)}>取消</button>
          <span className="muted">也可以直接在下方打字</span>
        </div>
      )}
      {host && !host.canReply && !sentChoice && <span className="muted">節點沒有在執行,喚醒後才能選。</span>}
      {error && <div className="line err">{error}</div>}
    </div>
  );
}

const STATE_LABEL: Record<StepState, string> = { done: '完成', active: '進行中', pending: '待辦' };
function StateIcon({ state }: { state: StepState }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      {state === 'done' ? <path d="M2.6 7.2 L5.6 10.2 L11.4 4" strokeWidth="2.2" />
        : state === 'active' ? <><circle cx="7" cy="7" r="5" /><circle cx="7" cy="7" r="2" fill="currentColor" stroke="none" /></>
          : <circle cx="7" cy="7" r="5" strokeDasharray="2.4 2" />}
    </svg>
  );
}

export function FlowCard({ block }: { block: FlowBlock }) {
  const [open, setOpen] = useState<string | null>(null);
  const step = block.steps.find(s => s.id === open) ?? block.steps.find(s => s.state === 'active') ?? null;
  return (
    <div className="dblk dblk-flow">
      <p className="dblk-title">{block.title}</p>
      <ol className="dblk-steps">
        {block.steps.map((s, i) => (
          <li key={s.id}>
            {i > 0 && <span className="dblk-arrow" aria-hidden="true">›</span>}
            <button type="button" className={`dblk-step is-${s.state} ${step?.id === s.id ? 'is-open' : ''}`} aria-expanded={step?.id === s.id} onClick={() => setOpen(s.id)}>
              <span className="dblk-state"><StateIcon state={s.state} />{STATE_LABEL[s.state]}</span>
              <b>{s.label}</b>
            </button>
          </li>
        ))}
      </ol>
      {step?.detail && <div className="dblk-detail"><b>{step.label}({STATE_LABEL[step.state]})</b><span>{step.detail}</span></div>}
    </div>
  );
}
