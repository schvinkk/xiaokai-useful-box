/* 会员 / 套餐 —— 支付宝 AI 网页应用收款（alipay.trade.page.pay）
   下单走 Worker /pay/create（Bearer = 站内账号 key），付款回跳 /pay/return 落在 Worker 的结果页，
   回来后本脚本用 /pay/status 主动查单兜底（没收到异步通知也能入账）。
   没配置支付宝商户参数时，卡片照常显示套餐，点击只提示「通道接入中」，不假装能付。 */
(function () {
  var PAY_BASE = "";
  var root = null;
  var S = { plans: null, scopes: null, orders: null, msg: '', msgKind: '', busy: '', loaded: false };

  function acct() { try { return JSON.parse(localStorage.getItem('xz_acct') || 'null'); } catch (e) { return null; } }
  function acctKey() { var a = acct(); return a && a.key ? String(a.key) : ''; }
  function acctId() { var a = acct(); return a && a.userId ? String(a.userId) : ''; }
  function siteTok() {
    try { if (typeof TOKEN !== 'undefined' && TOKEN) return TOKEN; } catch (e) {}
    try { return String(localStorage.getItem('xz_token') || ''); } catch (e) { return ''; }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function yuan(c) { return '¥' + (Number(c || 0) / 100).toFixed(2); }
  function ymd(s) {
    var d = s ? new Date(s) : null;
    if (!d || isNaN(d.getTime())) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function toast(msg, kind) {
    try {
      if (typeof window.showToast === 'function') return window.showToast(msg, kind);
      if (typeof window.toast === 'function') return window.toast(msg, kind);
    } catch (e) {}
    var el = document.getElementById('memberToast');
    if (el) { el.textContent = msg; el.className = 'mbr-toast on ' + (kind || ''); setTimeout(function () { el.className = 'mbr-toast'; }, 2600); }
  }

  /* 当前有没有生效中的会员（all / yangmao 都算） */
  function activeScope() {
    var list = (S.scopes && S.scopes.length) ? S.scopes : [];
    var hit = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && (list[i].scope === 'all' || list[i].scope === 'yangmao')) {
        if (!hit || String(list[i].valid_until) > String(hit.valid_until)) hit = list[i];
      }
    }
    return hit;
  }

  var SCOPE_TEXT = {
    balance: '适用：AI 中转站额度 · 论文查重扣费（都从余额出）',
    all: '适用：全站付费板块',
    yangmao: '适用：仅羊毛广场',
    promo: '适用：仅福利入口',
    paperforge: '适用：仅论文查重'
  };

  function planHtml(p) {
    var feats = (p.features || []).map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('');
    var scopeLine = SCOPE_TEXT[p.scope] ? '<span class="mbr-scope">' + esc(SCOPE_TEXT[p.scope]) + '</span>' : '';
    var per = p.scope !== 'balance' && p.per_month_cents && p.per_month_cents !== p.price_cents
      ? '<i class="mbr-per">≈ ' + yuan(p.per_month_cents) + '/月</i>' : '';
    return '<button type="button" class="mbr-plan" data-plan="' + esc(p.code) + '"' + (S.busy ? ' disabled' : '') + '>' +
      '<span class="mbr-plan-h"><b>' + esc(p.name) + '</b>' +
        (p.badge ? '<i class="mbr-badge">' + esc(p.badge) + '</i>' : '') +
        '<span class="mbr-price">' + yuan(p.price_cents) +
          (p.scope === 'balance'
            ? '<small>到账 ' + yuan(p.price_cents) + ' 余额</small>'
            : '<small>/' + esc(p.days) + ' 天</small>') + '</span>' +
      '</span>' +
      '<span class="mbr-feat"><ul>' + feats + '</ul>' + per + '</span>' + scopeLine +
      '<span class="mbr-go">' + (S.busy === p.code ? '正在跳转支付宝…' : '支付宝支付 ›') + '</span>' +
    '</button>';
  }

  function ordersHtml() {
    var list = S.orders || [];
    if (!list.length) return '';
    var rows = list.slice(0, 3).map(function (o) {
      var st = o.status === 'paid' ? '<i class="mbr-st ok">已支付</i>'
        : o.status === 'closed' ? '<i class="mbr-st">已关闭</i>'
        : o.status === 'refunded' ? '<i class="mbr-st">已退款</i>'
        : '<i class="mbr-st wait">待支付</i>';
      return '<li><span class="mbr-ord-n">' + esc(o.subject || o.plan_code) + '</span>' +
        st + '<span class="mbr-ord-p">' + yuan(o.amount_cents) + '</span></li>';
    }).join('');
    return '<div class="mbr-orders"><b>最近订单</b><ul>' + rows + '</ul>' +
      '<small>付款后权益自动到账；如果刚付完还没变，点上方套餐可重新下单，或在 1 分钟内再进来看看。</small></div>';
  }

  function render() {
    if (!root) return;
    if (!S.loaded) { root.innerHTML = '<div class="me-card plain mbr"><div class="mbr-h"><b>会员 / 套餐</b><span class="mbr-state">读取中…</span></div></div>'; return; }
    var act = activeScope();
    var state = act ? ('有效至 ' + ymd(act.valid_until)) : '未开通';
    var all = (S.plans || []);
    var topups = all.filter(function (p) { return p.scope === 'balance'; });
    var others = all.filter(function (p) { return p.scope !== 'balance'; });
    var plans = '';
    if (topups.length) plans += '<div class="mbr-group">余额充值（直接进余额，查重 / 中转站通用）</div>' + topups.map(planHtml).join('');
    if (others.length) plans += (topups.length ? '<div class="mbr-group">会员与板块</div>' : '') + others.map(planHtml).join('');
    root.innerHTML =
      '<div class="me-card plain mbr">' +
        '<div class="mbr-h"><b>会员 / 套餐</b><span class="mbr-state' + (act ? ' on' : '') + '">' + esc(state) + '</span></div>' +
        '<p class="mbr-note">支付宝付款，权益跟着账号走、换设备也在；同板块到期时间可叠加。' +
          '<br>不想花钱也可以：小程序「小K的上岸笔记」看广告免费领兑换码，<b>1 张码 = 羊毛广场 7 天</b>，或者当 <b>3 元余额</b>（中转站 / 查重都能用）。</p>' +
        '<div class="mbr-plans">' + (plans || '<p class="mbr-note">套餐还没上架。</p>') + '</div>' +
        (S.msg ? '<p class="mbr-msg ' + esc(S.msgKind) + '" role="status">' + esc(S.msg) + '</p>' : '<p class="mbr-msg" role="status"></p>') +
        ordersHtml() +
      '</div>';
    Array.prototype.forEach.call(root.querySelectorAll('.mbr-plan'), function (btn) {
      btn.onclick = function () { buy(btn.getAttribute('data-plan')); };
    });
  }

  function buy(code) {
    if (S.busy) return;
    if (!acctId() || !acctKey()) {
      S.msg = '先在上面那张身份卡里登录或注册账号，付款后权益才会记到账号名下。';
      S.msgKind = 'warn';
      render();
      return;
    }
    S.busy = code; S.msg = ''; S.msgKind = '';
    render();
    fetch(PAY_BASE + '/pay/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + acctKey() },
      body: JSON.stringify({ plan_code: code })
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (j) { return { status: res.status, j: j }; });
    }).then(function (r) {
      S.busy = '';
      var j = r.j || {};
      if (r.status === 200 && j.ok && j.pay_url) { window.location.href = j.pay_url; return; }
      if (r.status === 503 || j.code === 'PAY_NOT_CONFIGURED') {
        S.msg = '支付宝通道还在接入中（商户参数没配好），暂时先用上面那张 4 位兑换码。'; S.msgKind = 'warn';
      } else if (r.status === 401) {
        S.msg = '登录状态过期了，重新登录后再试。'; S.msgKind = 'warn';
      } else {
        S.msg = j.msg || '下单没成功，稍后再试一次。'; S.msgKind = 'err';
      }
      render();
    }, function () {
      S.busy = '';
      S.msg = '网络不通，没连上下单接口，过一会儿再试。'; S.msgKind = 'err';
      render();
    });
  }

  /* 回来后主动查单：有 pending 订单就调 /pay/status 同步一次 */
  function syncPending() {
    var list = S.orders || [];
    var pend = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].status === 'pending') { pend = list[i]; break; }
      if (list[i].status !== 'pending') break;
    }
    if (!pend || !acctKey()) return Promise.resolve();
    var age = Date.now() - new Date(pend.created_at).getTime();
    if (!(age >= 0 && age < 2 * 864e5)) return Promise.resolve();
    return fetch(PAY_BASE + '/pay/status?out_trade_no=' + encodeURIComponent(pend.out_trade_no), {
      headers: { 'Authorization': 'Bearer ' + acctKey() }
    }).then(function (res) { return res.json().catch(function () { return null; }); }).then(function (j) {
      if (j && j.ok && j.order && j.order.status === 'paid') {
        S.msg = '支付成功，权益已到账。'; S.msgKind = 'ok';
        return load(true);
      }
    }).catch(function () {});
  }

  function load(silent) {
    if (!S.loaded && !silent) render();
    return window.__rpc('rpc_plan_list', {}).then(function (r) {
      S.plans = (r && r.plans) || [];
      if (!acctId() || typeof window.__rpc !== 'function') { S.scopes = []; S.orders = []; return; }
      return window.__rpc('rpc_my_orders', { p_token: siteTok(), p_user_id: acctId(), p_limit: 3 }).then(function (o) {
        S.orders = (o && o.orders) || [];
        return window.__rpc('rpc_access_status', { p_token: siteTok(), p_user_id: acctId() }).then(function (a) {
          S.scopes = (a && a.scopes) || [];
        });
      });
    }).then(function () {
      S.loaded = true;
      render();
      return syncPending();
    }).catch(function () {
      S.loaded = true;
      S.msg = '套餐没加载出来，稍后再试。'; S.msgKind = 'err';
      render();
    });
  }

  function mount() {
    root = document.getElementById('memberCard');
    if (!root) return;
    if (!S.loaded) render();
    if (!root.getAttribute('data-ready')) {
      root.setAttribute('data-ready', '1');
      load();
    } else if (acctId()) {
      load(true);
    }
  }

  window.addEventListener('hashchange', function () {
    if (location.hash.indexOf('#/me') === 0) mount();
  });

  window.__memberMount = mount;
  window.__memberReload = function () { load(true); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
