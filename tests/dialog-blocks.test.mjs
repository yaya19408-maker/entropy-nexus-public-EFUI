import assert from 'node:assert/strict';
import { choiceReply, DIALOG_BLOCKS_HINT, parseChoices, parseFlow } from '../src/shared/dialog-blocks.ts';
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

const flow = 'title: 總覽更新流程\nsteps:\n  - id: a\n    label: 讀取摘要\n    state: done\n    detail: 腳本讀取\n  - id: b\n    label: 覆寫總表\n    state: active\n  - id: c\n    label: 等待確認\n    state: pending';
assert.deepEqual(parseFlow(flow).steps.map(s => s.state), ['done', 'active', 'pending']);
assert.equal(parseFlow(flow.replace('state: active', 'state: doing')), null);
assert.equal(parseFlow(flow.replace('title: 總覽更新流程\n', '')), null);

// 說明裡示範的格式本身要解析得過
const fences = parseBlocks(DIALOG_BLOCKS_HINT).filter(b => b.t === 'code');
assert.deepEqual(fences.map(f => f.lang), ['choices', 'flow']);
assert.ok(parseChoices(fences[0].text));
assert.ok(parseFlow(fences[1].text));
// 結尾的 ``` 到了才標 closed;一般程式碼區塊不加這個欄位
assert.equal(parseBlocks(`\`\`\`choices\n${two}`)[0].closed, undefined);
assert.equal(parseBlocks(`\`\`\`choices\n${two}\n\`\`\``)[0].closed, true);
assert.equal('closed' in parseBlocks('```js\n1\n```')[0], false);
console.log('dialog-blocks 全部通過');
