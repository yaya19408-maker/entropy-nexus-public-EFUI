// 驗收:Web Push (RFC 8291 附錄 A 測試向量、RFC 8292 VAPID ES256、endpoint 白名單、權限過濾、撤銷清理、隱私、CSP)。
// 用法:node --no-warnings tests/web-push.test.mjs
import assert from 'node:assert/strict';
import { createVerify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);

const {
  b64u,
  buildVapidAuthHeader,
  decryptPushPayload,
  deriveAes128GcmParams,
  encryptPushPayload,
  formatPushNotification,
  generateVapidKeys,
  isAllowedPushEndpoint,
  sendWebPush,
  unb64u,
  vapidPublicKeyObject,
  WebPushService,
  normalizePushPrefsPatch,
  subMatchesPrefs,
} = await import('../src/main/web-push.ts');
const { httpRule } = await import('../src/main/access.ts');

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('[ok]', name); };

// 1. RFC 8291 Appendix A / Section 5 known-answer test vector
await test('RFC 8291 附錄 A 測試向量(ecdh_secret / IKM / CEK / NONCE / 封包與往返解密)', () => {
  const plaintext = 'When I grow up, I want to be a watermelon';
  const uaPublic = unb64u('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
  const authSecret = unb64u('BTBZMqHH6r4Tts7J_aSIgg');
  const asPrivate = unb64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const salt = unb64u('DGv6ra1nlYgDCS1FRnbzlw');

  const d = deriveAes128GcmParams({ uaPublic, authSecret, asPrivate, salt });
  assert.equal(b64u(d.ecdhSecret), 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs', 'ecdh_secret 不符');
  assert.equal(b64u(d.ikm), 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg', 'IKM 不符');
  assert.equal(b64u(d.cek), 'oIhVW04MRdy2XN9CiKLxTg', 'CEK 不符');
  assert.equal(b64u(d.nonce), '4h_95klXJ5E_qnoN', 'NONCE 不符');

  const body = encryptPushPayload(
    plaintext,
    { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: b64u(uaPublic), auth: b64u(authSecret) } },
    { salt, asPrivate, recordSize: 4096 },
  );
  // RFC 8291 §5 header: salt(16) || rs=4096(4) || idlen=65(1) || as_public(65)
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body.readUInt8(20), 65);
  assert.ok(b64u(body).startsWith('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z'), 'header 前綴不符');
  assert.ok(b64u(body.subarray(86)).startsWith('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd'), 'ciphertext 前綴不符');

  // 往返解密還原明文(含中文)
  const ua = generateVapidKeys();
  const utf8Msg = JSON.stringify({ title: 'Entropy Nexus', body: 'Atlas · 待授權' });
  const rtBody = encryptPushPayload(utf8Msg, { endpoint: 'https://fcm.googleapis.com/fcm/send/rt', keys: { p256dh: ua.publicKey, auth: b64u(authSecret) } });
  const recovered = decryptPushPayload(rtBody, unb64u(ua.privateKey), authSecret).toString('utf8');
  assert.equal(recovered, utf8Msg);
});

// 2. RFC 8292 VAPID ES256 JWT
await test('RFC 8292 VAPID ES256 簽章與標頭驗證', () => {
  const keys = generateVapidKeys();
  const nowSec = 1_700_000_000;
  const endpoint = 'https://web.push.apple.com/QMxyz123';
  const hdr = buildVapidAuthHeader(endpoint, keys, 'mailto:test@example.com', nowSec);
  const m = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(hdr);
  assert.ok(m, 'VAPID header 格式錯誤');
  assert.equal(m[3], keys.publicKey);

  const [hB64, pB64] = m[1].split('.');
  const jwtHeader = JSON.parse(unb64u(hB64).toString('utf8'));
  const claims = JSON.parse(unb64u(pB64).toString('utf8'));
  assert.deepEqual(jwtHeader, { typ: 'JWT', alg: 'ES256' });
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.exp, nowSec + 12 * 3600);
  assert.equal(claims.sub, 'mailto:test@example.com');

  const sig = unb64u(m[2]);
  assert.equal(sig.length, 64, 'ES256 raw signature 應為 64 bytes');
  const verifier = createVerify('SHA256');
  verifier.update(m[1]);
  verifier.end();
  assert.equal(verifier.verify({ key: vapidPublicKeyObject(keys.publicKey), dsaEncoding: 'ieee-p1363' }, sig), true);
});

// 3. Endpoint allowlist & SSRF hardening
await test('推播 endpoint 白名單與攻擊向量攔截', () => {
  const good = [
    'https://web.push.apple.com/QMabc',
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-bl2p.notify.windows.com/w/?token=abc',
    'https://a.b.notify.windows.com/w/',
  ];
  for (const e of good) assert.equal(isAllowedPushEndpoint(e), true, `應允許 ${e}`);

  const bad = [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://user:pass@fcm.googleapis.com/fcm/send/abc',
    'https://evilnotify.windows.com/w/',
    'https://notify.windows.com/w/',
    'https://fcm.googleapis.com./fcm/send/abc',
    'https://127.0.0.1/push',
    'https://localhost/push',
    'https://mybox.tail123.ts.net/push',
    'https://evil.example.com/push',
    'javascript:alert(1)',
    '',
  ];
  for (const e of bad) assert.equal(isAllowedPushEndpoint(e), false, `應拒絕 ${e}`);
});

// 4. Payload privacy
await test('推播內容只含節點名稱與事件類型', () => {
  const p = formatPushNotification('Atlas', 'approval', 'agent-1');
  assert.equal(p.title, 'Entropy Nexus');
  assert.equal(p.body, 'Atlas · 待授權');
  assert.equal(p.url, '/');
  assert.ok(!p.body.includes('secret'), '不可含額外細節');
});

// 5. WebPushService: persistence, permissions, viewer, done toggle, 410 prune, revoke, redirect: manual
await test('WebPushService 權限過濾、done 獨立開關、410 清除與撤銷刪除', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-web-push-'));
  try {
    const svc = new WebPushService(dir);
    assert.ok(existsSync(join(dir, 'web-push.json')), '金鑰應存於資料目錄');

    const mkSub = endpoint => {
      const keys = generateVapidKeys();
      return { endpoint, keys: { p256dh: keys.publicKey, auth: b64u(Buffer.alloc(16, 7)) } };
    };
    const sFull = mkSub('https://web.push.apple.com/full-1');
    const sViewerOk = mkSub('https://fcm.googleapis.com/fcm/send/viewer-ok');
    const sViewerNo = mkSub('https://updates.push.services.mozilla.com/wpush/v2/viewer-no');
    const sGone = mkSub('https://wns2-bl2p.notify.windows.com/w/?token=gone');

    svc.subscribe('d-full', sFull, false);
    svc.subscribe('d-viewer-ok', sViewerOk, true);
    svc.subscribe('d-viewer-no', sViewerNo, true);
    svc.subscribe('d-gone', sGone, false);

    assert.throws(() => svc.subscribe('d-bad', mkSub('https://evil.example.com/push')));

    const devices = [
      { id: 'd-full', role: 'full', agents: null },
      { id: 'd-viewer-ok', role: 'viewer', agents: ['a1'] },
      { id: 'd-viewer-no', role: 'viewer', agents: ['a2'] },
      { id: 'd-gone', role: 'operator', agents: ['a1'] },
    ];
    const seen = [];
    const fakeFetch = async (url, init) => {
      seen.push({ url, redirect: init.redirect, enc: init.headers['Content-Encoding'] });
      if (url === sGone.endpoint) return { status: 410 };
      return { status: 201 };
    };

    const r1 = await svc.notifyAgentEvent({
      agentId: 'a1', agentName: 'Atlas', kind: 'approval', devices, rootOf: id => id, fetchImpl: fakeFetch,
    });
    assert.equal(r1.sent, 2);
    assert.equal(r1.pruned, 1);
    assert.deepEqual(seen.map(x => x.url).sort(), [sFull.endpoint, sGone.endpoint, sViewerOk.endpoint].sort());
    assert.ok(seen.every(x => x.redirect === 'manual' && x.enc === 'aes128gcm'), '不可追蹤轉址且必須為 aes128gcm');
    assert.equal(svc.statusForDevice('d-gone').enabled, false, '410 應自動移除訂閱');

    // done 事件只寄給 notifyDone: true 的訂閱
    seen.length = 0;
    const r2 = await svc.notifyAgentEvent({
      agentId: 'a1', agentName: 'Atlas', kind: 'done', devices, rootOf: id => id, fetchImpl: fakeFetch,
    });
    assert.equal(r2.sent, 1);
    assert.deepEqual(seen.map(x => x.url), [sViewerOk.endpoint]);

    // 撤銷裝置時刪除訂閱
    svc.removeDevice('d-viewer-ok');
    assert.equal(svc.statusForDevice('d-viewer-ok').enabled, false);

    // 重新載入仍保留金鑰與剩餘訂閱
    const svc2 = new WebPushService(dir);
    assert.equal(svc2.publicKey(), svc.publicKey());
    assert.equal(svc2.statusForDevice('d-full').enabled, true);

    // sendWebPush 直接拒絕非白名單 endpoint
    const badRes = await sendWebPush(mkSub('https://127.0.0.1/x'), formatPushNotification('A', 'error', 'a1'), generateVapidKeys(), { fetchImpl: fakeFetch });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.gone, true);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

// 6. access.ts rules + remote.ts CSP & SW syntax
await test('access.ts 推播端點權限、remote.ts 同源 CSP 與 sw.js 語法', () => {
  for (const [m, p] of [['GET', '/api/push/key'], ['POST', '/api/push/subscribe'], ['POST', '/api/push/prefs'], ['POST', '/api/push/unsubscribe']]) {
    const r = httpRule(m, p);
    assert.equal(r.level, 'read', `${m} ${p} 應為 read 等級`);
    assert.equal(r.scope, undefined);
  }
  const remoteSrc = readFileSync(new URL('../src/main/remote.ts', import.meta.url), 'utf8');
  assert.ok(remoteSrc.includes(`worker-src 'self'; manifest-src 'self'`), '手機 CSP 應包含同源 worker-src 與 manifest-src');
  assert.ok(remoteSrc.includes('pushSvc?.removeDevice(id)'), '撤銷配對應刪除推播訂閱');
  assert.ok(remoteSrc.includes("req.method === 'POST' && req.headers.origin"), 'POST 應檢查 Origin 與 Host 一致');
  const swSrc = readFileSync(new URL('../src/main/remote-sw.js', import.meta.url), 'utf8');
  assert.doesNotThrow(() => new Function(swSrc), 'remote-sw.js 語法錯誤');
  assert.ok(swSrc.includes('showNotification') && swSrc.includes('notificationclick'));
});

// 7. 通知範圍、指定節點、跨午夜勿擾、舊訂閱相容、按裝置隔離、UI 檢查
await test('WebPushService 通知範圍(all/chief/selected)、跨午夜勿擾(略過不補送)與舊訂閱相容', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'nexus-web-push-filter-'));
  try {
    const svc = new WebPushService(dir);
    const mkSub = endpoint => {
      const keys = generateVapidKeys();
      return { endpoint, keys: { p256dh: keys.publicKey, auth: b64u(Buffer.alloc(16, 9)) } };
    };
    const sAll = mkSub('https://web.push.apple.com/all');
    const sChief = mkSub('https://fcm.googleapis.com/fcm/send/chief');
    const sSel = mkSub('https://updates.push.services.mozilla.com/wpush/v2/sel');
    const sDnd = mkSub('https://wns2-bl2p.notify.windows.com/w/?token=dnd');
    const sLegacy = mkSub('https://web.push.apple.com/legacy');

    svc.subscribe('d-all', sAll, false, { scope: 'all' });
    svc.subscribe('d-chief', sChief, false, { scope: 'chief' });
    svc.subscribe('d-sel', sSel, false, { scope: 'selected', agentIds: ['a1'] });
    svc.subscribe('d-dnd', sDnd, false, { scope: 'all', dnd: { enabled: true, start: '23:00', end: '08:00' } });
    // 模擬舊訂閱(存檔內沒有 scope / agentIds / dnd 欄位)
    svc.subscribe('d-legacy', sLegacy, false);
    const rawFile = JSON.parse(readFileSync(join(dir, 'web-push.json'), 'utf8'));
    const leg = rawFile.subs.find(x => x.deviceId === 'd-legacy');
    delete leg.scope; delete leg.agentIds; delete leg.dnd;
    writeFileSync(join(dir, 'web-push.json'), JSON.stringify(rawFile));
    const svc2 = new WebPushService(dir);

    const devices = [
      { id: 'd-all', role: 'full', agents: null },
      { id: 'd-chief', role: 'full', agents: null },
      { id: 'd-sel', role: 'viewer', agents: ['a1', 'a2'] },
      { id: 'd-dnd', role: 'full', agents: null },
      { id: 'd-legacy', role: 'full', agents: null },
    ];
    const rootOf = id => (id === 'sub-chief' ? 'chief' : id);
    const seen = [];
    const fakeFetch = async url => { seen.push(url); return { status: 201 }; };
    const atLocal = (h, m) => new Date(2026, 11, 26, h, m, 0, 0);

    // 1) 一般時間(12:00)總管事件:d-all, d-chief, d-dnd, d-legacy 收到;d-sel 沒勾選總管
    seen.length = 0;
    await svc2.notifyAgentEvent({ agentId: 'chief', agentName: 'Chief', kind: 'approval', devices, rootOf, chiefId: 'chief', now: atLocal(12, 0), fetchImpl: fakeFetch });
    assert.deepEqual(seen.sort(), [sAll.endpoint, sChief.endpoint, sDnd.endpoint, sLegacy.endpoint].sort());

    // 2) 總管的子代理事件:d-chief 也會收到(root === chief)
    seen.length = 0;
    await svc2.notifyAgentEvent({ agentId: 'sub-chief', agentName: 'Sub', kind: 'error', devices, rootOf, chiefId: 'chief', now: atLocal(12, 0), fetchImpl: fakeFetch });
    assert.ok(seen.includes(sChief.endpoint));

    // 3) 23:30 跨午夜勿擾中,a1 事件:d-dnd 直接略過;d-all, d-sel, d-legacy 收到;d-chief 不收
    seen.length = 0;
    await svc2.notifyAgentEvent({ agentId: 'a1', agentName: 'A1', kind: 'question', devices, rootOf, chiefId: 'chief', now: atLocal(23, 30), fetchImpl: fakeFetch });
    assert.deepEqual(seen.sort(), [sAll.endpoint, sSel.endpoint, sLegacy.endpoint].sort());

    // 4) 07:59 仍在勿擾;08:00 結束勿擾且不會補送 23:30 那筆
    assert.equal(subMatchesPrefs({ notifyDone: false, dnd: { enabled: true, start: '23:00', end: '08:00' } }, { kind: 'error', root: 'a1', chiefId: 'chief', at: atLocal(7, 59) }), false);
    assert.equal(subMatchesPrefs({ notifyDone: false, dnd: { enabled: true, start: '23:00', end: '08:00' } }, { kind: 'error', root: 'a1', chiefId: 'chief', at: atLocal(8, 0) }), true);
    assert.equal(subMatchesPrefs({ notifyDone: false, dnd: { enabled: true, start: '23:00', end: '08:00' } }, { kind: 'error', root: 'a1', chiefId: 'chief', at: atLocal(23, 0) }), false);
    // 開始 == 結束視為整天勿擾
    assert.equal(subMatchesPrefs({ notifyDone: false, dnd: { enabled: true, start: '09:00', end: '09:00' } }, { kind: 'error', root: 'a1', chiefId: 'chief', at: atLocal(15, 0) }), false);
    seen.length = 0;
    await svc2.notifyAgentEvent({ agentId: 'a2', agentName: 'A2', kind: 'error', devices, rootOf, chiefId: 'chief', now: atLocal(8, 0), fetchImpl: fakeFetch });
    assert.deepEqual(seen.sort(), [sAll.endpoint, sDnd.endpoint, sLegacy.endpoint].sort());

    // 5) 裝置設定互不影響,且 setPrefs 支援部分更新 DND / 過濾不可見節點
    const patched = normalizePushPrefsPatch({ scope: 'selected', agentIds: ['a1', 'hidden', 'a1'], dnd: { enabled: true, start: 'bad' } }, id => id === 'a1');
    assert.deepEqual(patched, { scope: 'selected', agentIds: ['a1'], dnd: { enabled: true } });
    svc2.setPrefs('d-sel', { dnd: { enabled: true } });
    assert.deepEqual(svc2.statusForDevice('d-sel').dnd, { enabled: true, start: '23:00', end: '08:00' });
    assert.equal(svc2.statusForDevice('d-all').dnd.enabled, false);

    // 6) 若裝置權限後來縮小,即使 agentIds 殘留舊 id 也不會外洩通知
    seen.length = 0;
    await svc2.notifyAgentEvent({
      agentId: 'a1', agentName: 'A1', kind: 'error',
      devices: [{ id: 'd-sel', role: 'viewer', agents: ['a2'] }],
      rootOf, chiefId: 'chief', now: atLocal(12, 0), fetchImpl: fakeFetch,
    });
    assert.deepEqual(seen, []);

    // 7) remote-page.html 腳本語法與畫面元素(含主控台時區說明)
    const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8');
    const m = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(m, '找不到 <script>');
    assert.doesNotThrow(() => new Function(m[1]), 'remote-page.html 語法錯誤');
    for (const id of ['push-scope', 'push-dnd-on', 'push-dnd-start', 'push-dnd-end']) {
      assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
    }
    assert.ok(html.includes('時間以主控台電腦時區為準'), '缺少主控台電腦時區說明');
    const remoteSrc = readFileSync(new URL('../src/main/remote.ts', import.meta.url), 'utf8');
    assert.ok(remoteSrc.includes('chiefId: core?.snapshotChiefId() ?? null'), 'remotePush 應傳遞 chiefId');
    assert.ok(remoteSrc.includes('normalizePushPrefsPatch(b, allowPushNode)'), '/api/push/* 應過濾不可見節點');
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

console.log(`\n[web-push] ${passed} 項通過`);
