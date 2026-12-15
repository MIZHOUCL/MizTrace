// 只从已知会话文件中读取事件。工具输出、系统消息、思考过程和附件不进入证据。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { inRange } from '../../time.js';
import { safeCommand, safeTarget } from './tool-status.js';
import { scanSecrets } from '../../ai/redact.js';
import { newSession, pushPrompt, pushReply, pushAction, flushReply, walkFiles, touchedSince } from './common.js';

export const MAX_EVENT_BYTES = 4 * 1024 * 1024;
export function parseObject(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

// 按行读，限制单行大小。忽略写入中的尾行，下次采集再补上。
export function* eventsIn(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const block = Buffer.alloc(65536);
    let tail = '', skip = false;
    for (;;) {
      const n = fs.readSync(fd, block);
      if (!n) break;
      const lines = block.toString('latin1', 0, n).split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!skip) tail += lines[i];
        if (tail.length > MAX_EVENT_BYTES) { skip = true; tail = ''; }
        if (i === lines.length - 1) break;
        if (!skip && tail) {
          const record = parseObject(Buffer.from(tail, 'latin1').toString('utf8').trim());
          if (record) yield record;
        }
        tail = ''; skip = false;
      }
    }
    if (!skip && tail) {
      const record = parseObject(Buffer.from(tail, 'latin1').toString('utf8').trim());
      if (record) yield record;
    }
  } catch { /* 文件被移走或暂时不可读 */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

const edits = new Set(['edit', 'write', 'create', 'writefile', 'write_file', 'edit_file', 'strreplacefile', 'str_replace', 'multiedit']);
const commands = new Set(['bash', 'shell', 'powershell', 'run_command', 'exec']);
const searches = new Set(['searchweb', 'websearch', 'web_search']);

// 只保留路径、简短命令或搜索词，不转存完整入参、补丁及工具返回值。
function actionOf(name, input) {
  const tool = String(name).toLowerCase();
  const args = parseObject(input);
  if (!args) return;
  if (edits.has(tool)) {
    const value = args.path ?? args.file_path ?? args.filePath;
    if (safeTarget(value)) return { kind: 'file', value };
  } else if (commands.has(tool)) {
    const value = args.command;
    if (safeCommand(value) && !/[\r\n]/.test(value)) return { kind: 'command', value: value.trim().slice(0, 120) };
  } else if (searches.has(tool) && typeof args.query === 'string' && !scanSecrets(args.query).length) {
    return { kind: 'search', value: args.query.slice(0, 80) };
  }
}

export function visibleText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
}

// 多次调用可能交错完成，只按同一轮内的调用编号对齐。
export function recorder(providerId, file, identity, range, cutoffHour, opts) {
  const sid = providerId + ':' + createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const s = newSession(providerId, sid, { file });
  const pending = new Map();
  let active = false;
  return {
    session: s,
    cwd(dir) { if (typeof dir === 'string' && path.isAbsolute(dir)) s.cwd = dir; },
    prompt(text, ts) {
      flushReply(s, cutoffHour);
      pending.clear();
      s._lastPrompt = null;
      active = pushPrompt(s, visibleText(text), ts, range, cutoffHour, opts);
    },
    reply(text, ts) { if (active) pushReply(s, visibleText(text), ts, range, opts); },
    start(id, name, args, ts) {
      if (!active || typeof id !== 'string' || !id || !inRange(ts, range.startUtc, range.endUtc)) return;
      s._pending = null;
      const action = actionOf(name, args);
      if (action && pending.size < 256) pending.set(id, action);
    },
    end(id, success, ts, exitCode) {
      const action = pending.get(id);
      pending.delete(id);
      if (!action || typeof success !== 'boolean') return;
      let { kind, value } = action;
      if (kind === 'command') {
        const state = Number.isSafeInteger(exitCode) ? '退出码 ' + exitCode : success ? '工具返回成功' : '工具返回失败';
        value += '（' + state + '）';
      } else if (!success) return;
      if (kind === 'file' && path.isAbsolute(s.cwd)) value = path.resolve(s.cwd, value);
      pushAction(s, kind, value, ts, range);
    },
  };
}

export function eventFiles(dirs, match, range, maxDepth) {
  return [...new Set(walkFiles(dirs, match, { maxDepth, maxFiles: 5000, skip: new Set(['subagents', 'node_modules', '.git', 'workflows']) }))]
    .filter(file => touchedSince(file, range.startUtc));
}
