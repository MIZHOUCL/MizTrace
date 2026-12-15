import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { chat, testConnection, detectProtocol, openaiEndpoint, anthropicEndpoint } from '../src/ai/provider.js';
import { scanSecrets, redactPII, scrubSecrets, redactHome } from '../src/ai/redact.js';
import { buildPrompt, parseModelJson, entriesToJournal, estimateTokens, writeWithAI, SecretsFoundError, ManagedDeviceError, assertOutboundAllowed } from '../src/ai/write.js';

/**
 * 假 fetch：记录请求、按脚本回包。不开 socket —— 沙箱环境下 listen 会 EPERM，
 * 而且 provider 的正确性在于「发出去的请求长什么样」，用假 fetch 验证更直接。
 */
function fakeFetch(handler) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    seen.push({ method: init?.method, url: String(url), headers, body });
    const out = handler({ url: String(url), body });
    const status = out.status ?? 200;
    return { ok: status >= 200 && status < 300, status, statusText: '', text: async () => JSON.stringify(out.json) };
  };
  return { fetchImpl, seen };
}

const KEY = 'sk-test-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890';
test('日记按项目聚合再按时间排列；交错提问的回复使用明确编号而非最近邻', () => {
  const mod = (project, hour, items) => ({ key: `${project}@${hour}`, projectId: project, projectName: project,
    title: project, category: '代码', startTs: `2026-11-27T${hour}:00:00Z`, endTs: `2026-11-27T${hour}:10:00Z`, durationMin: 10, stats: {}, items });
  const prompt = buildPrompt({ localDate: '2026-11-27', modules: [
    mod('A', '15', []), mod('B', '09', []), mod('A', '08', [
      { kind: 'prompt', sourceId: 'session:a', ts: '2026-11-27T08:00:00Z', label: '需求 A' },
      { kind: 'prompt', sourceId: 'session:b', ts: '2026-11-27T08:01:00Z', label: '需求 B' },
      { kind: 'reply', sourceId: 'reply:a', promptSourceId: 'session:a', ts: '2026-11-27T08:02:00Z', label: '需求 A 尚未验证。' },
    ]),
  ] });
  assert.ok(prompt.user.indexOf('模块 A@08') < prompt.user.indexOf('模块 A@15'));
  assert.ok(prompt.user.indexOf('模块 A@15') < prompt.user.indexOf('模块 B@09'));
  assert.match(prompt.user, /需求 A 尚未验证。（对应提问 e1）/);
  assert.match(prompt.system, /执行测试命令不等于测试通过/);
});
test('模型连接测试的整个响应读取最多等待 15 秒，超时能恢复界面', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = testConnection({ baseUrl: 'https://model.example/v1', apiKey: KEY, model: 'test', timeoutMs: 60_000 }, {
    fetchImpl: async (_url, { signal }) => ({ ok: true, text: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))) }),
  });
  await Promise.resolve();
  t.mock.timers.tick(15_001);
  const response = await result;
  assert.equal(response.ok, false);
  assert.match(response.error, /超时/);
});

for (const stage of ['headers', 'body']) {
  test(`模型等待默认180秒，${stage}阶段超过旧60秒仍可成功`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const body = JSON.stringify({ choices: [{ message: { content: 'OK' } }] });
    const delay = () => new Promise((resolve) => setTimeout(resolve, 90_000));
    let done = false;
    const pending = chat({ baseUrl: 'https://model.example/v1', apiKey: KEY, model: 'test' }, { system: 's', user: 'u' }, {
      fetchImpl: async (_url, { signal }) => {
        const wait = async () => { await delay(); assert.equal(signal.aborted, false); };
        if (stage === 'headers') await wait();
        return { ok: true, text: async () => { if (stage === 'body') await wait(); return body; } };
      },
    }).then((result) => { done = true; return result; });
    await Promise.resolve();
    t.mock.timers.tick(60_001);
    await Promise.resolve();
    assert.equal(done, false);
    t.mock.timers.tick(30_000);
    assert.equal((await pending).text, 'OK');
  });

  test(`180秒期限覆盖${stage}阶段，错误明确区分等待时间与输出预算`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = chat({ baseUrl: 'https://model.example/v1', apiKey: KEY, model: 'test' }, { system: 's', user: 'u' }, {
      fetchImpl: async (_url, { signal }) => {
        const wait = () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
        if (stage === 'headers') return wait();
        return { ok: true, text: wait };
      },
    });
    const rejected = assert.rejects(pending, (e) => e.code === 'MODEL_TIMEOUT' && e.retryable && /180.*请求等待时间/s.test(e.message));
    await Promise.resolve();
    t.mock.timers.tick(180_001);
    await rejected;
  });
}

test('配置迁移旧60秒默认值，保留自定义等待时间，设置保存后60秒也可保留', async () => {
  const fs = await import('node:fs'), path = await import('node:path');
  const { loadConfig, mergeAiConfig, DEFAULTS } = await import('../src/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miztrace-timeout-cfg-'));
  const prev = process.env.MIZTRACE_DATA_DIR;
  process.env.MIZTRACE_DATA_DIR = dir;
  try {
    assert.equal(DEFAULTS.ai.timeoutMs, 180_000);
    for (const [value, expected] of [[60_000, 180_000], [300_000, 300_000], ['invalid', 180_000], [0, 180_000], [-1, 180_000], [1000, 15_000], [9999999, 900_000]]) {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ai: { timeoutMs: value } }));
      assert.equal(loadConfig().ai.timeoutMs, expected);
    }
    const saved = mergeAiConfig({}, { timeoutMs: 60_000 });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ai: saved }));
    assert.equal(loadConfig().ai.timeoutMs, 60_000);
    assert.equal(mergeAiConfig({}, { timeoutMs: Infinity }).timeoutMs, 180_000);
    assert.equal(mergeAiConfig({}, { timeoutMs: 1000 }).timeoutMs, 15_000);
    assert.equal(mergeAiConfig({}, { timeoutMs: 9999999 }).timeoutMs, 900_000);
  } finally {
    if (prev === undefined) delete process.env.MIZTRACE_DATA_DIR; else process.env.MIZTRACE_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('服务故障标注可恢复，认证和参数错误不作为临时故障重试', async () => {
  for (const status of [401, 403, 400, 408, 429, 500, 503]) {
    await assert.rejects(chat({ baseUrl: 'https://model.example/v1', apiKey: KEY, model: 'test' }, { system: 's', user: 'u' }, fakeFetch(() => ({ status, json: { error: 'fixture' } }))),
      (e) => e.code === 'MODEL_HTTP' && e.status === status && e.retryable === ([408, 429].includes(status) || status >= 500));
  }
});

test('协议自动识别与端点拼接', () => {
  assert.equal(detectProtocol('https://api.anthropic.com'), 'anthropic');
  assert.equal(detectProtocol('https://api.deepseek.com/v1'), 'openai');
  assert.equal(detectProtocol('https://api.anthropic.com', 'openai'), 'openai', '显式指定优先');
  assert.equal(openaiEndpoint('https://api.deepseek.com'), 'https://api.deepseek.com/v1/chat/completions', '只填域名自动补 /v1');
  assert.equal(openaiEndpoint('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(openaiEndpoint('http://localhost:11434/v1'), 'http://localhost:11434/v1/chat/completions');
  assert.equal(anthropicEndpoint(''), 'https://api.anthropic.com/v1/messages');
  assert.equal(anthropicEndpoint('https://proxy.example.com'), 'https://proxy.example.com/v1/messages');
});

test('openai 协议：请求形状正确，能解析回复与用量', async () => {
  const srv = fakeFetch(() => ({ json: { model: 'deepseek-chat', choices: [{ message: { content: '  你好  ' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } } }));
  {
    const r = await chat({ protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', apiKey: KEY, model: 'deepseek-chat', maxTokens: 100, temperature: 0.2 }, { system: 'S', user: 'U' }, srv);
    assert.equal(r.text, '你好');
    assert.deepEqual(r.usage, { input: 12, output: 3 });
    assert.equal(r.protocol, 'openai');
    const req = srv.seen[0];
    assert.equal(req.url, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    assert.equal(req.body.model, 'deepseek-chat');
    assert.equal(req.body.max_tokens, 100);
    assert.equal(req.body.temperature, 0.2);
    assert.deepEqual(req.body.messages.map((m) => m.role), ['system', 'user']);
  }
});

test('anthropic 协议：x-api-key 头、system 独立字段、不带 temperature', async () => {
  const srv = fakeFetch(() => ({ json: { model: 'claude-x', content: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }], usage: { input_tokens: 5, output_tokens: 2 } } }));
  {
    const r = await chat({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: KEY, model: 'claude-x', temperature: 0.9 }, { system: 'S', user: 'U' }, srv);
    assert.equal(r.text, 'A\nB');
    assert.deepEqual(r.usage, { input: 5, output: 2 });
    const req = srv.seen[0];
    assert.equal(req.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(req.headers['x-api-key'], KEY);
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    assert.equal(req.body.system, 'S');
    assert.equal(req.body.temperature, undefined, '新一代 Anthropic 模型不接受采样参数');
  }
});

test('HTTP 错误：报错里带状态码与正文片段，但绝不带 API key', async () => {
  const srv = fakeFetch(() => ({ status: 401, json: { error: { message: `invalid key ${KEY}` } } }));
  {
    await assert.rejects(
      chat({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm' }, { system: 'S', user: 'U' }, srv),
      (err) => {
        assert.match(err.message, /HTTP 401/);
        assert.ok(!err.message.includes(KEY), `报错泄露了 key：${err.message}`);
        return true;
      },
    );
  }
});

test('testConnection 永不抛出', async () => {
  const boom = { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } };
  const bad = await testConnection({ protocol: 'openai', baseUrl: 'http://127.0.0.1:1', apiKey: KEY, model: 'm', timeoutMs: 1500 }, boom);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /连不上模型服务/);
  const good = await testConnection({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm' }, fakeFetch(() => ({ json: { model: 'm', choices: [{ message: { content: 'OK' } }] } })));
  assert.equal(good.ok, true);
  assert.equal(good.sample, 'OK');
  const incomplete = await testConnection({ protocol: 'openai', baseUrl: '', apiKey: '', model: '' });
  assert.equal(incomplete.ok, false);
  assert.match(incomplete.error, /配置不完整/);
});

test('scanSecrets 熔断：命中高危模式，且回显不含原文', () => {
  const hits = scanSecrets(`token=${KEY} and AKIAIOSFODNN7EXAMPLE and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijk`);
  const kinds = hits.map((h) => h.kind);
  assert.ok(kinds.includes('openai-key') && kinds.includes('aws-access-key') && kinds.includes('jwt'), kinds.join(','));
  assert.ok(hits.every((h) => !h.snippet.includes(KEY.slice(8))), '不能回显密钥全文');
  assert.deepEqual(scanSecrets('改一下 tokenizer.ts 里的 password-strength 逻辑'), [], '普通句子不能误报');
  assert.deepEqual(scanSecrets('postgres://user@host/db'), [], '没有密码的连接串不报');
  assert.equal(scanSecrets('postgres://user:s3cret@host/db').length, 1);
});

test('redactPII 替换邮箱手机 IP，scrubSecrets 抹掉报错里的 key', () => {
  const r = redactPII('联系 zhang@example.com 或 13812345678，服务器 10.0.0.12');
  assert.equal(r.text, '联系 [邮箱] 或 [手机号]，服务器 [IP]');
  assert.deepEqual(r.counts, { email: 1, 'cn-phone': 1, ipv4: 1 });
  assert.equal(scrubSecrets(`bad ${KEY} here`), 'bad [已抹除] here');
  assert.equal(redactHome('/Users/me/code/x.py 和 /Users/me/y', '/Users/me'), '~/code/x.py 和 ~/y');
});

const MODS = [
  { key: 'erp@2026-09-07T08', title: 'ERP 行关闭同步 SRM', category: '代码', projectName: 'ERP_code', startTs: '2026-09-07T08:24:00Z', endTs: '2026-09-07T09:22:00Z', durationMin: 58, stats: { commits: 0, prompts: 2, files: 1, commands: 0 },
    items: [
      { kind: 'prompt', ts: '2026-09-07T08:24:00Z', sourceId: 'session:s1#6', label: '把 ERP 采购订单行关闭同步到 SRM' },
      { kind: 'prompt', ts: '2026-09-07T09:08:00Z', sourceId: 'session:s1#124', label: '金蝶只需要 FormId 就行了' },
      { kind: 'file', ts: '2026-09-07T09:20:00Z', sourceId: 'file:/x/CloseEntryToSrm.cs', label: 'CloseEntryToSrm.cs', path: '/x/CloseEntryToSrm.cs' },
    ] },
];

test('buildPrompt：每条证据带 [eN] 引用，refMap 可反查 source_id，不含 key', () => {
  const p = buildPrompt({ localDate: '2026-09-07', modules: MODS });
  assert.match(p.user, /\[e1\] \d\d:\d\d 提问：把 ERP 采购订单行关闭同步到 SRM/);
  assert.match(p.user, /\[e3\] \d\d:\d\d 改动文件：CloseEntryToSrm\.cs/);
  assert.equal(p.refMap.get('e1'), 'session:s1#6');
  assert.equal(p.refMap.get('e3'), 'file:/x/CloseEntryToSrm.cs');
  assert.equal(p.secretHits.length, 0);
  assert.ok(p.estTokens > 50);
  assert.ok(estimateTokens('中文中文中文') > estimateTokens('abcdef'), '中文每字 token 更多');
});

test('buildPrompt：证据里出现密钥 → writeWithAI 熔断，不发请求', async () => {
  const mods = [{ ...MODS[0], items: [...MODS[0].items, { kind: 'prompt', ts: '2026-09-07T09:30:00Z', sourceId: 'session:s1#130', label: `用这个 key：${KEY}` }] }];
  let called = false;
  await assert.rejects(
    writeWithAI({ ai: { protocol: 'openai', baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'm' } }, { localDate: '2026-09-07', modules: mods }, { fetchImpl: async () => { called = true; throw new Error('不该到这'); } }),
    SecretsFoundError,
  );
  assert.equal(called, false, '熔断必须发生在 fetch 之前');
});

test('parseModelJson 容忍代码块与前后废话；entriesToJournal 把 ref 映射回 source_id，每个 entry 是一段散文', () => {
  const parsed = parseModelJson('好的，结果如下：\n```json\n{"summary":"今天主要在弄 ERP 同步。","entries":[{"topic":"ERP 同步","text":"把行关闭同步到 SRM，确认只需 FormId。","refs":["e1","e2"]},{"text":"编造的一句。","refs":["e99"]}]}\n```\n完毕。');
  const p = buildPrompt({ localDate: '2026-09-07', modules: MODS });
  const j = entriesToJournal(parsed, p.refMap, MODS);
  assert.equal(j.prose, true, 'AI 版是散文，渲染时不按模块分节');
  assert.equal(j.sections.length, 2, '一个 entry 一段');
  assert.equal(j.sections[0].title, 'ERP 同步', '段首小标题来自模型的 topic');
  assert.equal(j.sections[0].meta, null, '不再打印模块 meta');
  assert.deepEqual(j.sections[0].facts[0].source_ids, ['session:s1#6', 'session:s1#124']);
  assert.equal(j.sections[0].facts[0].confidence, 'confirmed');
  assert.equal(j.sections[1].title, '', 'topic 可省略');
  assert.equal(j.sections[1].facts[0].confidence, 'unverified', '引用不存在的 ref → unverified');
  assert.equal(j.summary.confidence, 'inferred');
  assert.throws(() => parseModelJson('没有 json'), /没有返回 JSON/);
  assert.throws(() => parseModelJson('{"foo":1}'), /缺少 overview/);
  const two = parseModelJson('{"overview":[{"text":"同步做完了","refs":["e1"]},"没引用的一条"],"entries":[]}');
  const j2 = entriesToJournal(two, p.refMap, MODS);
  assert.equal(j2.overview.length, 2, '第一层：总结性的结论');
  assert.equal(j2.overview[0].confidence, 'confirmed');
  assert.equal(j2.overview[1].confidence, 'unverified', '纯字符串也接受，但没引用就是 unverified');
});

test('buildPrompt：模板文字进 system，铁律不受模板影响；浏览带停留时长', () => {
  const template = { id: 'brief', name: '极简', text: '整篇不超过 150 字。' };
  const p = buildPrompt({ localDate: '2026-09-07', modules: [{ key: 'w@x', title: '浏览', category: '网页', projectName: '网页浏览', startTs: '2026-09-07T01:00:00Z', stats: {}, items: [{ kind: 'web', ts: '2026-09-07T01:00:00Z', label: 'DeepSeek 开放平台', host: 'platform.deepseek.com', secs: 750, sourceId: 'web:https://platform.deepseek.com/usage' }] }], template });
  assert.match(p.system, /模板「极简」/);
  assert.match(p.system, /整篇不超过 150 字/);
  assert.match(p.system, /铁律/);
  assert.match(p.user, /停留约 13 分钟/);
  assert.deepEqual(p.template, { id: 'brief', name: '极简' });
  const none = buildPrompt({ localDate: '2026-09-07', modules: MODS });
  assert.doesNotMatch(none.system, /模板「/);
});

test('writeWithAI 端到端（假服务）：返回带引用的日记结构', async () => {
  const srv = fakeFetch(() => ({ json: { model: 'm', choices: [{ message: { content: JSON.stringify({ summary: '概括', entries: [{ module: 'erp@2026-09-07T08', text: '同步行关闭', refs: ['e1'] }] }) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } } }));
  const r = await writeWithAI({ ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm' } }, { localDate: '2026-09-07', modules: MODS }, srv);
  assert.equal(r.journal.sections[0].facts[0].source_ids[0], 'session:s1#6');
  assert.equal(r.result.usage.input, 100);
  assert.ok(!JSON.stringify(srv.seen[0].body).includes('/x/'), '完整路径不进 prompt，只有文件名');
});

test('日记的百分比、数量和单位须有本段引用支撑，保留真实时间和中英数量变体', async () => {
  const output = { overview: [
    { text: '核对了 3 种续借情况。', refs: ['e1'] },
    { text: '通过率提升了 30%。', refs: ['e1'] },
    { text: '复测耗时 3 小时。', refs: ['e1'] },
    { text: '08:30 又做了一次复查。', refs: ['e1'] },
  ], entries: [
    { topic: '提升 30%', text: '修订了续借提醒。', refs: ['e1'] },
    { topic: '导出', text: 'Export time fell by 30 percent.', refs: ['e2'] },
    { topic: '导出', text: 'Export time fell by 40%.', refs: ['e2'] },
    { topic: '导出', text: '导出耗时减少了百分之三十。', refs: ['e2'] },
    { topic: '复测', text: '有 5 个用例通过。', refs: ['e1'] },
    { topic: '复测', text: '下一个要复查的是续借。', refs: ['e1'] },
  ] };
  const fake = fakeFetch(() => ({ json: { choices: [{ message: { content: JSON.stringify(output) } }] } }));
  const modules = [{ ...MODS[0], items: [
    { kind: 'note', ts: '2026-09-07T08:30:00Z', sourceId: 'note:1', label: '复查了三种续借情况。' },
    { kind: 'note', ts: '2026-09-07T12:00:00Z', sourceId: 'note:2', label: 'Export time fell by 30%.' },
  ] }];
  const r = await writeWithAI({ ai: { baseUrl: 'https://example.invalid/v1', apiKey: KEY, model: 'demo' } }, { localDate: '2026-09-07', modules }, fake);
  assert.equal(r.omitted, 5);
  assert.deepEqual(r.journal.overview.map(f => f.text), [output.overview[0].text, output.overview[3].text]);
  assert.deepEqual(r.journal.sections.map(s => s.facts[0].text), [output.entries[1].text, output.entries[3].text, output.entries[5].text]);
});

test('受管设备：managedDevice=true 时 writeWithAI 直接拒绝，fetch 不会被调用', async () => {
  let called = false;
  await assert.rejects(
    writeWithAI(
      { managedDevice: true, ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm' } },
      { localDate: '2026-09-07', modules: MODS },
      { fetchImpl: async () => { called = true; throw new Error('不该到这'); } },
    ),
    ManagedDeviceError,
  );
  assert.equal(called, false, '受管设备上连请求都不能发出');
  assert.doesNotThrow(() => assertOutboundAllowed({ managedDevice: false }));
  assert.doesNotThrow(() => assertOutboundAllowed({}));
  assert.throws(() => assertOutboundAllowed({ managedDevice: true }), /managedDevice/);
});

test('buildPrompt：模块用了哪个 AI 工具写进 prompt，没有的不写', () => {
  const withTool = buildPrompt({ localDate: '2026-09-07', modules: [{ ...MODS[0], toolNames: ['Codex', 'Claude Code'] }] });
  assert.match(withTool.user, /标题：[^\n]+\n范围：[^\n]+\n用的 AI 工具：Codex、Claude Code\n\[e1\]/);
  const without = buildPrompt({ localDate: '2026-09-07', modules: MODS });
  assert.ok(!without.user.includes('用的 AI 工具'));
});

test('buildPrompt：模块的写法要求与整篇写作要求进 prompt，且同样过密钥熔断', () => {
  const p = buildPrompt({ localDate: '2026-09-07', modules: MODS, hints: { 'erp@2026-09-07T08': '只写结论，\n两句话', 'other@x': '不该出现' }, style: '口语一点' });
  assert.match(p.user, /整篇写作要求：口语一点/);
  assert.match(p.user, /## 模块 erp@2026-09-07T08\n标题：[^\n]+\n范围：[^\n]+\n\[e1\] 用户对这段的补充说明（亲手写的，最可信，优先于下面的证据）：只写结论， 两句话\n\[e2\]/, '补充说明紧跟在范围之后、证据之前，标明是用户亲手写的，换行压成一行');
  assert.ok(!p.user.includes('不该出现'), '不在今天模块里的要求不发');
  assert.equal(p.hintCount, 1);
  assert.match(p.system, /补充说明/);
  const bad = buildPrompt({ localDate: '2026-09-07', modules: MODS, hints: { 'erp@2026-09-07T08': `用 ${KEY} 这个 key` } });
  assert.ok(bad.secretHits.some((h) => h.kind === 'openai-key'), '写法要求里的密钥同样熔断');
  const plain = buildPrompt({ localDate: '2026-09-07', modules: MODS });
  assert.ok(!plain.user.includes('补充说明') && !plain.user.includes('整篇写作要求'), '没写要求就一个字都不多');
  assert.equal(plain.hintCount, 0);
});

// ---- 2026-09-09：回复、浏览、大纲进 prompt ----

test('buildPrompt：助手回复缩进跟在提问后，浏览带搜索词与次数，文件带大纲，超出上限折叠', () => {
  const mods = [
    {
      key: 'erp@2026-09-07T08', title: 'ERP', category: '代码', projectName: 'ERP_code', startTs: '2026-09-07T08:24:00Z', endTs: '2026-09-07T09:22:00Z', durationMin: 58, stats: { commits: 0, prompts: 1, replies: 1, files: 1, commands: 0, searches: 1, pages: 0 },
      items: [
        { kind: 'prompt', ts: '2026-09-07T08:24:00Z', sourceId: 'session:s1#6', label: '把行关闭同步到 SRM' },
        { kind: 'reply', ts: '2026-09-07T08:40:00Z', sourceId: 'session-reply:s1#30', promptSourceId: 'session:s1#6', label: `已加 CloseEntryToSrm 插件，联系 ${os.homedir()} 下的脚本。` },
        { kind: 'action-search', ts: '2026-09-07T08:30:00Z', sourceId: 'session-action:s1#9:search:金蝶 FormId', label: '金蝶 FormId' },
        { kind: 'file', ts: '2026-09-07T09:20:00Z', sourceId: 'file:/x/周报.docx', label: '周报.docx', path: '/x/周报.docx', outline: ['本周进展', '风险'], outlineKind: 'headings' },
      ],
    },
    {
      key: 'web@2026-09-07T10', title: '浏览', category: '网页', projectName: '网页浏览', startTs: '2026-09-07T10:00:00Z', endTs: '2026-09-07T10:30:00Z', durationMin: 30, stats: { commits: 0, prompts: 0, files: 0, commands: 0, pages: 27 },
      items: [
        { kind: 'web', ts: '2026-09-07T10:00:00Z', sourceId: 'web:https://github.com/x', label: 'x repo', host: 'github.com', repeats: 3 },
        { kind: 'web', ts: '2026-09-07T10:01:00Z', sourceId: 'web:https://cn.bing.com/search?q=a', label: '搜索「a」', host: 'cn.bing.com', term: 'a', repeats: 1 },
        ...Array.from({ length: 25 }, (_, i) => ({ kind: 'web', ts: '2026-09-07T10:02:00Z', sourceId: `web:https://s.com/${i}`, label: `p${i}`, host: 's.com', repeats: 1 })),
      ],
    },
  ];
  const p = buildPrompt({ localDate: '2026-09-07', modules: mods });
  assert.match(p.user, /\[e1\] \d\d:\d\d 提问：把行关闭同步到 SRM\n  \[e2\] \d\d:\d\d 助手回复：已加 CloseEntryToSrm 插件，联系 ~ 下的脚本。/, '回复缩进、紧跟提问、家目录替换');
  assert.match(p.user, /联网搜索：金蝶 FormId/);
  assert.match(p.user, /改动文件：周报\.docx（标题：本周进展 ／ 风险）/);
  assert.match(p.user, /浏览：搜索「a」\n/, '浏览段里搜索排最前');
  assert.match(p.user, /浏览：x repo（github\.com，3 次）/);
  assert.match(p.user, /（另有 浏览 2 条 未列出）/, '超过 25 条折叠');
  assert.equal(p.refMap.get('e2'), 'session-reply:s1#30');
  assert.match(p.system, /助手回复/);
  assert.match(p.system, /浏览/);
});

test('模型回了东西但不是 JSON：说清楚是空的、被截断、还是回了人话；ai_runs 能拿到用量', async () => {
  const { explainBadOutput } = await import('../src/ai/provider.js');
  const { ModelOutputError } = await import('../src/ai/write.js');
  assert.match(explainBadOutput({ text: '', finishReason: 'stop', reasoning: false }, 'x-expires-on-0910'), /空内容[\s\S]*下线|不可用/);
  assert.match(explainBadOutput({ text: '', finishReason: 'length', reasoning: true, usage: { output: 2000 } }, 'r1'), /最大输出/);
  assert.match(explainBadOutput({ text: '{"overview":[{"text":"写到一半', finishReason: 'length' }, 'm'), /截断[\s\S]*最大输出/);
  const prose = explainBadOutput({ text: '好的，今天你主要在修脚本。', finishReason: 'stop' }, 'm');
  assert.match(prose, /没有按要求返回 JSON/);
  assert.match(prose, /今天你主要在修脚本/, '把模型原话带上，用户才知道发生了什么');
  assert.ok(!explainBadOutput({ text: `Bearer ${KEY}` }, 'm').includes(KEY), '原话里若混进密钥也要抹掉');

  // 空回复（思考吃光预算）：自动加大预算重试一次，仍空 → 抛 ModelOutputError，带上两次合并的用量好记账；错误信息里有解释
  const empty = fakeFetch(() => ({ json: { model: 'm', choices: [{ message: { content: '', reasoning_content: '让我想想……' }, finish_reason: 'length' }], usage: { prompt_tokens: 900, completion_tokens: 2000 } } }));
  await assert.rejects(
    () => writeWithAI({ ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm' } }, { localDate: '2026-09-07', modules: MODS }, empty),
    (err) => err instanceof ModelOutputError && /最大输出/.test(err.message) && err.result.usage.output === 4000 && err.result.retriedWith === 16000 && err.result.finishReason === 'length' && err.result.reasoning === true,
  );
  assert.equal(empty.seen.length, 2, '带思考 → 按 16000 重试了一次');
  // 旧式 completions 形状（choices[].text）也认
  const legacy = await chat({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm' }, { system: 's', user: 'u' }, fakeFetch(() => ({ json: { choices: [{ text: '{"a":1}', finish_reason: 'stop' }] } })));
  assert.equal(legacy.text, '{"a":1}');
  assert.equal(legacy.finishReason, 'stop');
  assert.equal(legacy.reasoning, false);
  // 测试连接：200 但空内容 = 不通，并且说明原因
  const dead = await testConnection({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'gone-expires-on-0910' }, fakeFetch(() => ({ json: { choices: [{ message: { content: '' } }] } })));
  assert.equal(dead.ok, false);
  assert.match(dead.error, /空内容/);
});

test('输出预算不够时自动加大重试：截断 / 带思考回空都触发，用量合并；重试也不行就按第一次的情况报，并附原始回包片段', async () => {
  const { ModelOutputError } = await import('../src/ai/write.js');
  const { looksLikeBudgetProblem, retryBudget } = await import('../src/ai/provider.js');
  assert.equal(looksLikeBudgetProblem({ text: '', finishReason: 'length' }), true);
  assert.equal(looksLikeBudgetProblem({ text: '', finishReason: 'stop', reasoning: true }), true, '思考模型把预算想光：content 空、finish_reason 却是 stop');
  assert.equal(looksLikeBudgetProblem({ text: '', finishReason: 'stop', reasoning: false }), true, '看不到思考、finish_reason 也是 stop 的空回复也先加大预算试一次');
  assert.equal(looksLikeBudgetProblem({ text: '好的，今天……', finishReason: 'stop' }), false);
  assert.equal(retryBudget(2000), 8000, '普通截断：至少 8000');
  assert.equal(retryBudget(4000), 8000);
  assert.equal(retryBudget(6000), 12000);
  assert.equal(retryBudget(2000, { reasoning: true }), 16000, '带思考：至少 16000');
  assert.equal(retryBudget(6000, { reasoning: true }), 24000);
  assert.equal(retryBudget(30000, { reasoning: true }), 32000);

  const ok = JSON.stringify({ overview: [{ text: '同步做完了', refs: ['e1'] }], entries: [{ topic: '同步', text: '把行关闭同步到 SRM。', refs: ['e1'] }] });
  // 第一次：思考吃光 2000 tokens，content 为空；第二次（预算 8000）：正常
  let calls = 0;
  const srv = fakeFetch(({ body }) => {
    calls += 1;
    if (calls === 1) return { json: { model: 'r', choices: [{ message: { content: '', reasoning_content: '用户今天……' }, finish_reason: 'length' }], usage: { prompt_tokens: 900, completion_tokens: 2000 } } };
    return { json: { model: 'r', choices: [{ message: { content: ok, reasoning_content: '……' }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 600 } } };
  });
  const r = await writeWithAI({ ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'r', maxTokens: 2000 } }, { localDate: '2026-09-07', modules: MODS }, srv);
  assert.equal(calls, 2);
  assert.equal(srv.seen[0].body.max_tokens, 2000);
  assert.equal(srv.seen[1].body.max_tokens, 16000, '带思考的模型：重试用 16000');
  assert.equal(r.result.retriedWith, 16000);
  assert.deepEqual(r.result.usage, { input: 1800, output: 2600 }, '两次的用量都记');
  assert.equal(r.journal.sections[0].facts[0].text, '把行关闭同步到 SRM。');

  // 两次都空：报第一次的情况，说明已重试，带原始回包片段
  const dead = fakeFetch(() => ({ json: { model: 'r', choices: [{ message: { content: '', reasoning_content: '想了很久' }, finish_reason: 'length' }], usage: { completion_tokens: 8000 } } }));
  await assert.rejects(
    () => writeWithAI({ ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'r', maxTokens: 2000 } }, { localDate: '2026-09-07', modules: MODS }, dead),
    (err) => err instanceof ModelOutputError && /已自动把「最大输出」加到 16000/.test(err.message) && /服务原始回包/.test(err.message) && /reasoning_content/.test(err.message) && /deepseek-chat/.test(err.message),
  );
  assert.equal(dead.seen.length, 2);

  // 重试被服务拒绝（max_tokens 太大 → 400）：仍按第一次的情况报，不被 400 盖住
  let n = 0;
  const picky = fakeFetch(() => {
    n += 1;
    if (n === 1) return { json: { choices: [{ message: { content: '{"overview":[{"text":"写到一半' }, finish_reason: 'length' }] } };
    return { status: 400, json: { error: { message: 'max_tokens too large' } } };
  });
  await assert.rejects(
    () => writeWithAI({ ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'm', maxTokens: 2000 } }, { localDate: '2026-09-07', modules: MODS }, picky),
    (err) => err instanceof ModelOutputError && /被 max_tokens 截断/.test(err.message) && /写到一半/.test(err.message) && /HTTP 400/.test(err.message),
  );

  // 不带思考的空回复：也加大预算试一次；仍然空才按「模型名下线」报
  const gone = fakeFetch(() => ({ json: { choices: [{ message: { content: '' }, finish_reason: 'stop' }] } }));
  await assert.rejects(() => writeWithAI({ ai: { protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'x-expires-on-0910', maxTokens: 2000 } }, { localDate: '2026-09-07', modules: MODS }, gone), /下线或不可用/);
  assert.equal(gone.seen.length, 2);
  assert.equal(gone.seen[1].body.max_tokens, 8000);

  // 测试连接：推理模型在 16 个 token 里只来得及想 → 算连通
  const think = await testConnection({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'r' }, fakeFetch(() => ({ json: { model: 'r', choices: [{ message: { content: '', reasoning_content: '嗯' }, finish_reason: 'length' }] } })));
  assert.equal(think.ok, true);
  assert.equal(think.reasoning, true);
});

test('loadConfig：老配置里的 maxTokens 2000 抬到新默认，其它值原样保留', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miztrace-cfg-'));
  const prev = process.env.MIZTRACE_DATA_DIR;
  process.env.MIZTRACE_DATA_DIR = dir;
  try {
    const { loadConfig, DEFAULTS } = await import('../src/config.js');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ai: { model: 'm', maxTokens: 2000 } }));
    assert.equal(loadConfig().ai.maxTokens, DEFAULTS.ai.maxTokens);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ai: { model: 'm', maxTokens: 1500 } }));
    assert.equal(loadConfig().ai.maxTokens, 1500, '用户自己改过的值不动');
  } finally {
    if (prev === undefined) delete process.env.MIZTRACE_DATA_DIR;
    else process.env.MIZTRACE_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OpenAI 兼容的参数分歧：400 说要 max_completion_tokens 就换字段再发；说不支持 temperature 就去掉再发；别的 400 照实报', async () => {
  const { compatFix } = await import('../src/ai/provider.js');
  assert.deepEqual(compatFix({ model: 'm', max_tokens: 4000, temperature: 0.4 }, 400, "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."), { model: 'm', temperature: 0.4, max_completion_tokens: 4000 });
  assert.deepEqual(compatFix({ model: 'm', temperature: 0.4 }, 400, "Unsupported value: 'temperature' does not support 0.4 with this model. Only the default (1) value is supported."), { model: 'm' });
  assert.equal(compatFix({ model: 'm', max_tokens: 1 }, 400, 'invalid api key'), null);
  assert.equal(compatFix({ model: 'm', max_tokens: 1 }, 429, 'max_completion_tokens'), null, '只处理 400');

  let n = 0;
  const o = fakeFetch(({ body }) => {
    n += 1;
    if (body.max_tokens !== undefined) return { status: 400, json: { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error' } } };
    if (body.temperature !== undefined) return { status: 400, json: { error: { message: "Unsupported value: 'temperature' does not support 0.4 with this model." } } };
    return { json: { model: 'o3', choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } } };
  });
  const r = await chat({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'o3', maxTokens: 4000 }, { system: 's', user: 'u' }, o);
  assert.equal(n, 3, '两次按提示改参数，第三次成功');
  assert.equal(o.seen[2].body.max_completion_tokens, 4000);
  assert.equal(o.seen[2].body.max_tokens, undefined);
  assert.equal(o.seen[2].body.temperature, undefined);
  assert.equal(r.text, '{"ok":true}');
  // 无关的 400 不重试
  const bad = fakeFetch(() => ({ status: 400, json: { error: { message: 'Model Not Exist' } } }));
  await assert.rejects(() => chat({ protocol: 'openai', baseUrl: 'https://x.example/v1', apiKey: KEY, model: 'nope' }, { system: 's', user: 'u' }, bad), /HTTP 400[\s\S]*Model Not Exist/);
  assert.equal(bad.seen.length, 1);
});
