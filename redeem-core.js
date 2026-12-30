/* 兑换码与付费额度的纯逻辑：浏览器与 node 测试共用一份。
   字数上限服务端还会再校验一遍，以服务端为准。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RedeemCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_CHARS = 6000;      // 一次额度能改写的字数
  var PREVIEW_CHARS = 300;   // 免费试改字数
  var CODE_LEN = 8;

  function countChars(text) {
    return String(text || '').replace(/\s+/g, '').length;
  }
  function normalizeCode(raw) {
    // 与服务端同一套口径：去分隔符、转大写
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  function formatCode(raw) {
    var c = normalizeCode(raw);
    return c.length === CODE_LEN ? c.slice(0, 4) + '-' + c.slice(4) : c;
  }
  function isCodeFormat(raw) {
    var c = normalizeCode(raw);
    return c.length === CODE_LEN && /^[A-Z2-9]+$/.test(c);
  }
  function quotaNeeded(text) {
    return Math.max(1, Math.ceil(countChars(text) / MAX_CHARS));
  }
  function previewText(text) {
    return String(text || '').slice(0, PREVIEW_CHARS);
  }

  return {
    MAX_CHARS: MAX_CHARS,
    PREVIEW_CHARS: PREVIEW_CHARS,
    countChars: countChars,
    normalizeCode: normalizeCode,
    formatCode: formatCode,
    isCodeFormat: isCodeFormat,
    quotaNeeded: quotaNeeded,
    previewText: previewText
  };
});
