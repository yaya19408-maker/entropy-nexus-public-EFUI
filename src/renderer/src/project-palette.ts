import { projectOrderByCount, projectSlot, type ProjectTagSlot } from '../../shared/node-tags';

let latestOrder: string[] = [];

/** 依非總管頂層節點數量由多到少(同數依 zh-Hant 固定排序)計算專案順序;不依賴 localStorage,重開穩定不跳。 */
export function syncProjectOrder(
  agents: Array<{ id: string; parentId: string | null; tags?: string[] }>,
  chiefId: string | null = null,
): string[] {
  const next = projectOrderByCount(agents, chiefId);
  latestOrder = next;
  return next;
}

export function getLatestProjectOrder(): readonly string[] {
  return latestOrder;
}

export function slotForProject(project: string, order?: readonly string[]): ProjectTagSlot {
  return projectSlot(project, order ?? latestOrder);
}
