// 兑换码与字数口径的最小自检：node test/redeem.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildPrompt, countChars, MAX_CHARS, PREVIEW_CHARS } from '../worker/src/rewrite.js';

const require = createRequire(import.meta.url);
const core = require('../redeem-core.js');

let n = 0;
function t(name, fn) { fn(); n++; console.log('ok -', name); }

t('字数不把空白算进去（前后端同一口径）', () => {
  assert.equal(countChars('一 二\t三\n'), 3);
  assert.equal(core.countChars('一 二\t三\n'), 3);
});

t('字数上限前后端一致', () => {
  assert.equal(core.MAX_CHARS, MAX_CHARS);
  assert.equal(core.PREVIEW_CHARS, PREVIEW_CHARS);
});

t('超长文本要多次额度', () => {
  assert.equal(core.quotaNeeded('a'.repeat(6000)), 1);
  assert.equal(core.quotaNeeded('a'.repeat(6001)), 2);
  assert.equal(core.quotaNeeded(''), 1);
});

t('兑换码格式规范化与校验', () => {
  assert.equal(core.normalizeCode(' abcd-2345 '), 'ABCD2345');
  assert.equal(core.formatCode('abcd2345'), 'ABCD-2345');
  assert.equal(core.isCodeFormat('ABCD-2345'), true);
  assert.equal(core.isCodeFormat('AB0D-2345'), false);  // 0 不在码字符集里
  assert.equal(core.isCodeFormat('ABCD'), false);
});

t('免费试改只取前 300 字', () => {
  assert.equal(core.previewText('x'.repeat(500)).length, 300);
});

t('提示词按模式切换且带硬性要求与原文', () => {
  const p = buildPrompt('原文段落', 'ai');
  assert.ok(p.includes('降低 AI 生成痕迹'));
  assert.ok(p.includes('原文段落'));
  assert.ok(p.includes('保留专业术语'));
  assert.ok(buildPrompt('x', 'both').includes('同时降低重复率与 AI 生成痕迹'));
  assert.ok(buildPrompt('x', 'dup').includes('降低与他人重复的表达比例'));
});

console.log('\n全部通过：' + n + ' 项');
