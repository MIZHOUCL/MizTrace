import { createHash } from 'node:crypto';
import path from 'node:path';
import { localDateOf } from '../time.js';
import { OUTLINE_KIND_LABEL } from './outline.js';

const kinds = new Set(['headings', 'sheets', 'slides', 'columns']);
const list = (items) => items.slice(0, 3).join('、') + (items.length > 3 ? ' 等 ' + items.length + ' 项' : '');

// 比较的只是能看到的结构样本。标题数有上限，不能从未出现推断删除，也不能把格式变化写成业务产出。
export function describeChange(before, after, baseDate, date) {
  if (!before || before.kind !== after.kind || !kinds.has(after.kind)) return '';
  const added = after.items.filter((item) => !before.items.includes(item));
  const changed = after.items.filter((item, index) => {
    const old = before.stamps?.[before.items.indexOf(item)];
    const next = after.stamps?.[index];
    return old && next && old !== next;
  });
  const parts = [];
  if (added.length) parts.push('新出现的' + OUTLINE_KIND_LABEL[after.kind] + '：' + list(added));
  if (changed.length) parts.push('工作表有变化（可能仅格式）：' + list(changed));
  if (!parts.length) return '';
  return '相比' + (baseDate === date ? '当日首次采集' : ' ' + baseDate + ' 的记录') + '，' + parts.join('；');
}

// 每天用前一个有记录日的最后一版作基准；没有历史时用当天第一版。
// 重复预览、刷新同一份文件都不能把基准推进到刚刚更新的这一版。
export function observeDocuments(db, ctx, cutoffHour) {
  if (!ctx.outlineOn) return;
  const prior = db.prepare(`SELECT local_date, outline_json FROM document_observations
    WHERE file_key=? AND local_date<? ORDER BY local_date DESC, id DESC LIMIT 1`);
  const first = db.prepare(`SELECT local_date, outline_json FROM document_observations
    WHERE file_key=? AND local_date=? ORDER BY id LIMIT 1`);
  const latest = db.prepare(`SELECT observed_at, outline_json FROM document_observations
    WHERE file_key=? AND local_date=? ORDER BY id DESC LIMIT 1`);
  const insert = db.prepare(`INSERT INTO document_observations(file_key,local_date,observed_at,outline_json)
    VALUES (?,?,?,?)`);
  function observe(hit, file) {
    const outline = hit.outline;
    if (!outline || !kinds.has(outline.kind) || !hit.mtime) return;
    const resolved = path.resolve(file);
    const key = createHash('sha256').update(process.platform === 'win32' ? resolved.toLowerCase() : resolved).digest('hex');
    const date = localDateOf(hit.mtime, cutoffHour);
    const snapshot = JSON.stringify({ kind: outline.kind, items: outline.items, stamps: outline.stamps });
    const current = latest.get(key, date);
    const base = prior.get(key, date) ?? (current && first.get(key, date));
    hit.change = base ? describeChange(JSON.parse(base.outline_json), outline, base.local_date, date) : '';
    if (!current || (ctx.nowIso > current.observed_at && snapshot !== current.outline_json)) {
      insert.run(key, date, ctx.nowIso, snapshot);
    }
  }
  db.exec('SAVEPOINT observe_documents');
  try {
    for (const h of ctx.fileScan.hits) observe(h, h.path);
    for (const group of ctx.gitByProject.values()) {
      for (const repo of group) for (const h of repo.dirty) if (h.outline) observe(h, path.join(repo.repo, h.path));
    }
    db.exec('RELEASE observe_documents');
  } catch (error) {
    db.exec('ROLLBACK TO observe_documents');
    db.exec('RELEASE observe_documents');
    throw error;
  }
}
