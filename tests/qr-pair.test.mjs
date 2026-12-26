// 驗收:tailscale serve HTTPS 網址偵測、配對連結網域驗證(忽略他站 QR)、內嵌 jsQR 版本/SHA-256 與真實 QR 影像解碼、最小 CSP。
// 用法:node --no-warnings tests/qr-pair.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);

const { parseTailscaleServeUrl } = await import('../src/main/tailscale-serve.ts');
const require = createRequire(import.meta.url);
const QRCode = require('qrcode');
const jsQR = require('../src/main/vendor/jsQR.js');

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('[ok]', name); };

await test('parseTailscaleServeUrl: 偵測指向本機遠端埠的 HTTPS 代理,忽略無關設定', () => {
  const valid = JSON.stringify({
    TCP: { '443': { HTTPS: true } },
    Web: { 'mybox.tail123.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47615' } } } },
    AllowFunnel: { 'mybox.tail123.ts.net:443': false },
  });
  assert.equal(parseTailscaleServeUrl(valid, 47615), 'https://mybox.tail123.ts.net');
  assert.equal(parseTailscaleServeUrl(valid, 47616), null, '不同埠應回 null');

  const non443 = JSON.stringify({
    TCP: { '8443': { HTTPS: true } },
    Web: { 'mybox.tail123.ts.net:8443': { Handlers: { '/': { Proxy: 'http://localhost:47615/' } } } },
  });
  assert.equal(parseTailscaleServeUrl(non443, 47615), 'https://mybox.tail123.ts.net:8443');

  const httpOnly = JSON.stringify({
    TCP: { '80': { HTTPS: false } },
    Web: { 'mybox.tail123.ts.net:80': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47615' } } } },
  });
  assert.equal(parseTailscaleServeUrl(httpOnly, 47615), null, '非 HTTPS 應回 null');

  const evilHost = JSON.stringify({
    TCP: { '443': { HTTPS: true } },
    Web: { 'evil.example.com:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47615' } } } },
  });
  assert.equal(parseTailscaleServeUrl(evilHost, 47615), null, '非 *.ts.net 應回 null');

  const preferNonFunnel = JSON.stringify({
    TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
    Web: {
      'pub.tail123.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47615' } } },
      'priv.tail123.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47615' } } },
    },
    AllowFunnel: { 'pub.tail123.ts.net:443': true, 'priv.tail123.ts.net:8443': false },
  });
  assert.equal(parseTailscaleServeUrl(preferNonFunnel, 47615), 'https://priv.tail123.ts.net:8443');

  assert.equal(parseTailscaleServeUrl('{bad json', 47615), null);
  assert.equal(parseTailscaleServeUrl('{}', 47615), null);
});

await test('extractPairCode: 只接受同源配對網址,他站 QR 一律忽略', () => {
  const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8');
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, '找不到 <script>');
  const start = m[1].indexOf('const PAIR_CODE_RE =');
  const end = m[1].indexOf('let qrStream =');
  assert.ok(start >= 0 && end > start, '找不到 extractPairCode');
  const extractPairCode = new Function(m[1].slice(start, end) + '\nreturn extractPairCode;')();

  const origin = 'https://mybox.tail123.ts.net';
  assert.equal(extractPairCode('https://mybox.tail123.ts.net/?pair=ab23cd45', origin), 'AB23CD45');
  assert.equal(extractPairCode('https://mybox.tail123.ts.net/m?pair=ABCD2345', origin), 'ABCD2345');
  assert.equal(extractPairCode('https://evil.example.com/?pair=ABCD2345', origin), null, '他站網域應忽略');
  assert.equal(extractPairCode('http://mybox.tail123.ts.net/?pair=ABCD2345', origin), null, 'http 降級應忽略');
  assert.equal(extractPairCode('https://mybox.tail123.ts.net:8443/?pair=ABCD2345', origin), null, '不同埠應忽略');
  assert.equal(extractPairCode('https://mybox.tail123.ts.net/', origin), null, '缺 pair 參數應忽略');
  assert.equal(extractPairCode('https://mybox.tail123.ts.net/?pair=ab', origin), null, '過短配對碼應忽略');
  assert.equal(extractPairCode('javascript:alert(1)', origin), null);
  assert.equal(extractPairCode('not-a-url', origin), null);
});

await test('內嵌 jsQR SHA-256 核對並以真實產生的 QR 影像驗證解碼', () => {
  const bytes = readFileSync(new URL('../src/main/vendor/jsQR.js', import.meta.url));
  const sha = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  assert.equal(sha, 'BC40C8A15196236B2314DB0856F72CA0B49980CD5413B8C852A7349F5FEE0859', 'jsQR.js SHA-256 與固定版本不符');

  const lic = readFileSync(new URL('../src/main/vendor/jsQR-LICENSE.txt', import.meta.url), 'utf8');
  assert.ok(lic.includes('Apache License') && lic.includes('Version 2.0'));

  const target = 'https://mybox.tail123.ts.net/?pair=K9M4P7QR';
  const qr = QRCode.create(target, { errorCorrectionLevel: 'M' });
  const modules = qr.modules;
  const size = modules.size;
  const margin = 4;
  const scale = 4;
  const side = (size + margin * 2) * scale;
  const rgba = new Uint8ClampedArray(side * side * 4);
  rgba.fill(255);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!modules.get(r, c)) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const x = (c + margin) * scale + dx;
          const y = (r + margin) * scale + dy;
          const idx = (y * side + x) * 4;
          rgba[idx] = 0; rgba[idx + 1] = 0; rgba[idx + 2] = 0; rgba[idx + 3] = 255;
        }
      }
    }
  }
  const decoded = jsQR(rgba, side, side, { inversionAttempts: 'dontInvert' });
  assert.ok(decoded && decoded.data === target, `解碼結果不符: ${decoded?.data}`);
});

await test('remote.ts 最小同源 CSP 與 /jsqr.js 路由', () => {
  const remoteSrc = readFileSync(new URL('../src/main/remote.ts', import.meta.url), 'utf8');
  assert.ok(remoteSrc.includes("script-src 'self' 'unsafe-inline'"));
  assert.ok(remoteSrc.includes("media-src 'self' blob:"));
  assert.ok(remoteSrc.includes("path === '/jsqr.js'"));
  assert.ok(remoteSrc.includes('detectTailscaleServeUrl(PORT)'));
  const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8');
  assert.ok(!/https?:\/\/(unpkg|cdn\.jsdelivr|cdnjs)/i.test(html), '執行時不可從 CDN 載入');
});

console.log(`\n[qr-pair] ${passed} 項通過`);
