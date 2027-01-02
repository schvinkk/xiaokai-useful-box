/* 兑换码核销：码在小程序里免费领（不发钱、不卖码），网站只负责核销与记账。
   规则：**码全站通用，一张码只能用一次** —— 4 位数字码在哪个板块用就归哪个板块
   （这里可选：羊毛广场 7 天 / AI 中转站 3 元），用掉之后别处不能再用；
   8 位字母数字码（ABCD-2345）是改写次数码，直接到账次数。 */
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

  function acct() {
    try { return JSON.parse(localStorage.getItem('xz_acct') || 'null'); } catch (e) { return null; }
  }
  function acctId() { var a = acct(); return a && a.userId ? String(a.userId) : ''; }
  function acctKey() { var a = acct(); return a && a.key ? String(a.key) : ''; }

  function getQuota() {
    return rpcCall('rpc_quota_get', { p_token: myToken() });
  }

  function applyCode(code) {
    return rpcCall('rpc_redeem_apply', { p_code: R.normalizeCode(code), p_token: myToken() });
  }

  /* 4 位数字通用码：按选中的板块核销 */
  function applyUniversal(code, target) {
    if (target === 'proxy') {
      return rpcCall('rpc_proxy_redeem', {
        p_code: code,
        p_token: acctKey() || myToken(),
        p_user_id: acctId()
      });
    }
    return rpcCall('rpc_access_redeem', {
      p_code: code,
      p_token: myToken(),
      p_user_id: acctId(),
      p_scope: target === 'promo' ? 'promo' : 'yangmao'
    });
  }

  /* ---------- 「我的」页的兑换码卡片 ---------- */
  function mount() {
    var host = document.getElementById('redeemCard');
    if (!host) return;
    host.innerHTML =
      '<div class="me-card plain rc-card">' +
        '<div class="rc-head">' +
          '<span class="rc-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v2M14 11v2M14 16v2"/></svg></span>' +
          '<div class="rc-ttl"><b>兑换码</b><span class="v" id="redeemQuota">正在查剩余次数…</span></div>' +
        '</div>' +
        '<div class="redeem-row">' +
          '<input class="tool-input" id="redeemInput" maxlength="32" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="输入兑换码">' +
          '<button type="button" class="btn primary" id="redeemGo">兑换</button>' +
          '<button type="button" class="btn ghost" id="redeemPaste">粘贴</button>' +
        '</div>' +
        '<div class="redeem-targets" id="redeemTargets">' +
          '<label class="redeem-target"><input type="radio" name="redeemTarget" value="yangmao" checked><span>羊毛广场 · 7 天</span></label>' +
          '<label class="redeem-target"><input type="radio" name="redeemTarget" value="proxy"><span>AI 中转站 · 3 元</span></label>' +
        '</div>' +
        '<div class="v redeem-msg" id="redeemMsg" role="status"></div>' +
        '<div class="redeem-free">' +
          '<img src="qr/miniapp.jpg" alt="小K的上岸笔记 小程序码" loading="lazy" width="84" height="84">' +
          '<div><b>兑换码免费领</b><span>微信扫一扫或搜小程序「小K的上岸笔记」，进去点「领兑换码」就能拿，回来粘到上面。不用付钱，也不用关注公众号。</span></div>' +
        '</div>' +
        '<div class="rc-note">' +
          '<p class="redeem-tip">4 位数字码：在上面选一个板块，用掉即止。8 位字母数字码（如 ABCD-2345）：改写次数码，直接填，不用选板块。</p>' +
          '<p class="redeem-rule">兑换码<b>全站通用</b>：4 位数字码能用在下边任意一个板块，但<b>一张码只能用一次</b>——在这里用掉之后就归那个板块了，别的板块再填会提示已被用过。</p>' +
        '</div>' +
        '<div class="rc-foot">' +
          '<button type="button" class="redeem-admin-link" id="redeemAdminToggle">管理员入口 ›</button>' +
        '</div>' +
        '<div class="redeem-admin-box" id="redeemAdminBox" hidden>' +
          '<input class="tool-input" id="redeemAdminPass" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="管理密码">' +
          '<button type="button" class="btn primary" id="redeemAdminGo">验证</button>' +
        '</div>' +
        '</div>';

    var quotaEl = document.getElementById('redeemQuota');
    var msgEl = document.getElementById('redeemMsg');
    var input = document.getElementById('redeemInput');
    var targets = document.getElementById('redeemTargets');
    var goBtn = document.getElementById('redeemGo');

    function say(t, kind) {
      msgEl.textContent = t || '';
      msgEl.className = 'v redeem-msg' + (kind ? ' ' + kind : '');
    }

    function pickedTarget() {
      var el = host.querySelector('input[name="redeemTarget"]:checked');
      return el ? el.value : 'yangmao';
    }

    /* 输入是 4 位数字就显示板块选项，8 位码就藏起来（它不用选） */
    function syncTargets() {
      if (!targets) return;
      /* 只有填了 8 位字母数字码（改写次数码）时才藏起板块选择，其余时候都摆出来 */
      var hasAlpha = /[A-Za-z]/.test(input.value || '');
      targets.classList.toggle('off', hasAlpha);
    }
    if (input) input.addEventListener('input', syncTargets);

    function refresh() {
      return getQuota().then(function (r) {
        if (!r || !r.ok) { quotaEl.textContent = '剩余次数：读取失败'; return; }
        quotaEl.textContent = '改写剩余 ' + (r.quota || 0) + ' 次 · 免费试改今天还剩 ' + (r.freeLeft ? 1 : 0) + ' 次';
      }).catch(function () {
        quotaEl.textContent = '剩余次数：读取失败（数据库还没上新函数？）';
      });
    }

    goBtn.addEventListener('click', function () {
      var raw = String(input.value || '').trim();
      var digits = raw.replace(/\D/g, '');
      var isAlphaNum = /[A-Za-z]/.test(raw);
      /* 纯字母或「字母+数字」且不是 8 位改写码格式 → 当管理员密码试一下 */
      if (isAlphaNum && !R.isCodeFormat(raw) && raw.length >= 6) {
        var aa = acct();
        if (!aa || !aa.key) { say('先登录小K账号，再验证管理密码', 'err'); return; }
        goBtn.disabled = true; say('正在验证管理密码…');
        rpcCall('rpc_admin_unlock', { p_password: raw, p_token: myToken(), p_user_id: acctId() }).then(function (rr) {
          goBtn.disabled = false;
          if (rr && rr.ok) { input.value = ''; say('管理员已解锁（30 天）：羊毛广场、论文查重标准版都免费用', 'ok'); }
          else say((rr && rr.msg) || '管理密码不对', 'err');
        }).catch(function () { goBtn.disabled = false; say('网络出错了，再试一次', 'err'); });
        return;
      }

      /* 8 位字母数字 → 改写次数码 */
      if (!isAlphaNum && digits.length !== 4) {
        if (R.isCodeFormat(raw)) {
          say('正在核销…');
          applyCode(raw).then(function (r) {
            if (!r || !r.ok) { say((r && r.msg) || '兑换失败'); return; }
            say('兑换成功，本次到账 ' + r.added + ' 次改写', 'ok');
            input.value = '';
            syncTargets();
            refresh();
          }).catch(function () { say('兑换失败：网络错误'); });
          return;
        }
        say('兑换码格式不对：4 位数字，或 8 位字母数字（如 ABCD-2345）', 'err');
        return;
      }
      if (isAlphaNum) {
        if (!R.isCodeFormat(raw)) { say('兑换码格式不对：4 位数字，或 8 位字母数字（如 ABCD-2345）', 'err'); return; }
        say('正在核销…');
        applyCode(raw).then(function (r) {
          if (!r || !r.ok) { say((r && r.msg) || '兑换失败'); return; }
          say('兑换成功，本次到账 ' + r.added + ' 次改写', 'ok');
          input.value = '';
          syncTargets();
          refresh();
        }).catch(function () { say('兑换失败：网络错误'); });
        return;
      }

      /* 4 位数字 → 通用码，按选中的板块核销 */
      if (digits.length !== 4) { say('兑换码格式不对：4 位数字，或 8 位字母数字（如 ABCD-2345）', 'err'); return; }
      var a = acct();
      if (!a || !a.key) { say('先登录小K账号再兑换，这样权益跟着账号走，换手机也在', 'err'); return; }
      var target = pickedTarget();
      goBtn.disabled = true;
      say('正在核销…');
      applyUniversal(digits, target).then(function (r) {
        goBtn.disabled = false;
        if (!r || !r.ok) { say((r && r.msg) || '兑换失败'); return; }
        input.value = '';
        syncTargets();
        if (target === 'proxy') {
          say('充值成功，到账 ' + (r.amount != null ? r.amount : 3) + ' 元，当前余额 ' + (r.balance != null ? r.balance : '-') + ' 元', 'ok');
        } else {
          say('兑换成功，羊毛广场 7 天有效（跟着账号走）', 'ok');
        }
        try { if (typeof window.__yzRefresh === 'function') window.__yzRefresh(); } catch (e) {}
      }).catch(function () {
        goBtn.disabled = false;
        say('兑换失败：网络错误');
      });
    });

    /* 管理员入口：密码正确后挂 30 天 admin 权益（羊毛广场 / 论文查重标准版都免费） */
    var adToggle = document.getElementById('redeemAdminToggle');
    var adBox = document.getElementById('redeemAdminBox');
    var adPass = document.getElementById('redeemAdminPass');
    var adGo = document.getElementById('redeemAdminGo');
    if (adToggle && adBox) adToggle.addEventListener('click', function () { adBox.hidden = !adBox.hidden; if (!adBox.hidden && adPass) adPass.focus(); });
    if (adGo && adPass) adGo.addEventListener('click', function () {
      var pw = String(adPass.value || '').trim();
      if (!pw) { say('请输入管理密码', 'err'); return; }
      var a = acct();
      if (!a || !a.key) { say('先登录小K账号，再验证管理密码', 'err'); return; }
      adGo.disabled = true; say('正在验证…');
      rpcCall('rpc_admin_unlock', { p_password: pw, p_token: myToken(), p_user_id: acctId() }).then(function (r) {
        adGo.disabled = false;
        if (r && r.ok) { adPass.value = ''; say('管理员已解锁（30 天）：羊毛广场完整清单、论文查重标准版都能免费用', 'ok'); }
        else say((r && r.msg) || '管理密码不对', 'err');
      }).catch(function () { adGo.disabled = false; say('网络出错了，再试一次', 'err'); });
    });

    document.getElementById('redeemPaste').addEventListener('click', function () {
      if (!navigator.clipboard || !navigator.clipboard.readText) { say('这个浏览器不让读剪贴板，手动粘贴吧'); return; }
      navigator.clipboard.readText().then(function (t) {
        var digits = String(t || '').replace(/\D/g, '');
        input.value = digits.length === 4 && !/[A-Za-z]/.test(t) ? digits : R.formatCode(t);
        syncTargets();
        say('已从剪贴板粘贴，点「兑换」');
      }).catch(function () { say('读不到剪贴板，手动粘贴吧'); });
    });

    syncTargets();
    refresh();
  }

  window.__redeem = { getQuota: getQuota, applyCode: applyCode, applyUniversal: applyUniversal, refresh: mount };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
