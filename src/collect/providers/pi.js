// Pi 和 OpenClaw 使用的 SessionEntry。保留当前分支，跳过其他分支的问答和已被删改的旧内容。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { finish, toIso } from './common.js';
import { MAX_EVENT_BYTES, eventFiles, eventsIn, parseObject, recorder, visibleText } from './event-log.js';

function consume(log, record) {
  const m = record.message;
  const ts = toIso(record.timestamp ?? m?.timestamp);
  if (!ts || !m) return;
  if (m.role === 'user') {
    // OpenClaw 可能附带渠道元数据、转发的消息、定时任务和心跳。
    const internal = m.provenance?.kind && m.provenance.kind !== 'external_user';
    let text = internal ? '' : visibleText(m.content);
    if (log.session.providerId === 'openclaw') {
      text = text.replace(/(?:Conversation info|Sender|Replied message|Chat history since last reply) \(untrusted metadata\):\s*```[\s\S]*?```/gi, '').trim();
      if (/^(?:\[cron:|\[System Message\]|Read HEARTBEAT\.md|A scheduled reminder|System:|<runtime-context>)/i.test(text)) text = '';
    }
    log.prompt(text, ts);
  } else if (m.role === 'assistant') {
    const calls = Array.isArray(m.content) ? m.content.filter(c => c?.type === 'toolCall') : [];
    for (const call of calls) log.start(call.id, call.name, call.arguments, ts);
    if (!calls.length && (!m.stopReason || m.stopReason === 'stop')) log.reply(m.content, ts);
  } else if (m.role === 'toolResult' && typeof m.isError === 'boolean') {
    log.end(m.toolCallId, !m.isError, ts, m.details?.exitCode);
  }
}

function fromJsonl(file, provider, range, cutoff, opts) {
  const links = new Map(), hidden = new Set();
  let last, header;
  // 第一遍只保留树边，避免把撤销的会话分支拼到下一轮，也不把完整工具输出留在内存里。
  for (const r of eventsIn(file)) {
    if (r.type === 'session') { header = r; continue; }
    if (!header || !r.id) continue;
    if (r.type === 'context_edit' && r.targetId) hidden.add(r.targetId);
    links.set(r.id, r.parentId); last = r.id;
  }
  if (!header?.id) return null;
  const branch = new Set();
  while (last && !branch.has(last)) { branch.add(last); last = links.get(last); }
  const log = recorder(provider, file, String(header.id), range, cutoff, opts);
  log.cwd(header.cwd);
  for (const r of eventsIn(file)) {
    if (r.type !== 'message') continue;
    if (header.version >= 2 && !branch.has(r.id)) continue;
    if (hidden.has(r.id)) { if (r.message?.role === 'user') log.prompt('', null); continue; }
    consume(log, r);
  }
  return log.session;
}

function decode(row) {
  if (typeof row.event_json === 'string') return parseObject(row.event_json);
  if (!row.event_zstd || !zlib.zstdDecompressSync) return null;
  try {
    const bytes = zlib.zstdDecompressSync(row.event_zstd, { maxOutputLength: MAX_EVENT_BYTES });
    if (bytes.byteLength === row.event_utf8_bytes) return parseObject(bytes.toString('utf8'));
  } catch { /* 无法解码的事件不猜测内容 */ }
  return null;
}

// 仅打开指定的本地转录表。按日期和活动序号过滤，不读取其他代理状态。
function sqliteSessions(file, range, cutoff, opts) {
  let db;
  const logs = new Map();
  try {
    if (!fs.lstatSync(file).isFile()) return [];
    db = new DatabaseSync(file, { readOnly: true });
    const cols = db.prepare('PRAGMA table_info(transcript_events)').all().map(c => c.name);
    if (!['session_id', 'seq', 'created_at', 'event_json'].every(name => cols.includes(name))) return [];
    const compressed = cols.includes('event_zstd') && cols.includes('event_utf8_bytes');
    const fields = compressed ? ', event_zstd, event_utf8_bytes' : '';
    const size = compressed ? 'coalesce(event_utf8_bytes, length(event_json))' : 'length(event_json)';
    const active = db.prepare('PRAGMA table_info(session_transcript_active_events)').all().length;
    const filter = active ? 'AND EXISTS (SELECT 1 FROM session_transcript_active_events a WHERE a.session_id=e.session_id AND a.event_seq=e.seq)' : '';
    const query = 'SELECT session_id, event_json' + fields + ' FROM transcript_events e WHERE created_at >= ? AND created_at < ? AND ' + size + ' <= ? ' + filter + ' ORDER BY session_id, seq';
    const statement = db.prepare(query);
    for (const row of statement.iterate(Date.parse(range.startUtc), Date.parse(range.endUtc), MAX_EVENT_BYTES)) {
      const r = decode(row);
      if (!r || !['session', 'message'].includes(r.type)) continue;
      if (!logs.has(row.session_id)) logs.set(row.session_id, recorder('openclaw', file, row.session_id, range, cutoff, opts));
      const log = logs.get(row.session_id);
      if (r.type === 'session') log.cwd(r.cwd);
      else consume(log, r);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  } finally { db?.close(); }
  return [...logs.values()].map(log => log.session);
}

export const pi = {
  id: 'pi',
  detect: dirs => dirs.some(d => fs.existsSync(d)),
  collect(dirs, range, cutoff, opts = {}) {
    const files = eventFiles(dirs, name => name.endsWith('.jsonl'), range, 1);
    return finish(files.map(file => fromJsonl(file, 'pi', range, cutoff, opts)), cutoff);
  },
};

export const openclaw = {
  id: 'openclaw',
  detect: dirs => dirs.some(d => fs.existsSync(d)),
  collect(dirs, range, cutoff, opts = {}) {
    const sessions = [];
    for (const root of dirs) {
      if (!fs.existsSync(root)) continue;
      const agents = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
      for (const agent of agents) {
        const folder = path.join(root, agent.name);
        const database = path.join(folder, 'agent', 'openclaw-agent.sqlite');
        const stored = sqliteSessions(database, range, cutoff, opts);
        sessions.push(...stored);
        const files = eventFiles([path.join(folder, 'sessions')], name => name.endsWith('.jsonl'), range, 0);
        for (const file of files) {
          const s = fromJsonl(file, 'openclaw', range, cutoff, opts);
          if (s && !stored.some(other => other.sessionId === s.sessionId)) sessions.push(s);
        }
      }
    }
    return finish(sessions, cutoff);
  },
};
