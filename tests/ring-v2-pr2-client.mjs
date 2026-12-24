// 配合 tests/ring-v2-pr2.e2e.js 與 ring-v2-meeting-shot.e2e.js:透過 MCP 開兩場並行會議(總管主持 + 總管未參與)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [logFile, dataDir] = process.argv.slice(2);
const wait = ms => new Promise(r => setTimeout(r, ms));
let id = null;
for (let i = 0; i < 200 && !id; i++) {
  try {
    const m = /\[test\] READY (\{.*\})/.exec(readFileSync(logFile, 'utf8'));
    if (m) id = JSON.parse(m[1]);
  } catch {}
  if (!id) await wait(250);
}
if (!id) { console.log('[client] 等不到 READY'); process.exit(1); }
const urlOf = async n => {
  const p = join(dataDir, 'interop', `${id[n]}.json`);
  for (let i = 0; i < 60; i++) {
    try { return JSON.parse(readFileSync(p, 'utf8')).mcpServers.nexus.url; } catch { await wait(200); }
  }
  throw new Error(`timeout waiting for ${p}`);
};
let seq = 0;
const rpc = async (url, method, params) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }) });
  return r.status === 200 ? await r.json() : null;
};
const call = async (who, name, args) => {
  const res = await rpc(await urlOf(who), 'tools/call', { name, arguments: args });
  return res?.result?.content?.[0]?.text ?? res?.error?.message ?? '';
};
const parseRid = t => /request_id\s*[:：「]\s*(m[\w-]+)/.exec(t)?.[1] ?? null;
const labelOf = (r, t) => r ?? (t.includes('會議結束') ? 'ended' : t.includes('會議中止') ? `aborted:${t.slice(0, 40).replace(/\s+/g, ' ')}` : `unknown:${t.slice(0, 40).replace(/\s+/g, ' ')}`);

const [a0, b0] = await Promise.all([
  call('Chief', 'start_meeting', { topic: '總管會議', participants: ['P1', 'P2'], rounds: 3 }),
  call('Host2', 'start_meeting', { topic: '外部會議', participants: ['Q1'], rounds: 3 }),
]);
const ra = parseRid(a0), rb = parseRid(b0);
console.log('[client] started:', labelOf(ra, a0), labelOf(rb, b0));
for (let i = 0; i < 240; i++) {
  try { if (readFileSync(logFile, 'utf8').includes('[test] GO 1')) break; } catch {}
  await wait(250);
}
await Promise.all([
  ra ? call('Chief', 'meeting_say', { request_id: ra, end: true }) : null,
  rb ? call('Host2', 'meeting_say', { request_id: rb, end: true }) : null,
]).catch(() => undefined);
console.log('[client] done');
