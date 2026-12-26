// 驗收:暫時性連線／API 錯誤自動重試(src/main/auto-retry.ts、core.ts、interop.ts)。
// 用法:node tests/auto-retry.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NEXUS_RETRY_DELAYS_MS = '30,60,90';
process.env.NEXUS_REPORT_MERGE_MS = '0';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      String.raw`export async function resolve(s,c,n){if(s==='electron')return{url:'data:text/javascript,export const nativeImage={};export const net={};export const protocol={};export const shell={};export const app={getPath:()=>process.cwd()};',shortCircuit:true};if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`,
    ),
  import.meta.url,
);

const { classifyRetryError, parseRetryDelays, autoRetryPrompt, retryExhaustedMessage, DEFAULT_RETRY_DELAYS_MS, MAX_AUTO_RETRIES } =
  await import('../src/main/auto-retry.ts');
const { Store } = await import('../src/main/store.ts');
const { Core } = await import('../src/main/core.ts');
const { Interop, REPORT_GRACE_MS } = await import('../src/main/interop.ts');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (pred, label, timeoutMs = 2000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (pred()) return;
    await sleep(5);
  }
  throw new Error(`waitFor 逾時: ${label}`);
};
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log('[ok]', name);
};

// 1) 純函式:錯誤分類
await test('錯誤分類:暫時性連線與 API 錯誤會重試', () => {
  const retryable = [
    'API error (attempt 1): request failed: Post https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse: EOF',
    'Post "https://daily-cloudcode-pa.googleapis.com": dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host',
    'getaddrinfo ENOTFOUND api.anthropic.com',
    'getaddrinfo EAI_AGAIN oauth2.googleapis.com',
    'read tcp 10.0.0.1:12345->1.2.3.4:443: connection reset by peer',
    'socket hang up',
    'fetch failed',
    'Client.Timeout exceeded while awaiting headers',
    'context deadline exceeded',
    'API Error: 500 Internal Server Error',
    'HTTP 502 Bad Gateway',
    '503 Service Unavailable',
    '504 Gateway Timeout',
    '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    '529 overloaded',
    'stream disconnected unexpectedly',
    'http2: received GOAWAY',
    'ECONNRESET',
    'ETIMEDOUT',
    'broken pipe',
    'API error: temporary backend failure',
  ];
  for (const m of retryable) {
    assert.equal(classifyRetryError(m).retryable, true, `應可重試: ${m}`);
  }
});

await test('錯誤分類:額度/429、認證、授權被拒、內容政策、中斷、休眠、無效請求與未知錯誤不重試', () => {
  const nonRetryable = [
    '',
    null,
    'API error: 429 Too Many Requests',
    '模擬錯誤:被限速(429)',
    'RESOURCE_EXHAUSTED: quota exceeded',
    'Claude AI usage limit reached|1800003600',
    "You've hit your limit · resets 3pm",
    'rate_limit_error: rate limit exceeded',
    '402 Payment Required - insufficient credits',
    'API error: 401 Unauthorized',
    'API error: 403 Forbidden',
    'authentication_error: invalid api key',
    'OAuth token expired',
    'permission denied by user',
    'Antigravity 自動拒絕了「Bash · 執行」',
    'content policy violation',
    'safety filter blocked output',
    '回合提前結束:agent 拒絕繼續',
    '已中斷',
    'request cancelled by user',
    'aborted by user',
    '節點休眠',
    '節點已終止',
    'session not found',
    'API error: 400 Bad Request',
    '404 model not found',
    'Context limit reached · /compact or /clear to continue',
    '模擬錯誤:測試指定的失敗',
    '無法啟動 agy:ENOENT',
    'listen port 5000 failed',
  ];
  for (const m of nonRetryable) {
    assert.equal(classifyRetryError(m).retryable, false, `不該重試: ${String(m)}`);
  }
});

await test('重試間隔解析與提示文字', () => {
  assert.deepEqual(parseRetryDelays(''), [...DEFAULT_RETRY_DELAYS_MS]);
  assert.deepEqual(parseRetryDelays('bad,0,-5'), [...DEFAULT_RETRY_DELAYS_MS]);
  assert.deepEqual(parseRetryDelays('10, 20, 40'), [10, 20, 40]);
  assert.equal(MAX_AUTO_RETRIES, 3);
  const p = autoRetryPrompt(2, 3);
  assert.match(p, /第 2 \/ 3 次自動重試/);
  assert.match(p, /不要重複執行/);
  const m = retryExhaustedMessage('Peenar', 'C:\\repo', 'API error: 503', 3);
  assert.ok(m.includes('Peenar') && m.includes('C:\\repo') && m.includes('503'));
});

// 2) 整合測試輔助:真實 Store + Core + Interop + 可編劇的假轉接器
class ScriptedAdapter {
  constructor(backend, script, { interject = false } = {}) {
    this.backend = backend;
    this.script = script;
    this.interject = interject;
    this.sends = [];
    this.sendTimes = [];
    this.interrupts = 0;
  }
  async probe() {
    return {
      backend: this.backend,
      available: true,
      simulated: true,
      version: null,
      approvals: true,
      interrupt: true,
      resume: true,
      fork: false,
      note: 'scripted fake',
      models: [],
      attachments: [],
      interject: this.interject,
    };
  }
  start(opts, emit) {
    const adapter = this;
    setTimeout(() => {
      emit({ type: 'session', sessionId: `fake-${opts.agentId}` });
      emit({ type: 'state', state: 'idle', detail: '' });
    }, 5);
    return {
      send(text) {
        adapter.sends.push({ agentId: opts.agentId, text });
        adapter.sendTimes.push(Date.now());
        const step = adapter.script(text, adapter.sends.length, opts.agentId);
        setTimeout(() => {
          emit({ type: 'state', state: 'planning', detail: '思考中' });
          setTimeout(() => {
            if (step.type === 'error') {
              emit({ type: 'error', message: step.message });
              emit({ type: 'state', state: 'error', detail: step.detail ?? step.message.slice(0, 60) });
            } else if (step.type === 'done') {
              emit({ type: 'message', role: 'agent', text: step.reply ?? '完成。' });
              emit({ type: 'state', state: 'idle', detail: '' });
            }
          }, step.delayMs ?? 10);
        }, 5);
      },
      interrupt() {
        adapter.interrupts++;
        emit({ type: 'state', state: 'idle', detail: '已中斷', outcome: 'interrupted' });
      },
      respondApproval() {},
      answerQuestion() {},
      async stop() {},
    };
  }
}

async function createRig({ workerScript, interject = false, withChief = true, backend = 'antigravity' }) {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-retry-'));
  const store = new Store(join(dir, 'test.db'));
  const updates = [];
  const reports = [];
  const sysNotices = [];
  let interop;
  const core = new Core(store, u => {
    updates.push(u);
    interop?.onUpdate(u);
  });
  const chiefAdapter = new ScriptedAdapter('claude', () => ({ type: 'done', reply: '收到' }), { interject: true });
  const workerAdapter = new ScriptedAdapter(backend, workerScript, { interject });
  core['adapters'] = { claude: chiefAdapter, codex: chiefAdapter, antigravity: workerAdapter };
  core.onSystemNotify = (title, body) => sysNotices.push({ title, body });
  // 測試環境可能帶有 NEXUS_FAKE=1,關閉模擬自動運作避免每 2.5 秒隨機插入 DEMO_PROMPTS(如「跑一次測試」)
  core.setAutopilot(false);
  await core.init();

  interop = new Interop(join(dir, 'interop'));
  interop.core = core;
  const origDeliver = core.deliverReport.bind(core);
  core.deliverReport = (id, text) => {
    reports.push({ id, text });
    origDeliver(id, text);
  };
  let finishCount = 0;
  const origFinish = interop['finish'].bind(interop);
  const finished = [];
  interop['finish'] = (p, status, error) => {
    if (p.status === 'running') finishCount++;
    const prev = p.status;
    origFinish(p, status, error);
    if (prev === 'running') finished.push({ id: p.id, status, error, reply: p.parts.join('\n') });
  };

  const chief = withChief ? await core.createAgent({ backend: 'claude', cwd: dir, name: 'Chief-T', character: '', model: '', permissionMode: 'auto' }) : null;
  if (chief) await core.setChief(chief.id);
  const worker = await core.createAgent({ backend, cwd: dir, name: 'Worker-T', character: '', model: '', permissionMode: 'auto' });
  await sleep(60);

  const cleanup = async () => {
    interop.core = null;
    await core.shutdown();
    store.close?.();
    rmSync(dir, { recursive: true, force: true });
  };

  return { dir, core, interop, worker, chief, workerAdapter, updates, reports, sysNotices, finished, getFinishCount: () => finishCount, cleanup };
}

// 3) 成功重試:第 1 次 API 暫時錯誤,第 1 次自動重試後完成,UI 看到「第 1 次自動重試」,ask_node 只回報一次最終成功
await test('整合:暫時錯誤自動重試成功(簡短續做、UI 顯示第 1 次自動重試、回報只一次)', async () => {
  const rig = await createRig({
    workerScript: (_text, n) =>
      n === 1
        ? { type: 'error', message: 'API error (attempt 1): request failed: Post https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse: EOF' }
        : { type: 'done', reply: '重試後已完成。' },
  });
  try {
    await rig.interop['askNode'](rig.chief.id, 'Worker-T', '原始長指令XYZ', '', true);
    await waitFor(() => rig.workerAdapter.sends.length >= 2 && rig.core.agentById(rig.worker.id)?.state === 'idle' && rig.getFinishCount() >= 1, '重試成功並回到待命', 3000);
    assert.equal(rig.workerAdapter.sends.length, 2, '原指令 1 次 + 續做 1 次');
    assert.ok(!rig.workerAdapter.sends[1].text.includes('原始長指令XYZ'), '不重送完整原指令');
    assert.match(rig.workerAdapter.sends[1].text, /第 1 \/ 3 次自動重試/);
    assert.ok(
      rig.updates.some(u => u.agent?.id === rig.worker.id && u.agent?.autoRetry?.attempt === 1 && /第 1 次自動重試/.test(u.agent?.detail ?? '')),
      'UI 更新含第 1 次自動重試',
    );
    const w = rig.core.agentById(rig.worker.id);
    assert.equal(w.state, 'idle');
    assert.equal(w.autoRetry, undefined, '成功後清除 autoRetry');
    assert.equal(rig.getFinishCount(), 1, 'ask_node 只結束一次');
    assert.equal(rig.finished[0].status, 'done', '拿到最終成功');
    assert.match(rig.finished[0].reply, /重試後已完成/);
    assert.equal(rig.core['chiefNotes'].length, 0, '成功不通知總管');
    assert.equal(rig.sysNotices.length, 0, '成功不發系統通知');
  } finally {
    await rig.cleanup();
  }
});

// 4) 連續 3 次重試皆失敗:停止重試、間隔遞增、通知總管(含名稱/cwd/最後錯誤)、ask_node 只失敗一次
await test('整合:連續 3 次自動重試皆失敗後通知總管並只回報一次失敗', async () => {
  process.env.NEXUS_RETRY_DELAYS_MS = '40,100,180';
  const rig = await createRig({
    workerScript: (_text, n) => ({
      type: 'error',
      message: `API error (attempt ${n}): 503 Service Unavailable #${n}`,
    }),
  });
  try {
    await rig.interop['askNode'](rig.chief.id, 'Worker-T', '會一直斷線的工作', '', true);
    await waitFor(() => rig.workerAdapter.sends.length >= 4 && rig.core.agentById(rig.worker.id)?.state === 'error' && rig.getFinishCount() >= 1, '3 次重試皆失敗', 4000);
    assert.equal(rig.workerAdapter.sends.length, 4, '原指令 1 次 + 最多重試 3 次');
    const scheduled = [1, 2, 3].map(k => {
      const u = rig.updates.find(x => x.agent?.id === rig.worker.id && x.agent?.autoRetry?.attempt === k && typeof x.agent?.autoRetry?.nextAt === 'number' && x.event?.type === 'note' && x.event?.text?.includes('將於'));
      assert.ok(u, `缺少第 ${k} 次排定紀錄`);
      return u.agent.autoRetry.nextAt - u.event.ts;
    });
    assert.ok(scheduled[0] < scheduled[1] && scheduled[1] < scheduled[2], `排定重試間隔應遞增(實際: ${scheduled.join(',')})`);
    const gaps = rig.workerAdapter.sendTimes.slice(1).map((t, i) => t - rig.workerAdapter.sendTimes[i]);
    assert.ok(gaps[2] > gaps[0], `實際重試間隔應拉長(實際: ${gaps.join(',')})`);
    assert.ok(rig.updates.some(u => u.agent?.id === rig.worker.id && u.agent?.autoRetry?.attempt === 3), '畫面看得到第 3 次自動重試');
    const w = rig.core.agentById(rig.worker.id);
    assert.equal(w.state, 'error');
    assert.equal(w.autoRetry, undefined);
    assert.equal(rig.getFinishCount(), 1, 'ask_node 只結束一次');
    assert.equal(rig.finished[0].status, 'failed');
    assert.match(rig.finished[0].error, /503.*#4/);
    const note = rig.core['chiefNotes'].at(-1) ?? '';
    assert.ok(note.includes('Worker-T') && note.includes(rig.dir) && note.includes('#4'), `總管通知缺資訊: ${note}`);
    assert.equal(rig.sysNotices.length, 0, '有總管時改通知總管');
  } finally {
    process.env.NEXUS_RETRY_DELAYS_MS = '30,60,90';
    await rig.cleanup();
  }
});

// 5) 沒有總管:3 次失敗後改發系統通知
await test('整合:沒有總管時 3 次失敗改發系統通知', async () => {
  const rig = await createRig({
    withChief: false,
    workerScript: () => ({ type: 'error', message: 'getaddrinfo ENOTFOUND daily-cloudcode-pa.googleapis.com' }),
  });
  try {
    await rig.core.send(rig.worker.id, '工作 A', [], 'user', 'desktop');
    await waitFor(() => rig.workerAdapter.sends.length >= 4 && rig.sysNotices.length >= 1, '無總管 3 次失敗系統通知', 4000);
    assert.equal(rig.workerAdapter.sends.length, 4);
    assert.equal(rig.sysNotices.length, 1);
    assert.ok(rig.sysNotices[0].title.includes('Worker-T'));
    assert.ok(rig.sysNotices[0].body.includes(rig.dir) && rig.sysNotices[0].body.includes('ENOTFOUND'));
  } finally {
    await rig.cleanup();
  }
});

// 6) 不該重試的錯誤:429 / 認證 / 授權被拒 / 內容政策 → 只送 1 次、不重試
for (const errMsg of [
  'API error: 429 Too Many Requests',
  'RESOURCE_EXHAUSTED: quota exceeded',
  'API error: 401 Unauthorized',
  'permission denied by user',
  'content policy violation',
]) {
  await test(`整合:不重試 (${errMsg})`, async () => {
    const rig = await createRig({
      workerScript: () => ({ type: 'error', message: errMsg }),
    });
    try {
      await rig.interop['askNode'](rig.chief.id, 'Worker-T', '指令', '', true);
      await sleep(220);
      assert.equal(rig.workerAdapter.sends.length, 1, `不該重試: ${errMsg}`);
      assert.equal(rig.getFinishCount(), 1);
      assert.equal(rig.finished[0].status, 'failed');
      assert.equal(rig.core.agentById(rig.worker.id).autoRetry, undefined);
      assert.equal(rig.core['chiefNotes'].length, 0, '非重試耗盡不發 3 次失敗通知');
    } finally {
      await rig.cleanup();
    }
  });
}

// 7) 使用者在等待期間自己下新指令(模擬 Antigravity interject=false):立刻取消重試、直接執行新指令、不排隊
await test('整合:使用者等待期間下新指令會取消重試並直接執行', async () => {
  process.env.NEXUS_RETRY_DELAYS_MS = '120,240,360';
  const rig = await createRig({
    interject: false,
    workerScript: (text, n) =>
      n === 1 ? { type: 'error', message: 'API error: 502 Bad Gateway' } : { type: 'done', reply: `新指令完成:${text}` },
  });
  try {
    await rig.interop['askNode'](rig.chief.id, 'Worker-T', '舊指令', '', true);

    await waitFor(() => rig.core.agentById(rig.worker.id)?.autoRetry?.attempt === 1, '正在倒數第 1 次重試');
    const queued = await rig.core.send(rig.worker.id, '使用者改口指令', [], 'user', 'desktop');
    assert.ok(!queued, '不該被排隊');
    await sleep(260);
    assert.equal(rig.workerAdapter.sends.length, 2, '原指令 1 次 + 使用者新指令 1 次(不含自動重試)');
    assert.equal(rig.workerAdapter.sends[1].text, '使用者改口指令');
    assert.equal(rig.core.agentById(rig.worker.id).autoRetry, undefined);
    assert.equal(rig.getFinishCount(), 1, '舊 ask_node 只結束一次');
    assert.equal(rig.finished[0].status, 'failed');
  } finally {
    process.env.NEXUS_RETRY_DELAYS_MS = '30,60,90';
    await rig.cleanup();
  }
});

// 8) 等待期間被使用者中斷或休眠:取消重試不送出
await test('整合:等待期間中斷或休眠會取消重試', async () => {
  process.env.NEXUS_RETRY_DELAYS_MS = '120,240,360';
  const rig = await createRig({
    workerScript: () => ({ type: 'error', message: 'ECONNRESET' }),
  });
  try {
    await rig.core.send(rig.worker.id, '會中斷', [], 'user', 'desktop');

    await waitFor(() => rig.core.agentById(rig.worker.id)?.autoRetry?.attempt === 1, '中斷前排定第 1 次重試');
    rig.core.interrupt(rig.worker.id);
    await sleep(200);
    assert.equal(rig.workerAdapter.sends.length, 1);
    assert.equal(rig.core.agentById(rig.worker.id).autoRetry, undefined);

    await rig.core.send(rig.worker.id, '會休眠', [], 'user', 'desktop');

    await waitFor(() => rig.core.agentById(rig.worker.id)?.autoRetry?.attempt === 1, '休眠前排定第 1 次重試');
    await rig.core.sleep(rig.worker.id);
    await sleep(200);
    assert.equal(rig.workerAdapter.sends.length, 2, '休眠後不再送重試');
    assert.equal(rig.core.agentById(rig.worker.id).state, 'sleeping');
  } finally {
    process.env.NEXUS_RETRY_DELAYS_MS = '30,60,90';
    await rig.cleanup();
  }
});

// 9) 重試送出前檢查額度與佇列狀態:若額度已達上限就不送出並回報失敗一次
await test('整合:重試送出前額度達上限則停止重試並回報一次失敗', async () => {
  process.env.NEXUS_RETRY_DELAYS_MS = '80,160,240';
  const rig = await createRig({
    workerScript: () => ({ type: 'error', message: '503 Service Unavailable' }),
  });
  try {
    await rig.interop['askNode'](rig.chief.id, 'Worker-T', '指令', '', true);

    await waitFor(() => rig.core.agentById(rig.worker.id)?.autoRetry?.attempt === 1, '中斷前排定第 1 次重試');
    await waitFor(() => rig.core.agentById(rig.worker.id)?.autoRetry?.attempt === 1, '額度檢查前排定第 1 次重試');
    rig.core['quotaStop'] = 80;
    rig.core['usage'].set('antigravity', {
      backend: 'antigravity',
      unsupported: false,
      updatedAt: Date.now(),
      windows: [{ label: '5 小時', used: 0.95, resetsAt: null }],
    });
    await sleep(160);
    assert.equal(rig.workerAdapter.sends.length, 1, '額度滿不重試');
    assert.equal(rig.getFinishCount(), 1, '只回報一次失敗');
    assert.equal(rig.finished[0].status, 'failed');
    assert.equal(rig.core.agentById(rig.worker.id).autoRetry, undefined);
  } finally {
    process.env.NEXUS_RETRY_DELAYS_MS = '30,60,90';
    await rig.cleanup();
  }
});

// 10) ask_node 非同步回報(deliverReport)在重試後只送達一次
await test('整合:ask_node async 回報在重試成功後只補送一次', async () => {
  const rig = await createRig({
    workerScript: (_text, n) =>
      n <= 2
        ? { type: 'error', message: 'fetch failed: ECONNRESET' }
        : { type: 'done', reply: '第三次才成功' },
  });
  try {
    await rig.interop['askNode'](rig.chief.id, 'Worker-T', '長任務', '', true);
    await waitFor(() => rig.reports.length >= 1 && rig.workerAdapter.sends.length >= 3, 'ask_node async 補送一次', REPORT_GRACE_MS + 2500);
    await sleep(100);
    assert.equal(rig.workerAdapter.sends.length, 3);
    assert.equal(rig.getFinishCount(), 1);
    assert.equal(rig.reports.length, 1, 'deliverReport 只送達一次');
    assert.match(rig.reports[0].text, /第三次才成功/);
  } finally {
    await rig.cleanup();
  }
});

console.log(`\n${passed} 項通過`);
process.exit(0);
