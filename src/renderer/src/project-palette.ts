import { projectSlot, updateProjectOrder, type ProjectTagSlot } from '../../shared/node-tags';

const STORAGE_KEY = 'nexus.projectPaletteOrder';

let cachedOrder: string[] | null = null;

function readOrder(): string[] {
  if (cachedOrder) return cachedOrder;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    cachedOrder = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  } catch {
    cachedOrder = [];
  }
  return cachedOrder;
}

function writeOrder(order: string[]): void {
  cachedOrder = order;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(order));
  } catch {
    /* ignore storage errors in restricted contexts */
  }
}

/** 依目前的節點清單同步並持久化專案配色順序,回傳穩定順序陣列。 */
export function syncProjectOrder(agents: Array<{ id: string; parentId: string | null; tags?: string[] }>): string[] {
  const prev = readOrder();
  const next = updateProjectOrder(prev, agents);
  if (next.length !== prev.length || next.some((v, i) => v !== prev[i])) writeOrder(next);
  return next;
}

export function slotForProject(project: string, order?: readonly string[]): ProjectTagSlot {
  return projectSlot(project, order ?? readOrder());
}
