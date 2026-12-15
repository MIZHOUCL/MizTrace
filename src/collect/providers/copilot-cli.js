// GitHub Copilot CLI 的 session-state/<id>/events.jsonl。仅解析主会话的持久事件。
import fs from 'node:fs';
import path from 'node:path';
import { finish, toIso } from './common.js';
import { eventsIn, eventFiles, recorder } from './event-log.js';

export const id = 'copilot-cli';
export const detect = dirs => dirs.some(dir => fs.existsSync(dir));

export function collect(dirs, range, cutoffHour, opts = {}) {
  const roots = dirs.map(d => fs.existsSync(path.join(d, 'session-state')) ? path.join(d, 'session-state') : d);
  const sessions = [];
  for (const file of eventFiles(roots, name => name === 'events.jsonl', range, 1)) {
    const log = recorder(id, file, path.dirname(file), range, cutoffHour, opts);
    let turn;
    for (const event of eventsIn(file)) {
      const { type, data } = event;
      if (event.agentId || event.checkpoint || event.ephemeral || !data) continue;
      const ts = toIso(event.timestamp);
      if (type === 'session.start') log.cwd(data.context?.cwd);
      if (!ts) continue;
      if (type === 'user.message') {
        turn = data.turnId;
        log.prompt(data.agentAuthored || data.isAutopilotContinuation || data.parentAgentTaskId ? '' : data.content, ts);
      } else if (type === 'assistant.message' && !data.toolRequests?.length && (!data.phase || data.phase === 'final_answer')) {
        if (!turn || !data.turnId || data.turnId === turn) log.reply(data.content, ts);
      } else if (type === 'tool.execution_start' && !data.mcpServerName && !data.readOnly) {
        log.start(data.toolCallId, data.toolName, data.arguments, ts);
      } else if (type === 'tool.execution_complete') {
        const contents = data.result?.contents;
        const exit = Array.isArray(contents) ? contents.find(c => c?.type === 'shell_exit') : null;
        log.end(data.toolCallId, data.success, ts, exit?.exitCode);
      }
    }
    sessions.push(log.session);
  }
  return finish(sessions, cutoffHour);
}
