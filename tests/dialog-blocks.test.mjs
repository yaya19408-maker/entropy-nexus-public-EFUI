import assert from 'node:assert/strict';
import {
  buildGroupGraph,
  choiceReply,
  DIALOG_BLOCKS_HINT,
  isAcyclic,
  layoutGraph,
  parseChoices,
  parseFlow,
} from '../src/shared/dialog-blocks.ts';
import { parseBlocks } from '../src/renderer/src/markdown-parse.ts';

const choices = `prompt: 第一波試測要怎麼排？
options:
  - id: A
    label: 維持原日期
    note: 週五前鎖定範例問句: 下游時程不變
    extra: 忽略
  - id: B
    label: "延後一週"
mood: 忽略`;
const c = parseChoices(choices);
assert.equal(c.prompt, '第一波試測要怎麼排？');
assert.deepEqual(c.options.map(o => [o.id, o.label, o.note]), [['A', '維持原日期', '週五前鎖定範例問句: 下游時程不變'], ['B', '延後一週', '']]);
assert.equal(choiceReply(c, c.options[1]), '「第一波試測要怎麼排？」我選 B:延後一週');
assert.ok(parseChoices(choices.replace(/\n/g, '\r\n')));
// HTML 只是文字,原樣保留
assert.equal(parseChoices(choices.replace('維持原日期', '<img src=x onerror=alert(1)>')).options[0].label, '<img src=x onerror=alert(1)>');

const two = 'prompt: 題\noptions:\n  - id: A\n    label: 甲\n  - id: B\n    label: 乙';
assert.ok(parseChoices(two));
for (const bad of [
  '', 'prompt: 題', two.replace('prompt: 題\n', ''), two.split('\n').slice(0, 4).join('\n'),
  `${two}\n  - id: C\n    label: 丙\n  - id: D\n    label: 丁\n  - id: E\n    label: 戊`,
  two.replace('id: B', 'id: A'), two.replace('id: B', 'id: ABC'), two.replace('    label: 乙', ''),
  `${two}\n隨便一行`, `  ${two}`, `${two}\n    note: ${'長'.repeat(301)}`, '{"prompt":"題"}',
]) assert.equal(parseChoices(bad), null, bad.slice(0, 60));

// 直線流程(向下相容:沒寫 after、沒寫 group)
const flow = 'title: 總覽更新流程\nsteps:\n  - id: a\n    label: 讀取摘要\n    state: done\n    detail: 腳本讀取\n  - id: b\n    label: 覆寫總表\n    state: active\n  - id: c\n    label: 等待確認\n    state: pending';
const fLinear = parseFlow(flow);
assert.deepEqual(fLinear.steps.map(s => s.state), ['done', 'active', 'pending']);
assert.equal(fLinear.layered, undefined);
assert.equal(fLinear.groups, undefined);
assert.equal(parseFlow(flow.replace('state: active', 'state: doing')), null);
assert.equal(parseFlow(flow.replace('title: 總覽更新流程\n', '')), null);

// 最多 8 個節點,超過 8 個退回 null
const mkSteps = (n) => 'title: T\nsteps:\n' + Array.from({ length: n }, (_, i) => `  - id: s${i}\n    label: 步${i}\n    state: pending`).join('\n');
assert.equal(parseFlow(mkSteps(8)).steps.length, 8);
assert.equal(parseFlow(mkSteps(9)), null);

// 分支與匯合:A -> B、C -> D
const diamond = `title: 並排匯合
steps:
  - id: a
    label: 起點
    state: done
    after: []
  - id: b
    label: 分支甲
    state: active
    after: [a]
  - id: c
    label: 分支乙
    state: pending
    after: a
  - id: d
    label: 匯合
    state: pending
    after: [b, c, b]
    retry: a`;
const fDia = parseFlow(diamond);
assert.equal(fDia.layered, true);
assert.equal(fDia.steps[0].after, undefined);
assert.deepEqual(fDia.steps[1].after, ['a']);
assert.deepEqual(fDia.steps[2].after, ['a']);
assert.deepEqual(fDia.steps[3].after, ['b', 'c']);
assert.equal(fDia.steps[3].retry, 'a');

// 分層排版驗證
const diaEdges = [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }];
const layout = layoutGraph(['a', 'b', 'c', 'd'], diaEdges);
assert.deepEqual(layout.layers, [['a'], ['b', 'c'], ['d']]);
const byId = new Map(layout.nodes.map(n => [n.id, n]));
assert.ok(byId.get('a').y < byId.get('b').y);
assert.equal(byId.get('b').y, byId.get('c').y);
assert.ok(byId.get('b').x + byId.get('b').w <= byId.get('c').x);
assert.ok(byId.get('b').y < byId.get('d').y);
assert.equal(byId.get('a').x, byId.get('d').x);
assert.equal(layout.edges.length, 4);
assert.ok(layout.edges.every(e => e.path.startsWith('M ')));
assert.ok(layout.width > byId.get('c').x + byId.get('c').w);
assert.ok(layout.height > byId.get('d').y + byId.get('d').h);

// 循環依賴、自我依賴、不存在的 id、格式錯誤 -> null
assert.equal(isAcyclic(['a', 'b'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]), false);
for (const badFlow of [
  diamond.replace('after: [b, c, b]', 'after: [b, ghost]'),
  diamond.replace('after: [a]', 'after: [b]'),
  diamond.replace('after: []', 'after: [d]'),
  diamond.replace('after: [b, c, b]', 'after: [b, c'),
  diamond.replace('after: [b, c, b]', 'after: [b, ]'),
  diamond.replace('retry: a', 'retry: missing'),
  diamond.replace('after: a', 'after: a b'),
]) assert.equal(parseFlow(badFlow), null, badFlow.slice(0, 80));

// 單層模組:純組成關係(無 after -> 無箭頭)
const modOnly = `title: 模組清單
steps:
  - id: a
    label: 解析
    state: done
    group: 核心層
  - id: b
    label: 驗證
    state: active
    group: 核心層
  - id: c
    label: 卡片
    state: pending
    group: 畫面層`;
const fModOnly = parseFlow(modOnly);
assert.deepEqual(fModOnly.groups, ['核心層', '畫面層']);
assert.equal(fModOnly.layered, undefined);
const gOnly = buildGroupGraph(fModOnly.steps);
assert.equal(gOnly.edges.length, 0);
assert.equal(gOnly.cyclic, false);
assert.equal(gOnly.groups[0].state, 'active');
assert.equal(gOnly.groups[0].doneCount, 1);
assert.equal(gOnly.groups[1].state, 'pending');

// 單層模組 + 跨模組相依(去重複) + 混雜未分組步驟
const modDep = `title: 模組依賴
steps:
  - id: a
    label: 讀檔
    state: done
    group: 資料層
  - id: b
    label: 解析
    state: done
    group: 資料層
  - id: c
    label: 排版
    state: active
    group: 畫面層
    after: [a, b]
  - id: d
    label: 輸出
    state: pending
    after: [c]`;
const gDep = buildGroupGraph(parseFlow(modDep).steps);
assert.deepEqual(gDep.edges, [{ from: '資料層', to: '畫面層' }]);
assert.equal(gDep.groups[0].state, 'done');
assert.equal(gDep.ungrouped.length, 1);

// 步驟無循環但模組雙向相依 -> cyclic === true(不畫繞圈箭頭)
const modBidirectional = `title: 雙向
steps:
  - id: a1
    label: 甲1
    state: done
    group: 甲
  - id: b1
    label: 乙1
    state: active
    group: 乙
    after: [a1]
  - id: a2
    label: 甲2
    state: pending
    group: 甲
    after: [b1]`;
const fBi = parseFlow(modBidirectional);
assert.ok(fBi);
assert.equal(buildGroupGraph(fBi.steps).cyclic, true);

// 說明裡的 HTML 標籤原樣當純文字保存
const xssFlow = parseFlow(diamond.replace('分支甲', '<b>分支</b>').replace('一兩行說明', '<script>alert(1)</script>'));
assert.equal(xssFlow.steps[1].label, '<b>分支</b>');

// 提示詞裡示範的格式本身要解析得過,且含精簡約束
assert.ok(DIALOG_BLOCKS_HINT.includes('預設用一般文字回覆'));
assert.ok(DIALOG_BLOCKS_HINT.includes('文字說明不省略'));
assert.ok(DIALOG_BLOCKS_HINT.includes('純文字'));
const fences = parseBlocks(DIALOG_BLOCKS_HINT).filter(b => b.t === 'code');
assert.deepEqual(fences.map(f => f.lang), ['choices', 'flow']);
assert.ok(parseChoices(fences[0].text));
assert.ok(parseFlow(fences[1].text).layered);

// 結尾的 ``` 到了才標 closed;一般程式碼區塊不加這個欄位
assert.equal(parseBlocks(`\`\`\`choices\n${two}`)[0].closed, undefined);
assert.equal(parseBlocks(`\`\`\`choices\n${two}\n\`\`\``)[0].closed, true);
assert.equal('closed' in parseBlocks('```js\n1\n```')[0], false);
console.log('dialog-blocks 全部通過');
