import crypto from 'node:crypto';
import { matchesExcludeProjects } from './day.js';
import { getDayState } from './db.js';
import { evidenceFromNotes } from './facts.js';
import { isAcknowledgement, stripSessionContext } from './collect/signals.js';

/**
 * 活动分布：对已经落库的证据事件做可复现的本地统计。
 * 这里不调用模型，也不把记录跨度当作工时；所有区间都能回到 evidence 行。
 */

const DEFAULT_GAP_MINUTES = 90;

const SOURCE_LABELS = {
  clone: '仓库',
  commit: 'Git 提交',
  'svn-commit': 'SVN 提交',
  worktree: '工作树',
  'svn-worktree': 'SVN 工作副本',
  session: 'AI 提问',
  'session-reply': 'AI 回复',
  'session-action': 'AI 操作',
  file: '文件变更',
  shell: '终端命令',
  web: '浏览记录',
  note: '手记',
  image: '图片附件',
};

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function normalizeRange(from, to, today = new Date().toISOString().slice(0, 10)) {
  if (from != null && from !== '' && !validDate(from)) throw Object.assign(new Error('开始日期无效'), { status: 400 });
  if (to != null && to !== '' && !validDate(to)) throw Object.assign(new Error('结束日期无效'), { status: 400 });
  const end = validDate(to) ? to : today;
  const start = validDate(from) ? from : shiftDate(end, -6);
  if (start > end) throw Object.assign(new Error('开始日期不能晚于结束日期'), { status: 400 });
  const days = (Date.parse(end + 'T12:00:00Z') - Date.parse(start + 'T12:00:00Z')) / 86_400_000 + 1;
  if (days > 366) throw Object.assign(new Error('日期范围不能超过 366 天'), { status: 400 });
  return { from: start, to: end };
}

function shiftDate(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function parseGap(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 5 && n <= 720 ? n : DEFAULT_GAP_MINUTES;
}

function unionMinutes(intervals) {
  const sorted = intervals.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  let total = 0;
  let start = null;
  let end = null;
  for (const interval of sorted) {
    if (start == null) { start = interval.start; end = interval.end; continue; }
    if (interval.start <= end) { end = Math.max(end, interval.end); continue; }
    total += end - start;
    start = interval.start; end = interval.end;
  }
  if (start != null) total += end - start;
  return Math.max(0, Math.round(total / 60_000));
}

export function eventId(row) {
  return crypto.createHash('sha256').update(row.source_type + '\0' + row.source_ref + '\0' + row.local_date).digest('hex').slice(0, 24);
}

export function displayProject(row) {
  if (row.project_id === 'web') return '浏览记录';
  if (row.project_id === 'notes') return '手记';
  return row.project_name || row.project_id || '未归因';
}

function safePathLabel(value) {
  if (!value) return null;
  const parts = String(value).split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || null;
}

export function eventText(row) {
  const name = safePathLabel(row.path_alias);
  const excerpt = String(row.excerpt || '').replace(/\s+/g, ' ').trim();
  const text = name && !excerpt.includes(name) ? [name, excerpt].filter(Boolean).join(' · ') : excerpt;
  return text.length > 240 ? text.slice(0, 240) + '…' : text;
}

// Handwritten notes and attachments can be deleted. Their historical evidence rows
// are not authoritative, and unattached draft images do not belong to the timeline.
function* activityRows(db, { from, to }) {
  // On Node 22.13 a temporary SQLite statement can be finalized while its
  // iterator is still yielding rows. Read one indexed day at a time instead:
  // no live native iterator between yields, no year-sized array or result cap.
  const dates = db.prepare('SELECT DISTINCT local_date FROM evidence WHERE local_date BETWEEN ? AND ? ORDER BY local_date').all(from, to);
  const byDate = db.prepare(`SELECT e.local_date, e.project_id, e.source_type, e.source_ref,
      e.occurred_at, e.path_alias, e.level, e.prompt_ref,
      CASE WHEN e.source_type = 'session' THEN e.excerpt ELSE substr(e.excerpt, 1, 250) END AS excerpt,
      p.name AS project_name, p.root_path
    FROM evidence e LEFT JOIN projects p ON p.id = e.project_id
    WHERE e.local_date = ? AND e.source_type NOT IN ('note','image')`);
  for (const { local_date: date } of dates) {
    for (const row of byDate.all(date)) {
      if (row.source_type === 'session' && row.excerpt) {
        row.excerpt = stripSessionContext(row.excerpt);
        if (!row.excerpt) continue;
      }
      yield row;
    }
  }
  for (const { local_date: date } of db.prepare('SELECT local_date FROM day_state WHERE local_date BETWEEN ? AND ?').all(from, to)) {
    const { notes } = getDayState(db, date);
    const images = notes.images.filter((im) => im.entryId || im.forKey);
    yield* evidenceFromNotes({ ...notes, images }, date);
  }
}

// 只影响时间线预览和素材推荐，全部活动及统计照常保留。
function focusOf(row) {
  const text = String(row.excerpt || '').trim();
  switch (row.source_type) {
    case 'note': return 'note';
    case 'commit': case 'svn-commit': return 'commit';
    case 'file': case 'worktree': case 'svn-worktree':
      if (row.level !== 'L1') return '';
      return /^(?:[^｜]*｜)?相比(?:当日首次采集| \d{4}-\d{2}-\d{2} 的记录)，/.test(text) ? 'change' : 'outline';
    case 'session': return text && !isAcknowledgement(text) ? 'request' : '';
    case 'session-reply': return text.length >= 8 && !isAcknowledgement(text) ? 'reply' : '';
    case 'web': return /^搜索「|｜停留约 \d+ 分钟/.test(text) ? 'reading' : '';
    default: return '';
  }
}

const priority = { note: 6, change: 5, commit: 4, request: 3, reply: 2, outline: 2, reading: 1 };
function chooseHighlights(events) {
  // 同段保留任务起点和最后的反馈，避免长对话、成批文档挤掉其他时间段。
  const groups = new Map();
  for (const event of events) {
    if (!event.focus) continue;
    if (!groups.has(event.focus)) groups.set(event.focus, []);
    groups.get(event.focus).push(event);
  }
  const seen = new Set();
  let best = null;
  for (const [kind, group] of groups) {
    const limit = { request: 2, reply: 2, outline: 3, reading: 2 }[kind] ?? Infinity;
    let kept = 0;
    const ordered = kind === 'request' ? [group[0], ...group.slice(1).reverse()] : group.reverse();
    for (const event of ordered) {
      const key = kind + ':' + event.excerpt;
      if (kept >= limit || (Number.isFinite(limit) && seen.has(key))) {
        delete event.focus;
        continue;
      }
      if (!best || priority[kind] > priority[best.focus]) best = event;
      seen.add(key);
      kept++;
    }
  }
  return best?.excerpt || events.find((e) => e.excerpt)?.excerpt || '';
}

function makeBlocks(events, gapMinutes) {
  const grouped = new Map();
  for (const event of events) {
    const key = `${event.date}\0${event.projectId}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(event);
  }
  const blocks = [];
  for (const [key, values] of grouped) {
    values.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
    let current = [];
    const flush = () => {
      if (!current.length) return;
      const start = Date.parse(current[0].occurredAt);
      const end = Date.parse(current[current.length - 1].occurredAt);
      const [date, projectId] = key.split('\0');
      const projectName = current[0].projectName;
      blocks.push({
        id: `block:${date}:${projectId}:${start}`,
        date, projectId, projectName,
        startAt: current[0].occurredAt, endAt: current[current.length - 1].occurredAt,
        spanMinutes: Math.max(0, Math.round((end - start) / 60_000)),
        eventCount: current.length,
        hours: [...new Set(current.map((e) => e.hour))],
        sourceTypes: [...new Set(current.map((e) => e.sourceType))],
        preview: chooseHighlights(current),
        events: current,
      });
      current = [];
    };
    for (const event of values) {
      const previous = current[current.length - 1];
      if (previous && Date.parse(event.occurredAt) - Date.parse(previous.occurredAt) > gapMinutes * 60_000) flush();
      current.push(event);
    }
    flush();
  }
  return blocks.sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt));
}

// Range queries only return block summaries. Fetch a single date for its full
// event list, so a busy week never silently truncates counts or excerpts.
export function activityDistribution(db, opts = {}) {
  const range = normalizeRange(opts.from, opts.to, opts.today);
  const details = range.from === range.to;
  const timeZone = opts.timeZone || 'UTC';
  const hourOf = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' });
  const events = [], choices = new Map(), sourceCounts = new Map(), excluded = new Map();
  const sessions = new Set(), dateCounts = {};
  for (const row of activityRows(db, range)) {
    const projectId = row.project_id || 'unknown', projectName = displayProject(row);
    if (!excluded.has(projectId)) {
      excluded.set(projectId, matchesExcludeProjects({ projectId, projectName },
        [{ id: projectId, rootPath: row.root_path }], opts.excludeProjects));
    }
    const ts = Date.parse(row.occurred_at);
    if (excluded.get(projectId) || !Number.isFinite(ts)) continue;
    dateCounts[row.local_date] = (dateCounts[row.local_date] || 0) + 1;
    const sourceType = row.source_type;
    choices.set(projectId, projectName);
    sourceCounts.set(sourceType, (sourceCounts.get(sourceType) || 0) + 1);
    if ((opts.project && opts.project !== projectId) || (opts.source && opts.source !== sourceType)) continue;
    if (['session', 'session-reply', 'session-action'].includes(sourceType)) sessions.add(row.source_ref.split('#', 1)[0]);
    const focus = focusOf(row);
    const promptId = details && sourceType === 'session-reply' && row.prompt_ref
      ? eventId({ source_type: 'session', source_ref: row.prompt_ref, local_date: row.local_date }) : null;
    events.push({ date: row.local_date, projectId, projectName, sourceType, ...(focus ? { focus } : {}), occurredAt: row.occurred_at,
      hour: Number(hourOf.format(ts)), excerpt: eventText(row), ...(details ? { id: eventId(row) } : {}), ...(promptId ? { promptId } : {}) });
  }
  const gapMinutes = parseGap(opts.gapMinutes);
  const blocks = makeBlocks(events, gapMinutes);
  if (!details) for (const block of blocks) delete block.events;
  const daily = new Map();
  for (const event of events) {
    if (!daily.has(event.date)) daily.set(event.date, { date: event.date, eventCount: 0, projects: new Set(), sources: new Map(), hours: Array(24).fill(0), intervals: [] });
    const day = daily.get(event.date);
    day.eventCount += 1;
    day.projects.add(event.projectId);
    day.sources.set(event.sourceType, (day.sources.get(event.sourceType) || 0) + 1);
    day.hours[event.hour] += 1;
  }
  for (const block of blocks) {
    const day = daily.get(block.date);
    if (!day) continue;
    const start = Date.parse(block.startAt);
    const end = Math.max(start, Date.parse(block.endAt));
    day.intervals.push({ start, end });
  }
  const dailyStats = [...daily.values()].map((day) => ({
    date: day.date, eventCount: day.eventCount, projectCount: day.projects.size,
    coveredMinutes: unionMinutes(day.intervals),
    hours: day.hours,
    sources: [...day.sources.entries()].map(([id, count]) => ({ id, label: SOURCE_LABELS[id] || id, count })).sort((a, b) => b.count - a.count),
  })).sort((a, b) => a.date.localeCompare(b.date));

  const projectMap = new Map();
  for (const event of events) {
    const item = projectMap.get(event.projectId) || { id: event.projectId, name: event.projectName, eventCount: 0, days: new Set(), sources: new Map(), intervals: [] };
    item.eventCount += 1; item.days.add(event.date);
    item.sources.set(event.sourceType, (item.sources.get(event.sourceType) || 0) + 1);
    projectMap.set(event.projectId, item);
  }
  for (const block of blocks) {
    const item = projectMap.get(block.projectId);
    if (item) item.intervals.push({ start: Date.parse(block.startAt), end: Date.parse(block.endAt) });
  }
  const projects = [...projectMap.values()].map((item) => ({
    id: item.id, name: item.name, eventCount: item.eventCount, activeDays: item.days.size,
    coveredMinutes: unionMinutes(item.intervals),
    sources: [...item.sources.entries()].map(([id, count]) => ({ id, label: SOURCE_LABELS[id] || id, count })).sort((a, b) => b.count - a.count),
  })).sort((a, b) => b.eventCount - a.eventCount || a.name.localeCompare(b.name, 'zh-Hans-CN'));

  const sourceMap = new Map();
  for (const event of events) {
    const item = sourceMap.get(event.sourceType) || { id: event.sourceType, label: SOURCE_LABELS[event.sourceType] || event.sourceType, count: 0, projects: new Set() };
    item.count += 1; item.projects.add(event.projectId); sourceMap.set(event.sourceType, item);
  }
  const sources = [...sourceMap.values()].map((item) => ({ id: item.id, label: item.label, count: item.count, projectCount: item.projects.size }))
    .sort((a, b) => b.count - a.count);

  return {
    range, gapMinutes, timeZone,
    totals: {
      eventCount: events.length, projectCount: projects.length, activeDays: dailyStats.length,
      sessionCount: sessions.size, promptCount: sourceMap.get('session')?.count || 0,
      coveredMinutes: unionMinutes(blocks.map((b) => ({ start: Date.parse(b.startAt), end: Date.parse(b.endAt) }))),
    },
    daily: dailyStats, projects, sources, blocks, dateCounts,
    availableProjects: [...choices].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    availableSources: [...sourceCounts].map(([id, count]) => ({ id, label: SOURCE_LABELS[id] || id, count }))
      .sort((a, b) => b.count - a.count),
  };
}

export { normalizeRange, unionMinutes, SOURCE_LABELS };
