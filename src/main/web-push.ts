import { createCipheriv, createDecipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, createSign, randomBytes, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RemoteRole } from '../shared/types';
import { normalizeAccess, visible } from './access';
import { inDnd, type RingDnd } from './call-ring';

/**
 * Web Push(零外部相依,使用 node:crypto 實作):
 * - VAPID (RFC 8292): ES256 JWT(raw R||S 64 bytes)
 * - Payload 加密 (RFC 8291 + RFC 8188): aes128gcm
 * - 安全:endpoint 僅限 https + 已知推播服務主機;金鑰與訂閱只存主控台資料目錄,不寫進 repo 或紀錄檔。
 */

export interface VapidKeys {
  /** base64url 未壓縮 P-256 公鑰(65 bytes, 0x04 開頭) */
  publicKey: string;
  /** base64url 原始 P-256 私鑰(32 bytes) */
  privateKey: string;
}

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type PushScope = 'all' | 'chief' | 'selected';

export interface PushPrefsPatch {
  notifyDone?: boolean;
  scope?: PushScope;
  agentIds?: string[];
  dnd?: Partial<RingDnd>;
}

export interface StoredPushSub {
  id: string;
  deviceId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  notifyDone: boolean;
  /** 通知範圍(舊訂閱無此欄位時視為 all)。 */
  scope?: PushScope;
  /** scope='selected' 時允許推播的頂層節點 id。 */
  agentIds?: string[];
  /** 勿擾時段(以主控台電腦時區為準;可跨午夜;舊訂閱無此欄位時視為關閉)。 */
  dnd?: RingDnd;
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_PUSH_DND: RingDnd = { enabled: false, start: '23:00', end: '08:00' };
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function normalizePushDnd(input: unknown, fallback: RingDnd = DEFAULT_PUSH_DND): RingDnd {
  const o = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : fallback.enabled,
    start: typeof o.start === 'string' && HHMM_RE.test(o.start) ? o.start : fallback.start,
    end: typeof o.end === 'string' && HHMM_RE.test(o.end) ? o.end : fallback.end,
  };
}

export function normalizePushAgentIds(input: unknown, allow?: (id: string) => boolean): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of input) {
    if (typeof x !== 'string' || !x || x.length > 80 || seen.has(x)) continue;
    if (allow && !allow(x)) continue;
    seen.add(x);
    out.push(x);
    if (out.length >= 200) break;
  }
  return out;
}

export function normalizePushPrefsPatch(raw: unknown, allowAgent?: (id: string) => boolean): PushPrefsPatch {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const patch: PushPrefsPatch = {};
  if (typeof o.notifyDone === 'boolean') patch.notifyDone = o.notifyDone;
  if (o.scope === 'all' || o.scope === 'chief' || o.scope === 'selected') patch.scope = o.scope;
  if (Array.isArray(o.agentIds)) patch.agentIds = normalizePushAgentIds(o.agentIds, allowAgent);
  if (o.dnd && typeof o.dnd === 'object' && !Array.isArray(o.dnd)) {
    const d = o.dnd as Record<string, unknown>;
    const dnd: Partial<RingDnd> = {};
    if (typeof d.enabled === 'boolean') dnd.enabled = d.enabled;
    if (typeof d.start === 'string' && HHMM_RE.test(d.start)) dnd.start = d.start;
    if (typeof d.end === 'string' && HHMM_RE.test(d.end)) dnd.end = d.end;
    if (Object.keys(dnd).length) patch.dnd = dnd;
  }
  return patch;
}

/** 單一訂閱是否符合此次推播條件(done 開關、勿擾時段、通知範圍);舊訂閱無新欄位時維持原行為。 */
export function subMatchesPrefs(
  sub: Pick<StoredPushSub, 'notifyDone' | 'scope' | 'agentIds' | 'dnd'>,
  ctx: { kind: PushEventKind; root: string | null; chiefId: string | null; at: Date },
): boolean {
  if (ctx.kind === 'done' && !sub.notifyDone) return false;
  if (sub.dnd && inDnd(sub.dnd, ctx.at)) return false;
  const scope: PushScope = sub.scope === 'chief' || sub.scope === 'selected' ? sub.scope : 'all';
  if (scope === 'chief') return !!ctx.chiefId && ctx.root === ctx.chiefId;
  if (scope === 'selected') return !!ctx.root && Array.isArray(sub.agentIds) && sub.agentIds.includes(ctx.root);
  return true;
}

export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
}

export type PushEventKind = 'approval' | 'question' | 'error' | 'lost' | 'done';

const EVENT_LABEL: Record<PushEventKind, string> = {
  approval: '待授權',
  question: '有問題要問你',
  error: '出錯',
  lost: '失聯',
  done: '回合結束',
};

const EXACT_PUSH_HOSTS = new Set([
  'web.push.apple.com',
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
]);

const WNS_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com$/;
const DEFAULT_SUBJECT = 'https://github.com/yaya19408-maker/entropy-nexus-public-EFUI';
const DEFAULT_RECORD_SIZE = 4096;
const MAX_SUBS_PER_DEVICE = 4;

export const b64u = (buf: Buffer): string => buf.toString('base64url');
export const unb64u = (s: string): Buffer => Buffer.from(s, 'base64url');

/** 嚴格驗證推播 endpoint:必須是 https、無帳密、預設 443 埠、主機在白名單內。 */
export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 16 || endpoint.length > 2048) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  if (u.username !== '' || u.password !== '') return false;
  if (u.port !== '' && u.port !== '443') return false;
  const host = u.hostname.toLowerCase();
  if (!host || host.endsWith('.')) return false;
  return EXACT_PUSH_HOSTS.has(host) || WNS_HOST_RE.test(host);
}

/** 檢查訂閱物件格式並正規化;不合法回傳 null。 */
export function normalizeSubscription(input: unknown): PushSubscription | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  if (!isAllowedPushEndpoint(o.endpoint)) return null;
  const keys = o.keys as Record<string, unknown> | undefined;
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]{20,32}$/.test(keys.auth)) return null;
  const pub = unb64u(keys.p256dh);
  const auth = unb64u(keys.auth);
  if (pub.length !== 65 || pub[0] !== 0x04 || auth.length !== 16) return null;
  return { endpoint: o.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** Node 的 getPrivateKey() 開頭是 0 時會少一個位元組(約 1/256),一律左補到 32 位元組。 */
const pad32 = (b: Buffer): Buffer => (b.length < 32 ? Buffer.concat([Buffer.alloc(32 - b.length), b]) : b);

/** 產生 VAPID P-256 金鑰對(以原始 65B 公鑰 / 32B 私鑰保存)。 */
export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: b64u(ecdh.getPublicKey()),
    privateKey: b64u(pad32(ecdh.getPrivateKey())),
  };
}

function vapidPrivateKeyObject(keys: VapidKeys): KeyObject {
  const pub = unb64u(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('invalid VAPID public key');
  const d = pad32(unb64u(keys.privateKey)); // 舊版可能已存下少一位元組的金鑰
  if (d.length !== 32) throw new Error('invalid VAPID private key');
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
      d: b64u(d),
    },
    format: 'jwk',
  });
}

export function vapidPublicKeyObject(publicKey: string): KeyObject {
  const pub = unb64u(publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('invalid VAPID public key');
  return createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
    },
    format: 'jwk',
  });
}

/** 建立 RFC 8292 VAPID Authorization 標頭(`vapid t=<jwt>, k=<pub>`)。 */
export function buildVapidAuthHeader(
  endpoint: string,
  keys: VapidKeys,
  subject = DEFAULT_SUBJECT,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: subject })));
  const signingInput = `${header}.${claims}`;
  const signer = createSign('SHA256');
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign({ key: vapidPrivateKeyObject(keys), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${signingInput}.${b64u(sig)}, k=${keys.publicKey}`;
}

// ---- RFC 5869 HKDF (SHA-256) ----
export function hkdfExtract(salt: Buffer, ikm: Buffer): Buffer {
  return createHmac('sha256', salt).update(ikm).digest();
}

export function hkdfExpand(prk: Buffer, info: Buffer, length: number): Buffer {
  const blocks: Buffer[] = [];
  let prev = Buffer.alloc(0);
  let total = 0;
  for (let counter = 1; total < length; counter++) {
    prev = createHmac('sha256', prk).update(prev).update(info).update(Buffer.from([counter])).digest();
    blocks.push(prev);
    total += prev.length;
  }
  return Buffer.concat(blocks).subarray(0, length);
}

const KEY_INFO_PREFIX = Buffer.from('WebPush: info\0', 'ascii');
const CEK_INFO = Buffer.from('Content-Encoding: aes128gcm\0', 'ascii');
const NONCE_INFO = Buffer.from('Content-Encoding: nonce\0', 'ascii');

/** RFC 8291 §3.3 / §3.4 與 RFC 8188 金鑰衍生(獨立匯出供附錄 A 測試向量核對)。 */
export function deriveAes128GcmParams(args: {
  uaPublic: Buffer;
  authSecret: Buffer;
  asPrivate: Buffer;
  salt: Buffer;
}): { asPublic: Buffer; ecdhSecret: Buffer; ikm: Buffer; cek: Buffer; nonce: Buffer } {
  const { uaPublic, authSecret, asPrivate, salt } = args;
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('invalid ua public key');
  if (authSecret.length !== 16) throw new Error('invalid auth secret');
  if (asPrivate.length !== 32) throw new Error('invalid as private key');
  if (salt.length !== 16) throw new Error('invalid salt');

  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(asPrivate);
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([KEY_INFO_PREFIX, uaPublic, asPublic]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);

  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, CEK_INFO, 16);
  const nonce = hkdfExpand(prk, NONCE_INFO, 12);
  return { asPublic, ecdhSecret, ikm, cek, nonce };
}

/** 依 RFC 8291 + RFC 8188 (`aes128gcm`) 加密單筆推播訊息。 */
export function encryptPushPayload(
  plaintext: Buffer | string,
  subscription: PushSubscription,
  opts: { salt?: Buffer; asPrivate?: Buffer; recordSize?: number } = {},
): Buffer {
  const pt = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const uaPublic = unb64u(subscription.keys.p256dh);
  const authSecret = unb64u(subscription.keys.auth);
  const salt = opts.salt ?? randomBytes(16);
  const asPrivate = opts.asPrivate ?? (() => {
    const e = createECDH('prime256v1');
    e.generateKeys();
    return pad32(e.getPrivateKey());
  })();
  const rs = opts.recordSize ?? DEFAULT_RECORD_SIZE;
  if (pt.length + 17 > rs) throw new Error('push payload exceeds record size');

  const { asPublic, cek, nonce } = deriveAes128GcmParams({ uaPublic, authSecret, asPrivate, salt });
  // RFC 8188: 單一最終紀錄加上 0x02 結尾分隔符
  const padded = Buffer.concat([pt, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, ciphertext]);
}

/** 解密 RFC 8291 `aes128gcm` 封包(供測試往返驗證使用)。 */
export function decryptPushPayload(body: Buffer, uaPrivate: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const ciphertext = data.subarray(0, data.length - 16);
  const authTag = data.subarray(data.length - 16);

  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const uaPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(asPublic);

  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([KEY_INFO_PREFIX, uaPublic, asPublic]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, CEK_INFO, 16);
  const nonce = hkdfExpand(prk, NONCE_INFO, 12);

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) end--;
  if (end < 0 || padded[end] !== 0x02) throw new Error('invalid RFC 8188 padding delimiter');
  return padded.subarray(0, end);
}

/** 推播內容只放節點名稱與事件類型,不含指令、回覆、檔名或錯誤細節。 */
export function formatPushNotification(agentName: string, kind: PushEventKind, agentId: string): PushPayload {
  const safeName = String(agentName || '節點').replace(/\s+/g, ' ').trim().slice(0, 40) || '節點';
  return {
    title: 'Entropy Nexus',
    body: `${safeName} · ${EVENT_LABEL[kind]}`,
    tag: `en-${String(agentId).replace(/[^\w-]/g, '').slice(0, 40)}-${kind}`,
    url: '/',
  };
}

export async function sendWebPush(
  sub: PushSubscription,
  payload: PushPayload,
  vapidKeys: VapidKeys,
  opts: { subject?: string; ttl?: number; urgency?: 'high' | 'normal'; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status: number; gone: boolean }> {
  if (!isAllowedPushEndpoint(sub.endpoint)) return { ok: false, status: 0, gone: true };
  const body = encryptPushPayload(JSON.stringify(payload), sub);
  const auth = buildVapidAuthHeader(sub.endpoint, vapidKeys, opts.subject);
  const doFetch = opts.fetchImpl ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const res = await doFetch(sub.endpoint, {
      method: 'POST',
      headers: {
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(opts.ttl ?? 3600),
        Urgency: opts.urgency ?? 'high',
        Authorization: auth,
      },
      body: new Uint8Array(body),
      // 不追蹤轉址,防止推播服務回傳 3xx 把請求導向內網
      redirect: 'manual',
      signal: ctl.signal,
    });
    const status = res.status;
    return { ok: status >= 200 && status < 300, status, gone: status === 404 || status === 410 };
  } catch {
    return { ok: false, status: 0, gone: false };
  } finally {
    clearTimeout(timer);
  }
}

interface PersistedState {
  vapid: VapidKeys;
  subs: StoredPushSub[];
}

/**
 * 管理 VAPID 金鑰與各裝置的 Web Push 訂閱。
 * 只存於主控台資料目錄(web-push.json),不會寫入 repo 或紀錄檔。
 */
export class WebPushService {
  private readonly file: string;
  private state: PersistedState;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'web-push.json');
    this.state = this.load();
  }

  private load(): PersistedState {
    try {
      if (existsSync(this.file)) {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<PersistedState>;
        if (parsed.vapid?.publicKey && parsed.vapid?.privateKey && Array.isArray(parsed.subs)) {
          const subs = parsed.subs.filter(s => s && typeof s.deviceId === 'string' && normalizeSubscription(s));
          return { vapid: parsed.vapid, subs };
        }
      }
    } catch { /* 檔案損壞時重新產生 */ }
    const fresh: PersistedState = { vapid: generateVapidKeys(), subs: [] };
    this.save(fresh);
    return fresh;
  }

  private save(next: PersistedState = this.state): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch { /* 無法寫檔時保留記憶體狀態 */ }
  }

  publicKey(): string {
    return this.state.vapid.publicKey;
  }

  statusForDevice(deviceId: string): { publicKey: string; enabled: boolean; notifyDone: boolean; scope: PushScope; agentIds: string[]; dnd: RingDnd; count: number } {
    const mine = this.state.subs.filter(s => s.deviceId === deviceId);
    const first = mine[0];
    const scope: PushScope = first?.scope === 'chief' || first?.scope === 'selected' ? first.scope : 'all';
    const agentIds = Array.isArray(first?.agentIds) ? [...first.agentIds] : [];
    const dnd = normalizePushDnd(first?.dnd, DEFAULT_PUSH_DND);
    return {
      publicKey: this.state.vapid.publicKey,
      enabled: mine.length > 0,
      notifyDone: mine.some(s => s.notifyDone),
      scope,
      agentIds,
      dnd,
      count: mine.length,
    };
  }

  subscribe(deviceId: string, rawSub: unknown, notifyDone = false, prefs: PushPrefsPatch = {}): { ok: true; notifyDone: boolean; scope: PushScope; agentIds: string[]; dnd: RingDnd } {
    const sub = normalizeSubscription(rawSub);
    if (!sub) throw new Error('不支援的推播位址或訂閱格式');
    const now = Date.now();
    const prevSame = this.state.subs.find(s => s.deviceId === deviceId && s.endpoint === sub.endpoint) ?? this.state.subs.find(s => s.deviceId === deviceId);
    const scope: PushScope = prefs.scope ?? (prevSame?.scope === 'chief' || prevSame?.scope === 'selected' ? prevSame.scope : 'all');
    const agentIds = prefs.agentIds !== undefined ? [...prefs.agentIds] : (Array.isArray(prevSame?.agentIds) ? [...prevSame.agentIds] : []);
    const dnd = normalizePushDnd(prefs.dnd, normalizePushDnd(prevSame?.dnd, DEFAULT_PUSH_DND));
    const done = notifyDone === true;
    this.state.subs = this.state.subs.filter(s => s.endpoint !== sub.endpoint);
    const mine = this.state.subs.filter(s => s.deviceId === deviceId);
    if (mine.length >= MAX_SUBS_PER_DEVICE) {
      const oldest = mine.sort((a, b) => a.updatedAt - b.updatedAt)[0];
      this.state.subs = this.state.subs.filter(s => s.id !== oldest.id);
    }
    this.state.subs.push({
      id: randomBytes(6).toString('hex'),
      deviceId,
      endpoint: sub.endpoint,
      keys: sub.keys,
      notifyDone: done,
      scope,
      agentIds,
      dnd,
      createdAt: now,
      updatedAt: now,
    });
    this.save();
    return { ok: true, notifyDone: done, scope, agentIds, dnd };
  }

  setPrefs(deviceId: string, patchOrDone: boolean | PushPrefsPatch): { ok: true; notifyDone: boolean; scope: PushScope; agentIds: string[]; dnd: RingDnd } {
    const patch: PushPrefsPatch = typeof patchOrDone === 'boolean' ? { notifyDone: patchOrDone } : patchOrDone;
    let changed = false;
    for (const s of this.state.subs) {
      if (s.deviceId !== deviceId) continue;
      if (patch.notifyDone !== undefined) s.notifyDone = patch.notifyDone === true;
      if (patch.scope !== undefined) s.scope = patch.scope;
      if (patch.agentIds !== undefined) s.agentIds = [...patch.agentIds];
      if (patch.dnd !== undefined) s.dnd = normalizePushDnd(patch.dnd, normalizePushDnd(s.dnd, DEFAULT_PUSH_DND));
      s.updatedAt = Date.now();
      changed = true;
    }
    if (changed) this.save();
    const st = this.statusForDevice(deviceId);
    return { ok: true, notifyDone: st.notifyDone, scope: st.scope, agentIds: st.agentIds, dnd: st.dnd };
  }

  unsubscribe(deviceId: string, endpoint?: string): void {
    const before = this.state.subs.length;
    this.state.subs = this.state.subs.filter(s => {
      if (s.deviceId !== deviceId) return true;
      if (endpoint && s.endpoint !== endpoint) return true;
      return false;
    });
    if (this.state.subs.length !== before) this.save();
  }

  removeDevice(deviceId: string): void {
    this.unsubscribe(deviceId);
  }

  /** 依裝置角色、節點範圍、裝置自訂範圍與勿擾時段過濾後送出 Web Push;回傳 404/410 時自動移除失效訂閱。 */
  async notifyAgentEvent(params: {
    agentId: string;
    agentName: string;
    kind: PushEventKind;
    devices: Array<{ id: string; role?: RemoteRole; agents?: string[] | null }>;
    rootOf: (id: string) => string | null;
    chiefId?: string | null;
    now?: Date;
    fetchImpl?: typeof fetch;
  }): Promise<{ sent: number; pruned: number }> {
    if (!this.state.subs.length) return { sent: 0, pruned: 0 };
    const { agentId, agentName, kind, devices, rootOf, chiefId = null, now = new Date(), fetchImpl } = params;
    const root = rootOf(agentId);
    const allowedDevices = new Set<string>();
    for (const d of devices) {
      const access = normalizeAccess(d.role ?? 'full', d.agents ?? null);
      if (visible(access, root)) allowedDevices.add(d.id);
    }
    const targets = this.state.subs.filter(s =>
      allowedDevices.has(s.deviceId) && subMatchesPrefs(s, { kind, root, chiefId, at: now }),
    );
    if (!targets.length) return { sent: 0, pruned: 0 };

    const payload = formatPushNotification(agentName, kind, agentId);
    const urgency = kind === 'done' ? 'normal' : 'high';
    let sent = 0;
    const goneIds = new Set<string>();
    await Promise.all(targets.map(async sub => {
      const r = await sendWebPush(sub, payload, this.state.vapid, { urgency, fetchImpl });
      if (r.ok) sent++;
      else if (r.gone) goneIds.add(sub.id);
    }));
    if (goneIds.size) {
      this.state.subs = this.state.subs.filter(s => !goneIds.has(s.id));
      this.save();
    }
    return { sent, pruned: goneIds.size };
  }
}
