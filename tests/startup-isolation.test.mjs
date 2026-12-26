// 驗收:開啟主控台時動態牆不套標籤篩選;獨立 profile 不碰系統通知(不會改寫使用者的開始功能表捷徑)。
// 用法:在 app 資料夾執行 node tests/startup-isolation.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const { isIsolatedProfile } = await import('../src/main/isolated-profile.ts');
const root = join(import.meta.dirname, '..', 'src');
const read = f => readFileSync(join(root, f), 'utf8');

const app = read('renderer/src/App.tsx');
assert.match(app, /const \[tagFilter, setTagFilter\] = useState\(''\);/, '預設不篩');
assert.ok(!app.includes('nexus.tagFilter'), '不讀也不寫上次的篩選');
console.log('[ok] 開啟時不套標籤篩選,也不記住上次的');

assert.equal(isIsolatedProfile({}, ['Entropy Nexus.exe']), false, '正式版照常發通知');
assert.equal(isIsolatedProfile({ NEXUS_DATA_DIR: '' }, ['x', '--nexus-updated=C:\\link']), false, '更新後重開照常');
assert.equal(isIsolatedProfile({ NEXUS_DATA_DIR: 'C:\\t' }, []), true);
assert.equal(isIsolatedProfile({ NEXUS_UPDATE_DIR: 'C:\\t' }, []), true);
assert.equal(isIsolatedProfile({}, ['x', '--user-data-dir=C:\\t']), true);
console.log('[ok] 獨立 profile 的判斷');

// 通知 API 只能在 showSysNotification 裡、檢查過獨立 profile 之後用(isSupported 本身就會寫捷徑)
const files = readdirSync(join(root, 'main'), { recursive: true }).filter(f => f.endsWith('.ts'));
const code = files.map(f => ({ f: f.split('\\').join('/'), text: read(join('main', f)).split('\n').filter(l => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n') }));
const users = code.filter(c => /\bNotification\.|new Notification\b/.test(c.text)).map(c => c.f);
assert.deepEqual(users, ['index.ts']);
const index = code.find(c => c.f === 'index.ts').text;
const gate = index.indexOf('isIsolatedProfile(process.env, process.argv)');
assert.ok(gate > 0 && gate < index.search(/\bNotification\./) && gate < index.indexOf('new Notification'), '先檢查再用');
console.log('[ok] 獨立 profile 不會呼叫通知 API');
console.log('\n3 項通過');
