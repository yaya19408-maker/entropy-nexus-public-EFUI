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

/** 給同一分組（含「總管」或專案標籤）回傳兄弟節點清單，供「翻開的檔案」書背分頁切換。 */
export function groupSiblingsOf(agents: AgentInfo[], chiefId: string | null, targetId: string): AgentInfo[] {
  const folders = groupAgents(agents, chiefId);
  const hit = folders.find(f => f.members.some(m => m.id === targetId));
  return hit ? hit.members : agents.slice(0, 8);
}

/** 角色卡顯示的人設文字（讀取既有 window.nexus.getPersona，無則顯示簡要說明）。 */
function summarizePersona(raw: string | null | undefined, agent: AgentInfo): string {
  const txt = (raw ?? '').trim();
  if (txt) {
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    return lines.slice(0, 5).join('\n');
  }
  const roleDesc = (agent.tags ?? []).length > 0 ? `職責：${(agent.tags ?? []).join('、')}` : '尚未設定人設文字';
  return `${roleDesc}\n工作目錄：${agent.cwd || '（未指定）'}`;
}

export interface RosterCardState {
  folderId: string;
  folderLabel: string;
  agent: AgentInfo;
  persona: string;
  stage: 'extract' | 'card';
}

/**
 * VH 整疊資料夾名冊（定案版 round11）：
 * - 點成員：前袋傾斜 → 從資料夾後方垂直抽出「角色卡」（沿用現有角色/人設資料）→ 自動翻開成對話窗
 * - 若從對話窗按「翻回角色卡」，會回到 paused 的互動角色卡（可按「翻開對話」或「回名冊」）
 * - Esc 直接回名冊（名冊開著時再按 Esc 關閉名冊回主面板）
 * - 無底部「資料來源：…」說明；狀態點皆為固定三色（無黃色）
 */
export function RosterModal({
  agents,
  chiefId,
  pausedCard = null,
  dialogOpen = false,
  onClearPaused,
  onOpenDialog,
  onClose,
}: {
  agents: AgentInfo[];
  chiefId: string | null;
  pausedCard?: { agentId: string; persona?: string } | null;
  dialogOpen?: boolean;
  onClearPaused?: () => void;
  onOpenDialog: (agentId: string, siblings: AgentInfo[], persona: string) => void;
  onClose: () => void;
}) {
  const folders = useMemo(() => groupAgents(agents, chiefId), [agents, chiefId]);
  const [pulling, setPulling] = useState<RosterCardState | null>(null);
  // React Bits Folder 進場轉場：資料夾翻開＋卡片依序升起（約 0.4s，遵守 prefers-reduced-motion）
  const [entered, setEntered] = useState(() => Boolean(pausedCard) || prefersReducedMotion());
  useEffect(() => {
    if (entered) return;
    let r1 = 0;
    let r2 = 0;
    r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, [entered]);
  const timer1 = useRef<number | null>(null);
  const timer2 = useRef<number | null>(null);
  const personaCache = useRef(new Map<string, string>());

  const clearTimers = () => {
    if (timer1.current !== null) { window.clearTimeout(timer1.current); timer1.current = null; }
    if (timer2.current !== null) { window.clearTimeout(timer2.current); timer2.current = null; }
  };

  // 若對話窗按「翻回角色卡」，停在該成員的角色卡上
  useEffect(() => {
    if (!pausedCard) return;
    clearTimers();
    const a = agents.find(x => x.id === pausedCard.agentId);
    if (!a) return;
    const f = folders.find(x => x.members.some(m => m.id === a.id));
    setPulling({
      folderId: f?.id ?? 'GENERAL',
      folderLabel: f?.label ?? '節點',
      agent: a,
      persona: pausedCard.persona ?? personaCache.current.get(a.character) ?? summarizePersona(null, a),
      stage: 'card',
    });
  }, [pausedCard, agents, folders]);

  useEffect(() => {
    if (dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (pulling) {
          clearTimers();
          setPulling(null);
          onClearPaused?.();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
    };
  }, [dialogOpen, pulling, onClose, onClearPaused]);

  useEffect(() => () => clearTimers(), []);

  const loadPersona = async (a: AgentInfo): Promise<string> => {
    if (!a.character) return summarizePersona(null, a);
    if (personaCache.current.has(a.character)) return personaCache.current.get(a.character)!;
    try {
      const raw = await window.nexus?.getPersona?.(a.character);
      const txt = summarizePersona(typeof raw === 'string' ? raw : raw?.text, a);
      personaCache.current.set(a.character, txt);
      return txt;
    } catch {
      return summarizePersona(null, a);
    }
  };

  const openMember = (folder: RosterFolder, agent: AgentInfo) => {
    clearTimers();
    onClearPaused?.();
    const sibs = folder.members.length >= 2 ? folder.members : agents.slice(0, 8);
    const initialPersona = agent.character && personaCache.current.has(agent.character)
      ? personaCache.current.get(agent.character)!
      : summarizePersona(null, agent);

    if (prefersReducedMotion()) {
      void loadPersona(agent).then(p => onOpenDialog(agent.id, sibs, p));
      return;
    }

    setPulling({ folderId: folder.id, folderLabel: folder.label, agent, persona: initialPersona, stage: 'extract' });

    let latestPersona = initialPersona;
    void loadPersona(agent).then(p => {
      latestPersona = p;
      setPulling(cur => (cur && cur.agent.id === agent.id ? { ...cur, persona: p } : cur));
    });

    // Stage 1: 抽出角色卡（0..340ms）→ Stage 2: 角色卡居中短停（340..720ms）→ 自動翻開成對話窗
    timer1.current = window.setTimeout(() => {
      setPulling(cur => (cur && cur.agent.id === agent.id ? { ...cur, stage: 'card' } : cur));
    }, 340);
    timer2.current = window.setTimeout(() => {
      setPulling(null);
      onOpenDialog(agent.id, sibs, latestPersona);
    }, 760);
  };

  const openFromCard = () => {
    if (!pulling) return;
    clearTimers();
    const f = folders.find(x => x.id === pulling.folderId);
    const sibs = f && f.members.length >= 2 ? f.members : agents.slice(0, 8);
    const { agent, persona } = pulling;
    setPulling(null);
    onClearPaused?.();
    onOpenDialog(agent.id, sibs, persona);
  };

  const backToRoster = () => {
    clearTimers();
    setPulling(null);
    onClearPaused?.();
  };

  const maxIdx = Math.max(1, folders.length - 1);
  // 依螢幕高度與資料夾層數自動調整層距，確保約 30 個節點 / 11 層分類全部可見不裁切
  const stepPx = Math.min(52, Math.max(36, Math.floor((Math.max(460, window.innerHeight - 170)) / Math.max(1, folders.length))));
  const totalH = maxIdx * stepPx + 82;
  const pullIdx = pulling ? folders.findIndex(f => f.id === pulling.folderId) : -1;

  return (
    <section
      className={`vh-roster ${entered ? 'is-open' : 'is-opening'} ${dialogOpen ? 'behind-dialog' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="員工名冊"
      data-vh-stage={pulling ? pulling.stage : 'idle'}
    >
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
                      onClick={() => openMember(f, a)}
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
            <div className={`vh-extract-jacket stage-${pulling.stage}`} data-role-card="1" aria-live="polite">
              <div className="vh-ej-head">
                <span className="vh-ej-tab">{pulling.folderLabel}</span>
                <span className="vh-ej-meta">{BACKEND_LABEL[pulling.agent.backend]} · {pulling.agent.model || '預設模型'}</span>
              </div>
              <div className="vh-ej-name">{pulling.agent.name}</div>
              <div className="vh-ej-roles">
                <span className="vh-ej-role is-state">{STATE_LABEL[pulling.agent.state]}</span>
                {(pulling.agent.tags ?? []).slice(0, 4).map(t => (
                  <span key={t} className="vh-ej-role">{t}</span>
                ))}
              </div>
              <div className="vh-ej-bio">{pulling.persona}</div>
              {pulling.stage === 'card' && (
                <div className="vh-ej-actions">
                  <button type="button" className="vh-ej-btn" onClick={backToRoster}>回名冊</button>
                  <button type="button" className="vh-ej-btn pri" onClick={openFromCard}>翻開對話</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
