import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDb, setNotes, upsertEvidence } from '../src/db.js';
import { evidenceFromGit, evidenceFromSession, evidenceFromNotes } from '../src/facts.js';
import { workBoard, saveWorkItem, workHistory, workEvidence, deleteWorkItem, experience } from '../src/work-items.js';
import { activityDistribution } from '../src/activity-distribution.js';

const first = '2026-12-09', second = '2026-12-10', third = '2026-12-11';
const range = { from: first, to: third };
const root = path.resolve('private-repo');
const proof = { contribution: '设计并实现增量同步', outcome: '空订单不再重复写入', verification: '抽查 3 张工单', reviewed: true };
function setup(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  for (const [id, dir] of [['p', root], ['other', root + '-other']]) {
    db.prepare('INSERT INTO projects VALUES (?,?,?,0,?)').run(id, '同名项目', dir, first);
  }
  return db;
}
function add(db, type, ref, text, date = first, project = 'p', extra = {}) {
  upsertEvidence(db, { source_type: type, source_ref: ref, project_id: project, local_date: date,
    occurred_at: date + 'T11:00:00Z', excerpt: text, ...extra });
}
function makeNote(db, text) {
  const notes = { entries: [{ id: 'n1', text, ts: second + 'T10:00:00Z' }] };
  setNotes(db, second, notes);
  for (const row of evidenceFromNotes(notes, second)) upsertEvidence(db, row);
}

test('历史提问的系统提醒不进活动分布和事项标题，保留提醒之后的提问', t => {
  const db = setup(t);
  const reminder = '<system-reminder data-role="additional-data">' + '隐藏上下文'.repeat(55);
  add(db, 'session', 's#1', reminder + '…');
  add(db, 'session', 's#2', reminder + '</system-reminder>LIB-108 检查续借提醒');
  add(db, 'file', 'doc', '增加两条提醒', second, 'p', { path_alias: 'LIB-108 到期提醒.md' });
  const board = workBoard(db, range);
  assert.equal(board.events.length, 2);
  assert.equal(board.candidates[0].title, 'LIB-108 检查续借提醒');
  const activity = activityDistribution(db, { from: first, to: first });
  assert.equal(activity.totals.eventCount, 1);
  assert.equal(activity.blocks[0].events[0].excerpt, 'LIB-108 检查续借提醒');
  assert.doesNotMatch(JSON.stringify([board, activity]), /system-reminder|隐藏上下文/);
});

test('跨日期补选只保留指定记录，不扩大自动发现，修改、删除和排除来源即时生效', t => {
  const db = setup(t);
  add(db, 'session', 's#1', 'LIB-108 排查续借日期');
  add(db, 'commit', 'old', '同日其他记录');
  add(db, 'commit', 'new', 'LIB-108 调整日期', third);
  makeNote(db, '明天复测');
  const refs = workBoard(db, range).events.filter(e => e.sourceType !== 'commit');
  const day = { from: third, to: third };
  const report = workBoard(db, day, refs);
  assert.deepEqual(report.events.map(e => e.inRange), [false, false, true]);
  assert.deepEqual(report.candidates, []);
  assert.equal(workBoard(db, range).candidates.length, 1);
  makeNote(db, '改到下周复测');
  assert.notEqual(workBoard(db, day, refs).events[1].stamp, refs[1].stamp);
  assert.throws(() => saveWorkItem(db, { title: '续借', projectId: 'p', refs }), { status: 409 });
  setNotes(db, second, { entries: [] });
  assert.equal(workBoard(db, day, refs).events.length, 2);
  assert.deepEqual(workBoard(db, { ...day, excludeProjects: ['private-repo'] }, refs).events, []);
  assert.throws(() => workBoard(db, day, [{ id: 'invalid', date: first }]), { status: 400 });
  assert.throws(() => workBoard(db, day, [{ ...refs[0], date: '2026-02-29' }]), { status: 400 });
  assert.throws(() => workBoard(db, day, Array(201).fill(refs[0])), { status: 400 });
});

test('实际采集：提问、文件操作、答复、跨日改动与提交可串起，文件在第 4 位也能匹配', (t) => {
  const db = setup(t);
  const file = path.join(root, 'src', 'order-sync.ts');
  const session = { sessionId: 'private-thread', prompts: [{ index: 1, ts: first + 'T09:00:00Z', text: '为什么出现重复订单？' }],
    actions: [{ index: 2, kind: 'file', value: file, ts: first + 'T09:15:00Z' }],
    replies: [{ index: 3, promptIndex: 1, ts: first + 'T09:20:00Z', text: '已经修复' }] };
  for (const row of evidenceFromSession(session, 'p', 0)) upsertEvidence(db, row);
  for (const dir of ['src', 'other']) {
    const name = path.join(root, dir, 'order-sync.ts');
    add(db, 'file', name, '123 bytes', second, 'p', { path: name, path_alias: 'order-sync.ts' });
  }
  for (const row of evidenceFromGit({ repo: root, dirty: [], commits: [{ hash: 'hash', committedAt: third + 'T09:00:00Z',
    files: ['a.js', 'b.js', 'c.js', 'src/order-sync.ts'], message: 'fix: skip empty lines' }] }, 'p', 0)) upsertEvidence(db, row);
  const board = workBoard(db, range);
  assert.equal(board.candidates.length, 1);
  const group = board.candidates[0];
  assert.deepEqual(group.refs.map((r) => r.reason.kind), ['start', 'turn', 'turn', 'path', 'path']);
  assert.doesNotMatch(JSON.stringify(board), /private-thread|private-repo|source_ref|file_keys/);
  assert.equal(group.outcome, undefined);
});

test('同工单跨日关联，但相邻时间、相同项目名、不同工单、泛用文件和未归因记录不能混进来', (t) => {
  const db = setup(t);
  add(db, 'session', 's#1', 'ERP-214 排查订单同步异常');
  add(db, 'commit', 'h', 'ERP-214 fix', third);
  add(db, 'commit', 'unrelated', '更新报表');
  add(db, 'commit', 'wrong', 'ERP-215 修复订单同步异常');
  add(db, 'commit', 'another', 'ERP-214 fix', first, 'other');
  add(db, 'session', 's#2', 'ERP-214', first, 'unknown');
  add(db, 'commit', 'unassigned', 'ERP-214', first, 'unknown');
  const board = workBoard(db, range);
  assert.equal(board.candidates.length, 1);
  assert.equal(board.candidates[0].refs.length, 2);
  assert.equal(board.candidates[0].refs[1].reason.label, 'ERP-214');
  assert.throws(() => saveWorkItem(db, { ...board.candidates[0], refs: board.events }), /其他项目/);
});

test('存入一件事后，新证据只建议加入，移除后不再推荐；改版和删除都检查版本', (t) => {
  const db = setup(t);
  add(db, 'session', 's#1', 'ERP-214 排查订单同步异常');
  add(db, 'commit', 'h', 'ERP-214 fix', second);
  const initial = workBoard(db, range);
  const saved = saveWorkItem(db, { ...initial.candidates[0], refs: initial.events, ...proof });
  add(db, 'commit', 'h2', 'ERP-214 regression tests', third);
  const board = workBoard(db, { from: third, to: third });
  const item = board.items[0];
  assert.equal(item.suggestions.length, 1);
  assert.equal(item.refs.length, 2);
  assert.equal(item.reviewed, true);
  const next = saveWorkItem(db, { ...item, reviewed: false, refs: board.events });
  assert.throws(() => deleteWorkItem(db, saved), { status: 409 });
  assert.throws(() => saveWorkItem(db, item), { status: 409 });
  assert.throws(() => experience(db, { items: [next] }), { status: 409 });
  const edited = saveWorkItem(db, { ...item, ...next, title: '更新标题' });
  assert.equal(workBoard(db, range).items[0].suggestions.length, 0);
  assert.equal(workHistory(db, edited).versions.length, 3);
  deleteWorkItem(db, edited);
  assert.equal(workBoard(db, range).items.length, 0);
  assert.equal(workBoard(db, range).events.length, 3);
});

test('简历仅用核实后的个人描述，长手记改尾、删除、项目被排除后都拒绝旧版', (t) => {
  const db = setup(t);
  add(db, 'session', 's#1', '原始提问内容');
  makeNote(db, '当时的会议记录'.repeat(70));
  const refs = workBoard(db, range).events;
  const input = { title: '内部事项名', projectId: 'p', refs, next: '内部待办' };
  assert.throws(() => saveWorkItem(db, { ...input, reviewed: true }), /核实前/);
  const saved = saveWorkItem(db, { ...input, ...proof });
  const request = { alias: '供应链系统', items: [saved] };
  const { markdown } = experience(db, request);
  assert.match(markdown, /供应链系统.*2026-12\n\n- 设计并实现增量同步；空订单不再重复写入/);
  assert.doesNotMatch(markdown, /同名项目|内部|原始提问|会议记录|抽查/);
  const excluded = { excludeProjects: ['private-repo'] };
  assert.equal(workBoard(db, { ...range, ...excluded }).items.length, 0);
  assert.throws(() => experience(db, request, excluded), { status: 409 });
  makeNote(db, '当时的会议记录'.repeat(70) + '更正');
  const refreshed = workBoard(db, range);
  assert.equal(refreshed.items[0].refs[1].issue, 'changed');
  assert.throws(() => workEvidence(db, refs[1]), { status: 409 });
  assert.match(workEvidence(db, refreshed.events[1]).text, /更正$/);
  assert.throws(() => saveWorkItem(db, input), { status: 409 });
  assert.throws(() => experience(db, request), { status: 409 });
  setNotes(db, second, { entries: [] });
  const board = workBoard(db, range);
  assert.equal(board.items[0].refs[1].issue, 'missing');
  assert.throws(() => workEvidence(db, refreshed.events[1]), { status: 409 });
  assert.doesNotMatch(JSON.stringify(board), /会议记录/);
  assert.throws(() => experience(db, request), { status: 409 });
});

test('历史提交按文件名回找只接受项目内的唯一名称，常用文件和同名文件不猜', (t) => {
  const db = setup(t);
  const file = (name, dir) => add(db, 'file', dir + '/' + name, '4 bytes', first, 'p', { path_alias: name, path: path.join(root, dir, name) });
  file('report-export.ts', 'sales');
  file('index.ts', 'sales');
  add(db, 'commit', 'old', '修复导出 · 涉及 report-export.ts、index.ts');
  const initial = workBoard(db, range);
  assert.equal(initial.candidates.length, 1);
  assert.equal(initial.candidates[0].refs.length, 2);
  assert.equal(initial.candidates[0].refs[1].reason.kind, 'name');
  file('report-export.ts', 'orders');
  assert.equal(workBoard(db, range).candidates.length, 0);
});

test('跨来源的中文主题可匹配，不以一串近似命中合并无关的项目内容', (t) => {
  const db = setup(t);
  add(db, 'session', 's#1', '帮忙排查订单同步问题', first, 'p', { occurred_at: first + 'T08:00:00Z' });
  add(db, 'file', 'memo', '4 bytes', first, 'p', { path_alias: '订单同步联调指南.md' });
  add(db, 'commit', 'h1', '完善联调指南示例', first, 'p', { occurred_at: first + 'T15:00:00Z' });
  const board = workBoard(db, range);
  assert.equal(board.candidates.length, 1);
  assert.equal(board.candidates[0].refs.length, 2);
  assert.equal(board.candidates[0].refs[1].reason.label, '订单同步');
});

test('手动跟进的单文件与工单在新的一天各自收到建议，不会自动并入', (t) => {
  const db = setup(t);
  const file = { path: path.join(root, '库存盘点.xlsx'), path_alias: '库存盘点.xlsx' };
  add(db, 'file', 'f', '库存表新增两列', first, 'p', file);
  add(db, 'commit', 'h1', 'WH-216 修复条码', first);
  for (const event of workBoard(db, range).events) saveWorkItem(db, { title: event.sourceType, projectId: 'p', refs: [event] });
  add(db, 'file', 'f', '调整了工作表', third, 'p', file);
  add(db, 'commit', 'h2', 'WH-216 补充回归测试', third);
  const result = workBoard(db, { from: third, to: third });
  assert.equal(result.items.length, 2);
  for (const item of result.items) {
    assert.equal(item.refs.length, 1);
    assert.equal(item.suggestions.length, 1);
    const suggestion = result.events.find((e) => e.id === item.suggestions[0].id);
    assert.equal(suggestion.sourceType, item.title);
    assert.equal(suggestion.date, third);
  }
});
