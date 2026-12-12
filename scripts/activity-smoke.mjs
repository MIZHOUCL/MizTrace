import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { openDb, upsertEvidence } from '../src/db.js';
import { DEFAULTS, defaultSessionDirs } from '../src/config.js';
import { applyTimeZone, todayLocalDate } from '../src/time.js';
import { startServer } from '../src/server/index.js';

const { chromium } = await import(pathToFileURL(process.argv[2]).href);
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'miztrace-activity-smoke-'));
const oldDataDir = process.env.MIZTRACE_DATA_DIR;
process.env.MIZTRACE_DATA_DIR = data;
applyTimeZone('UTC');
const today = todayLocalDate(0);
const dbFile = path.join(data, 'activity.db');
const projectRoot = path.join(data, 'project');
fs.mkdirSync(projectRoot);
const db = openDb(dbFile);
db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('miztrace', 'MizTrace', data, new Date().toISOString());
for (const event of [
  { type: 'session', ref: 'smoke-session#1', hour: 9, minute: 0, excerpt: '检查搜索命中定位' },
  { type: 'commit', ref: 'smoke-commit', hour: 9, minute: 40, excerpt: '验证活动分布统计' },
  { type: 'session-reply', ref: 'smoke-session#2', prompt: 'smoke-session#1', hour: 10, minute: 5, excerpt: '已修复同一行多个关键词的定位偏差。' },
]) {
  const occurredAt = new Date(Date.parse(today + 'T00:00:00.000Z') + event.hour * 3600000 + event.minute * 60000).toISOString();
  upsertEvidence(db, { source_type: event.type, source_ref: event.ref, prompt_ref: event.prompt, project_id: 'miztrace', occurred_at: occurredAt, local_date: today, level: 'L1', excerpt: event.excerpt });
}
db.prepare('INSERT INTO projects (id, name, root_path, created_at) VALUES (?, ?, ?, ?)').run('mes', 'MES 看板', projectRoot, new Date().toISOString());
for (let i = 1; i <= 6; i++) {
  const date = new Date(Date.parse(today + 'T00:00:00Z') - i * 86400000).toISOString().slice(0, 10);
  for (const hour of [9, 10, 11, 14, 15, 16, 17]) {
    if ((hour + i) % 4 === 0) continue;
    for (let n = 0; n <= (hour + i) % 3; n++) {
      const type = ['session', 'session-reply', 'file'][n];
      upsertEvidence(db, { source_type: type, source_ref: 'work-' + i + '#' + hour, project_id: i % 2 ? 'mes' : 'miztrace',
        occurred_at: date + 'T' + String(hour).padStart(2,'0') + ':' + (10 + n * 15) + ':00Z', local_date: date, level: 'L1',
        excerpt: ['核对导出表头与时间范围', '确认按工作日汇总的口径', '报表字段对照.md'][n] });
    }
  }
}
db.close();
const cfg = { ...structuredClone(DEFAULTS), setupDone: true, rootsConfigured: true, roots: [projectRoot], out: null, effectiveTimezone: 'UTC', cutoffHour: 0,
  journalLibrary: { roots: [] }, fileScan: { ...DEFAULTS.fileScan, enabled: true },
  sessionDirs: Object.fromEntries(Object.keys(defaultSessionDirs()).map((key) => [key, [path.join(data, 'missing')]])),
};
const server = await startServer({ cfg, port: 0, dbFile });
const dateEntry = (await server.api['POST /api/journals'](new URLSearchParams(), { date: today })).document;
const markdown = '# MizTrace 搜索验证\r\n\r\n' + '早间例会，核对看板上线前的问题。\r\n'.repeat(35) + '## 数据联调\r\n\r\n确认生产日报和工单详情的字段名，补充异常情形。\r\n\r\n- 核对机台编号和工序顺序。\r\n- 用同一张工单比对两个系统的数量。\r\n\r\nMES 集成后，完成 Mes 命中与 mes 原文定位。';
await server.api['PUT /api/journals/document'](new URLSearchParams(), { ...dateEntry, markdown });
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => localStorage.setItem('mt_page', 'journals'));
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.url);
  const search = page.getByRole('searchbox', { name: '全局搜索日记' });
  await search.fill('MES');
  const results = page.locator('.search-result');
  const editor = page.getByRole('textbox', { name: 'Markdown 正文' });
  const expected = markdown.replaceAll('\r\n', '\n');
  const matches = [...expected.matchAll(/mes/gi)];
  await results.nth(2).waitFor();
  assert.equal(await results.count(), 3);
  for (const i of [0, 2, 1]) {
    const row = results.nth(i);
    assert.equal(await row.locator('.search-excerpt mark').count(), 3);
    assert.equal(await row.locator('.hit-target').innerText(), matches[i][0]);
    await row.click();
    await row.locator('xpath=self::*[@aria-current="true"]').waitFor();
    assert.equal(await page.locator('.search-result.selected').count(), 1);
    const pos = await editor.evaluate((e) => [e.selectionStart, e.selectionEnd, e.scrollTop]);
    assert.deepEqual(pos.slice(0, 2), [matches[i].index, matches[i].index + 3]);
    assert.ok(pos[2] > 0);
  }
  await page.screenshot({ path: path.join(data, 'search-highlight.png'), fullPage: true });
  const activity = page.getByRole('button', { name: '活动分布', exact: true });
  await activity.click();
  await page.getByRole('heading', { name: '活动分布', exact:true }).waitFor();
  const cell = page.locator('.heat-cell:enabled').first();
  await page.locator('.activity-catchup button').first().waitFor();
  assert.equal(await page.locator('.activity-catchup strong').innerText(), '待补写 · 6 天');
  await cell.click();
  const detail = page.locator('.activity-detail');
  await detail.locator('li').nth(1).waitFor();
  assert.equal(await detail.locator('li').count(), 2);
  await page.evaluate(() => window.scrollTo(0,0));
  await page.screenshot({ path: path.join(data, 'activity-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '按星期' }).click();
  await page.locator('.heat-cell[aria-label*="09:00"]').nth((new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7).click();
  await detail.getByRole('button', { name: '挑选素材写日记' }).click();
  const materials = page.locator('.materials');
  const checks = materials.getByRole('checkbox');
  await checks.nth(1).waitFor();
  assert.equal(await editor.inputValue(), expected);
  await checks.nth(1).check();
  await checks.first().check();
  await materials.getByRole('button', {name:'插入选中素材'}).click();
  const changed = await editor.inputValue();
  assert.ok(changed.startsWith(expected));
  assert.match(changed, /09:00.*检查搜索命中定位\n.*09:40.*验证活动分布统计/);
  assert.equal(await materials.locator('.used').count(), 2);
  await page.locator('.search-result').first().waitFor();
  await page.evaluate(() => window.scrollTo(0,0));
  await page.screenshot({ path: path.join(data, 'journal-materials.png'), fullPage: true });
  await editor.press('Control+z');
  assert.equal(await editor.inputValue(), expected);
  await activity.click();
  const activitySource = page.locator('fieldset.activity-filters').getByLabel('来源');
  await activitySource.selectOption('commit');
  await page.waitForFunction(() => document.querySelector('.activity-summary article:nth-child(3) strong')?.textContent === '1');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: path.join(data, 'activity-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: '今日记录', exact:true }).click();
  const note = page.locator('.notes textarea');
  await note.fill('现场协调会议');
  await page.locator('.note-time input').fill('09:15');
  await page.locator('.datenav button').first().click();
  await page.waitForFunction(() => document.querySelector('.notes textarea')?.value === '');
  await page.locator('.datenav button').nth(1).click();
  await page.waitForFunction(() => document.querySelector('.notes textarea')?.value === '现场协调会议');
  assert.equal(await page.locator('.note-time input').inputValue(), '09:15');
  await page.locator('.notes-foot .primary').click();
  await page.waitForFunction(() => document.querySelector('.notes textarea')?.value === '');
  await page.locator('.write-by-hand button').click();
  await materials.getByText(/现场协调会议/).waitFor();
  assert.equal(await checks.count(), 4);
  assert.match(await materials.locator('.material-question').innerText(), /检查搜索命中定位/);
  fs.writeFileSync(path.join(projectRoot, '补采验收.md'), '# 校对交付清单');
  await materials.getByRole('button', { name: '重新采集当天' }).click();
  await materials.getByText(/补采验收/).waitFor();
  assert.equal(await materials.locator('b').filter({ hasText:'新增' }).count(), 1);
  fs.writeFileSync(path.join(projectRoot, '补采验收.md'), '# 校对交付清单\n## 异常订单复核\n不要把这一段放进摘录');
  fs.writeFileSync(path.join(projectRoot, '索引配置.json'), '{}');
  await materials.getByRole('button', { name: '重新采集当天' }).click();
  await materials.getByText(/相比当日首次采集.*异常订单复核/).waitFor();
  assert.equal(await materials.locator('b').filter({ hasText:'已更新' }).count(), 1);
  assert.equal(await materials.getByText(/不要把这一段/).count(), 0);
  assert.equal(await materials.getByText(/索引配置/).count(), 0);
  assert.equal(await materials.getByRole('button', { name: /^精选/ }).getAttribute('aria-pressed'), 'true');
  await materials.screenshot({ path: path.join(data, 'material-highlights.png') });
  await materials.getByRole('searchbox').fill('索引配置');
  await materials.getByText(/索引配置/).waitFor();
  await materials.getByRole('button', { name: /^全部 / }).click();
  assert.equal(await checks.count(), 6);
  await materials.getByRole('button', { name: /^精选/ }).click();
  assert.equal(await checks.count(), 5);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await materials.evaluate((e) => e.scrollWidth <= e.clientWidth));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await activity.click();
  await activitySource.selectOption('');
  await page.locator('.activity-catchup button').first().click();
  await materials.getByText(/核对导出表头/).first().waitFor();
  await checks.first().check();
  await materials.getByRole('button', { name: '插入选中素材' }).click();
  await page.locator('.editor-heading .primary').click();
  await page.getByText('已保存到本机', { exact:true }).waitFor();
  await activity.click();
  await page.getByText('待补写 · 5 天', { exact: true }).waitFor();
  await page.getByRole('button', { name: '补采记录', exact: true }).click();
  const collect = page.locator('.collect-days');
  await collect.getByRole('checkbox').nth(1).check();
  await collect.getByRole('checkbox').nth(2).check();
  await collect.getByRole('button', { name: '开始补采' }).click();
  await collect.locator('p.fine').nth(1).waitFor();
  assert.equal(await collect.locator('.activity-notice').count(), 0);
  await page.getByText('待补写 · 5 天', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS search hit highlighting, exact source selection, activity filters and desktop/mobile layout');
  console.log('Screenshots:', data);
} finally {
  await browser?.close();
  await server.close();
  if (oldDataDir == null) delete process.env.MIZTRACE_DATA_DIR; else process.env.MIZTRACE_DATA_DIR = oldDataDir;
}
