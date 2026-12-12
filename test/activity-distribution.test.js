import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, upsertEvidence, setNotes } from '../src/db.js';
import { activityDistribution, unionMinutes } from '../src/activity-distribution.js';

function add(db, row) {
  upsertEvidence(db, {
    source_type: 'session', source_ref: row.ref, project_id: row.project,
    occurred_at: row.at, local_date: row.date, level: 'L1', excerpt: row.excerpt,
  });
}

test('活动分布按日期、项目和来源统计，并合并同一项目的重叠活动段', () => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('alpha', 'Alpha', 'C:/alpha', '2026-12-01T00:00:00.000Z');
  db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('beta', 'Beta', 'C:/beta', '2026-12-01T00:00:00.000Z');
  add(db, { ref: 'a1', project: 'alpha', date: '2026-12-10', at: '2026-12-10T01:00:00.000Z', excerpt: '需求分析' });
  add(db, { ref: 'a2', project: 'alpha', date: '2026-12-10', at: '2026-12-10T01:30:00.000Z', excerpt: '接口实现' });
  add(db, { ref: 'a3', project: 'alpha', date: '2026-12-10', at: '2026-12-10T04:00:00.000Z', excerpt: '测试验证' });
  upsertEvidence(db, { source_type: 'commit', source_ref: 'c1', project_id: 'alpha', occurred_at: '2026-12-10T02:00:00.000Z', local_date: '2026-12-10', level: 'L0', excerpt: '提交' });
  add(db, { ref: 'b1', project: 'beta', date: '2026-12-11', at: '2026-12-11T02:00:00.000Z', excerpt: 'Beta' });
  const result = activityDistribution(db, { from: '2026-12-10', to: '2026-12-11', gapMinutes: 90, timeZone: 'UTC' });
  assert.equal(result.totals.eventCount, 5);
  assert.equal(result.totals.activeDays, 2);
  assert.equal(result.projects[0].name, 'Alpha');
  assert.equal(result.projects[0].activeDays, 1);
  assert.equal(result.projects[0].coveredMinutes, 60);
  assert.equal(result.daily[0].date, '2026-12-10');
  assert.ok(result.sources.some((s) => s.id === 'commit' && s.count === 1));
  assert.equal(result.blocks.length, 3);
  assert.ok(result.blocks.every((block) => !block.events));
  const day = activityDistribution(db, { from: '2026-12-10', to: '2026-12-10', timeZone: 'UTC' });
  assert.equal(day.blocks.find((b) => b.eventCount === 3).events.length, 3);

  const commits = activityDistribution(db, { from: '2026-12-10', to: '2026-12-11', source: 'commit', timeZone: 'UTC' });
  assert.equal(commits.totals.eventCount, 1);
  assert.equal(commits.projects[0].name, 'Alpha');
  const alpha = activityDistribution(db, { from: '2026-12-10', to: '2026-12-11', project: 'alpha', timeZone: 'UTC' });
  assert.equal(alpha.totals.eventCount, 4);
  db.close();
});

test('活动分布拒绝过大的日期范围，区间工具正确合并重叠时间', () => {
  const db = openDb(':memory:');
  assert.throws(() => activityDistribution(db, { from: '2025-01-01', to: '2026-12-11' }), /不能超过 366 天/);
  assert.equal(unionMinutes([{ start: 0, end: 60_000 }, { start: 30_000, end: 120_000 }, { start: 180_000, end: 240_000 }]), 3);
  db.close();
});

test('同一时间跨项目只算一次，按时区分桶且会话与提问分别计数，排除项不出现在筛选器', () => {
  const db = openDb(':memory:');
  const date = '2026-12-10';
  const range = { from: date, to: date, timeZone: 'Asia/Shanghai' };
  db.prepare('INSERT INTO projects (id,name,root_path,created_at) VALUES (?,?,?,?)').run('b','Beta','D:/hidden/project',date);
  for (const [project, time, type, ref] of [
    ['a','01:00','session','foo#1'], ['a','01:30','session','foo#2'], ['a','02:00','session-reply','foo#2'],
    ['b','01:30','commit','hidden-ref'], ['b','02:30','file','secret-path'],
  ]) {
    upsertEvidence(db, { project_id: project, local_date: date, occurred_at: date + 'T' + time + ':00Z', source_type: type, source_ref: ref });
  }
  const r = activityDistribution(db, range);
  assert.equal(r.totals.coveredMinutes, 90);
  assert.deepEqual(r.daily[0].hours.slice(9, 11), [3, 2]);
  assert.equal(r.totals.sessionCount, 1);
  assert.equal(r.totals.promptCount, 2);
  assert.ok(!JSON.stringify(r).includes('secret-path'));
  const filtered = activityDistribution(db, { ...range, excludeProjects: ['hidden'] });
  assert.equal(filtered.totals.coveredMinutes, 60);
  assert.deepEqual(filtered.availableProjects.map((p) => p.id), ['a']);
  assert.ok(!filtered.availableSources.some((s) => s.id === 'commit'));
  db.close();
});

test('删除手记后不使用残留摘录；超过 5000 条不会丢掉后面的日期', () => {
  const db = openDb(':memory:');
  const date = '2026-12-10', ts = date + 'T09:00:00Z';
  const range = { from: date, to: '2026-12-11' };
  upsertEvidence(db, { project_id: 'notes', local_date: date, occurred_at: ts, source_type: 'note', source_ref: 'old', excerpt: '已删除' });
  setNotes(db, date, { entries: [{ id: 'new', text: '保留', ts }] });
  assert.equal(activityDistribution(db, range).blocks[0].preview, '保留');
  setNotes(db, date, { entries: [] });
  assert.equal(activityDistribution(db, range).totals.eventCount, 0);
  for (let i = 0; i < 5000; i++) add(db, { project: 'p', date, at: ts, ref: 's#' + i });
  add(db, { project: 'p', date: range.to, at: range.to + 'T09:00:00Z', ref: 'last#1' });
  const result = activityDistribution(db, range);
  assert.equal(result.totals.eventCount, 5001);
  assert.equal(result.totals.activeDays, 2);
  db.close();
});
