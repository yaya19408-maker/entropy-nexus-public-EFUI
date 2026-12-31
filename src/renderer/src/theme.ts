import type { AgentState, Backend, Capability, Zone } from '../../shared/types';
import { backendColor, registerBackends } from '../../shared/backends';

// 配色集中在這裡(endfield-ui,docs/介面規範.md):紙與墨加唯一的黃色。黃色只表示待授權、異常這類需要你看一眼的狀態;
// 後台、總管的顏色是用來分辨身分的資料色,照舊保留。
export const COLOR = {
  bg: 0x191919,
  grid: 0xededed,
  accent: 0xededed,
  text: 0xededed,
  dim: 0xa3a3a3,
  warn: 0xfffa00,
  bad: 0xfffa00,
  chief: 0x3ee68a,
};

/** 後台的外框顏色(白板 #249:查後台登記表,自訂後台用新增時選的顏色)。 */
export const backendColorNum = (backend: Backend): number => parseInt(backendColor(backend).slice(1), 16);

/** 收到後台能力時登記自訂後台的名稱與顏色(主行程附在 Capability 上)。要在 setState 之前呼叫,畫面重畫時才查得到。 */
export function registerCaps(caps: Capability[]): void {
  registerBackends(caps.filter(c => c.custom).map(c => ({ id: c.backend, label: c.label ?? c.backend, color: c.color ?? '' })));
}

export const ZONE_COLOR: Record<Zone, number> = {
  standby: COLOR.accent,
  planning: COLOR.accent,
  active: COLOR.accent,
  auth: COLOR.warn,
  fault: COLOR.bad,
  chief: COLOR.chief,
};

export const ZONE_TITLE: Record<Zone, string> = {
  planning: '規劃 PLANNING',
  active: '執行 ACTIVE',
  standby: '待命 STANDBY',
  auth: '待授權 AUTH',
  fault: '異常 FAULT',
  chief: '總管 COMMAND',
};

export const STATE_COLOR: Record<AgentState, number> = {
  idle: COLOR.accent,
  sleeping: COLOR.dim,
  planning: COLOR.accent,
  working: COLOR.accent,
  awaiting: COLOR.warn,
  error: COLOR.bad,
  lost: COLOR.bad,
};

/** 會議室虛擬節點(任務清單 2-7):墨色粗外框、灰色內框、黃色直播點,和一般節點一眼分得開;開會中的參與者用黃色虛線外框。 */
export const MEETING_COLOR = {
  gold: 0xededed,
  cyan: 0xa3a3a3,
  live: 0xfffa00,
  member: 0xfffa00,
};

export const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
