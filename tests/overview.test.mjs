import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(String.raw`export async function resolve(s,c,n){if(/^\.\.?\//.test(s)&&!/\.\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}return n(s,c)}`), import.meta.url);
const { askChiefText, buildOverview, layoutOrder, overviewEscapeTarget, parseOverview, toMarkdown } = await import('../src/shared/overview.ts');
assert.equal(overviewEscapeTarget(true), 'drawer');
assert.equal(overviewEscapeTarget(false), 'overview');

const agent = (id, name, tags, state = 'idle', extra = {}) => ({ id, name, tags, state, parentId: null, cwd: `C:\\w\\${name}`, pendingApproval: null, pendingQuestion: null, ...extra });
const item = (seq, title, assigneeId, status, extra = {}) => ({ id: `i${seq}`, seq, projectId: 'p1', projectName: 'repo', title, assigneeId, status, dependsOn: [], taskIds: [], lastReport: '', log: [], ...extra });
const now = new Date(2026, 11, 31, 17, 10).getTime();
const input = {
  chiefId: 'chief', now,
  agents: [
    agent('chief', 'Uni', ['主控/調度']),
    agent('a', 'Peen', ['主控/介面', 'UR/開發'], 'working'),
    agent('b', 'Glorp', ['IRB/文件'], 'idle'),
    agent('c', 'Fih', ['論文/審閱'], 'idle'),
    agent('d', 'Sleepy', ['通識/閱讀'], 'sleeping'),
    agent('e', '無標籤閒置', [], 'idle'),
    { ...agent('f', 'sub', ['子/代理']), parentId: 'a' },
  ],
  tasks: [{ id: 't1', agentId: 'a', agentName: 'Peen', title: '整理版面\n## 假標題', status: 'running', endedAt: null }],
  items: [
    item(1, '核准編號（IRB）', 'b', 'review', { lastReport: '送件完成\n- 依賴：假', log: [{ ts: now - 60000, kind: 'reported', text: '送件完成' }] }),
    item(2, '寫方法節', 'c', 'todo', { dependsOn: ['i1'] }),
    item(3, '舊事', null, 'done', { projectId: 'p9', projectName: '舊專案' }),
  ],
};
const o = buildOverview(input);
const by = Object.fromEntries(o.projects.map(p => [p.name, p]));
assert.deepEqual(o.projects.map(p => p.name), ['IRB', '主控', '論文', '通識']);
assert.equal(by.IRB.status, 'waiting');
assert.equal(by.IRB.blocker.title, '#1 核准編號（IRB）');
assert.ok(by.IRB.blocker.reason.startsWith('待驗收。'));
assert.equal(by['主控'].status, 'active');
assert.deepEqual(by['主控'].tasks, ['Peen:整理版面 ## 假標題']);
assert.equal(by['通識'].status, 'dormant');
assert.deepEqual(by['論文'].deps, [{ name: 'IRB', label: '核准編號 IRB' }]);
assert.equal(by.IRB.summaries[0].text, '#1 送件完成');

assert.deepEqual(by['論文'].tasks, ['等上游:IRB']);
assert.deepEqual(layoutOrder(o.projects).map(p => p.name), ['IRB', '論文', '主控', '通識']);
const loop = [{ name: 'A', deps: [{ name: 'B' }] }, { name: 'C', deps: [] }, { name: 'B', deps: [{ name: 'A' }] }];
assert.deepEqual(layoutOrder(loop).map(p => p.name), ['A', 'B', 'C']);

// 寫出去再讀回來要一樣;自由文字長不出新的標題或欄位
const md = toMarkdown(o);
assert.deepEqual(parseOverview(md), o);
assert.deepEqual(parseOverview(md.replace(/\n/g, '\r\n')), o);
assert.equal(md.split('\n').filter(l => l.startsWith('## ')).length, 4);

// 樣稿的手寫格式也讀得懂
const hand = parseOverview('---\nupdated: 2026-12-31 17:10\n---\n\n## 論文\n- 狀態：進行中\n- 進行中：改稿\n- 卡住的事：無\n- 依賴：IRB（核准編號）、UR（樣板素材）\n- 不認得：x\n');
assert.deepEqual(hand.projects[0].deps, [{ name: 'IRB', label: '核准編號' }, { name: 'UR', label: '樣板素材' }]);
assert.equal(hand.projects[0].blocker, null);
assert.equal(askChiefText('IRB', ' 現在卡在哪? '), '［專案：IRB］現在卡在哪?');
console.log('overview 全部通過');
