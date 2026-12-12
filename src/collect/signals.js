// 只命中纯应答；“继续排查接口超时”“可以先不发布”仍然是具体要求。
export function isAcknowledgement(text) {
  return /^(?:继续(?:吧|执行|操作)?|好(?:的|吧|了)?|行(?:吧)?|可以(?:了)?|收到|没问题|谢谢(?:你)?|嗯+|ok(?:ay)?|yes|thanks?|thank you|go ahead|continue|proceed)[\s!！,.，。]*$/i.test(String(text ?? '').trim());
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
