// 有的客户端会在用户消息前后插入带属性的系统提醒。移除完整块和截断尾部，保留真实提问。
export function stripSessionContext(value) {
  return String(value ?? '').replace(/<(system-reminder|environment_context|user_instructions|system_context|ide_context|vscode_context)(?=[\s>])[^>]*>(?:[\s\S]*?<\/\1\s*>|[\s\S]*$)/gi, ' ')
    .replace(/<system-reminder(?:\s[^>]*)?$/i, '').trim();
}

// 只命中纯应答；“继续排查接口超时”“可以先不发布”仍然是具体要求。
export function isAcknowledgement(text) {
  return /^(?:继续(?:吧|执行|操作)?|好(?:的|吧|了)?|行(?:吧)?|可以(?:了)?|收到|没问题|谢谢(?:你)?|嗯+|ok(?:ay)?|yes|thanks?|thank you|go ahead|continue|proceed)[\s!！,.，。]*$/i.test(String(text ?? '').trim());
}

// 先保留能解释结果的问答，再用剩余名额补其它提问。只有来源明确配对才关联。
export function selectConversation(items, promptLimit, replyLimit) {
  const prompts = items.filter(it => it.kind === 'prompt');
  const replies = items.filter(it => it.kind === 'reply');
  const byId = new Map();
  for (const p of prompts) for (const id of [p.sourceId, ...(p.altSourceIds ?? [])]) if (id) byId.set(id, p);
  const paired = new Set(replies.filter(r => byId.has(r.promptSourceId)));
  const chosen = new Set();
  if (prompts.length && promptLimit > 1) {
    chosen.add(prompts.find(p => !isAcknowledgement(p.label)) ?? prompts[0]);
  }
  const answers = new Set();
  for (const group of [replies.filter(r => paired.has(r)), replies.filter(r => !paired.has(r))]) {
    for (const r of pickForWriting(group, replyLimit - answers.size).slice().reverse()) {
      const p = byId.get(r.promptSourceId);
      if (p && !chosen.has(p) && chosen.size >= promptLimit) continue;
      if (p) chosen.add(p);
      answers.add(r);
    }
  }
  for (const p of pickForWriting(prompts.filter(it => !chosen.has(it)), promptLimit - chosen.size)) chosen.add(p);
  return items.filter(it => it.kind === 'prompt' ? chosen.has(it) : it.kind === 'reply' && answers.has(it));
}

// 长回复往往开头写结论，结尾才交代限制或没做完的部分。
export function excerptEnds(text, limit) {
  const t = String(text ?? '').trim();
  if (t.length <= limit) return t;
  const head = Math.floor(limit * 0.6);
  return t.slice(0, head).replace(/[\uD800-\uDBFF]$/, '') + '…' + t.slice(t.length - (limit - head)).replace(/^[\uDC00-\uDFFF]/, '');
}

// 保留原消息序号和配对。达到上限后优先腾出应答和重复提问的位置，保留开头任务与最新进展。
export function keepPrompt(session, prompt, limit) {
  const { prompts } = session;
  if (prompts.length >= limit) {
    let drop = prompts.findIndex((p) => isAcknowledgement(p.text));
    if (drop < 0) {
      const seen = new Set();
      drop = prompts.findIndex(({ text }) => {
        if (seen.has(text)) return true;
        seen.add(text);
        return false;
      });
    }
    if (drop < 0) drop = limit > 1 ? 1 : 0;
    const [old] = prompts.splice(drop, 1);
    session.replies = (session.replies ?? []).filter((r) => r.promptIndex !== old.index);
  }
  prompts.push(prompt);
}

// 日记篇幅不够时先挑实质提问、文档变化和最近的结果，再按原顺序呈现。
export function pickForWriting(items, limit) {
  if (items.length <= limit) return items;
  if (limit <= 0) return [];
  const rank = (it) => {
    if (it.change) return 3;
    if (it.kind === 'reply' && /复测|验证|未通过|仍然|失败|限制|修复|回滚|已提交|\b(?:failed|passed|verified|reverted|blocked|fixed)\b/i.test(it.label)) return 2;
    if (it.kind === 'action-command' && /退出码|工具返回|\b(?:test|build|lint|check|pytest)\b/.test(it.label)) return 2;
    if (it.outline?.length) return 2;
    if (it.kind === 'prompt' && isAcknowledgement(it.label)) return 0;
    if (it.kind === 'action-command' && /^(?:pwd|ls|dir|rg|cat|head|tail|get-content|get-childitem|git\s+(?:status|diff|log))\b/i.test(it.label)) return 0;
    return 1;
  };
  const ordered = items.map((item, i) => ({ item, i, rank: rank(item) }));
  const firstRequest = ordered.find((r) => r.item.kind === 'prompt' && r.rank);
  if (firstRequest && limit > 1) firstRequest.rank++;
  ordered.sort((a, b) => b.rank - a.rank || b.i - a.i);
  return ordered.slice(0, limit).sort((a, b) => a.i - b.i).map((r) => r.item);
}
