import { useEffect, useState } from 'react';

const avatarCache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();

/** 共用角色頭像快取 hook：同一角色同時多個元件掛載時只呼叫一次 getAvatar。 */
export function useAvatar(character: string | undefined, on = true): string | null {
  const key = on && character ? character : '';
  const [url, setUrl] = useState<string | null>(() => (key ? avatarCache.get(key) ?? null : null));

  useEffect(() => {
    if (!key) { setUrl(null); return; }
    if (avatarCache.has(key)) { setUrl(avatarCache.get(key) ?? null); return; }
    let alive = true;
    let req = inflight.get(key);
    if (!req) {
      req = Promise.resolve()
        .then(() => window.nexus?.getAvatar?.(key))
        .then(
          u => {
            const val = u || null;
            avatarCache.set(key, val);
            inflight.delete(key);
            return val;
          },
          () => {
            avatarCache.set(key, null);
            inflight.delete(key);
            return null;
          },
        );
      inflight.set(key, req);
    }
    void req.then(val => { if (alive) setUrl(val); });
    return () => { alive = false; };
  }, [key]);

  return url;
}

/** 測試或角色立繪更新時清除頭像快取。 */
export function clearAvatarCache(character?: string): void {
  if (character) avatarCache.delete(character);
  else avatarCache.clear();
}
