// 降重 / 降 AI 率：提示词与字数口径。
// 独立成文件是为了能单测（见 test/redeem.test.mjs）。

export const MAX_CHARS = 6000;      // 一次额度能改写的字数上限
export const PREVIEW_CHARS = 300;   // 免费试改的字数上限

export function countChars(text) {
  // 计费口径：去掉空白后的字符数
  return String(text || '').replace(/\s+/g, '').length;
}

export function buildPrompt(text, mode) {
  const target = mode === 'ai'
    ? '降低 AI 生成痕迹'
    : mode === 'both'
      ? '同时降低重复率与 AI 生成痕迹'
      : '降低与他人重复的表达比例';
  return [
    '你是一名中文文本编辑。任务是：' + target + '。',
    '硬性要求：',
    '1. 保持原意、事实、数据不变，不新增也不删除任何信息。',
    '2. 保留专业术语、公式、引文标记原样不动。',
    '3. 只改表达：调整句式、打散长句、替换同义表达、改变主动被动的语序。',
    '4. 不要改成口语到不像书面语，也不要制造语病和错别字。',
    '5. 逐段给出改写后的正文，段落之间空一行；不要输出解释、标题、编号或对比说明。',
    '',
    '原文：',
    '---',
    text,
    '---',
  ].join('\n');
}
