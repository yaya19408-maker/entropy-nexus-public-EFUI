import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync, statfsSync, statSync } from 'node:fs';
import { constants, freemem, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { parseManifest } from '../../shared/update';
import { alive, getJson, PROBE_ARG, putJson } from './link';
import { copyFile, hashFile, newBuffer, readText, sleep, verifyTree, walk } from './files';

/**
 * 背景準備(獨立的低優先權程序,不佔用主控台):把更新資料夾裡的新版複製到安裝目錄旁邊、核對、試開。
 * 一次只處理一個檔案、只用一塊 4 MB 緩衝,做多久就休多久。參數:更新資料夾、自己的工作資料夾、主控台的程序編號。
 */
process.noAsar = true;
try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 沒有權限就用一般優先權 */ }
const [, , feed, dir, parent] = process.argv;
const REST = 1;
const say = (o: object) => process.stdout.write(`${JSON.stringify(o)}\n`);
let lastProg = 0;
const progress = (ratio: number) => {
  const now = Date.now();
  if (ratio < 1 && now - lastProg < 120) return;
  lastProg = now;
  say({ progress: true, ratio: Math.min(1, Math.max(0, ratio)) });
};
const guard = setInterval(() => { if (!alive(Number(parent))) process.exit(0); }, 1000);

async function main() {
  const t0 = Date.now();
  const text = readText(join(feed, 'manifest.json'));
  const m = parseManifest(JSON.parse(text));
  mkdirSync(dir, { recursive: true });
  const src = join(feed, m.dir), next = join(dir, 'next');
  const total = Object.values(m.files).reduce((n, f) => n + f.size, 0) || 1;
  const free = statfsSync(dir);
  if (free.bavail * free.bsize < total + 1024 ** 3) throw new Error('磁碟空間不足,沒有準備更新');
  const last = getJson<{ build: number; asar: string; exe: string; runner: string }>(dir, 'ready.json');
  // 更新成功後,使用中的新版和上一次的 runner 是同一批檔案(硬連結),執行中刪不掉;留到能刪時再刪,不影響這一次
  for (const n of readdirSync(dir)) {
    if (!/^failed-\d+$/.test(n) && !(/^runner(-\d+)?$/.test(n) && n !== last?.runner)) continue;
    try { rmSync(join(dir, n), { recursive: true, force: true }); } catch { /* 下次再刪 */ }
  }
  if (existsSync(next)) for (const f of walk(next)) if (!m.files[f]) rmSync(join(next, f), { force: true });
  const buf = newBuffer();
  let copied = 0;
  let doneBytes = 0;
  progress(0.02);
  for (const [f, want] of Object.entries(m.files)) {
    while (freemem() < 1024 ** 3) await sleep(2000); // 記憶體吃緊時先讓給別人
    const to = join(next, f);
    if (existsSync(to) && statSync(to).size === want.size && await hashFile(to, buf, REST) === want.sha256) {
      doneBytes += want.size;
      progress(0.02 + (doneBytes / total) * 0.53);
      continue;
    }
    mkdirSync(dirname(to), { recursive: true });
    rmSync(to, { force: true });
    if (statSync(join(src, f)).size !== want.size) throw new Error(`檔案大小和更新資訊不一致:${f}`);
    await copyFile(join(src, f), to, buf, REST);
    copied++;
    doneBytes += want.size;
    progress(0.02 + (doneBytes / total) * 0.53);
  }
  const t1 = Date.now();
  await verifyTree(next, m, REST, r => progress(0.55 + r * 0.25));
  const t2 = Date.now();
  const mark = { build: m.build, asar: m.files['resources/app.asar'].sha256, exe: m.files[m.exe].sha256 };
  const usable = last?.build === mark.build && last.asar === mark.asar && last.exe === mark.exe && /^runner-\d+$/.test(last.runner) && existsSync(join(dir, last.runner, m.exe));
  const name = usable ? last.runner : `runner-${Date.now()}`;
  if (!usable) {
    progress(0.82);
    const runner = join(dir, name);
    rmSync(join(dir, 'ready.json'), { force: true });
    // 同一份檔案的第二個名字(硬連結):不多佔空間,更新畫面從這裡執行,next 才能改名
    for (const f of Object.keys(m.files)) {
      mkdirSync(dirname(join(runner, f)), { recursive: true });
      try { linkSync(join(next, f), join(runner, f)); } catch { copyFileSync(join(next, f), join(runner, f)); }
    }
    const flag = join(dir, 'probe-ok');
    rmSync(flag, { force: true });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const p = spawn(join(runner, m.exe), [`${PROBE_ARG}${flag}`], { cwd: dir, stdio: 'ignore', env });
    const gone = new Promise<void>(r => { p.on('exit', () => r()); p.on('error', () => r()); });
    const probeTick = setInterval(() => progress(Math.min(0.98, 0.84 + ((Date.now() - t2) / 10_000) * 0.14)), 250);
    const limit = setTimeout(() => p.kill(), 180_000);
    await gone;
    clearInterval(probeTick);
    clearTimeout(limit);
    if (!existsSync(flag)) throw new Error('新版試開失敗');
    putJson(dir, 'ready.json', { ...mark, runner: name });
  }
  progress(1);
  say({ ready: true, build: m.build, runner: name, copied, copyMs: t1 - t0, verifyMs: t2 - t1, probeMs: Date.now() - t2, manifest: m });
}
void main().catch(e => say({ error: e instanceof Error ? e.message : String(e) })).finally(() => clearInterval(guard));
