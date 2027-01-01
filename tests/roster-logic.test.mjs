import assert from 'node:assert/strict';
import {
  buildRosterViews,
  computeWaterfallLayout,
  groupAgents,
  groupSiblingsOf,
  matchesRosterQuery,
  nextRosterEscAction,
  folderDefaultOpen,
  isRosterOnDuty,
  resolveFolderOpen,
  rosterMemberSlice,
  ROSTER_MEMBER_CAP,
  shouldAutoCollapseIdle,
  sortSiblingsByState,
  visibleCapForWidth,
} from '../src/renderer/src/roster-logic.ts';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('[ok]', name); };

const mk = (id, name, state = 'idle', tags = [], backend = 'claude', model = 'sonnet') => ({
  id, name, state, tags, backend, model,
  character: '', cwd: `C:/proj/${id}`, permissionMode: 'ask',
  parentId: null, createdAt: 1, spent: { tokens: 0, usd: 0 },
});

test('visibleCapForWidth: 1280→4, 1440→5, 1920→7', () => {
  assert.equal(visibleCapForWidth(1024), 4);
  assert.equal(visibleCapForWidth(1280), 4);
  assert.equal(visibleCapForWidth(1439), 4);
  assert.equal(visibleCapForWidth(1440), 5);
  assert.equal(visibleCapForWidth(1919), 5);
  assert.equal(visibleCapForWidth(1920), 7);
  assert.equal(visibleCapForWidth(2560), 7);
});

test('groupAgents: 總管置頂、專案排序、標記全員 sleeping 的閒置專案', () => {
  const agents = [
    mk('chief', 'Uni', 'sleeping', ['主控/總管']),
    mk('a1', 'Mr. Miguel', 'sleeping', ['Alpha/核心']),
    mk('a2', 'Glorp', 'sleeping', ['Alpha/測試']),
    mk('b1', 'Peen', 'idle', ['Beta/UI']),
    mk('c1', 'Solo', 'sleeping', []),
  ];
  const folders = groupAgents(agents, 'chief');
  assert.deepEqual(folders.map(f => f.id), ['CHIEF', 'p:Alpha', 'p:Beta', 'GENERAL']);
  assert.equal(folders[0].isChief, true);
  assert.equal(folders[0].isIdleProject, false);
  assert.equal(folders[1].isIdleProject, true);
  assert.equal(folders[2].isIdleProject, false);
  assert.equal(folders[3].isIdleProject, true);
  assert.deepEqual(groupSiblingsOf(agents, 'chief', 'a1').map(a => a.id), ['a1', 'a2']);
});

test('shouldAutoCollapseIdle: 專案數 > 5 才自動收合', () => {
  const makeProjects = n => Array.from({ length: n }, (_, i) => mk(`p${i}`, `Node${i}`, 'sleeping', [`Proj${i}/dev`]));
  assert.equal(shouldAutoCollapseIdle(groupAgents(makeProjects(5), null)), false);
  assert.equal(shouldAutoCollapseIdle(groupAgents(makeProjects(6), null)), true);
});

test('matchesRosterQuery: 多詞 AND、不分大小寫比對名/專案/標籤/後台/模型', () => {
  const a = mk('x', 'Mr. Miguel', 'sleeping', ['EN/UI設計'], 'codex', 'o3-mini');
  assert.equal(matchesRosterQuery(a, 'EN', 'miguel'), true);
  assert.equal(matchesRosterQuery(a, 'EN', 'mr. ui設計 codex'), true);
  assert.equal(matchesRosterQuery(a, 'EN', 'o3-mini'), true);
  assert.equal(matchesRosterQuery(a, 'EN', 'miguel claude'), false);
});

test('buildRosterViews: 自動收合閒置夾、+N 溢出、搜尋命中自動展開', () => {
  const agents = [
    ...Array.from({ length: 6 }, (_, i) => mk(`idle${i}`, `Sleeper${i}`, 'sleeping', [`IdleProj${i}/qa`])),
    ...Array.from({ length: 7 }, (_, i) => mk(`big${i}`, `Member ${i}`, i === 0 ? 'working' : 'idle', ['BigProj/dev'])),
    mk('hit', 'Peen the UI Designer', 'sleeping', ['IdleProj2/UI'], 'antigravity', 'gemini'),
  ];
  const folders = groupAgents(agents, null);
  const views = buildRosterViews(folders, '', 4, new Set(), new Set());
  const idle0 = views.find(v => v.folder.id === 'p:IdleProj0');
  const big = views.find(v => v.folder.id === 'p:BigProj');
  assert.equal(idle0?.collapsed, true);
  assert.equal(big?.visibleMembers.length, 4);
  assert.equal(big?.overflowMembers.length, 3);

  // 手動展開
  const expanded = buildRosterViews(folders, '', 4, new Set(['p:IdleProj0']), new Set());
  assert.equal(expanded.find(v => v.folder.id === 'p:IdleProj0')?.collapsed, false);

  // 搜尋命中收合專案與 +N 成員時自動展開
  const q1 = buildRosterViews(folders, 'peen ui', 4, new Set(), new Set());
  assert.equal(q1.length, 1);
  assert.equal(q1[0].folder.id, 'p:IdleProj2');
  assert.equal(q1[0].collapsed, false);
  assert.equal(q1[0].autoExpanded, true);
  assert.equal(q1[0].overflowMembers.length, 0);

  const q2 = buildRosterViews(folders, 'member 6', 4, new Set(), new Set());
  assert.equal(q2.length, 1);
  assert.equal(q2[0].visibleMembers.map(a => a.id).join(','), 'big6');
  assert.equal(q2[0].overflowMembers.length, 0);
});

test('computeWaterfallLayout & nextRosterEscAction', () => {
  const agents = [
    ...Array.from({ length: 6 }, (_, i) => mk(`s${i}`, `S${i}`, 'sleeping', [`P${i}/a`])),
    mk('w', 'Worker', 'working', ['Active/a']),
  ];
  const views = buildRosterViews(groupAgents(agents, null), '', 4, new Set(), new Set());
  const layout = computeWaterfallLayout(views, 46);
  assert.equal(layout.tops.length, views.length);
  assert.ok(layout.tops[1] - layout.tops[0] === 46, 'open folder uses stepPx');
  assert.ok(layout.tops[2] - layout.tops[1] === 34, 'collapsed idle folder uses 34px');

  assert.equal(nextRosterEscAction({ hasPulling: true, hasOverflow: true, hasQuery: true }), 'close-card');
  assert.equal(nextRosterEscAction({ hasPulling: false, hasOverflow: true, hasQuery: true }), 'close-overflow');
  assert.equal(nextRosterEscAction({ hasPulling: false, hasOverflow: false, hasQuery: true }), 'clear-search');
  assert.equal(nextRosterEscAction({ hasPulling: false, hasOverflow: false, hasQuery: false }), 'close-roster');
});

test('sortSiblingsByState & groupSiblingsOf: 執行中→待命→休眠、同狀態保序、單一成員只回自己', () => {
  const mixed = [
    mk('s1', 'Sleep1', 'sleeping', ['Proj/a']),
    mk('i1', 'Idle1', 'idle', ['Proj/b']),
    mk('w1', 'Work1', 'working', ['Proj/c']),
    mk('s2', 'Sleep2', 'sleeping', ['Proj/d']),
    mk('p1', 'Plan1', 'planning', ['Proj/e']),
    mk('e1', 'Err1', 'error', ['Proj/f']),
    mk('a1', 'Await1', 'awaiting', ['Proj/g']),
    mk('i2', 'Idle2', 'idle', ['Proj/h']),
  ];
  assert.deepEqual(
    sortSiblingsByState(mixed).map(a => a.id),
    ['w1', 'p1', 'a1', 'i1', 'e1', 'i2', 's1', 's2'],
  );
  const chief = mk('chief', 'Uni', 'sleeping', ['主控/總管']);
  const solo = mk('solo', 'Solo', 'idle', ['Unique/one']);
  const all = [chief, ...mixed, solo];
  assert.deepEqual(
    groupSiblingsOf(all, 'chief', 's1').map(a => a.id),
    ['w1', 'p1', 'a1', 'i1', 'e1', 'i2', 's1', 's2'],
  );
  assert.deepEqual(groupSiblingsOf(all, 'chief', 'chief').map(a => a.id), ['chief']);
  assert.deepEqual(groupSiblingsOf(all, 'chief', 'solo').map(a => a.id), ['solo']);
  assert.deepEqual(groupSiblingsOf(all, 'chief', 'nonexistent'), []);
});

test('isRosterOnDuty: 執行中、規劃、待授權、待命算有人在；休眠、出錯、失聯不算', () => {
  for (const st of ['working', 'planning', 'awaiting', 'idle']) assert.equal(isRosterOnDuty(st), true, st);
  for (const st of ['sleeping', 'error', 'lost']) assert.equal(isRosterOnDuty(st), false, st);
});

test('folderDefaultOpen: 沒有執行中或待命成員的專案預設收合', () => {
  const f = (...states) => ({ id: 'p:x', label: 'x', members: states.map((st, i) => mk(`m${i}`, `m${i}`, st)) });
  assert.equal(folderDefaultOpen(f('sleeping', 'sleeping')), false);
  assert.equal(folderDefaultOpen(f('sleeping', 'error', 'lost')), false);
  assert.equal(folderDefaultOpen(f('sleeping', 'idle')), true);
  assert.equal(folderDefaultOpen(f('working')), true);
  assert.equal(folderDefaultOpen(f()), false);
});

test('resolveFolderOpen: 手動展開或收合優先於預設，搜尋時一律展開', () => {
  const idleF = { id: 'p:idle', label: 'idle', members: [mk('s', 's', 'sleeping')] };
  const busyF = { id: 'p:busy', label: 'busy', members: [mk('w', 'w', 'working')] };
  const none = new Set();
  assert.equal(resolveFolderOpen(idleF, none, none, false), false);
  assert.equal(resolveFolderOpen(busyF, none, none, false), true);
  assert.equal(resolveFolderOpen(idleF, new Set(['p:idle']), none, false), true);
  assert.equal(resolveFolderOpen(busyF, none, new Set(['p:busy']), false), false);
  assert.equal(resolveFolderOpen(idleF, none, new Set(['p:idle']), true), true);
});

test('rosterMemberSlice: 超過 6 人先顯示 6 位（執行中 → 待命 → 休眠），其餘算 +N', () => {
  assert.equal(ROSTER_MEMBER_CAP, 6);
  const states = ['sleeping', 'sleeping', 'idle', 'working', 'sleeping', 'idle', 'awaiting', 'sleeping', 'planning'];
  const members = states.map((st, i) => mk(`n${i}`, `n${i}`, st));
  const r = rosterMemberSlice(members, ROSTER_MEMBER_CAP, false);
  assert.equal(r.visible.length, 6);
  assert.equal(r.hiddenCount, 3);
  assert.deepEqual(r.visible.map(a => a.id), ['n3', 'n6', 'n8', 'n2', 'n5', 'n0']);
  const all = rosterMemberSlice(members, ROSTER_MEMBER_CAP, true);
  assert.equal(all.visible.length, 9);
  assert.equal(all.hiddenCount, 0);
  const six = rosterMemberSlice(members.slice(0, 6), ROSTER_MEMBER_CAP, false);
  assert.equal(six.visible.length, 6);
  assert.equal(six.hiddenCount, 0);
});

console.log(`全部通過: roster-logic (${passed} 項)`);
