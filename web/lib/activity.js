import { api } from './api.js';
import { lang } from './i18n.js';

export const L = (zh, en) => lang.value === 'en' ? en : zh;
const sourceNames = {
  clone: ['仓库', 'Repository'], commit: ['Git 提交', 'Git commit'], 'svn-commit': ['SVN 提交', 'SVN commit'],
  worktree: ['工作树', 'Working tree'], 'svn-worktree': ['SVN 工作副本', 'SVN working copy'],
  session: ['AI 提问', 'AI prompt'], 'session-reply': ['AI 回复', 'AI reply'], 'session-action': ['AI 操作', 'AI action'],
  file: ['文件变更', 'File change'], shell: ['终端命令', 'Shell command'], web: ['浏览记录', 'Browsing'],
  note: ['手记', 'Note'], image: ['图片附件', 'Attachment'],
};
export const sourceName = (id) => sourceNames[id] ? L(...sourceNames[id]) : id;
export function projectName(item) {
  const id = item.projectId ?? item.id;
  if (id === 'web') return sourceName('web');
  if (id === 'notes') return L('手记', 'Notes');
  return id === 'unknown' ? L('未归因', 'Unassigned') : item.projectName ?? item.name;
}
const formats = new Map();
export function clock(ts, timeZone) {
  if (!formats.has(timeZone)) formats.set(timeZone, new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  return formats.get(timeZone).format(new Date(ts));
}
export async function dayEvents(date) {
  const query = new URLSearchParams({ from: date, to: date });
  const data = await api('GET', '/api/activity?' + query);
  return data.blocks.flatMap((block) => block.events).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
    .map((event) => ({ ...event, time: clock(event.occurredAt, data.timeZone) }));
}
export function inScope(event, scope) {
  if (!scope) return true;
  if (scope.eventIds) return scope.eventIds.includes(event.id);
  const ts = Date.parse(event.occurredAt);
  return event.projectId === scope.projectId && ts >= Date.parse(scope.startAt) && ts <= Date.parse(scope.endAt) &&
    (!scope.source || event.sourceType === scope.source) && (scope.hour == null || event.hour === scope.hour);
}
