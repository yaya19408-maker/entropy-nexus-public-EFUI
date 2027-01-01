import { createContext, useContext, useId, useMemo, useState } from 'react';
import {
  buildGroupGraph,
  answeredChoice,
  choiceReply,
  layoutGraph,
  type ChoicesBlock,
  type FlowBlock,
  type FlowStep,
  type StepState,
} from '../../shared/dialog-blocks';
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

export function ChoicesCard({ block, raw }: { block: ChoicesBlock; raw?: string }) {
  const host = useContext(ChoiceContext);
  const seq = useContext(MessageSeq);
  const [picked, setPicked] = useState<string | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  // 這則回覆之後,使用者送過哪一個選項
  let past: string | null = null;
  let at = -1;
  if (host && seq !== null) for (const [text, s] of host.replied) {
    const o = answeredChoice(block, seq, text);
    if (o && s > seq && s > at) { at = s; past = o.id; }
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
    host.reply(choiceReply(block, choice, seq!))
      .then(how => { setLocal(choice.id); setQueued(how === 'queued'); setPicked(null); })
      .catch(e => setError(String((e as Error).message ?? e)))
      .finally(() => setBusy(false));
  };
  const sentChoice = block.options.find(o => o.id === sent);
  return (
    <div className="dblk dblk-choices">
      <div className="dblk-head">
        <p className="dblk-title">{block.prompt}</p>
        {raw !== undefined && (
          <button type="button" className="dblk-raw-toggle" aria-pressed={showRaw} onClick={() => setShowRaw(v => !v)}>
            {showRaw ? '看選項' : '看原文'}
          </button>
        )}
      </div>
      {showRaw && raw !== undefined ? (
        <pre className="dblk-raw">{raw}</pre>
      ) : (
        <>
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
        </>
      )}
    </div>
  );
}

const STATE_LABEL: Record<StepState, string> = { done: '完成', active: '進行中', pending: '待辦' };
function StateIcon({ state }: { state: StepState }) {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      {state === 'done' ? <path d="M2.6 7.2 L5.6 10.2 L11.4 4" strokeWidth="2.2" />
        : state === 'active' ? <><circle cx="7" cy="7" r="5" /><circle cx="7" cy="7" r="2" fill="currentColor" stroke="none" /></>
          : <circle cx="7" cy="7" r="5" strokeDasharray="2.4 2" />}
    </svg>
  );
}

function StepButton({
  step,
  labelById,
  isOpen,
  onSelect,
  className = '',
  style,
}: {
  step: FlowStep;
  labelById: Map<string, string>;
  isOpen: boolean;
  onSelect: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const retryLabel = step.retry ? labelById.get(step.retry) : undefined;
  return (
    <button
      type="button"
      className={`dblk-step is-${step.state} ${isOpen ? 'is-open' : ''} ${className}`.trim()}
      aria-expanded={isOpen}
      style={style}
      onClick={onSelect}
    >
      <span className="dblk-state"><StateIcon state={step.state} />{STATE_LABEL[step.state]}</span>
      <b>{step.label}</b>
      {retryLabel && <span className="dblk-retry">回到 {retryLabel}</span>}
    </button>
  );
}

/** 分層 DAG 視圖(由上往下,SVG 正交箭頭)。 */
function LayeredSteps({
  steps,
  labelById,
  selectedId,
  onSelect,
  markerId,
}: {
  steps: FlowStep[];
  labelById: Map<string, string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  markerId: string;
}) {
  const byId = useMemo(() => new Map(steps.map(s => [s.id, s])), [steps]);
  const layout = useMemo(() => {
    const ids = steps.map(s => s.id);
    const idSet = new Set(ids);
    const edges: { from: string; to: string }[] = [];
    for (const s of steps) {
      if (!s.after) continue;
      for (const dep of s.after) if (idSet.has(dep)) edges.push({ from: dep, to: s.id });
    }
    return layoutGraph(ids, edges);
  }, [steps]);

  return (
    <div className="dblk-scroll">
      <div className="dblk-dag" style={{ width: layout.width, height: layout.height }}>
        <svg className="dblk-edges" width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true">
          <defs>
            <marker id={markerId} viewBox="0 0 10 8" refX="8" refY="4" markerWidth="7" markerHeight="6" orient="auto">
              <path d="M0 0.5 L9 4 L0 7.5 z" fill="currentColor" />
            </marker>
          </defs>
          {layout.edges.map(e => (
            <path key={`${e.from}->${e.to}`} d={e.path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" markerEnd={`url(#${markerId})`} />
          ))}
        </svg>
        {layout.nodes.map(n => {
          const s = byId.get(n.id);
          if (!s) return null;
          return (
            <StepButton
              key={s.id}
              step={s}
              labelById={labelById}
              isOpen={selectedId === s.id}
              onSelect={() => onSelect(s.id)}
              className="dblk-dag-node"
              style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
            />
          );
        })}
      </div>
    </div>
  );
}

/** 單層模組結構視圖:預設收合,點模組外框展開內部步驟。 */
function GroupedView({
  steps,
  labelById,
  selectedId,
  onSelect,
  markerId,
}: {
  steps: FlowStep[];
  labelById: Map<string, string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  markerId: string;
}) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const graph = useMemo(() => buildGroupGraph(steps), [steps]);
  const hasArrows = graph.edges.length > 0 && !graph.cyclic;
  const groupLayout = useMemo(() => {
    if (!hasArrows) return null;
    return layoutGraph(
      graph.groups.map(g => g.name),
      graph.edges,
      { nodeW: 128, nodeH: 60, colGap: 16, rowGap: 30, pad: 8 },
    );
  }, [graph, hasArrows]);

  const toggleGroup = (name: string) => {
    setExpanded(cur => cur.includes(name) ? cur.filter(x => x !== name) : [...cur, name]);
  };

  const renderGroupButton = (gName: string, style?: React.CSSProperties, extraClass = '') => {
    const g = graph.groups.find(x => x.name === gName);
    if (!g) return null;
    const isExp = expanded.includes(g.name);
    return (
      <button
        key={g.name}
        type="button"
        className={`dblk-group-btn is-${g.state} ${isExp ? 'is-expanded' : ''} ${extraClass}`.trim()}
        aria-expanded={isExp}
        style={style}
        onClick={() => toggleGroup(g.name)}
      >
        <span className="dblk-group-top">
          <span className="dblk-state"><StateIcon state={g.state} />{g.doneCount}/{g.steps.length}</span>
          <span className="dblk-group-caret" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              {isExp ? <path d="M2.5 4.2 L6 7.8 L9.5 4.2" /> : <path d="M4.2 2.5 L7.8 6 L4.2 9.5" />}
            </svg>
          </span>
        </span>
        <b className="dblk-group-name">{g.name}</b>
      </button>
    );
  };

  return (
    <div className="dblk-groups-wrap">
      {groupLayout ? (
        <div className="dblk-scroll">
          <div className="dblk-dag" style={{ width: groupLayout.width, height: groupLayout.height }}>
            <svg className="dblk-edges" width={groupLayout.width} height={groupLayout.height} viewBox={`0 0 ${groupLayout.width} ${groupLayout.height}`} aria-hidden="true">
              <defs>
                <marker id={markerId} viewBox="0 0 10 8" refX="8" refY="4" markerWidth="7" markerHeight="6" orient="auto">
                  <path d="M0 0.5 L9 4 L0 7.5 z" fill="currentColor" />
                </marker>
              </defs>
              {groupLayout.edges.map(e => (
                <path key={`${e.from}->${e.to}`} d={e.path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" markerEnd={`url(#${markerId})`} />
              ))}
            </svg>
            {groupLayout.nodes.map(n => renderGroupButton(n.id, { left: n.x, top: n.y, width: n.w, height: n.h }, 'dblk-dag-node'))}
          </div>
        </div>
      ) : (
        <>
          <div className="dblk-group-row">
            {graph.groups.map(g => renderGroupButton(g.name))}
          </div>
          {graph.cyclic && <div className="dblk-note">模組間有雙向依賴,已改用並列顯示。</div>}
        </>
      )}

      {graph.groups.filter(g => expanded.includes(g.name)).map((g, gi) => {
        const innerIds = new Set(g.steps.map(s => s.id));
        const hasInnerAfter = g.steps.some(s => (s.after ?? []).some(dep => innerIds.has(dep)));
        return (
          <div key={`panel-${g.name}`} className="dblk-group-panel">
            <div className="dblk-group-panel-head">
              <b>{g.name}</b>
              <button type="button" className="dblk-raw-toggle" onClick={() => toggleGroup(g.name)}>收合</button>
            </div>
            {hasInnerAfter ? (
              <LayeredSteps steps={g.steps} labelById={labelById} selectedId={selectedId} onSelect={onSelect} markerId={`${markerId}-g${gi}`} />
            ) : (
              <div className="dblk-group-steps">
                {g.steps.map(s => (
                  <StepButton key={s.id} step={s} labelById={labelById} isOpen={selectedId === s.id} onSelect={() => onSelect(s.id)} />
                ))}
              </div>
            )}
          </div>
        );
      })}

      {graph.ungrouped.length > 0 && (
        <div className="dblk-group-panel">
          <div className="dblk-group-panel-head"><b>其他步驟</b></div>
          <div className="dblk-group-steps">
            {graph.ungrouped.map(s => (
              <StepButton key={s.id} step={s} labelById={labelById} isOpen={selectedId === s.id} onSelect={() => onSelect(s.id)} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function FlowCard({ block, raw }: { block: FlowBlock; raw?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const labelById = useMemo(() => new Map(block.steps.map(s => [s.id, s.label])), [block.steps]);
  const hasGroups = !!block.groups?.length;
  // 模組模式預設收合,不預先展開某一步的說明;直線/分層模式維持預設顯示進行中的步驟
  const step = hasGroups
    ? (block.steps.find(s => s.id === open) ?? null)
    : (block.steps.find(s => s.id === open) ?? block.steps.find(s => s.state === 'active') ?? null);
  const retryLabel = step?.retry ? labelById.get(step.retry) : undefined;

  return (
    <div className="dblk dblk-flow">
      <div className="dblk-head">
        <p className="dblk-title">{block.title}</p>
        {raw !== undefined && (
          <button type="button" className="dblk-raw-toggle" aria-pressed={showRaw} onClick={() => setShowRaw(v => !v)}>
            {showRaw ? '看圖形' : '看原文'}
          </button>
        )}
      </div>
      {showRaw && raw !== undefined ? (
        <pre className="dblk-raw">{raw}</pre>
      ) : (
        <>
          {hasGroups ? (
            <GroupedView steps={block.steps} labelById={labelById} selectedId={step?.id ?? null} onSelect={setOpen} markerId={`dblk-gm-${uid}`} />
          ) : block.layered ? (
            <LayeredSteps steps={block.steps} labelById={labelById} selectedId={step?.id ?? null} onSelect={setOpen} markerId={`dblk-arr-${uid}`} />
          ) : (
            <ol className="dblk-steps">
              {block.steps.map((s, i) => (
                <li key={s.id}>
                  {i > 0 && <span className="dblk-arrow" aria-hidden="true">›</span>}
                  <StepButton step={s} labelById={labelById} isOpen={step?.id === s.id} onSelect={() => setOpen(s.id)} />
                </li>
              ))}
            </ol>
          )}
          {(step?.detail || retryLabel) && (
            <div className="dblk-detail">
              <b>{step!.label}({STATE_LABEL[step!.state]})</b>
              {step!.detail && <span>{step!.detail}</span>}
              {retryLabel && <span className="dblk-detail-retry">重做時回到：{retryLabel}</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
