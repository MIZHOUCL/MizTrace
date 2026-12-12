// 先按项目分区，再用可展示的原因连接证据。时间只限制线索的有效期，不单独构成关联。
import { fileFingerprint } from './facts.js';
import { isAcknowledgement } from './collect/signals.js';
import { toTitle } from './modules.js';

const DAY = 86_400_000;
const generic = /^(?:index|main|readme|package|config|settings|common|utils?|app|style|test|data|page|router|types?|constants?)\./i;
const genericText = /^(?:帮我|请你|能不能|我需要|这个|一下|现在|修改了|新增了|更新了|相比当日|当日首次|日首次采|首次采集|文件变更|之后有修|后有修改|文件修改|测试通过|解决问题|修复问题|如何使用|新出现|重新采集)/;
const commitTypes = new Set(['commit', 'svn-commit']);
const fileTypes = new Set(['file', 'worktree', 'svn-worktree']);
const validProject = (id) => !['unknown', 'notes', 'web'].includes(id);
const base = (s) => s?.split(/[\\/]/).at(-1) || '';

function features(row, event) {
  const type = event.sourceType, isCommit = commitTypes.has(type);
  const action = type === 'session-action' && row.path;
  const file = action || fileTypes.has(type);
  const name = file ? base(row.path_alias || row.path) : '';
  const text = (name || event.excerpt.split(' · 涉及 ')[0]).normalize('NFKC');
  const tickets = [...new Set(text.match(/(?<![\w-])(?:[a-z]{2,10}-\d{1,9}|#\d{2,9})(?![\w-])/gi) || [])].map((s) => s.toUpperCase());
  const keys = new Map();
  if (validProject(event.projectId)) {
    if (type === 'session' && !isAcknowledgement(text)) keys.set('turn:' + event.date + ':' + row.source_ref, 'turn');
    if (type === 'session-reply' && row.prompt_ref) keys.set('turn:' + event.date + ':' + row.prompt_ref, 'turn');
    if (isCommit || file || type === 'session' && !isAcknowledgement(text)) {
      for (const ticket of tickets) keys.set('ticket:' + ticket, 'ticket');
      if (file && name && !generic.test(name)) {
        const fingerprint = fileFingerprint(row.root_path, row.path || row.path_alias);
        if (fingerprint) keys.set('path:' + fingerprint, 'path');
      }
      if (isCommit && row.file_keys) for (const hash of JSON.parse(row.file_keys)) keys.set('path:' + hash, 'path');
      // 中文短语与专有标识只用于不同来源之间的弱匹配，排除通用话术、扩展名和提交附加的文件清单。
      const topic = text.replace(/[\w.-]+\.[a-z0-9]{1,8}\b/gi, ' ').replace(/[a-z]{2,10}-\d+/gi, ' ');
      for (const match of topic.matchAll(/(?=([\p{Script=Han}]{4}))|\b([a-zA-Z][\w-]{6,})\b/gu)) {
        const word = match[1] || match[2];
        if (!genericText.test(word) && (match[1] || /[a-z][A-Z]|[_-]/.test(word))) keys.set('topic:' + word.toLowerCase(), 'topic');
        if (keys.size > 40) break;
      }
    }
  }
  const family = isCommit ? 'commit' : fileTypes.has(type) ? 'file' : 'session';
  return { event, keys, family, tickets, name, time: Date.parse(event.occurredAt) };
}

// 旧版操作记录只有会话和消息序号。只将文件操作挂到同一业务日、它之前最近的一次具体提问。
function attachTurns(entries) {
  const prompts = new Map();
  for (const { row, node } of entries) {
    if (node.event.sourceType !== 'session') continue;
    const match = /^(.*)#(\d+)$/.exec(row.source_ref);
    if (!match) continue;
    const key = node.event.date + ':' + match[1];
    if (!prompts.has(key)) prompts.set(key, []);
    prompts.get(key).push({ index: Number(match[2]), time: node.time, ref: row.source_ref, text: node.event.excerpt });
  }
  for (const { row, node } of entries) {
    if (node.event.sourceType !== 'session-action' || !row.path) continue;
    const match = /^(.*?)#(\d+):file:/.exec(row.source_ref);
    if (!match) continue;
    const date = node.event.date;
    const last = prompts.get(date + ':' + match[1])?.findLast((p) => p.index < Number(match[2]) && p.time <= node.time);
    if (last && node.time - last.time < 2 * 3_600_000 && !isAcknowledgement(last.text)) node.keys.set('turn:' + date + ':' + last.ref, 'turn');
  }
}

// 兼容没有路径指纹的旧提交。名字必须在本项目内唯一，且另一端是实际文件；
// 新提交已有精确清单时，不用名称猜测。只扫描明确出现的完整文件名。
function attachNames(entries) {
  const files = new Map();
  for (const { row, node } of entries) {
    if (!node.name || generic.test(node.name) || node.name.length < 5) continue;
    const id = fileFingerprint(row.root_path, row.path || row.path_alias) || node.name;
    if (!files.has(node.name)) files.set(node.name, id);
    else if (files.get(node.name) !== id) files.set(node.name, null);
  }
  for (const { row, node } of entries) {
    if (node.name && files.get(node.name)) node.keys.set('name:' + node.name, 'name');
    if (node.event.sourceType !== 'session' && !(node.family === 'commit' && !row.file_keys)) continue;
    for (const [name] of node.event.excerpt.matchAll(/[\w.-]+\.[a-zA-Z0-9]{1,10}\b/gu)) {
      if (files.get(name)) node.keys.set('name:' + name, 'name');
    }
    // 中文文档名可以含空格，历史提交的「涉及」清单有明确的分隔符。
    const scope = node.event.excerpt.split(' · 涉及 ')[1];
    for (const name of scope?.replace(/ 等 \d+ 个文件$/, '').split('、') || []) {
      if (files.get(name)) node.keys.set('name:' + name, 'name');
    }
  }
}

const rank = { turn: 5, ticket: 4, path: 3, name: 2, topic: 1 };
function match(group, node, prev, kind) {
  const age = Math.abs(node.time - group.start);
  if (group.members.length >= 100 || age > 31 * DAY) return false;
  if (kind === 'turn') return true;
  if (group.tickets.size && node.tickets.length && !node.tickets.some((v) => group.tickets.has(v))) return false;
  if (kind === 'ticket') return true;
  if (kind === 'name') return age <= DAY && Boolean(node.name) !== Boolean(prev.name) && node.family !== prev.family;
  if (kind === 'path') {
    if (node.family !== prev.family) return age <= 3 * DAY;
    return node.family === 'file' && node.event.date !== prev.event.date && (node.tracked || prev.tracked) && age <= 7 * DAY;
  }
  return age <= 36 * 3_600_000 && node.family !== prev.family &&
    // 一次近似命中不能再把一串互不相关的记录带进来。
    prev.reason?.kind !== 'topic' && !(node.name && prev.name);
}

function groupProject(records, linked) {
  const entries = records.map(({ row, event }) => ({ row, node: { ...features(row, event), tracked: linked.has(event.id) } }))
    .sort((a, b) => a.node.time - b.node.time || a.node.event.id.localeCompare(b.node.event.id));
  attachTurns(entries);
  attachNames(entries);
  const index = new Map(), groups = [];
  for (const { node } of entries) {
    let best;
    for (const [key, kind] of node.keys) {
      if (best && rank[best.kind] >= rank[kind]) continue;
      const hits = index.get(key);
      if (!hits) continue;
      const hit = hits.findLast(({ group, prev }) => match(group, node, prev, kind));
      if (hit) best = { ...hit, kind, key };
    }
    const group = best?.group || { start: node.time, members: [], tickets: new Set() };
    if (!best) groups.push(group);
    else {
      const { kind, key, prev } = best;
      const label = kind === 'path' ? node.name || prev.name : kind === 'turn' ? '' : key.slice(key.indexOf(':') + 1);
      node.reason = { kind, label, related: prev.event.id };
    }
    group.members.push(node);
    for (const ticket of node.tickets) group.tickets.add(ticket);
    for (const key of node.keys.keys()) {
      if (!index.has(key)) index.set(key, []);
      const hits = index.get(key);
      hits.push({ group, prev: node });
      if (hits.length > 8) hits.shift();
    }
  }
  return groups;
}

export function workGroups(records, linked) {
  const projects = new Map();
  for (const record of records) {
    const id = record.event.projectId;
    if (!validProject(id)) continue;
    if (!projects.has(id)) projects.set(id, []);
    projects.get(id).push(record);
  }
  const results = [];
  for (const project of projects.values()) {
    for (const { members } of groupProject(project, linked)) {
      if (members.length < 2) continue;
      const anchor = members.find((m) => m.family === 'commit') || members.find((m) => m.event.sourceType === 'session') || members[0];
      if (!members.some((m) => m.tracked || m.family !== members[0].family || m.event.sourceType === 'session-action')) continue;
      results.push({ title: toTitle(anchor.event.excerpt.split(' · 涉及 ')[0], 60), projectId: anchor.event.projectId,
        refs: members.map(({ event, reason }) => ({ id: event.id, reason: reason || { kind: 'start' } })) });
    }
  }
  return results;
}
