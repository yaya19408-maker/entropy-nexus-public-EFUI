// 驗收:使用者資料不被覆寫(角色卡 card.json、記憶寫入登記),以及選項回覆的序號行只在顯示時拿掉。
// 用法:在 app 資料夾執行 node --experimental-transform-types tests/data-safety.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// 沒有副檔名的相對匯入補 .ts;electron 換成空殼(這裡只用到檔案函式)
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(s==='electron')return{url:'data:text/javascript,export const app={},nativeImage={},net={},protocol={};',shortCircuit:true};if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const P = await import('../src/main/portraits.ts');
const M = await import('../src/main/memory-write.ts');
const C = await import('../src/shared/card-ref.ts');
const D = await import('../src/shared/dialog-blocks.ts');
const G = await import('../src/main/profile-migrate.ts');
const F = await import('../src/renderer/src/feed-text.ts');

const dir = mkdtempSync(join(tmpdir(), 'nexus-data-safety-'));
P.initPortraits(dir);
const card = name => { const d = join(P.portraitsDir(), name); mkdirSync(d, { recursive: true }); return join(d, 'card.json'); };

// 壞掉的 card.json:寫入前另存備份
const broken = card('broken');
writeFileSync(broken, '{ "displayName": "我的名字", ');
assert.equal(P.cardMetaBroken('broken'), true);
P.writeCardMeta('broken', { intro: '新的自我介紹' });
assert.equal(readFileSync(`${broken}.broken`, 'utf8'), '{ "displayName": "我的名字", ');
assert.equal(JSON.parse(readFileSync(broken, 'utf8')).intro, '新的自我介紹');

// 自訂欄位與沒改到的值保留
const custom = card('custom');
const long = '長'.repeat(700);
writeFileSync(custom, JSON.stringify({ displayName: '自訂', intro: long, color: '#123456' }));
P.writeCardMeta('custom', { displayName: '新名' });
const saved = JSON.parse(readFileSync(custom, 'utf8'));
assert.equal(saved.color, '#123456');
assert.equal(saved.intro, long);
assert.equal(saved.displayName, '新名');

// 損壞的寫入登記:下一次寫記憶前另存備份
const vault = join(dir, 'vault');
mkdirSync(vault, { recursive: true });
const reg = join(vault, '.nexus-writes.json');
writeFileSync(reg, '{"nodes/a.md": {"mtime": 1,');
M.writeMemory(vault, 'nodes/b.md', { 種類: '側寫' }, '內容');
assert.equal(readFileSync(`${reg}.broken`, 'utf8'), '{"nodes/a.md": {"mtime": 1,');
assert.ok(JSON.parse(readFileSync(reg, 'utf8'))['nodes/b.md']);
assert.equal(existsSync(`${reg}.broken-2`), false);

// 選項回覆:顯示時拿掉序號行,比對用的原文不變
const block = { prompt: '選哪個', options: [] };
const reply = D.choiceReply(block, { id: 'A', label: '甲', note: '' }, 42);
assert.equal(C.stripCardRef(reply), '「選哪個」我選 A:甲');
assert.equal(C.stripCardRef(reply) + C.cardRefOf(reply), reply);
assert.equal(C.stripCardRef('選項卡訊息序號：3 是什麼'), '選項卡訊息序號：3 是什麼');
assert.equal(C.cardRefOf('一般訊息'), '');

// 舊側寫遷移遇到損壞的登記:檔案照樣改名,登記原封不動
const vault2 = join(dir, 'vault2');
mkdirSync(join(vault2, 'nodes'), { recursive: true });
writeFileSync(join(vault2, 'nodes', '阿貓.md'), '---\n種類: 側寫\n---\n內容\n');
writeFileSync(join(vault2, '.nexus-writes.json'), '{壞掉');
const moved = G.migrateLegacyProfiles(vault2, [{ id: 'abcdefgh-1', name: '阿貓' }]);
assert.equal(moved.moved.length, 1);
assert.equal(readFileSync(join(vault2, '.nexus-writes.json'), 'utf8'), '{壞掉');

// 動態牆卡片:最新一則是選項回覆時也不露出序號行
assert.equal(F.mergeFeedEntry(null, { role: 'user', text: reply, ts: 1, sender: null }).text.includes('序號'), false);

rmSync(dir, { recursive: true, force: true });
console.log('data-safety 通過');
