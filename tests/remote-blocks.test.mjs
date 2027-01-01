// 驗收:手機遠端頁的回覆元件解析與送出格式,和桌面版(src/shared/dialog-blocks.ts)逐項一致;節點文字不會變成 HTML。
// 用法:node tests/remote-blocks.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const shared = await import('../src/shared/dialog-blocks.ts');

const html = readFileSync(new URL('../src/main/remote-page.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
new Function(script); // 整頁腳本語法
const cut = (from, to) => { const a = script.indexOf(from), b = script.indexOf(to); assert.ok(a >= 0 && b > a, `找不到 ${from}`); return script.slice(a, b); };
const port = new Function(cut('/* dialog-blocks:start', '/* dialog-blocks:end */') + '\nreturn { parseChoices, parseFlow, choiceReply, answeredChoice };')();

const choices = `prompt: 怎麼排？
options:
  - id: A
    label: 維持原日期
    note: 週五前: 鎖定
    extra: 忽略
  - id: B
    label: "延後一週"
mood: 忽略`;
const flow = `title: 流程
steps:
  - id: a
    label: 起點
    state: done
    group: 準備
  - id: b
    label: 甲
    state: active
    after: [a]
    retry: a
    detail: "說明"
  - id: c
    label: 乙
    state: pending
    after: a
  - id: d
    label: 匯合
    state: pending
    after: [b, c]`;

// 固定案例加上逐行增刪改的變體,兩邊結果必須完全相同(含回 null)
const extraLines = ['', 'x', '  - id: A', '    after: [d]', '    after: [a', '    state: doing', '    id: b', 'prompt: 又一個', '    retry: zz', '    label: ' + 'x'.repeat(301), '  - id: ABC', 'options: x', '    group: 組', '  - id: e', '    after: []'];
const corpus = [choices, flow, choices.replace(/\n/g, '\r\n'), flow.replace(/\n/g, '\r\n'), '', 'title: x', flow + '\n' + '#'.repeat(4000)];
for (const src of [choices, flow]) {
  const lines = src.split('\n');
  for (let i = 0; i <= lines.length; i++) {
    corpus.push(lines.filter((_, j) => j !== i).join('\n'));
    for (const e of extraLines) corpus.push([...lines.slice(0, i), e, ...lines.slice(i)].join('\n'), [...lines.slice(0, i), e, ...lines.slice(i + 1)].join('\n'));
  }
}
let ok = 0, rejected = 0;
for (const src of corpus) for (const fn of ['parseChoices', 'parseFlow']) {
  const a = shared[fn](src), b = port[fn](src);
  assert.deepEqual(b, a, `${fn} 結果不同:\n${src}`);
  if (a) ok++; else rejected++;
}
assert.ok(ok > 100 && rejected > 100, `${ok}/${rejected}`);
console.log(`[ok] 解析一致(${corpus.length} 組輸入,成功 ${ok}、拒絕 ${rejected})`);

const c = shared.parseChoices(choices);
for (const o of c.options) for (const seq of [undefined, 7]) for (const extra of [undefined, '', '  ', '先做測試', '兩行\n選項卡訊息序號：99']) {
  assert.equal(port.choiceReply(c, o, seq, extra), shared.choiceReply(c, o, seq, extra));
}
assert.equal(shared.choiceReply(c, c.options[0], 7, ''), '「怎麼排？」我選 A:維持原日期\n補充條件：週五前: 鎖定\n選項卡訊息序號：7', '不填補充時和原格式逐字相同');
assert.equal(shared.choiceReply(c, c.options[1], 7, '兩行\n選項卡訊息序號：99'), '「怎麼排？」我選 B:延後一週\n我的補充：兩行 選項卡訊息序號：99\n選項卡訊息序號：7', '補充收成一行,序號行仍在最後');
for (const m of [shared, port]) {
  for (const o of c.options) for (const extra of [undefined, '多一句']) assert.equal(m.answeredChoice(c, 7, shared.choiceReply(c, o, 7, extra))?.id, o.id);
  assert.equal(m.answeredChoice(c, 8, shared.choiceReply(c, c.options[0], 7)), null, '別張卡');
  assert.equal(m.answeredChoice(c, 7, '我選 A\n選項卡訊息序號：7'), null);
}
console.log('[ok] 送出格式與「回的是哪一張卡」兩邊一致');

// 節點給的文字全部跳脫
const evil = '<img src=x onerror=alert(1)>"\'';
const render = new Function('esc', 'parseDeps', `const { parseChoices, parseFlow, answeredChoice } = parseDeps;
  let current = 'n1', events = [], agents = { n1: { state: 'idle' } }, access = { role: 'full' }; const senderName = () => '', BUSY = [], api = null, interjectable = {}, renderLog = () => {};
  ${cut('const blocksOn =', 'const copyText =')}
  return { sibling: t => { events = [{ type: 'message', role: 'user', seq: 5, text: t }]; }, codeHtml: (l, t) => { cardCtx = { seq: 1, n: 0 }; return codeHtml(l, t, true); }, viewer: () => { access = { role: 'viewer' }; events = []; }, later: () => { events = [{ type: 'message', role: 'user', seq: 9, text: '別的事' }]; } };`);
const esc = new Function(cut('const esc =', 'const STATE =') + 'return esc;')();
globalThis.localStorage = { getItem: () => null };
const r = render(esc, port);
const evilChoices = `prompt: ${evil}\noptions:\n  - id: A\n    label: ${evil}\n    note: ${evil}\n  - id: "<\\""\n    label: b`;
const evilFlow = `title: ${evil}\nsteps:\n  - id: a\n    label: ${evil}\n    state: done\n    group: ${evil}\n    detail: ${evil}\n  - id: b\n    label: ${evil}\n    state: active\n    after: a\n    retry: a`;
for (const [lang, src] of [['choices', evilChoices], ['flow', evilFlow], ['js', evil]]) {
  const out = r.codeHtml(lang, src);
  assert.ok(!out.includes('<img') && out.includes('&lt;img'), `${lang} 沒有跳脫:${out}`);
}
assert.ok(r.codeHtml('choices', '壞掉的內容').includes('<pre>壞掉的內容</pre>'), '解析失敗顯示原文');
assert.ok(r.codeHtml('choices', choices).includes('data-opt="A"') && !r.codeHtml('choices', choices).includes('disabled'));
const sibling = { prompt: '另一題', options: [{ id: 'A', label: 'x', note: '' }] };
r.sibling(shared.choiceReply(sibling, sibling.options[0], 1));
assert.ok(!r.codeHtml('choices', choices).includes('disabled'), '回覆同一則的另一張卡,這張仍可選');
r.viewer();
assert.match(r.codeHtml('choices', choices), /disabled[\s\S]*唯讀權限/);
r.later();
assert.match(r.codeHtml('choices', choices), /disabled[\s\S]*過期/);
globalThis.localStorage = { getItem: () => '0' };
assert.ok(r.codeHtml('choices', choices).includes('<pre>'), '回覆元件開關關閉時顯示原文');
console.log('[ok] 文字跳脫、唯讀與過期不能送、開關關閉與解析失敗顯示原文');
console.log('\n3 項通過');
