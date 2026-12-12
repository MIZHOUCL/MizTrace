// Both the library search and its highlights use original UTF-16 offsets.
export function literalSearch(query) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
}

export function highlightText(value, query, target) {
  const text = String(value ?? '');
  const needle = String(query ?? '').trim();
  if (!needle) return [{ text, match: false }];
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(literalSearch(needle))) {
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index), match: false });
    const part = { text: match[0], match: true };
    if (target === match.index) part.target = true;
    parts.push(part);
    cursor = match.index + match[0].length;
  }
  if (!parts.length || cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}
