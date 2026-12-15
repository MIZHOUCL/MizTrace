import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { collectSessions, enabledSessionDirs } from '../src/collect/sessions.js';
import { defaultSessionDirs, loadConfig } from '../src/config.js';
import { eventsIn, MAX_EVENT_BYTES } from '../src/collect/providers/event-log.js';
import { evidenceFromSession } from '../src/facts.js';
import { buildPrompt } from '../src/ai/write.js';
import { buildModules } from '../src/modules.js';

const range = { startUtc: '2026-02-02T00:00:00.000Z', endUtc: '2026-02-03T00:00:00.000Z' };
const at = n => new Date(Date.parse(range.startUtc) + 1000 * n).toISOString();
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miztrace-demo-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function jsonl(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join('\r\n'));
}
function collect(dir, id, opts = {}) {
  const { sessions, report } = collectSessions({ [id]: [dir] }, range, 0, opts);
  const r = report.find(s => s.id === id);
  assert.equal(r.status, 'ok', r.error);
  return sessions;
}

test('事件读取跨块的 UTF-8，跳过损坏、过长和还没写完的行', t => {
  const file = path.join(fixture(t), 'events.jsonl');
  const name = 'x'.repeat(65529) + '读者';
  fs.writeFileSync(file, JSON.stringify({ a: name }) + '\n[1]\n{invalid}\n' + JSON.stringify({ x: 'y'.repeat(MAX_EVENT_BYTES) }) + '\n{"a":2}\r\n{"a":');
  assert.deepEqual([...eventsIn(file)], [{ a: name }, { a: 2 }]);
  fs.appendFileSync(file, '3}');
  assert.equal([...eventsIn(file)].at(-1).a, 3);
});

test('Copilot CLI 只认主会话，执行结果按编号配对，关掉回复不改变提问和操作的证据编号', t => {
  const dir = fixture(t);
  const ev = (type, data, more = {}) => ({ type, data, timestamp: at(10), ...more });
  const start = (toolCallId, toolName, args) => ev('tool.execution_start', { toolCallId, toolName, arguments: args });
  const end = (toolCallId, success, exitCode) => ev('tool.execution_complete', { toolCallId, success, result: { content: '隐藏原文', contents: [{ type: 'shell_exit', exitCode }] } });
  jsonl(path.join(dir, 'session-state', 'demo', 'events.jsonl'), [
    ev('session.start', { context: { cwd: dir } }, { timestamp: at(-10) }),
    ev('user.message', { content: '昨天' }, { timestamp: at(-1) }),
    ev('assistant.message', { content: '不属于今天的回答' }),
    ev('user.message', { content: '区分续借和归还', turnId: 'a', attachments: ['隐藏附件'] }),
    ev('user.message', { content: '隐藏子任务' }, { agentId: 'sub' }),
    start('a', 'edit', { path: 'guide.md', old_str: '隐藏旧文' }), start('b', 'write', { path: 'bad.md' }),
    start('c', 'powershell', { command: 'npm test' }), start('d', 'bash', { command: 'run --token sample' }),
    start('e', 'create', { path: '.env' }), start('x', 'edit', { path: 'hidden.md' }),
    end('c', false, 2), end('b', false), end('a', true), end('e', true), end('d', true),
    ev('assistant.message', { phase: 'commentary', content: '隐藏过程' }),
    ev('assistant.message', { content: '隐藏错配', turnId: 'b' }),
    ev('assistant.message', { phase: 'final_answer', content: '只检查了第一种情况。', turnId: 'a' }),
    ev('user.message', { content: '单独跑用例' }), end('x', true), start('retry', 'bash', { command: 'npm test' }), end('retry', true, 0),
    ev('user.message', { content: '隐藏续写', isAutopilotContinuation: true }),
    ev('assistant.message', { content: '隐藏自动回复' }),
  ]);
  const [s] = collect(dir, 'copilot-cli');
  assert.deepEqual(s.prompts.map(p => p.text), ['区分续借和归还', '单独跑用例']);
  assert.deepEqual(s.replies.map(r => [r.promptIndex, r.text]), [[s.prompts[0].index, '只检查了第一种情况。']]);
  assert.deepEqual(s.actions.map(a => a.value), ['npm test（退出码 2）', path.join(dir, 'guide.md'), 'npm test（退出码 0）']);
  assert.doesNotMatch(JSON.stringify(s), /隐藏|属于今天|--token/);
  const [off] = collect(dir, 'copilot-cli', { replies: false });
  assert.deepEqual(off.replies, []);
  const keys = session => evidenceFromSession(session, 'books', 0).filter(r => r.source_type !== 'session-reply').map(r => r.source_ref);
  assert.deepEqual(keys(off), keys(s));
});

const part = text => ({ type: 'text', text });
test('Kimi Code 新旧事件格式只取用户提问、明确完成的工具和最终答复', t => {
  const dir = fixture(t);
  const older = (type, payload) => ({ timestamp: Date.parse(at(10)) / 1000, message: { type, payload } });
  jsonl(path.join(dir, 'sessions', 'books', 'older', 'wire.jsonl'), [
    older('TurnBegin', { user_input: [part('检查旧提醒'), { type: 'image_url', url: '隐藏' }] }),
    older('ContentPart', part('我先看看')), older('ToolCall', { id: 'a', function: { name: 'Shell', arguments: '{"command":"npm test"}' } }),
    older('ToolResult', { tool_call_id: 'a', return_value: { is_error: true, output: '隐藏工具输出' } }),
    older('StepBegin'), older('ContentPart', { type: 'think', text: '隐藏思考' }),
    older('ContentPart', part('测试')), older('ContentPart', part('未通过。')), older('TurnEnd'),
  ]);
  const base = path.join(dir, 'sessions', 'books', 'new');
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, 'state.json'), JSON.stringify({ cwd: dir }));
  const ev = (type, data) => ({ type: 'context.append_loop_event', time: at(20), event: { type, turnId: 't', ...data } });
  const input = { type: 'turn.prompt', input: [part('处理重复提醒')], time: at(19), origin: { kind: 'user' }, turnId: 't' };
  jsonl(path.join(base, 'agents', 'main', 'wire.jsonl'), [
    input, ev('tool.call', { toolCallId: '1', name: 'WriteFile', args: { path: 'guide.md', content: '隐藏' } }),
    ev('tool.result', { toolCallId: '1', result: { isError: false, output: '隐藏' } }),
    ev('tool.call', { toolCallId: '2', name: 'StrReplaceFile', args: { path: 'failed.md' } }),
    ev('tool.result', { toolCallId: '2', result: { isError: true, output: '隐藏' } }),
    ev('content.part', { part: part('隐藏错配'), turnId: 'other' }),
    ev('content.part', { part: part('整合了提醒规则。') }), ev('step.end', { finishReason: 'end_turn' }),
    { ...input, origin: { kind: 'system' }, input: '隐藏系统文本' },
  ]);
  jsonl(path.join(base, 'agents', 'helper', 'wire.jsonl'), [input]);
  const sessions = collect(dir, 'kimi-code');
  assert.equal(sessions.length, 2);
  const [a, b] = sessions;
  assert.deepEqual(a.prompts.map(p => p.text), ['检查旧提醒']);
  assert.deepEqual(a.replies.map(r => r.text), ['测试未通过。']);
  assert.equal(a.actions[0].value, 'npm test（工具返回失败）');
  assert.deepEqual(b.actions.map(a => a.value), [path.join(dir, 'guide.md')]);
  assert.equal(b.replies[0].text, '整合了提醒规则。');
  assert.doesNotMatch(JSON.stringify(sessions), /隐藏|先看看/);
  assert.ok(collect(dir, 'kimi-code', { replies: false }).every(s => !s.replies.length));
});

const msg = (id, parentId, role, content, extra = {}) => ({ type: 'message', id, parentId, timestamp: at(42), message: { role, content, ...extra } });
test('Pi 只关联当前分支上可见的内容，关闭后停止采集', t => {
  const dir = fixture(t);
  jsonl(path.join(dir, 'books', 'demo.jsonl'), [
    { type: 'session', version: 3, id: 'books', cwd: dir },
    msg('p', null, 'user', '核对提醒'), msg('q', 'p', 'user', '放弃的分支'), msg('r', 'q', 'assistant', '原先的回复'),
    msg('a', 'p', 'assistant', [{ type: 'thinking', text: '隐藏' }, { type: 'toolCall', id: '1', name: 'edit', arguments: { path: 'a.md' } }]),
    msg('b', 'a', 'toolResult', '隐藏结果', { isError: false, toolCallId: '1' }),
    msg('c', 'b', 'assistant', [part('已核对。')], { stopReason: 'stop' }),
    msg('d', 'c', 'user', '隐藏已删的问题'), msg('e', 'd', 'assistant', '隐藏已删的回复'),
    { type: 'context_edit', targetId: 'd', id: 'f', parentId: 'e', timestamp: at(51) },
  ]);
  const [s] = collect(dir, 'pi');
  assert.deepEqual(s.prompts.map(p => p.text), ['核对提醒']);
  assert.deepEqual(s.replies.map(r => r.text), ['已核对。']);
  assert.equal(s.actions[0].value, path.join(dir, 'a.md'));
  assert.doesNotMatch(JSON.stringify(s), /隐藏|放弃|原先/);
  const cfg = { sessionDirs: { pi: [dir], 'copilot-cli': [] }, sessions: { disabledProviders: ['pi'] } };
  assert.deepEqual(enabledSessionDirs(cfg), { 'copilot-cli': [] });
  assert.deepEqual(collectSessions(cfg.sessionDirs, range, 0, cfg.sessions).sessions, []);
});

test('OpenClaw 从本地数据库按日期和活动记录读取，兼容压缩和 JSONL，不重复导入', t => {
  const root = fixture(t);
  const folder = path.join(root, 'books');
  const head = { type: 'session', id: 'same', cwd: root, version: 3 };
  jsonl(path.join(folder, 'sessions', 'same.jsonl'), [head, msg('1', null, 'user', '重复的副本')]);
  jsonl(path.join(folder, 'sessions', 'other.jsonl'), [{ ...head, id: 'other' }, msg('1', null, 'user', '整理书单'), msg('2', '1', 'user', '[cron: daily] 自动任务')]);
  fs.mkdirSync(path.join(folder, 'agent'));
  const db = new DatabaseSync(path.join(folder, 'agent', 'openclaw-agent.sqlite'));
  try {
    db.exec('CREATE TABLE transcript_events (session_id TEXT,seq INTEGER,created_at INTEGER,event_json TEXT,event_zstd BLOB,event_utf8_bytes INTEGER); CREATE TABLE session_transcript_active_events(session_id TEXT,event_seq INTEGER)');
    const insert = db.prepare('INSERT INTO transcript_events VALUES(?,?,?,?,?,?)');
    const rows = [head, msg('x', null, 'user', '隐藏未生效记录'), msg('1', null, 'user', 'Sender (untrusted metadata):\n' + '```json\n{"name":"隐藏"}\n```\n核对借阅时间'),
      msg('2', '1', 'assistant', [part('复测了借阅。')]), msg('3', '2', 'user', '隐藏内部通知', { provenance: { kind: 'internal' } }), msg('4', '3', 'user', '隐藏昨天')];
    for (const [seq, record] of rows.entries()) {
      const text = JSON.stringify(record);
      const packed = seq === 3 && zlib.zstdCompressSync ? zlib.zstdCompressSync(Buffer.from(text)) : null;
      insert.run('same', seq, Date.parse(at(seq === 5 ? -1 : 42)), packed ? null : text, packed, Buffer.byteLength(text));
      if (seq !== 1) db.prepare('INSERT INTO session_transcript_active_events VALUES (?,?)').run('same', seq);
    }
  } finally { db.close(); }
  const sessions = collect(root, 'openclaw');
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessions.flatMap(s => s.prompts.map(p => p.text)).sort(), ['整理书单', '核对借阅时间'].sort());
  assert.deepEqual(sessions.flatMap(s => s.replies.map(r => r.text)), ['复测了借阅。']);
});

test('配置升级合并 Kimi 原版目录与新目录，保留自定义路径，Pi 和 OpenClaw 默认关闭', t => {
  const dir = fixture(t);
  const original = process.env.MIZTRACE_DATA_DIR;
  process.env.MIZTRACE_DATA_DIR = dir;
  t.after(() => { if (original === undefined) delete process.env.MIZTRACE_DATA_DIR; else process.env.MIZTRACE_DATA_DIR = original; });
  const dirs = defaultSessionDirs();
  const save = paths => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ sessionDirs: { 'kimi-code': paths }, sessions: { replies: false } }));
  save(dirs['kimi-code'].slice(0, -1));
  const cfg = loadConfig();
  assert.deepEqual(cfg.sessionDirs['kimi-code'], dirs['kimi-code']);
  assert.deepEqual(cfg.sessions.disabledProviders, ['pi', 'openclaw']);
  assert.equal(cfg.sessions.replies, false);
  for (const own of [[], [dir]]) { save(own); assert.deepEqual(loadConfig().sessionDirs['kimi-code'], own); }
  const custom = defaultSessionDirs({ home: '/demo', platform: 'darwin', env: { PI_CODING_AGENT_DIR: '/demo/reader', OPENCLAW_STATE_DIR: '/demo/history' } });
  assert.deepEqual(custom.pi, ['/demo/reader/sessions']);
  assert.deepEqual(custom.openclaw, ['/demo/history/agents']);
});

test('通用格式不把昨天的会话按文件修改时间重记到今天', t => {
  const dir = fixture(t);
  jsonl(path.join(dir, 'history.jsonl'), [{ role: 'user', timestamp: at(-3), content: '昨天的计划' }]);
  fs.utimesSync(path.join(dir, 'history.jsonl'), new Date(at(10)), new Date(at(10)));
  assert.deepEqual(collect(dir, 'deepseek'), []);
});

test('Codex 和 Claude Code 过滤失败文件和工具原文，重试保留各次状态，生成提示词时保留原始引用', t => {
  const dir = fixture(t);
  const codex = payload => ({ timestamp: at(7), type: 'response_item', payload });
  const cmd = call_id => codex({ type: 'function_call', name: 'exec_command', call_id, arguments: JSON.stringify({ cmd: 'npm test' }) });
  jsonl(path.join(dir, 'rollout-demo.jsonl'), [
    codex({ type: 'message', role: 'user', content: '核对三个用例' }),
    cmd('a'), codex({ type: 'function_call_output', call_id: 'a', output: JSON.stringify({ metadata: { exit_code: 1 }, output: '隐藏正文' }) }),
    cmd('b'), codex({ type: 'function_call_output', call_id: 'b', output: 'Wall time: 0.013 seconds\nProcess exited with code 0\nOutput:\n隐藏正文' }),
    codex({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'c', input: '*** Update File: invalid.md\n' }),
    codex({ type: 'custom_tool_call_output', call_id: 'c', output: 'apply_patch verification failed: 隐藏' }),
    codex({ type: 'message', role: 'assistant', phase: 'final_answer', content: '处理了续借。' + '去重。'.repeat(200) + '手机端尚未复测。' }),
  ]);
  const [s] = collect(dir, 'codex');
  assert.deepEqual(s.actions.map(a => a.outcome), ['退出码 1', '退出码 0']);
  const cc = (type, content) => ({ sessionId: 'books', timestamp: at(25), type, message: { content } });
  jsonl(path.join(dir, 'chat.jsonl'), [
    cc('user', '修改提醒规则'), cc('assistant', '我先看看'),
    cc('assistant', [{ type: 'tool_use', id: 'f', name: 'Edit', input: { file_path: 'invalid.md' } },
      { type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'npm run check' } }]),
    cc('user', [{ type: 'tool_result', tool_use_id: 'c', content: '隐藏' }, { type: 'tool_result', tool_use_id: 'f', is_error: true, content: '隐藏' }]),
  ]);
  const [c] = collect(dir, 'claude-code');
  assert.deepEqual(c.actions.map(a => a.outcome), ['工具返回成功']);
  assert.equal(c.replies.length, 0);
  const sessions = [s, c];
  const modules = buildModules({ projects: [{ id: 'books', name: '图书借阅', rootPath: dir }], sessionsByProject: new Map([['books', sessions]]), filesByProject: new Map(), gitByProject: new Map() });
  const { user, refMap } = buildPrompt({ localDate: '2026-02-02', modules });
  assert.match(user, /退出码 1[\s\S]*退出码 0/);
  assert.match(user, /手机端尚未复测/);
  assert.doesNotMatch(user, /隐藏|invalid|先看看/);
  const evidence = sessions.flatMap(s => evidenceFromSession(s, 'books', 0));
  assert.deepEqual(new Set(refMap.values()), new Set(evidence.map(e => e.source_type + ':' + e.source_ref)));
});
