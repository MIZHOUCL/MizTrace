import { createHash, randomUUID } from 'node:crypto';
import { displayProject, eventId, eventText, normalizeRange } from './activity-distribution.js';
import { getDayState } from './db.js';
import { matchesExcludeProjects } from './day.js';
import { evidenceFromNotes } from './facts.js';
import { noteKey } from './modules.js';
import { validateJournalDate } from './journal-library.js';
import { journalError } from './journal-files.js';
import { redactPII, scrubSecrets } from './ai/redact.js';
import { workGroups } from './work-links.js';
import { stripSessionContext } from './collect/signals.js';

const MAX_EVENTS = 5000;
const MAX_REFS = 100;
const ID = /^[a-f0-9]{24}$/;
const stale = () => journalError('事项或来源已有变化，请刷新后重新核对。', 409, 'WORK_CHANGED');
const isAllowed = (event, projectId) => event.projectId === projectId || event.sourceType === 'note';
const byTime = (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt);

function projectFilter(db, rules) {
  const projects = new Map(db.prepare('SELECT id, name, root_path AS rootPath FROM projects').all().map((p) => [p.id, p]));
  const blocked = new Set(), names = new Map();
  return (id) => {
    if (blocked.has(id)) return null;
    if (names.has(id)) return names.get(id);
    const project = projects.get(id) || { id };
    const projectName = displayProject({ project_id: id, project_name: project.name });
    if (!matchesExcludeProjects({ projectId: id, projectName }, [project], rules)) {
      names.set(id, projectName);
      return projectName;
    }
    blocked.add(id);
    return null;
  };
}

// 嵌入记录只返回短摘录。指纹覆盖完整内容，长手记仅改末尾也要重新核对。
function displayText(text) {
  return scrubSecrets(text).replace(/(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|private|var|tmp|opt|mnt)\/)[^\s，。；、]+/g, '[路径]');
}
function projectEvent(row, projectName) {
  const fileAction = row.source_type === 'session-action' && row.path;
  const excerpt = displayText(fileAction ? row.path.split(/[\\/]/).at(-1) : eventText(row));
  const expandable = !fileAction && row.excerpt?.length > 240;
  const stamp = createHash('sha256').update(JSON.stringify([row.project_id, row.occurred_at, row.path_alias, row.excerpt, row.prompt_ref])).digest('hex').slice(0, 24);
  return { id: eventId(row), date: row.local_date, projectId: row.project_id || 'unknown', projectName,
    sourceType: row.source_type, occurredAt: row.occurred_at, excerpt, stamp, expandable };
}

// 当前窗口以外，只取已保存事项实际引用的记录。按归属日读，避免跨 yield 持有 SQLite iterator。
function loadRecords(db, project, refs, range) {
  const wanted = new Set(refs.map((r) => r.id));
  const dates = new Set(refs.map((r) => r.date));
  if (range) {
    for (let day = Date.parse(range.from); day <= Date.parse(range.to); day += 86_400_000) dates.add(new Date(day).toISOString().slice(0, 10));
  }
  const query = db.prepare(`SELECT e.source_type, e.source_ref, e.local_date, e.project_id, e.occurred_at,
    e.path, e.path_alias, e.excerpt, e.prompt_ref, e.file_keys, p.root_path
    FROM evidence e LEFT JOIN projects p ON p.id = e.project_id
    WHERE e.local_date = ? AND e.source_type NOT IN ('note','image','web','clone') ORDER BY e.occurred_at DESC, e.id`);
  const records = new Map();
  let count = 0, truncated = false;
  for (const date of [...dates].sort().reverse()) {
    const inRange = range && date >= range.from && date <= range.to;
    const { notes, overrides } = getDayState(db, date);
    const entries = notes.entries.filter((e) => overrides[noteKey(e.id)] !== false);
    const rows = [...evidenceFromNotes({ entries }, date), ...query.all(date)];
    for (const row of rows) {
      if (!Number.isFinite(Date.parse(row.occurred_at))) continue;
      if (row.source_type === 'session' && row.excerpt) {
        row.excerpt = stripSessionContext(row.excerpt);
        if (!row.excerpt) continue;
      }
      const projectName = project(row.project_id || 'unknown');
      if (!projectName || ((!inRange || count >= MAX_EVENTS) && !wanted.has(eventId(row)))) {
        if (inRange && projectName) truncated = true;
        continue;
      }
      const event = projectEvent(row, projectName);
      if (inRange) count++;
      records.set(event.id, { row, event: { ...event, inRange: Boolean(inRange) } });
    }
  }
  return { records, truncated };
}

// 只在用户展开时读取当前原文。版本不符或来源已排除时不返回任何旧内容。
export function workEvidence(db, input, cfg = {}) {
  if (typeof input?.id !== 'string' || !ID.test(input.id)) throw journalError('记录无效');
  const date = validateJournalDate(input.date);
  const { records } = loadRecords(db, projectFilter(db, cfg.excludeProjects), [{ date, id: input.id }]);
  const record = records.get(input.id);
  if (!record || record.event.stamp !== input.stamp || !record.event.expandable) throw stale();
  return { text: displayText(record.row.excerpt) };
}

const latestSql = `SELECT w.* FROM work_item_revisions w JOIN
  (SELECT id, MAX(version) AS version FROM work_item_revisions GROUP BY id) newest USING (id,version)
  ORDER BY w.created_at DESC`;
function unpack(row, project) {
  const projectName = project(row.project_id);
  if (!projectName) return null;
  return { id: row.id, version: row.version, projectId: row.project_id, projectName, updated: row.created_at,
    reviewed: Boolean(row.reviewed), ...JSON.parse(row.fields_json), ...JSON.parse(row.refs_json) };
}
function checkedItem(item, records) {
  const refs = item.refs.map((ref) => {
    const event = records.get(ref.id)?.event;
    if (!event || !isAllowed(event, item.projectId)) return { ...ref, issue: 'missing' };
    return event.stamp === ref.stamp ? ref : { ...ref, issue: 'changed' };
  });
  const stale = refs.some((r) => r.issue);
  return { ...item, refs, stale, reviewed: item.reviewed && !stale };
}

export function workBoard(db, opts = {}, draftRefs = []) {
  const range = normalizeRange(opts.from, opts.to, opts.today);
  if (Date.parse(range.to) - Date.parse(range.from) > 30 * 86_400_000) throw journalError('一次最多关联 31 天的记录');
  // 编辑中切换日期时，原始选择（供还原）和当前草稿各至多 100 条。
  if (!Array.isArray(draftRefs) || draftRefs.length > 2 * MAX_REFS) throw journalError('事项记录数量无效');
  const pinned = draftRefs.map((ref) => {
    if (typeof ref?.id !== 'string' || !ID.test(ref.id)) throw journalError('事项记录无效');
    return { id: ref.id, date: validateJournalDate(ref.date) };
  });
  const project = projectFilter(db, opts.excludeProjects);
  const saved = db.prepare(latestSql).all().map((row) => unpack(row, project)).filter(Boolean);
  const { records, truncated } = loadRecords(db, project, saved.flatMap((item) => item.refs), range);
  const items = saved.map((item) => ({ ...checkedItem(item, records), suggestions: [] }));
  const linked = new Map();
  for (const item of items) for (const ref of item.refs) {
    if (!linked.has(ref.id)) linked.set(ref.id, []);
    linked.get(ref.id).push(item);
  }
  const candidates = [], reasons = new Map();
  for (const group of workGroups(records.values(), linked)) {
    for (const ref of group.refs) reasons.set(ref.id, ref.reason);
    const existing = new Set(group.refs.flatMap((r) => linked.get(r.id) || []));
    if (existing.size) {
      for (const item of existing) {
        if (item.projectId !== group.projectId) continue;
        for (const ref of group.refs) {
          if (!linked.has(ref.id) && !item.ignored.includes(ref.id) && records.get(ref.id).event.inRange) item.suggestions.push(ref);
        }
      }
    } else candidates.push({ ...group, projectName: project(group.projectId) });
  }
  for (const item of items) {
    const own = new Set(item.refs.map((r) => r.id));
    for (const ref of item.refs) {
      const reason = reasons.get(ref.id);
      if (reason && own.has(reason.related)) ref.reason = reason;
    }
  }
  // 只补回当前范围之外的草稿来源，不参与发现、建议和可选记录，仍遵守删除和排除规则。
  const missing = pinned.filter(r => !records.has(r.id));
  if (missing.length) {
    for (const [id, entry] of loadRecords(db, project, missing).records) records.set(id, entry);
  }
  const events = [...records.values()].map((r) => r.event).sort(byTime);
  return { ...range, items, candidates: candidates.reverse(), events, truncated, timeZone: opts.timeZone || 'UTC' };
}

function current(db, project, ref) {
  if (typeof ref?.id !== 'string' || !Number.isInteger(ref.version)) throw journalError('无效的事项版本');
  const row = db.prepare('SELECT * FROM work_item_revisions WHERE id=? ORDER BY version DESC LIMIT 1').get(ref.id);
  const item = row && unpack(row, project);
  if (!item || item.version !== ref.version) throw stale();
  return item;
}

function field(value, max = 2000) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw journalError('内容格式或长度不正确');
  return value.trim();
}
function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function saveWorkItem(db, input, cfg = {}) {
  return transaction(db, () => {
    const project = projectFilter(db, cfg.excludeProjects);
    const prior = input?.id != null ? current(db, project, input) : null;
    const projectId = field(input?.projectId, 300), title = field(input?.title, 120);
    if (!projectId || !project(projectId) || prior && projectId !== prior.projectId) throw journalError('请选择可用的项目');
    if (!title) throw journalError('请为事项起一个名字');
    const fields = { title, contribution: field(input.contribution), outcome: field(input.outcome),
      verification: field(input.verification), next: field(input.next), status: input.status ?? 'ongoing' };
    if (!['ongoing', 'done', 'paused'].includes(fields.status)) throw journalError('请选择事项进度');
    if (!Array.isArray(input.refs) || !input.refs.length || input.refs.length > MAX_REFS) throw journalError('每件事项请选择 1 至 100 条记录');
    const ids = new Set();
    const refs = input.refs.map((r) => {
      if (typeof r?.id !== 'string' || !ID.test(r.id) || ids.has(r.id)) throw journalError('记录重复或无效');
      ids.add(r.id);
      return { id: r.id, date: validateJournalDate(r.date), stamp: r.stamp };
    });
    const { records } = loadRecords(db, project, refs);
    let anchor = false;
    for (const ref of refs) {
      const event = records.get(ref.id)?.event;
      if (!event || event.stamp !== ref.stamp || event.date !== ref.date) throw stale();
      if (!isAllowed(event, projectId)) throw journalError('不能关联其他项目的记录');
      if (event.projectId === projectId) anchor = true;
    }
    if (!anchor) throw journalError('请至少保留一条该项目的记录');
    const ignored = new Set(prior?.ignored || []);
    for (const ref of prior?.refs || []) if (!ids.has(ref.id)) ignored.add(ref.id);
    if (Array.isArray(input.ignored)) for (const id of input.ignored) if (typeof id === 'string' && ID.test(id)) ignored.add(id);
    for (const id of ids) ignored.delete(id);
    refs.sort((a, b) => byTime(records.get(a.id).event, records.get(b.id).event));
    const reviewed = input.reviewed === true;
    if (reviewed && !(fields.contribution && fields.outcome && fields.verification)) throw journalError('核实前请补充个人贡献、结果和验证方式');
    const version = (prior?.version || 0) + 1, id = prior?.id || randomUUID();
    db.prepare(`INSERT INTO work_item_revisions (id,version,project_id,fields_json,refs_json,reviewed,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, version, projectId, JSON.stringify(fields), JSON.stringify({ refs, ignored: [...ignored].slice(-500) }), Number(reviewed), new Date().toISOString());
    return { id, version, reviewed };
  });
}

export function workHistory(db, input, cfg = {}) {
  const item = current(db, projectFilter(db, cfg.excludeProjects), input);
  return { versions: db.prepare(`SELECT version,created_at,fields_json,reviewed FROM work_item_revisions
    WHERE id=? ORDER BY version DESC`).all(item.id).map((r) => ({ version: r.version, updated: r.created_at,
      reviewed: Boolean(r.reviewed), ...JSON.parse(r.fields_json) })) };
}

export function deleteWorkItem(db, input, cfg = {}) {
  return transaction(db, () => {
    const item = current(db, projectFilter(db, cfg.excludeProjects), input);
    db.prepare('DELETE FROM work_item_revisions WHERE id=?').run(item.id);
    return { deleted: true };
  });
}

function safeLine(value) {
  return redactPII(scrubSecrets(value)).text.replace(/(?:[a-z]:[\\/]|\\\\|(?:^|\s)\/)[^，。；\n]+/gi, '[路径]')
    .replace(/\s+/g, ' ').replace(/([\\[\]*_`<>])/g, '\\$1');
}

// 不接受客户端传来的正文。导出时重新读取每一版及其来源，避免沿用已过期的预览。
export function experience(db, input, cfg = {}) {
  if (!Array.isArray(input?.items) || !input.items.length || input.items.length > 50) throw journalError('请选择 1 至 50 件已核实的事项');
  const project = projectFilter(db, cfg.excludeProjects);
  const items = input.items.map((ref) => current(db, project, ref));
  if (new Set(items.map((i) => i.id)).size !== items.length || items.some((i) => i.projectId !== items[0].projectId)) throw journalError('请从同一项目选择不同事项');
  const { records } = loadRecords(db, project, items.flatMap((i) => i.refs));
  if (items.some((i) => !checkedItem(i, records).reviewed)) throw stale();
  const alias = field(input.alias, 100) || (input.en ? 'Project experience' : '项目经历');
  const dates = items.flatMap((i) => i.refs.map((r) => r.date.slice(0, 7))).sort();
  const period = dates[0] === dates.at(-1) ? dates[0] : dates[0] + ' – ' + dates.at(-1);
  const lines = items.map((i) => '- ' + safeLine(i.contribution) + (input.en ? ' — ' : '；') + safeLine(i.outcome));
  return { markdown: '## ' + safeLine(alias) + ' · ' + period + '\n\n' + lines.join('\n') };
}
