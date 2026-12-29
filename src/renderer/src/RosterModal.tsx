/*! @license
 * 名冊資料夾前蓋傾斜互動概念參考自 React Bits「Folder」
 * (https://github.com/DavidHDev/react-bits)，本檔案為獨立實作。
 * MIT + Commons Clause License Condition v1.0（見 src/renderer/src/react-bits-NOTICE.md）
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BACKEND_LABEL, STATE_LABEL, type AgentInfo } from '../../shared/types';
import { tagProject } from '../../shared/node-tags';
import { prefersReducedMotion } from './theme-pack';

interface RosterFolder {
  id: string;
  label: string;
  isChief?: boolean;
  members: AgentInfo[];
}

function shortTab(name: string): string {
  const first = name.trim().split(/\s+/)[0] || name;
  return first.length > 14 ? `${first.slice(0, 13)}…` : first;
}

/** 將目前主控台的存活節點依「總管 → 專案標籤 → 一般」分組，絕不內嵌任何私人名冊檔案。 */
function groupAgents(agents: AgentInfo[], chiefId: string | null): RosterFolder[] {
  const chief = chiefId ? agents.find(a => a.id === chiefId) ?? null : null;
  const byProj = new Map<string, AgentInfo[]>();
  const ungrouped: AgentInfo[] = [];

  for (const a of agents) {
    if (chief && a.id === chief.id) continue;
    const tags = a.tags ?? [];
    const proj = tags.map(t => tagProject(t)).find(Boolean) || '';
    if (proj) {
      const list = byProj.get(proj) ?? [];
      list.push(a);
      byProj.set(proj, list);
    } else {
      ungrouped.push(a);
    }
  }

  const folders: RosterFolder[] = [];
  if (chief) folders.push({ id: 'CHIEF', label: '總管', isChief: true, members: [chief] });
  const projKeys = [...byProj.keys()].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  for (const k of projKeys) folders.push({ id: `p:${k}`, label: k, members: byProj.get(k)! });
  if (ungrouped.length || folders.length === 0) {
    folders.push({ id: 'GENERAL', label: '其他節點', members: ungrouped });
  }
  return folders;
}

/**
 * VH 整疊資料夾名冊：由圓環左上缺口「員工名冊」進入。
 * 點擊任一分頁後，該夾前袋前傾（rotateX(-26deg)），真實內容的檔案夾套從袋內垂直抽出、短暫展開後開啟對應節點對話。
 */
export function RosterModal({ agents, chiefId, onSelect, onClose }: {
  agents: AgentInfo[];
  chiefId: string | null;
  onSelect: (agentId: string) => void;
  onClose: () => void;
}) {
  const folders = useMemo(() => groupAgents(agents, chiefId), [agents, chiefId]);
  const [pulling, setPulling] = useState<{ folderId: string; agent: AgentInfo; stage: 1 | 2 } | null>(null);
  const timer1 = useRef<number | null>(null);
  const timer2 = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (timer1.current !== null) window.clearTimeout(timer1.current);
      if (timer2.current !== null) window.clearTimeout(timer2.current);
    };
  }, [onClose]);

  const openMember = (folderId: string, agent: AgentInfo) => {
    if (prefersReducedMotion()) {
      onClose();
      onSelect(agent.id);
      return;
    }
    if (timer1.current !== null) window.clearTimeout(timer1.current);
    if (timer2.current !== null) window.clearTimeout(timer2.current);
    setPulling({ folderId, agent, stage: 1 });
    timer1.current = window.setTimeout(() => {
      setPulling(cur => (cur ? { ...cur, stage: 2 } : null));
    }, 280);
    timer2.current = window.setTimeout(() => {
      setPulling(null);
      onClose();
      onSelect(agent.id);
    }, 560);
  };

  const maxIdx = Math.max(1, folders.length - 1);
  const stepPx = Math.min(54, Math.max(36, Math.floor(460 / Math.max(1, folders.length))));
  const totalH = maxIdx * stepPx + 84;
  const pullFolder = pulling ? folders.find(f => f.id === pulling.folderId) : null;
  const pullIdx = pulling ? folders.findIndex(f => f.id === pulling.folderId) : -1;

  return (
    <section className="vh-roster" role="dialog" aria-modal="true" aria-label="員工名冊">
      <header className="vh-ros-head">
        <div className="vh-ros-title">
          <span className="vh-ros-bar" aria-hidden="true" />
          <h2>員工名冊</h2>
          <span className="vh-ros-count">{agents.length} 個節點 · {folders.length} 層分類</span>
        </div>
        <button type="button" className="vh-ros-close" onClick={onClose} aria-label="關閉名冊">關閉 ✕</button>
      </header>

      <div className={`vh-ros-stage ${folders.length <= 3 ? 'few-folders' : ''}`}>
        <div
          className={`vh-waterfall ${pulling ? 'has-pull' : ''}`}
          style={{ height: totalH, '--wf-step': `${stepPx}px`, '--wf-max': String(maxIdx) } as CSSProperties}
        >
          {folders.map((f, idx) => {
            const cls = pulling
              ? idx < pullIdx ? 'is-back' : idx === pullIdx ? 'is-active' : 'is-front'
              : '';
            return (
              <div
                key={f.id}
                className={`vh-wf-folder ${f.isChief ? 'is-chief' : ''} ${cls}`}
                style={{ '--idx': idx, zIndex: pulling && idx > pullIdx ? 36 + idx : idx + 1 } as CSSProperties}
                data-folder={f.id}
              >
                <div className="vh-wf-tabs">
                  <div className="vh-wf-badge">{f.label}<span>{f.members.length}</span></div>
                  {f.members.length === 0 && <span className="vh-wf-empty">目前無節點</span>}
                  {f.members.map(a => (
                    <button
                      key={a.id}
                      type="button"
                      className={`vh-f-tab s-${a.state} ${pulling?.agent.id === a.id ? 'picked' : ''}`}
                      onClick={() => openMember(f.id, a)}
                      title={`${a.name} · ${BACKEND_LABEL[a.backend]} · ${STATE_LABEL[a.state]}`}
                    >
                      <span className="vh-f-dot" aria-hidden="true" />
                      <span className="vh-f-name">{shortTab(a.name)}</span>
                    </button>
                  ))}
                </div>
                <div className={`vh-wf-front ${pulling?.folderId === f.id ? 'is-tipped' : ''}`} />
              </div>
            );
          })}

          {pulling && (
            <div className={`vh-extract-jacket stage-${pulling.stage}`} aria-live="polite">
              <div className="vh-ej-head">
                <span className="vh-ej-tab">{pullFolder?.label ?? '節點'}</span>
                <span className="vh-ej-meta">{BACKEND_LABEL[pulling.agent.backend]} · {pulling.agent.model || '預設模型'}</span>
              </div>
              <div className="vh-ej-name">{pulling.agent.name}</div>
              <div className="vh-ej-roles">
                <span className="vh-ej-role is-state">{STATE_LABEL[pulling.agent.state]}</span>
                {(pulling.agent.tags ?? []).slice(0, 4).map(t => (
                  <span key={t} className="vh-ej-role">{t}</span>
                ))}
              </div>
              <div className="vh-ej-path">{pulling.agent.cwd || '（未指定工作目錄）'}</div>
            </div>
          )}
        </div>
        <p className="vh-ros-hint">資料來源：目前主控台存活節點（依總管與專案標籤分組）。點選分頁抽出並開啟對話。</p>
      </div>
    </section>
  );
}
