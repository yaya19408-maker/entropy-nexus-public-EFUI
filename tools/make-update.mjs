// 把打包好的 win-unpacked 做成一份程式內更新。只寫入指定的更新資料夾,不安裝、不連外網。
// 用法:node tools/make-update.mjs --app <win-unpacked> --feed <更新資料夾> --build 412 --builder <節點> --commit <sha> --note "..." [--note "..."]
// --stamp-only:只在 --app 裡寫 build.json(第一個帶更新功能的安裝檔用)
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
const opt = { note: [] };
for (let i = 2; i < process.argv.length; i++) { const k = process.argv[i].slice(2); if (k === 'stamp-only') opt.stamp = true; else if (k === 'test-build') opt[k] = true; else if (k === 'note') opt.note.push(process.argv[++i]); else opt[k] = process.argv[++i]; }
const build = Number(opt.build);
if (!opt.app || !Number.isSafeInteger(build) || build <= 0 || (!opt.stamp && !opt.feed)) { console.error('缺少 --app、--build 或 --feed'); process.exit(1); }
// 正式版不能帶測試掛鉤:測試腳本能模擬使用者點擊
process.noAsar = true;
if (!opt['test-build'] && readFileSync(join(opt.app, 'resources', 'app.asar')).includes('sendInputEvent')) { console.error('這是測試建置(含測試掛鉤),不能做成正式版;請用 npm run build 重新建置'); process.exit(1); }
const version = opt.version ?? JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')).version;
const id = { build, version, commit: opt.commit ?? '', builder: opt.builder ?? '', builtAt: opt.at ?? new Date().toISOString() };
if (opt.stamp) { writeFileSync(join(opt.app, 'resources', 'build.json'), JSON.stringify(id)); console.log('已寫入 build.json', build); process.exit(0); }
const old = join(opt.feed, 'manifest.json');
if (existsSync(old) && JSON.parse(readFileSync(old, 'utf8')).build >= build) { console.error('編號必須比更新資料夾裡現有的大'); process.exit(1); }
const dir = `build-${build}`, to = join(opt.feed, dir);
if (existsSync(to)) { console.error(`${to} 已經存在`); process.exit(1); }
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const files = {};
for (const f of walk(opt.app)) {
  const rel = relative(opt.app, f).split('\\').join('/');
  if (rel === 'resources/build.json') continue;
  mkdirSync(dirname(join(to, rel)), { recursive: true });
  copyFileSync(f, join(to, rel));
}
writeFileSync(join(to, 'resources', 'build.json'), JSON.stringify(id));
for (const f of walk(to)) {
  const h = createHash('sha256');
  for await (const c of createReadStream(f, { highWaterMark: 4 << 20 })) h.update(c);
  files[relative(to, f).split('\\').join('/')] = { sha256: h.digest('hex'), size: statSync(f).size };
}
// 檔案都放好之後才放 manifest,主控台不會讀到做到一半的更新
const tmp = `${old}.tmp`;
writeFileSync(tmp, JSON.stringify({ schema: 1, ...id, dir, exe: opt.exe ?? 'Entropy Nexus.exe', notes: opt.note, files }, null, 1));
rmSync(old, { force: true }); renameSync(tmp, old);
console.log(`更新 ${build} 已放到 ${opt.feed},${Object.keys(files).length} 個檔案`);
