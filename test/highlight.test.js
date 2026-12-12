import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightText } from '../web/lib/highlight.js';

test('搜索预览把大小写不敏感的英文与中文命中拆成高亮文本段', () => {
  assert.deepEqual(highlightText('MES 模块检查 MES', 'mes'), [
    { text: 'MES', match: true }, { text: ' 模块检查 ', match: false }, { text: 'MES', match: true },
  ]);
  assert.deepEqual(highlightText('正在检查接口方案', '接口'), [
    { text: '正在检查', match: false }, { text: '接口', match: true }, { text: '方案', match: false },
  ]);
});

test('查询词为空或不存在时保留原文且不生成命中', () => {
  assert.deepEqual(highlightText('原样展示', ''), [{ text: '原样展示', match: false }]);
  assert.deepEqual(highlightText('原样展示', '不存在'), [{ text: '原样展示', match: false }]);
});

test('搜索以字面量匹配；Unicode、特殊字符和同一行多次命中不改变偏移', () => {
  const parts = highlightText('İ [a+b] [A+B]', '[a+b]', 8);
  assert.deepEqual(parts.filter((part) => part.match).map((p) => [p.text, !!p.target]), [['[a+b]', false], ['[A+B]', true]]);
});
