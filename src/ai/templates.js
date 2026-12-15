/**
 * 日记模板：告诉模型「这篇日记长什么样」。铁律（只写证据里有的、每条带引用）不在模板里，模板改不掉它们。
 * 内置几个，用户在设置里可以改文字、加自己的；改过的按 id 覆盖内置的，删掉自定义的就回到内置。
 */

export const BUILTIN_TEMPLATES = [
  {
    id: 'summary',
    name: '总结型',
    text: '每段讲一件具体的事。先说今天改变了什么，再写能帮助日后回忆的关键细节，如做出决定的依据、解决问题的方法或复测范围。同一事项跨时间段时合并。手记里的会议结论和非代码工作也要保留。概览已说清的内容不再复述，零碎操作可以省略。',
  },
  {
    id: 'timeline',
    name: '时间线',
    text: '按实际记录的时间回放一天。段首用 08:20 这样的时间标记。一次连续排查只写起点、改变判断的发现和有记录的结果，省略反复尝试。没有记录的时段留空，不把记录跨度写成耗时。',
  },
  {
    id: 'review',
    name: '复盘型',
    text: '按具体问题复盘。写下最初的判断、改变判断的证据、采取的办法和实际反馈，只写有依据的部分。已经解决的卡点写清如何解决。只有明确约定的下一步或确实存在的阻塞才另写一段，保留范围和条件。',
  },
  {
    id: 'brief',
    name: '极简',
    text: '只写最值得记住的一两件事，保留具体对象、关键动作和实际结果。总计不超过 150 字，概览与正文不重复，没有额外细节就只写概览。',
  },
];

/** 内置 + 用户改过 / 加的。用户条目按 id 覆盖内置，顺序保持内置在前。 */
export function templatesOf(cfg) {
  const custom = Array.isArray(cfg?.ai?.templates) ? cfg.ai.templates : [];
  const byId = new Map(BUILTIN_TEMPLATES.map((t) => [t.id, { ...t, builtin: true }]));
  for (const t of custom) {
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id ?? '').trim();
    const text = String(t.text ?? '').trim();
    if (!id || !text) continue;
    const base = byId.get(id);
    byId.set(id, { id, name: String(t.name ?? base?.name ?? id).trim() || id, text, builtin: Boolean(base), modified: Boolean(base) && (base.text !== text || (base.name !== (t.name ?? base.name))) });
  }
  return [...byId.values()];
}

/** 选中的模板：按 id 找，找不到就用第一个（总结型）。 */
export function pickTemplate(cfg, id) {
  const all = templatesOf(cfg);
  const want = String(id ?? cfg?.ai?.template ?? '').trim();
  return all.find((t) => t.id === want) ?? all[0];
}

/**
 * 合并前端提交的模板列表：只存跟内置不一样的、以及自定义的；跟内置一字不差的不落盘。
 * @returns {{id:string,name:string,text:string}[]}
 */
export function normalizeTemplates(incoming) {
  if (!Array.isArray(incoming)) return [];
  const byId = new Map(); // 同一个 id 出现两次，后者为准
  for (const t of incoming) {
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id ?? '').trim().replace(/[^\w-]/g, '').slice(0, 40);
    const name = String(t.name ?? '').trim().slice(0, 40);
    const text = String(t.text ?? '').trim().slice(0, 2000);
    if (!id || !text) continue;
    byId.set(id, { id, name, text });
  }
  const out = [];
  for (const { id, name, text } of byId.values()) {
    const builtin = BUILTIN_TEMPLATES.find((b) => b.id === id);
    if (builtin && builtin.text === text && (!name || builtin.name === name)) continue;
    out.push({ id, name: name || builtin?.name || id, text });
  }
  return out;
}
