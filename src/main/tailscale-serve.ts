import { execFile } from 'node:child_process';

const TS_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

interface ServeStatusJson {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
}

/**
 * 解析 `tailscale serve status --json` 輸出,找出將根路徑 `/` 代理到本機 targetPort 的 HTTPS 網址。
 * 找不到、不是 HTTPS、不是指向本機遠端埠、或 JSON 無效時回傳 null。
 */
export function parseTailscaleServeUrl(rawJson: string, targetPort: number): string | null {
  if (!rawJson || !Number.isInteger(targetPort) || targetPort <= 0 || targetPort > 65535) return null;
  let data: ServeStatusJson;
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return null;
    data = parsed as ServeStatusJson;
  } catch {
    return null;
  }
  const web = data.Web;
  if (!web || typeof web !== 'object') return null;
  const tcp = data.TCP && typeof data.TCP === 'object' ? data.TCP : null;
  const funnel = data.AllowFunnel && typeof data.AllowFunnel === 'object' ? data.AllowFunnel : null;

  const candidates: Array<{ url: string; isFunnel: boolean }> = [];
  for (const [hostPort, cfg] of Object.entries(web)) {
    const m = /^([^:\s]+):(\d{1,5})$/.exec(hostPort.trim());
    if (!m) continue;
    const host = m[1].toLowerCase();
    const port = Number(m[2]);
    if (!TS_HOST_RE.test(host) || port <= 0 || port > 65535) continue;
    if (tcp && tcp[m[2]]?.HTTPS !== true) continue;
    const proxy = cfg?.Handlers?.['/']?.Proxy;
    if (typeof proxy !== 'string' || !proxy) continue;
    let p: URL;
    try { p = new URL(proxy); } catch { continue; }
    if (p.protocol !== 'http:') continue;
    if (!LOOPBACK_HOSTS.has(p.hostname.toLowerCase())) continue;
    if (Number(p.port || 80) !== targetPort) continue;
    if (p.pathname !== '/') continue;
    const url = port === 443 ? `https://${host}` : `https://${host}:${port}`;
    candidates.push({ url, isFunnel: funnel?.[hostPort] === true });
  }
  if (!candidates.length) return null;
  // 優先回傳非 Funnel(僅限 tailnet 內)的設定
  return (candidates.find(c => !c.isFunnel) ?? candidates[0]).url;
}

const cache = new Map<number, { at: number; url: string | null }>();
const CACHE_MS = 30_000;

/**
 * 唯讀偵測 tailscale serve HTTPS 代理網址(只呼叫 `tailscale serve status --json`,不修改任何設定)。
 * 逾時或失敗時回傳 null,絕不影響面板顯示。
 */
export function detectTailscaleServeUrl(targetPort: number, timeoutMs = 2500): Promise<string | null> {
  const hit = cache.get(targetPort);
  if (hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.url);
  return new Promise(resolve => {
    let settled = false;
    const done = (url: string | null) => {
      if (settled) return;
      settled = true;
      cache.set(targetPort, { at: Date.now(), url });
      resolve(url);
    };
    try {
      execFile('tailscale', ['serve', 'status', '--json'], { timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 }, (err, stdout) => {
        if (err || !stdout) { done(null); return; }
        done(parseTailscaleServeUrl(String(stdout), targetPort));
      });
    } catch {
      done(null);
    }
  });
}
