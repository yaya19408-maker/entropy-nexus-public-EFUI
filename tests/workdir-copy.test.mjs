// 驗收:沒有剪貼簿 API 時的複製、工作目錄的空白與不存在
// 用法:node --experimental-transform-types tests/workdir-copy.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NEXUS_FAKE = '1';
process.env.NEXUS_FAKE_NO_ERRORS = '1';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(s==='electron')return{url:'data:text/javascript,export const nativeImage={};export const net={};export const protocol={};export const shell={};export const app={getPath:()=>process.cwd()};',shortCircuit:true};if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { copyText } = await import('../src/renderer/src/copy.ts');
const { Store } = await import('../src/main/store.ts');
const { Core } = await import('../src/main/core.ts');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 複製
{
  let result = true, copies = 0, removed = 0;
  const host = { appendChild() {} };
  globalThis.document = { body: host, createElement: () => ({ style: {}, select() {}, remove() { removed++; } }), execCommand: () => { copies++; return result; } };
  const clip = v => Object.defineProperty(globalThis, 'navigator', { value: { clipboard: v }, configurable: true });
  clip(undefined);
  const first = copyText('a');
  assert.equal(copies, 1, '沒有 API 時要在點擊的同一個呼叫裡做');
  assert.equal(await first, true);
  result = false;
  assert.equal(await copyText('a'), false, '選取複製失敗要回報失敗');
  clip({ writeText: () => Promise.reject(new Error('denied')) });
  result = true;
  assert.equal(await copyText('a'), true);
  clip({ writeText: () => Promise.resolve() });
  const before = copies;
  assert.equal(await copyText('a'), true);
  assert.equal(copies, before);
  assert.equal(removed, 3);
  console.log('[ok] 沒有剪貼簿 API 走備用;失敗回報失敗');
}

// ---- 工作目錄
const root = mkdtempSync(join(tmpdir(), 'en-workdir-'));
const dir = join(root, 'Pixel');
mkdirSync(dir);
const db = join(root, 'd.db');
const input = cwd => ({ name: 'P', character: '', model: '', backend: 'antigravity', cwd, permissionMode: 'auto' });
const open = async () => { const c = new Core(new Store(db), () => {}); await c.init(); c.setAutopilot(false); return c; };
const errors = (c, id) => c.history(id).filter(e => e.type === 'error').map(e => e.message);
let c = await open();
const a = await c.createAgent(input(`  ${dir}\t`));
assert.equal(a.cwd, dir);
await assert.rejects(c.createAgent(input(join(root, 'nope'))), /找不到工作目錄「.*nope」/);
await assert.rejects(c.createAgent(input(' \t')), /找不到工作目錄/);
console.log('[ok] 建立時去掉前後空白;資料夾不存在直接說找不到');

// 舊版存下的壞資料:只差尾端 Tab 的自動修好
await sleep(100);
await c.shutdown();
let store = new Store(db);
store.updateAgentPlace({ ...a, cwd: `${dir}\t` });
store.close();
c = await open();
assert.equal(c.agents.get(a.id).cwd, dir);
console.log('[ok] 舊資料的尾端空白載入時修好');

// 資料夾不見了:喚醒與送指令都直接說找不到;放回來就能用
rmSync(dir, { recursive: true });
await c.wake(a.id); await sleep(100);
assert.equal(c.agents.get(a.id).state, 'error');
assert.match(errors(c, a.id).at(-1), /找不到工作目錄/);
const count = errors(c, a.id).length;
await c.send(a.id, '做一件事'); await sleep(100);
assert.equal(errors(c, a.id).length, count + 1);
assert.match(errors(c, a.id).at(-1), /找不到工作目錄/);
mkdirSync(dir);
await c.send(a.id, '再做一件事'); await sleep(200);
assert.equal(errors(c, a.id).length, count + 1);
assert.notEqual(c.agents.get(a.id).state, 'error');
console.log('[ok] 啟動與送指令時資料夾不在有清楚訊息,放回後可用');

await c.shutdown();
try { rmSync(root, { recursive: true, force: true }); } catch {}
console.log('全部通過');
process.exit(0);
