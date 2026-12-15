import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer } from '../src/server/index.js';
import { DEFAULTS } from '../src/config.js';
import { loadConfig } from '../src/config.js';

/** 有些沙箱禁止 listen（EPERM）。探测一次，不行就跳过这组测试而不是误报失败。 */
const canListen = await new Promise((resolve) => {
  const s = http.createServer();
  s.once('error', () => resolve(false));
  s.listen(0, '127.0.0.1', () => s.close(() => resolve(true)));
});
const SKIP = canListen ? false : '当前环境不允许监听 127.0.0.1（沙箱 EPERM），server 测试在 CI 上运行';

test('日记目录 API 持久化多个独立目录、拒绝非法路径，导出设置互不影响', { skip: SKIP }, async () => {
  const { srv, call, dir, cfg } = await boot();
  try {
    const folders = ['one', 'two'].map((p) => path.join(dir, p));
    for (const p of folders) { fs.mkdirSync(p); fs.writeFileSync(path.join(p, 'same.md'), '# Markdown'); }
    const output = cfg.out;
    const denied = await fetch(`http://127.0.0.1:${srv.port}/api/journals/directories`, { method: 'PUT', body: JSON.stringify({ directories: folders }) });
    assert.equal(denied.status, 401);
    assert.equal((await call('PUT', '/api/journals/directories', { directories: folders })).status, 200);
    assert.equal(cfg.out, output);
    assert.deepEqual(loadConfig().journalLibrary.roots, folders.map((p) => fs.realpathSync(p)));
    assert.equal((await (await call('GET', '/api/journals')).json()).documents.length, 2);
    await call('PUT', '/api/config', { out: path.join(dir, 'new-export') });
    assert.equal((await (await call('GET', '/api/journals')).json()).documents.length, 2);
    assert.equal((await call('PUT', '/api/journals/directories', { directories: ['relative'] })).status, 400);
    assert.equal(cfg.journalLibrary.roots.length, 2);
    const state = await (await call('GET', '/api/state')).json();
    assert.ok(state.settingsSources.templates.length > 0);
    // 真实 Worker 的结果可被缓存，同时主服务仍能响应其他请求。
    const discovery = call('GET', '/api/sources');
    assert.equal((await call('GET', '/api/state')).status, 200);
    assert.equal((await discovery).status, 200);
    assert.ok((await (await call('GET', '/api/sources')).json()).candidates);
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.MIZTRACE_DATA_DIR; }
});

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miztrace-srv-'));
  process.env.MIZTRACE_DATA_DIR = dir; // saveConfig 会写到这里
  const cfg = JSON.parse(JSON.stringify(DEFAULTS));
  cfg.roots = [dir];
  cfg.out = path.join(dir, 'out');
  cfg.cutoffHour = 4;
  cfg.sessionDirs = { 'claude-code': [path.join(dir, 'none')], codex: [path.join(dir, 'none')] };
  cfg.effectiveTimezone = 'UTC';
  Object.assign(cfg, extra); // 个别用例要改 managedDevice 之类的顶层开关
  const srv = await startServer({ cfg, port: 0, open: false, dbFile: ':memory:' });
  const call = (method, p, body, headers = {}) =>
    fetch(`http://127.0.0.1:${srv.port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-miztrace-token': srv.token, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { srv, call, dir, cfg };
}

/**
 * 伪造 Host / Origin 头必须走原生 http.request：Node 自带的 fetch（undici）按 URL 自己生成 Host、
 * 不理会你传的 host，所以用 fetch 发「错 Host」服务端看到的仍是 127.0.0.1，会正确放行（CI 上曾因此 200 !== 403）。
 */
function rawStatus(port, headers, method = 'GET', p = '/api/state') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

test('静态页面可访问，带 CSP；API 无 token → 401；错 Host → 403', { skip: SKIP }, async () => {
  const { srv, call, dir } = await boot();
  try {
    const page = await fetch(`http://127.0.0.1:${srv.port}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.match(await page.text(), /vue\.global\.prod\.js/);
    const noTok = await fetch(`http://127.0.0.1:${srv.port}/api/state`);
    assert.equal(noTok.status, 401);
    assert.equal(await rawStatus(srv.port, { host: 'evil.example.com', 'x-miztrace-token': srv.token }), 403);
    assert.equal(await rawStatus(srv.port, { origin: 'https://evil.example.com', 'x-miztrace-token': srv.token }), 403);
    const traversal = await fetch(`http://127.0.0.1:${srv.port}/../package.json`);
    assert.equal(traversal.status, 404);
    const ok = await call('GET', '/api/state');
    assert.equal(ok.status, 200);
    const j = await ok.json();
    assert.equal(j.config.ai.hasApiKey, false);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('日记 API：无需配置模型和目录，支持编辑、冲突检测、历史及认证', { skip: SKIP }, async () => {
  const { srv, call, dir } = await boot({ out: null });
  try {
    const unauthorized = await fetch(`http://127.0.0.1:${srv.port}/api/journals`);
    assert.equal(unauthorized.status, 401);
    const date = '2026-11-27';
    const created = await (await call('POST', '/api/journals', { date })).json();
    const original = created.document;
    const updated = await call('PUT', '/api/journals/document', { ...original, markdown: '# API 编辑' });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).markdown, '# API 编辑');
    const conflict = await call('PUT', '/api/journals/document', { ...original, markdown: '# 旧版本' });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'REVISION_CONFLICT');
    const history = await (await call('GET', `/api/journals/history?id=${original.id}`)).json();
    assert.equal(history.revisions.length, 1);
    assert.equal((await call('POST', '/api/journals', { date: '2026-02-30' })).status, 400);
    const day = await (await call('GET', `/api/day?date=${date}`)).json();
    const saved = await (await call('POST', '/api/save', { date, markdown: '# 无目录也能保存', revision: day.saveRevision })).json();
    assert.equal(saved.ok, true); assert.equal(saved.path, null);
    const stale = await call('POST', '/api/save', { date, markdown: '# 不应覆盖', revision: day.saveRevision });
    assert.equal(stale.status, 409);
    assert.equal((await (await call('GET', '/api/journals')).json()).documents[0].title, '无目录也能保存');
    const search = await (await call('GET', '/api/journals/search?q=' + encodeURIComponent('无目录也能保存'))).json();
    assert.equal(search.total, 2);
    assert.ok(search.hits.some((hit) => hit.field === 'title'));
    assert.ok(search.hits.some((hit) => hit.field === 'content'));
    assert.equal((await fetch('http://127.0.0.1:' + srv.port + '/api/journals/search?q=x')).status, 401);
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.MIZTRACE_DATA_DIR; }
});

test('day → override → journal → save 一条链路；config 保存不会抹掉 key，输出只带掩码', { skip: SKIP }, async () => {
  const { srv, call, dir } = await boot();
  try {
    fs.writeFileSync(path.join(dir, 'notes.md'), 'x');
    const day = await (await call('GET', '/api/day?date=' + new Date().toISOString().slice(0, 10))).json();
    assert.ok(Array.isArray(day.modules));
    const date = day.localDate;
    if (day.modules.length) {
      const m = day.modules[0];
      const r = await (await call('POST', '/api/day/override', { date, key: m.key, selected: false })).json();
      assert.equal(r.overrides[m.key], false);
      const again = await (await call('GET', `/api/day?date=${date}`)).json();
      assert.equal(again.modules.find((x) => x.key === m.key).selected, false, '刷新后选择仍在');
    }
    const jr = await (await call('GET', `/api/journal?date=${date}`)).json();
    assert.match(jr.markdown, new RegExp(`^# ${date}`));
    const revision = (await (await call('GET', `/api/day?date=${date}`)).json()).saveRevision;
    const saved = await (await call('POST', '/api/save', { date, markdown: '# 手写\n\n内容', revision })).json();
    assert.ok(saved.ok && fs.existsSync(saved.path));

    const put = await (await call('PUT', '/api/config', { ai: { enabled: true, baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-REALKEY1234567890abcdef', model: 'deepseek-chat' } })).json();
    assert.equal(put.ai.hasApiKey, true);
    assert.match(put.ai.apiKey, /^\*+cdef$/, '只返回掩码');
    const put2 = await (await call('PUT', '/api/config', { ai: { model: 'deepseek-reasoner', apiKey: '' } })).json();
    assert.equal(put2.ai.model, 'deepseek-reasoner');
    assert.equal(put2.ai.hasApiKey, true, '空 key 不覆盖已有 key');
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(onDisk.ai.apiKey, 'sk-REALKEY1234567890abcdef');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'config.json')).mode & 0o777, 0o600);

    const pv = await (await call('POST', '/api/write/preview', { date })).json();
    assert.ok(typeof pv.estTokens === 'number');
    assert.ok(!JSON.stringify(pv).includes('REALKEY'), '预览里不能出现 key');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.MIZTRACE_DATA_DIR;
  }
});

test('受管设备：managedDevice=true 时一切外发被拒绝，规则版日记照常', { skip: SKIP }, async () => {
  const { srv, call, dir } = await boot({ managedDevice: true, ai: { ...DEFAULTS.ai, enabled: true, baseUrl: 'https://x.example/v1', apiKey: 'sk-REALKEY1234567890abcdef', model: 'm' } });
  try {
    const date = new Date().toISOString().slice(0, 10);
    const t = await call('POST', '/api/ai/test', { ai: {} });
    assert.equal(t.status, 500);
    assert.match((await t.json()).error, /managedDevice/);
    const w = await call('POST', '/api/write', { date });
    assert.equal(w.status, 500);
    assert.match((await w.json()).error, /managedDevice/);
    const pv = await (await call('POST', '/api/write/preview', { date })).json();
    assert.equal(pv.managedDevice, true, '预览要告诉前端这是受管设备');
    const jr = await call('GET', `/api/journal?date=${date}`);
    assert.equal(jr.status, 200, '规则版不联网，不受影响');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.MIZTRACE_DATA_DIR;
  }
});

test('每个泡泡可存写法要求：写入后 /api/day 带回来，预览的 prompt 里出现；设置里的整篇写作要求也进预览', { skip: SKIP }, async () => {
  const { srv, call, dir } = await boot();
  try {
    fs.writeFileSync(path.join(dir, 'notes.md'), 'x');
    const day = await (await call('GET', '/api/day?date=' + new Date().toISOString().slice(0, 10))).json();
    const date = day.localDate;
    assert.deepEqual(day.hints, {});
    const key = day.modules[0]?.key ?? 'ghost@2026';
    const r = await (await call('POST', '/api/day/hint', { date, key, hint: '只写结论' })).json();
    assert.equal(r.hints[key], '只写结论');
    const again = await (await call('GET', `/api/day?date=${date}`)).json();
    assert.equal(again.hints[key], '只写结论');
    const put = await (await call('PUT', '/api/config', { ai: { style: '口语一点' } })).json();
    assert.equal(put.ai.style, '口语一点');
    if (again.modules.length) {
      assert.equal(again.modules.find((m) => m.key === key).hint, '只写结论', '模块自己带着要求回来');
      await call('POST', '/api/day/override', { date, key, selected: true }); // 杂项默认排除，选上才会进 prompt
      const pv = await (await call('POST', '/api/write/preview', { date })).json();
      assert.equal(pv.hintCount, 1);
      assert.equal(pv.hasStyle, true);
      assert.match(pv.user, /补充说明（亲手写的，最可信，优先于下面的证据）：只写结论/);
      assert.match(pv.user, /整篇写作要求：口语一点/);
    }
    const cleared = await (await call('POST', '/api/day/hint', { date, key, hint: '' })).json();
    assert.equal(cleared.hints[key], undefined);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.MIZTRACE_DATA_DIR;
  }
});

test('活动接口只读已保存手记，补记凌晨时间遵守日界，删除后不再可见', { skip: SKIP }, async () => {
  const { srv, call, dir } = await boot({ effectiveTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  try {
    const date = '2026-12-10', url = '/api/activity?from=' + date + '&to=' + date;
    assert.equal((await fetch('http://127.0.0.1:' + srv.port + url)).status, 401);
    assert.equal((await call('GET', '/api/activity?from=2026-02-30')).status, 400);
    assert.equal((await call('POST', '/api/day/note', { date, text: '测试', time: '25:61' })).status, 400);
    const saved = await (await call('POST', '/api/day/note', { date, text: '测试', time: '01:15' })).json();
    const event = (await (await call('GET', url)).json()).blocks[0].events[0];
    assert.equal(new Date(event.occurredAt).getDate(), 11);
    assert.equal(event.hour, 1);
    assert.equal(event.date, date);
    await call('POST', '/api/day/note/delete', { date, id: saved.notes.entries[0].id });
    assert.equal((await (await call('GET', url)).json()).totals.eventCount, 0);
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.MIZTRACE_DATA_DIR; }
});

test('日记只发送确认过的内容，拒绝变更和重复请求。略过错引、重复项，保留极简概览和上一份草稿', { skip: SKIP }, async () => {
  const requests = [];
  let output = { overview: [
    { text: '我在手机上复测了续借。', refs: ['e1'] },
    { text: '已经上线。', refs: ['e1', 'e99'] },
    '没有引用的结论',
  ], entries: [{ topic: '续借', text: '我在手机上复测了续借', refs: ['e1'] }] };
  const model = http.createServer(async (req, res) => {
    let data = '';
    req.setEncoding('utf8');
    for await (const chunk of req) data += chunk;
    requests.push(JSON.parse(data));
    res.end(JSON.stringify({ model: 'demo', choices: [{ message: { content: JSON.stringify(output) } }] }));
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const { srv, call, dir, cfg } = await boot({ fileScan: { enabled: false }, ai: { ...DEFAULTS.ai, baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1', apiKey: 'illustration-only', model: 'demo' } });
  try {
    const date = '2026-08-12';
    const preview = async () => (await call('POST', '/api/write/preview', { date })).json();
    const write = (p, extra = {}) => call('POST', '/api/write', { date, token: p.token, ...extra });
    await call('POST', '/api/day/note', { date, text: '补充续借用例', time: '13:30' });
    const first = await preview();
    assert.ok(first.token && !JSON.stringify(first).includes(cfg.ai.apiKey));
    assert.deepEqual(first.disclosure.includes, ['手记']);
    const english = await (await call('POST', '/api/write/preview', { date, lang: 'en' })).json();
    assert.deepEqual(english.disclosure.includes, ['Notes']);
    const key = first.modules[0].key;
    await call('POST', '/api/day/hint', { date, key, hint: '我在手机上复测了续借。' });
    assert.equal((await write(first)).status, 409);
    const changeModel = await preview();
    cfg.ai.model = 'another-model';
    assert.equal((await write(changeModel)).status, 409);
    assert.equal((await write(await preview(), { lang: 'en' })).status, 409);
    assert.equal((await write(await preview(), { template: 'brief' })).status, 409);
    const changeVision = await preview();
    cfg.ai.vision = true;
    assert.equal((await write(changeVision)).status, 409);
    await call('POST', '/api/day/image', { date, name: 'cover.png', mime: 'image/png', data: Buffer.from('demo').toString('base64') });
    await call('POST', '/api/day/note', { date, text: '另一本书的封面', time: '15:40' });
    const picture = await preview();
    assert.deepEqual(picture.attachments.map(im => im.name), ['cover.png']);
    assert.ok(picture.disclosure.includes.includes('图片原图和文件名'));
    fs.writeFileSync(path.join(dir, 'notes', date, picture.attachments[0].id + '.png'), 'new content');
    assert.equal((await write(picture)).status, 409);
    const checkSelection = await preview();
    await call('POST', '/api/day/override', { date, key: picture.modules.find(m => m.key !== key).key, selected: false });
    assert.equal((await write(checkSelection)).status, 409);
    assert.equal(requests.length, 0);
    const last = await preview();
    assert.deepEqual(last.attachments, []);
    assert.deepEqual(last.disclosure.includes, ['补充说明', '手记']);
    assert.doesNotMatch(last.user, /封面|cover\.png/);
    const good = await (await write(last)).json();
    assert.deepEqual(requests[0].messages.map(m => m.content), [last.system, last.user]);
    assert.match(good.markdown, /补充说明：我在手机上复测了续借/);
    assert.equal(good.downgraded, 2);
    assert.equal(good.clean, '# 2026-08-12\n\n## 今日概览\n\n- 我在手机上复测了续借。\n');
    assert.equal((await write(last)).status, 409);
    output = { entries: [{ text: '未核实的结论', refs: ['e1000'] }] };
    const invalid = await write(await preview());
    assert.match((await invalid.json()).error, /原草稿已保留/);
    const day = await (await call('GET', '/api/day?date=' + date)).json();
    assert.equal(day.draft.clean, good.clean);
    assert.equal(requests.length, 2);
  } finally {
    await srv.close();
    await new Promise(resolve => model.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.MIZTRACE_DATA_DIR;
  }
});
