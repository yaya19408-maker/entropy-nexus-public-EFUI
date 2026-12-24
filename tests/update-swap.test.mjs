// 換檔與中斷復原:用小型替身程式跑真正的執行程序(out/main/executor.js),在每一步之間各結束一次。
// 需要先 npm run build:test;只在 Windows 執行。用法:node tests/update-swap.test.mjs [工作資料夾]
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
const root = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'nexus-swap-')); mkdirSync(root, { recursive: true });
const here = import.meta.dirname, executor = join(here, '../out/main/executor.js');
const stub = join(root, 'stub.exe');
execFileSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', '/target:winexe', `/out:${stub}`, join(here, 'update-stub/stub.cs')]);
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
const app = (d, build, asar = `asar ${build}`) => { mkdirSync(join(d, 'resources'), { recursive: true }); copyFileSync(stub, join(d, 'app.exe')); writeFileSync(join(d, 'resources/app.asar'), asar); writeFileSync(join(d, 'resources/build.json'), JSON.stringify({ build })); };
const read = (d, f) => { try { return JSON.parse(readFileSync(join(d, f), 'utf8')); } catch { return null; } };
let n = 0, failed = 0;
async function scenario(name, { die, bad, tamper, extra, oldBackup, kill2, noRunOnce }, want) {
  const base = join(root, `s${++n}`), install = join(base, 'app'), dir = `${install}.en-update`, link = join(dir, 'link'), t0 = Date.now();
  app(install, 1); writeFileSync(join(install, 'Uninstall app.exe'), 'uninst'); app(join(dir, 'next'), 2, bad ? 'BAD' : undefined); mkdirSync(link, { recursive: true });
  mkdirSync(join(base, 'data')); writeFileSync(join(base, 'data/user.db'), 'user data');
  mkdirSync(`${install}.bak-ca2690a`); writeFileSync(join(`${install}.bak-ca2690a`, 'keep'), '1');
  if (oldBackup) { mkdirSync(join(dir, 'backup-0-1')); mkdirSync(join(dir, 'backup-0-2')); writeFileSync(join(dir, 'backups.json'), '["backup-0-1","../app.bak-ca2690a"]'); }
  const files = Object.fromEntries(['app.exe', 'resources/app.asar', 'resources/build.json'].map(f => [f, { sha256: sha(join(dir, 'next', f)), size: 1 }]));
  if (tamper) writeFileSync(join(dir, 'next/resources/app.asar'), 'evil'); if (extra) writeFileSync(join(dir, 'next/version.dll'), 'evil');
  const old = spawn(process.execPath, ['-e', `const f=require('fs');setInterval(()=>{if(f.existsSync(${JSON.stringify(join(link, 'please-close.flag'))}))process.exit()},20)`]);
  writeFileSync(join(link, 'job.json'), JSON.stringify({ info: {}, place: {}, installDir: install, updateDir: dir, fromBuild: 1, oldPid: old.pid, checkMs: 8000, manifest: { build: 2, exe: 'app.exe', files } }));
  const run = (mode, at) => new Promise(r => { const p = spawn(process.execPath, [executor, link, ...mode], { env: { ...process.env, NEXUS_UPDATE_DIR: base, NEXUS_UPDATE_TEST_DIE: at ?? '', NEXUS_UPDATE_TEST_NO_RUNONCE: noRunOnce ? '1' : '' }, stdio: 'inherit' }); p.on('exit', r); });
  await run([], die);
  const missing = !existsSync(install), armed = existsSync(join(dir, 'runonce.txt')), command = armed ? readFileSync(join(dir, 'runonce.txt'), 'utf8') : '';
  if (die) await run(['recover']);
  if (kill2) await run(['recover']);
  const st = read(link, 'state.json'), got = {
    phase: st?.phase, install: read(install, 'resources/build.json')?.build, launched: existsSync(join(link, 'launched.txt')) ? readFileSync(join(link, 'launched.txt'), 'utf8').trim().split('\n').map(l => JSON.parse(l).build).join() : '',
  };
  const inv = {
    資料沒動: readFileSync(join(base, 'data/user.db'), 'utf8') === 'user data', 別人的備份還在: existsSync(join(`${install}.bak-ca2690a`, 'keep')),
    移除程式還在: existsSync(join(install, 'Uninstall app.exe')), 日誌已收: !existsSync(join(dir, 'journal.json')), 還原登記已收: !existsSync(join(dir, 'runonce.txt')),
    備份: readdirSync(dir).filter(f => f.startsWith('backup-')).length === (got.phase === 'done' ? 1 : 0) + (oldBackup ? 1 : 0),
    斷在缺檔時有登記還原: noRunOnce ? !armed : !missing || armed,
    登記只指向自己的還原指令: !armed || command === `"${process.execPath}" "--nexus-update-cover=${link}"`,
  };
  if (old.exitCode === null) old.kill();
  const ok = Object.entries(want).every(([k, v]) => got[k] === v) && Object.values(inv).every(Boolean);
  if (!ok) failed++;
  console.log(`${ok ? '通過' : '失敗'} ${name} ${Date.now() - t0}ms ${JSON.stringify(got)}${missing ? '(中斷當下安裝目錄不存在)' : ''}${ok ? '' : ` ${JSON.stringify(inv)} ${st?.error ?? ''}`}`);
}
const back = { phase: 'restored', install: 1 }, fwd = { phase: 'done', install: 2 };
await scenario('正常更新', {}, { ...fwd, launched: '2' });
await scenario('正常更新,清掉登記過的舊備份', { oldBackup: true }, fwd);
await scenario('新版開不起來', { bad: true }, { ...back, launched: '2,1' });
await scenario('檔案被改過', { tamper: true }, { ...back, launched: '' });
await scenario('多塞一個 DLL', { extra: true }, { ...back, launched: '' });
await scenario('中斷:核對完', { die: 'verified' }, { ...back, launched: '' });
await scenario('中斷:舊版關閉後', { die: 'closed' }, { ...back, launched: '1' });
await scenario('中斷:備份之前', { die: 'before-backup' }, { ...back, launched: '1' });
await scenario('中斷:兩次改名之間', { die: 'between' }, { ...back, launched: '1' });
await scenario('中斷:換上之後', { die: 'swapped' }, { ...fwd, launched: '2' });
await scenario('中斷:檢查通過後', { die: 'checked' }, { ...fwd, launched: '2,2' });
await scenario('中斷:還原做到一半', { bad: true, die: 'rollback-mid' }, { ...back, launched: '2,1' });
await scenario('關掉登入還原開關,兩次改名之間中斷', { die: 'between', noRunOnce: true }, { ...back, launched: '1' });
console.log(failed ? `${failed} 項失敗` : `全部 ${n} 項通過`); process.exit(failed ? 1 : 0);
