export const INITIAL_VISIBLE = 60;
export const LOAD_STEP = 80;
export const HISTORY_CACHE_LIMIT = 4;
export const HISTORY_CACHE_TTL_MS = 10_000;

export function sliceVisibleItems<T>(items: readonly T[], visibleCount: number): { visible: readonly T[]; hiddenCount: number } {
  const count = Math.max(0, Math.floor(visibleCount));
  if (items.length <= count) return { visible: items, hiddenCount: 0 };
  const start = items.length - count;
  return { visible: items.slice(start), hiddenCount: start };
}

export function nextVisibleCount(total: number, current: number, step = LOAD_STEP): number {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeCurrent = Math.max(0, Math.floor(current));
  return Math.min(safeTotal, safeCurrent + Math.max(1, Math.floor(step)));
}

export interface HistoryCache<E> {
  get(agentId: string): E[] | null;
  set(agentId: string, events: E[]): void;
  delete(agentId: string): void;
  clear(): void;
  size(): number;
}

export function createHistoryCache<E>(options?: {
  limit?: number;
  ttlMs?: number;
  now?: () => number;
}): HistoryCache<E> {
  const limit = Math.max(1, options?.limit ?? HISTORY_CACHE_LIMIT);
  const ttlMs = Math.max(0, options?.ttlMs ?? HISTORY_CACHE_TTL_MS);
  const now = options?.now ?? (() => Date.now());
  const map = new Map<string, { events: E[]; ts: number }>();

  return {
    get(agentId: string): E[] | null {
      const hit = map.get(agentId);
      if (!hit) return null;
      if (now() - hit.ts > ttlMs) {
        map.delete(agentId);
        return null;
      }
      // Refresh LRU order
      map.delete(agentId);
      map.set(agentId, hit);
      return hit.events;
    },
    set(agentId: string, events: E[]): void {
      map.delete(agentId);
      map.set(agentId, { events, ts: now() });
      while (map.size > limit) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    delete(agentId: string): void {
      map.delete(agentId);
    },
    clear(): void {
      map.clear();
    },
    size(): number {
      return map.size;
    },
  };
}
