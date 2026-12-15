// 只记录调用中可解释的操作和明确的结果。保留原始 index/value 作为证据编号的一部分。
import path from 'node:path';
import { isSensitiveName } from '../files.js';
import { isCredentialCommand } from '../shell.js';
import { scanSecrets } from '../../ai/redact.js';

export function safeCommand(command) {
  return typeof command === 'string' && command.trim() && !isCredentialCommand(command) && !scanSecrets(command).length;
}

export function safeTarget(file) {
  return typeof file === 'string' && file.trim() && file.length < 2048 && !/[\r\n\0]/.test(file) && !isSensitiveName(path.win32.basename(file));
}

export function safeAction(kind, value) {
  if (kind === 'file') return safeTarget(value);
  if (kind === 'command') return safeCommand(value);
  return kind === 'search' && typeof value === 'string' && value.trim() && !scanSecrets(value).length;
}

export function recordCall(s, actions, id, ts, limit) {
  const pending = [];
  for (const action of actions) {
    if (s.actions.length >= limit) break;
    if (!safeAction(action.kind, action.value)) continue;
    const key = action.kind + ':' + action.value;
    if (s.seen.has(key)) continue;
    s.seen.add(key);
    const item = { ...action, index: s.msgIndex, ts };
    s.actions.push(item);
    pending.push({ key, item });
  }
  if (pending.length && typeof id === 'string' && id) {
    s.pendingTools ??= new Map();
    s.pendingTools.set(id, pending);
  }
}

export function finishCall(s, id, success, exitCode) {
  const pending = s.pendingTools?.get(id);
  if (!pending || typeof success !== 'boolean') return;
  s.pendingTools.delete(id);
  for (const { key, item } of pending) {
    if (item.kind === 'command') {
      item.outcome = Number.isSafeInteger(exitCode) ? '退出码 ' + exitCode : success ? '工具返回成功' : '工具返回失败';
      // 失败后重试同一条命令时，保留两次结果。
      s.seen.delete(key);
    } else if (!success) {
      s.actions.splice(s.actions.indexOf(item), 1);
      s.seen.delete(key);
    }
  }
}

export function actionLabel(action) {
  return action.outcome ? action.value + '（' + action.outcome + '）' : action.value;
}
