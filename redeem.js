/* 兑换码核销：网站不收款 —— 钱在小程序里用 K 币买兑换码，
   这里只负责核销与记账。额度绑本机设备 token（换设备不跟随），服务端是唯一权威。 */
(function () {
  'use strict';
  var R = window.RedeemCore;

  /* 主脚本把 rpc 挂到了 window.__rpc（同一个取数入口，含换源重试） */
  function rpcCall(name, payload) {
    if (typeof window.__rpc === 'function') return window.__rpc(name, payload);
    return Promise.reject(new Error('数据库接口没加载'));
  }

  function myToken() {
    try {
      return (typeof TOKEN !== 'undefined' && TOKEN) ? TOKEN : String(localStorage.getItem('xz_token') || '');
    } catch (e) { return ''; }
  }

  function getQuota() {
    return rpcCall('rpc_quota_get', { p_token: myToken() });
  }

  function applyCode(code) {
    return rpcCall('rpc_redeem_apply', { p_code: R.normalizeCode(code), p_token: myToken() });
  }

  /* ---------- 「我的」页的兑换码卡片 ---------- */
  function mount() {
    var host = document.getElementById('redeemCard');
    if (!host) return;
    host.innerHTML =
      '<div class="me-card" style="margin-top:10px;display:block">' +
        '<div style="min-width:0">' +
          '<div class="n"><span>兑换码</span></div>' +
          '<div class="v" id="redeemQuota">正在查剩余次数…</div>' +
        '</div>' +
        '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">' +
          '<input class="tool-input" id="redeemInput" maxlength="20" placeholder="兑换码，如 ABCD-2345" style="flex:1;min-width:150px">' +
          '<button type="button" class="btn primary" id="redeemGo">兑换</button>' +
          '<button type="button" class="btn" id="redeemPaste">粘贴</button>' +
        '</div>' +
        '<div class="v" id="redeemMsg" style="margin-top:6px"></div>' +
        '<p style="font-size:var(--fs-xs);color:rgba(255,255,255,.85);margin-top:8px;line-height:1.6">兑换码在小程序里买：打开「小K的上岸笔记」小程序 → 用 K 币兑换 → 复制回来粘到这里。额度记在本机，换设备不跟随。</p>' +
        '<img src="qr/miniapp.jpg" alt="小程序码" loading="lazy" width="150" height="150" style="margin-top:8px;border-radius:8px">' +
      '</div>';

    var quotaEl = document.getElementById('redeemQuota');
    var msgEl = document.getElementById('redeemMsg');
    var input = document.getElementById('redeemInput');

    function say(t) { msgEl.textContent = t || ''; }

    function refresh() {
      return getQuota().then(function (r) {
        if (!r || !r.ok) { quotaEl.textContent = '剩余次数：读取失败'; return; }
        quotaEl.textContent = '剩余 ' + (r.quota || 0) + ' 次 · 免费试改今天还剩 ' + (r.freeLeft ? 1 : 0) + ' 次';
      }).catch(function () {
        quotaEl.textContent = '剩余次数：读取失败（数据库还没上新函数？）';
      });
    }

    document.getElementById('redeemGo').addEventListener('click', function () {
      var code = input.value || '';
      if (!R.isCodeFormat(code)) { say('兑换码格式不对（8 位字母数字，如 ABCD-2345）'); return; }
      say('正在核销…');
      applyCode(code).then(function (r) {
        if (!r || !r.ok) { say((r && r.msg) || '兑换失败'); return; }
        say('兑换成功，本次到账 ' + r.added + ' 次');
        input.value = '';
        refresh();
      }).catch(function () { say('兑换失败：网络错误'); });
    });

    document.getElementById('redeemPaste').addEventListener('click', function () {
      if (!navigator.clipboard || !navigator.clipboard.readText) { say('这个浏览器不让读剪贴板，手动粘贴吧'); return; }
      navigator.clipboard.readText().then(function (t) {
        input.value = R.formatCode(t);
        say('已从剪贴板粘贴，点「兑换」');
      }).catch(function () { say('读不到剪贴板，手动粘贴吧'); });
    });

    refresh();
  }

  window.__redeem = { getQuota: getQuota, applyCode: applyCode, refresh: mount };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
