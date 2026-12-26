import { alive } from './link';
import { cleanupStaleDownloads, downloadAndInstallToFeed, type RemoteRelease } from './remote';

/**
 * 獨立的遠端更新下載程序(以 Node 模式執行,設 process.noAsar = true)。
 * 避免改動主行程的 process.noAsar,確保 app.asar 被當成一般檔案核對與清除。
 * 參數:feedDir, parentPid, allowLocalHttp('1'|'0'), 並從 stdin 讀入 RemoteRelease JSON。
 */
process.noAsar = true;
const [, , feedDir, parentPidStr, allowLocalStr, installDir = ''] = process.argv;
const parentPid = Number(parentPidStr);
const allowLocalHttp = allowLocalStr === '1';
const say = (o: object) => process.stdout.write(`${JSON.stringify(o)}\n`);

// 若主控台關閉,自行清理暫存並結束
const guard = setInterval(() => {
  if (!alive(parentPid)) {
    cleanupStaleDownloads(feedDir);
    process.exit(1);
  }
}, 1000);

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const raw = await readStdin();
  const offer = JSON.parse(raw) as RemoteRelease;
  let lastAt = 0;
  await downloadAndInstallToFeed(
    offer,
    feedDir,
    feedDir,
    ratio => {
      const now = Date.now();
      if (ratio < 1 && now - lastAt < 80) return;
      lastAt = now;
      say({ progress: true, ratio });
    },
    { allowLocalHttp, installDir: installDir || undefined, log: m => say({ log: m }) },
  );
  say({ ok: true });
}

void main()
  .catch(e => {
    cleanupStaleDownloads(feedDir);
    say({ ok: false, error: e instanceof Error ? e.message : String(e) });
  })
  .finally(() => clearInterval(guard));
