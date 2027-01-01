#!/usr/bin/env node
// 第 0 期量測:總管輸入來源統計(唯讀,不連網路,不輸出任何訊息內容/名稱/路徑)。
// 用法:node tools/measure-chief-input.mjs <資料庫副本路徑> [--chief <節點id>] [--days 7]
// 沒給路徑就停下,不會自動去找正式資料庫。請先在主控台完全關閉時複製資料庫再跑(見規格 docs/event-digest-spec.md)。
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
const path = args.find(a => !a.startsWith('--'));
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (!path) {
  console.error('用法:node tools/measure-chief-input.mjs <資料庫副本路徑> [--chief <節點id>] [--days 7]');
  console.error('請先在主控台完全關閉時複製資料庫(含 -wal、-shm 附屬檔),再把副本路徑給這支腳本。');
  process.exit(2);
}
if (!existsSync(path)) { console.error('找不到指定的資料庫副本,停下。'); process.exit(2); }
const days = Number(opt('--days') ?? 7);
if (!Number.isFinite(days) || days <= 0) { console.error('--days 必須是正數'); process.exit(2); }

const db = new DatabaseSync(path, { readOnly: true });
const has = t => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
for (const t of ['events', 'settings', 'spend_daily']) if (!has(t)) { console.error(`資料庫缺少 ${t} 表,停下。`); process.exit(2); }

// 總管身分:settings 表 key='chief' 的值是節點 id(core.ts 啟動時讀取);讀不到就要求 --chief 指定。
let chief = opt('--chief');
if (!chief) chief = db.prepare("SELECT value FROM settings WHERE key='chief'").get()?.value;
if (!chief) { console.error('辨認不出哪個節點是總管(settings 沒有 chief),請用 --chief <節點id> 指定。'); process.exit(2); }

const since = Date.now() - days * 86400000;
const rows = db.prepare("SELECT ts, payload FROM events WHERE agent_id=? AND type='message' AND ts>=? ORDER BY seq").all(chief, since);

// 來源分類:依 payload 的 sender 欄位(新紀錄);舊紀錄沒有 sender,依主控台加的開頭說明判斷(同 src/shared/sender.ts)。
const classify = (text, sender) => {
  if (sender === null) return '使用者指令';
  if (sender && typeof sender === 'object') {
    if (sender.name === '節點回報') return '節點回報';
    if (sender.name === '白板通知') return '白板通知';
    return '其他';
  }
  if (text.startsWith('(主控台:節點回報')) return '節點回報';
  if (text.startsWith('(主控台:白板更新通知')) return '白板通知';
  if (text.startsWith('(主控台')) return '其他';
  return '使用者指令';
};

const cats = new Map();
const reportLens = [];
let first = Infinity, last = -Infinity, rounds = 0;
for (const r of rows) {
  let p;
  try { p = JSON.parse(r.payload); } catch { continue; }
  if (p.role !== 'user' || typeof p.text !== 'string') continue;
  rounds++;
  first = Math.min(first, r.ts); last = Math.max(last, r.ts);
  const cat = classify(p.text, p.sender);
  const c = cats.get(cat) ?? { n: 0, chars: 0 };
  c.n++; c.chars += p.text.length;
  cats.set(cat, c);
  if (cat === '節點回報') reportLens.push(p.text.length);
}

const sinceDate = new Date(since).toISOString().slice(0, 10);
const spend = db.prepare('SELECT agent_id, SUM(tokens) AS tokens, SUM(usd) AS usd FROM spend_daily WHERE date>=? GROUP BY agent_id').all(sinceDate);
const totalTokens = spend.reduce((s, r) => s + (r.tokens ?? 0), 0);
const totalUsd = spend.reduce((s, r) => s + (r.usd ?? 0), 0);
const chiefSpend = spend.find(r => r.agent_id === chief) ?? { tokens: 0, usd: 0 };
const pct = (a, b) => b > 0 ? `${(100 * a / b).toFixed(1)}%` : '無資料';
const fmtDate = ts => Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '無資料';

reportLens.sort((a, b) => a - b);
const median = reportLens.length
  ? Math.round(reportLens.length % 2 ? reportLens[(reportLens.length - 1) / 2] : (reportLens[reportLens.length / 2 - 1] + reportLens[reportLens.length / 2]) / 2)
  : 0;
const avg = reportLens.length ? Math.round(reportLens.reduce((s, n) => s + n, 0) / reportLens.length) : 0;

console.log(`量測範圍:最近 ${days} 天(訊息日期 ${fmtDate(first)} ~ ${fmtDate(last)})`);
console.log(`總管花費占比:token ${pct(chiefSpend.tokens ?? 0, totalTokens)}、金額 ${pct(chiefSpend.usd ?? 0, totalUsd)}`);
console.log(`喚醒回合數(送入總管的訊息筆數):${rounds}`);
const totalChars = [...cats.values()].reduce((s, c) => s + c.chars, 0);
for (const name of ['使用者指令', '白板通知', '節點回報', '其他']) {
  const c = cats.get(name) ?? { n: 0, chars: 0 };
  console.log(`${name}:筆數 ${c.n}(${pct(c.n, rounds)})、字元 ${c.chars}(${pct(c.chars, totalChars)})`);
}
console.log(`節點回報長度(字元):平均 ${avg}、中位數 ${median}、最大值 ${reportLens.at(-1) ?? 0}、筆數 ${reportLens.length}`);

// 工具結果:type='tool'、phase='end' 事件的 detail 欄位。四家後台(CC/Codex/AG/ACP)都在 adapter 端截斷到 4000 字,
// 所以字元數是下限;detail 缺失的筆數標無法量測,不當成 0。工具名只輸出主控台內建工具,其餘併成「其他工具」。
const BUILTIN = new Set(['list_nodes', 'ask_node', 'wait_reply', 'start_meeting', 'meeting_say', 'memory_search', 'memory_read', 'memory_write', 'case_submit', 'memory_draft', 'step_report', 'board_view', 'board_act', 'node_power', 'call_user', 'schedule_act', 'node_tag', 'desktop_say']);
const toolRows = db.prepare("SELECT payload FROM events WHERE agent_id=? AND type='tool' AND ts>=?").all(chief, since);
const tools = new Map();
for (const r of toolRows) {
  let p;
  try { p = JSON.parse(r.payload); } catch { continue; }
  if (p.phase !== 'end') continue;
  const raw = String(p.name ?? '').replace(/^mcp__[^_]+(?:_[^_]+)*__/, '');
  const name = BUILTIN.has(raw) ? raw : '其他工具';
  const t = tools.get(name) ?? { n: 0, chars: 0, truncated: 0, missing: 0 };
  t.n++;
  if (typeof p.detail === 'string') { t.chars += p.detail.length; if (p.detail.length >= 4000) t.truncated++; }
  else t.missing++;
  tools.set(name, t);
}
console.log('工具結果(字元數為下限,detail 截斷上限 4000 字):');
if (!tools.size) console.log('  無資料');
for (const [name, t] of [...tools.entries()].sort((a, b) => b[1].chars - a[1].chars)) {
  const notes = [t.truncated ? `${t.truncated} 筆達截斷上限` : '', t.missing ? `${t.missing} 筆無法量測` : ''].filter(Boolean).join('、');
  console.log(`  ${name}:筆數 ${t.n}、字元 ≥${t.chars}${notes ? `(${notes})` : ''}`);
}
db.close();
