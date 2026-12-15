// Kimi CLI 的 sessions/*/*/wire.jsonl 与 Kimi Code 的 agents/main/wire.jsonl。
// 不从 context 回放推断真实输入，避免把系统拼装的上下文与子任务记到用户名下。
import fs from 'node:fs';
import path from 'node:path';
import { finish, toIso } from './common.js';
import { eventFiles, eventsIn, parseObject, recorder } from './event-log.js';

export const id = 'kimi-code';
export const detect = dirs => dirs.some(dir => fs.existsSync(dir));

function parse(file, range, cutoffHour, opts) {
  const root = path.dirname(file);
  const main = path.basename(path.dirname(root)) === 'agents';
  const dir = main ? path.dirname(path.dirname(root)) : root;
  const log = recorder(id, file, dir, range, cutoffHour, opts);
  if (main) {
    const state = path.join(dir, 'state.json');
    try {
      const st = fs.lstatSync(state);
      if (st.isFile() && st.size < 262144) log.cwd(parseObject(fs.readFileSync(state, 'utf8'))?.cwd);
    } catch { /* 旧版仅提供 config.update */ }
  }
  let turn, reply = '', replyTs;
  const flush = () => { if (reply) log.reply(reply, replyTs); reply = ''; };
  for (const rec of eventsIn(file)) {
    if (rec.agentId && rec.agentId !== 'main') continue;
    const ts = toIso(rec.timestamp ?? rec.time);
    if (!ts) continue;
    if (rec.type === 'config.update') log.cwd(rec.cwd);
    if (rec.type === 'turn.prompt') {
      reply = '';
      turn = rec.turnId;
      log.prompt(rec.origin?.kind === 'user' ? rec.input : '', ts);
    }
    const modern = rec.type === 'context.append_loop_event';
    const message = modern ? rec.event : rec.message;
    if (!message || (turn && message.turnId && message.turnId !== turn)) continue;
    const p = message.payload ?? {};
    switch (message.type) {
      case 'TurnBegin': flush(); log.prompt(p.user_input, ts); break;
      case 'StepBegin': case 'step.begin': reply = ''; break;
      case 'ContentPart': case 'content.part': {
        const part = modern ? message.part : p;
        if (part?.type === 'text' && typeof part.text === 'string') {
          reply += part.text;
          if (reply.length > 24000) reply = reply.slice(0, 12000) + '…' + reply.slice(-10000);
          replyTs = ts;
        }
        break;
      }
      case 'step.end':
        if (message.finishReason === 'end_turn') flush();
        reply = '';
        break;
      case 'ToolCall': log.start(p.id, p.function?.name, p.function?.arguments, ts); reply = ''; break;
      case 'ToolResult': log.end(p.tool_call_id, typeof p.return_value?.is_error === 'boolean' ? !p.return_value.is_error : null, ts); break;
      case 'tool.call': log.start(message.toolCallId, message.name, message.args, ts); reply = ''; break;
      case 'tool.result':
        if (typeof message.result?.isError === 'boolean') log.end(message.toolCallId, !message.result.isError, ts);
        break;
      case 'TurnEnd': flush(); break;
      case 'TurnInterrupted': reply = ''; break;
    }
  }
  // 写入中的半轮输出可能只是过程。只有明确结束时才保留回复。
  return log.session;
}

export function collect(dirs, range, cutoffHour, opts = {}) {
  const roots = dirs.map(d => fs.existsSync(path.join(d, 'sessions')) ? path.join(d, 'sessions') : d);
  const files = eventFiles(roots, (name, file) => name === 'wire.jsonl' && !/[\\/]agents[\\/](?!main[\\/])/i.test(file), range, 4);
  return finish(files.map(f => parse(f, range, cutoffHour, opts)), cutoffHour);
}
