/* 羊毛广场：平台主动发放的免费福利。数据走 Worker /yangmao/data（服务端解锁）：
   - 未登录：只返回分类概览（无 title/summary/url），引导登录解锁
   - 已登录：完整清单，分类/类型筛选；过期与风险条目已在服务端过滤
   合规：免费福利本身免费，解锁只用站内账号（邮箱注册），不涉及关注诱导。 */
(function () {
  var state = { data: null, cat: 'all', kind: 'all', loaded: false, err: '', access: null };
  window.__yzData = null;

  function acctInfo(){
    try { return JSON.parse(localStorage.getItem('xz_acct') || 'null'); } catch(e){ return null; }
  }
  function siteToken(){
    try {
      if (typeof TOKEN !== 'undefined' && TOKEN) return TOKEN;
      return String(localStorage.getItem('xz_token') || '');
    } catch(e){ return ''; }
  }
  /* 查账号有没有生效中的羊毛广场兑换码（7 天内）。access: null 未查 / {ok:true,until} / {ok:false,need:'code'|'login'} */
  function checkAccess(){
    var a = acctInfo();
    if (!a || !a.userId) { state.access = { ok:false, need:'login' }; return Promise.resolve(state.access); }
    if (typeof window.__rpc !== 'function') { state.access = { ok:true }; return Promise.resolve(state.access); }
    if (!siteToken()) { state.access = { ok:false, need:'code' }; return Promise.resolve(state.access); }
    return window.__rpc('rpc_access_status', { p_token: siteToken(), p_user_id: String(a.userId) })
      .then(function(r){
        var sc = (r && r.scopes) || [];
        var hit = null;
        for (var i=0;i<sc.length;i++){ if (sc[i] && (sc[i].scope === 'yangmao' || sc[i].scope === 'all' || sc[i].scope === 'admin')) hit = sc[i]; }
        state.access = hit ? { ok:true, until: hit.valid_until } : { ok:false, need:'code' };
        return state.access;
      })
      .catch(function(){ state.access = { ok:false, need:'code' }; return state.access; });
  }

  var KIND_LABEL = { free: '免费', trial: '体验', low_price: '低价' };
  var KIND_CLASS = { free: 'yz-kind-free', trial: 'yz-kind-trial', low_price: 'yz-kind-low_price' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function acctKey() {
    try {
      var a = JSON.parse(localStorage.getItem('xz_acct') || 'null');
      return a && typeof a.key === 'string' ? a.key : '';
    } catch (e) { return ''; }
  }

  /* 上次成功的数据留一份在本机：Worker 拉 GitHub 的 deals.json 偶尔会超时，
     这时先拿旧数据顶上，总比甩一句「退出再进来」强。 */
  var CACHE_KEY = 'xz_yz_cache';
  function readCache() {
    try {
      var o = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      return (o && o.d && (Date.now() - o.t) < 864e5) ? o.d : null;
    } catch (e) { return null; }
  }
  function writeCache(d) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), d: d })); } catch (e) {}
  }

  function load(tries) {
    tries = tries || 0;
    var key = acctKey();
    var headers = key ? { Authorization: 'Bearer ' + key } : {};
    return fetch(((window.SITE_CONFIG && window.SITE_CONFIG.BASE) || '') + '/yangmao/data', { headers: headers, cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (d) {
        if (!d || typeof d !== 'object') throw new Error('返回内容不是 JSON');
        if (d.ok === false) throw new Error(d.message || '服务端返回失败');
        state.data = d; state.loaded = true; state.err = ''; state.stale = false;
        window.__yzData = d;
        writeCache(d);
        return d;
      })
      .catch(function (e) {
        /* 自动重试两次，间隔 0.6s / 1.3s —— 掉线多半是 Worker 那一跳超时 */
        if (tries < 2) {
          return new Promise(function (res) { setTimeout(res, 600 + tries * 700); })
            .then(function () { return load(tries + 1); });
        }
        var c = readCache();
        if (c) {
          state.data = c; state.loaded = true; state.err = ''; state.stale = true;
          window.__yzData = c;
          return c;
        }
        throw e;
      });
  }

  function headHtml() {
    var d = state.data;
    return '<div class="yz-stats"><span class="yz-chip on">' + d.live_count + ' 条有效福利</span>' +
      (d.generated_at ? '<span class="yz-chip">数据更新 ' + esc(d.generated_at) + '</span>' : '') + '</div>';
  }

  function catChips() {
    var d = state.data;
    var cats = Object.keys(d.categories || {}).sort(function (a, b) { return d.categories[b] - d.categories[a]; });
    var html = '<button type="button" class="yz-chip' + (state.cat === 'all' ? ' on' : '') + '" data-cat="all">全部<span class="n">' + d.live_count + '</span></button>';
    cats.forEach(function (c) {
      html += '<button type="button" class="yz-chip' + (state.cat === c ? ' on' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '<span class="n">' + d.categories[c] + '</span></button>';
    });
    return html;
  }

  function kindChips() {
    var d = state.data;
    var html = '<button type="button" class="yz-chip' + (state.kind === 'all' ? ' on' : '') + '" data-kind="all">全部类型</button>';
    ['free', 'trial', 'low_price'].forEach(function (k) {
      var n = (d.kinds || {})[k] || 0;
      if (!n) return;
      html += '<button type="button" class="yz-chip' + (state.kind === k ? ' on' : '') + '" data-kind="' + k + '">' + KIND_LABEL[k] + '<span class="n">' + n + '</span></button>';
    });
    return html;
  }

  function cardHtml(i) {
    var kind = '<span class="yz-badge ' + (KIND_CLASS[i.kind] || 'yz-kind-free') + '">' + (KIND_LABEL[i.kind] || esc(i.kind)) + '</span>';
    var dl = i.deadline ? '<span class="yz-badge yz-badge-dl">截止 ' + esc(String(i.deadline).slice(0, 16)) + '</span>' : '';
    var videoNote = i.category === '影视专区' ? '<div class="yz-video-note">平台免费专区，部分带广告解锁，以播放页权益标识为准。</div>' : '';
    return '<article class="yz-card">' +
      '<div class="yz-badges">' + kind + '<span class="yz-badge yz-badge-cat">' + esc(i.category) + '</span><span class="yz-badge yz-badge-src">' + esc(i.source) + '</span>' + dl + '</div>' +
      '<b class="yz-title">' + esc(i.title) + '</b>' +
      '<p class="yz-summary">' + esc(i.summary) + '</p>' +
      videoNote +
      '<div class="yz-foot"><span class="yz-time">抓取于 ' + esc(String(i.crawled_at || '').slice(0, 10)) + '</span>' +
      '<a class="yz-link" href="' + esc(i.url) + '" target="_blank" rel="noopener nofollow">看原文 ↗</a></div>' +
      '</article>';
  }

  function render() {
    var body = document.getElementById('yzBody');
    if (!body) return;
    var d = state.data;
    if (!d) {
      body.innerHTML = '<div class="yz-fail"><p>' + esc(state.err || '正在加载羊毛数据…') + '</p>' +
        (state.err ? '<button type="button" class="yz-retry">重新加载</button>' : '') + '</div>';
      var rb = body.querySelector('.yz-retry');
      if (rb) rb.onclick = function () { window.__yzRefresh(); };
      return;
    }
    if (!d.ok) {
      body.innerHTML = '<div class="yz-fail"><p>' + esc(d.message || '羊毛数据加载失败，请稍后再试。') + '</p>' +
        '<button type="button" class="yz-retry">重新加载</button></div>';
      var rb2 = body.querySelector('.yz-retry');
      if (rb2) rb2.onclick = function () { window.__yzRefresh(); };
      return;
    }

    /* 服务端已经判定「登录了但没兑换码/会员」时给的是 need:'code'，走下面 4 位码闸门 */
    if (d.gated && d.need !== 'code') {
      body.innerHTML = headHtml() +
        '<div class="yz-chips">' + catChips() + '</div>' +
        '<div class="yz-gate"><p>完整清单（标题、领取方式、直达链接）需要登录小K账号查看。<br>用邮箱注册一个账号就行，不需要手机号，也不需要关注任何公众号。</p>' +
        '<button type="button" class="pbtn solid" data-home-acct="login">登录 / 注册解锁</button></div>' +
        '<p class="yz-note">以上是分类概览。过期条目与命中红线的风险条目一律不上架。</p>';
      return;
    }

    /* 已登录、但还没有生效中的兑换码（或已过期）→ 4 位码闸门 */
    if (d.need === 'code' || (state.access && state.access.ok === false)) {
      body.innerHTML = headHtml() + '<div class="yz-chips">' + catChips() + '</div>' +
        '<div class="yz-gate yz-codegate">' +
          '<p>完整清单要一张 <b>4 位兑换码</b>。<br>在小程序「小K的上岸笔记」里看广告或用 K 币免费换一个，回来输入就行。<b>一张码 7 天有效</b>，期间随便看。</p>' +
          '<div class="yz-code-row">' +
            '<input class="inp" id="yzCodeInput" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="32" placeholder="4 位兑换码 / 管理密码" aria-label="4位兑换码或管理密码">' +
            '<button type="button" class="pbtn solid" id="yzCodeGo">兑换解锁</button>' +
          '</div>' +
          '<button type="button" class="yz-admin-link" id="yzAdminToggle">管理员入口</button>' +
          '<div class="yz-admin-box" id="yzAdminBox" hidden>' +
            '<input class="inp" id="yzAdminPass" type="password" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="管理密码" aria-label="管理密码">' +
            '<button type="button" class="pbtn" id="yzAdminGo">验证</button>' +
          '</div>' +
          '<p class="yz-code-msg" id="yzCodeMsg" role="status"></p>' +
        '</div>' +
        '<p class="yz-note">兑换记录跟着账号走，换手机登录同一账号也有效。</p>' +
        '<p class="yz-note yz-buy">没有兑换码？<a href="#/me">去「我的」开通会员 ›</a></p>';
      var codeGo = document.getElementById('yzCodeGo');
      var codeInp = document.getElementById('yzCodeInput');
      var codeMsg = document.getElementById('yzCodeMsg');
      var adToggle = document.getElementById('yzAdminToggle');
      var adBox = document.getElementById('yzAdminBox');
      var adPass = document.getElementById('yzAdminPass');
      var adGo = document.getElementById('yzAdminGo');
      if (adToggle && adBox) adToggle.onclick = function(){ adBox.hidden = !adBox.hidden; if (!adBox.hidden && adPass) adPass.focus(); };
      if (adGo && adPass) adGo.onclick = function(){
        var pw = String(adPass.value || '').trim();
        if (!pw) { codeMsg.textContent = '请输入管理密码'; return; }
        adGo.disabled = true; codeMsg.textContent = '正在验证…';
        window.__rpc('rpc_admin_unlock', {
          p_password: pw, p_token: siteToken(), p_user_id: String((acctInfo() || {}).userId || '')
        }).then(function(r){
          adGo.disabled = false;
          if (r && r.ok) {
            codeMsg.textContent = '管理员已解锁（30 天），直接看完整清单';
            adPass.value = '';
            checkAccess().then(function(){ window.__yzRefresh(); });
          } else {
            codeMsg.textContent = (r && r.msg) || '管理密码不对';
          }
        }).catch(function(){ adGo.disabled = false; codeMsg.textContent = '网络出错了，再试一次'; });
      };
      if (codeGo && codeInp) codeGo.onclick = function(){
        var raw = String(codeInp.value || '').trim();
        /* 带字母（≥6 位）= 管理员密码，直接走解锁，不用先点「管理员入口」 */
        if (/[A-Za-z]/.test(raw) && raw.length >= 6) {
          codeGo.disabled = true; codeMsg.textContent = '正在验证管理密码…';
          window.__rpc('rpc_admin_unlock', {
            p_password: raw, p_token: siteToken(), p_user_id: String((acctInfo() || {}).userId || '')
          }).then(function(r){
            codeGo.disabled = false;
            if (r && r.ok) { codeInp.value = ''; codeMsg.textContent = '管理员已解锁，完整清单直接看'; checkAccess().then(function(){ window.__yzRefresh(); }); }
            else codeMsg.textContent = (r && r.msg) || '管理密码不对';
          }).catch(function(){ codeGo.disabled = false; codeMsg.textContent = '网络出错了，再试一次'; });
          return;
        }
        var v = String(raw).replace(/\D/g, '').slice(0, 4);
        if (v.length !== 4) { codeMsg.textContent = '请输入 4 位数字兑换码（管理员请直接填管理密码）'; return; }
        codeGo.disabled = true; codeMsg.textContent = '兑换中…';
        window.__rpc('rpc_access_redeem', {
          p_code: v, p_token: siteToken(),
          p_user_id: String((acctInfo() || {}).userId || ''), p_scope: 'yangmao'
        }).then(function(r){
          if (r && r.ok) {
            codeMsg.textContent = '兑换成功，7 天有效';
            checkAccess().then(function(){ window.__yzRefresh(); });
          } else {
            codeMsg.textContent = (r && r.msg) || '兑换失败';
            codeGo.disabled = false;
          }
        }).catch(function(){ codeMsg.textContent = '网络出错了，再试一次'; codeGo.disabled = false; });
      };
      return;
    }

    var items = (d.items || []).filter(function (i) {
      if (state.cat !== 'all' && i.category !== state.cat) return false;
      if (state.kind !== 'all' && i.kind !== state.kind) return false;
      return true;
    });
    items.sort(function (a, b) {
      var ad = a.deadline || '9999-99-99', bd = b.deadline || '9999-99-99';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return String(b.published_at || '').localeCompare(String(a.published_at || ''));
    });

    var list = items.length
      ? '<div class="yz-grid">' + items.map(cardHtml).join('') + '</div>'
      : '<p class="yz-empty">这个分类下暂时没有福利，换个筛选试试。</p>';
    body.innerHTML = headHtml() +
      '<div class="yz-chips">' + catChips() + '</div>' +
      '<div class="yz-chips yz-chips-kinds">' + kindChips() + '</div>' + list;

    Array.prototype.forEach.call(body.querySelectorAll('.yz-chip[data-cat]'), function (el) {
      el.onclick = function () { state.cat = el.getAttribute('data-cat'); render(); };
    });
    Array.prototype.forEach.call(body.querySelectorAll('.yz-chip[data-kind]'), function (el) {
      el.onclick = function () { state.kind = el.getAttribute('data-kind'); render(); };
    });
  }

  function init() {
    render();
    if (state.loaded) return;
    load().then(function () {
      return checkAccess();
    }).then(function () {
      render();
      if (state.stale) {
        var st = document.querySelector('#yzBody .yz-stats');
        if (st) st.insertAdjacentHTML('beforeend', '<span class="yz-chip yz-stale">更新失败，显示上次的数据</span>');
      }
    }).catch(function (e) {
      state.err = '羊毛数据没加载出来，可能是服务那一跳超时了。' + (e && e.message ? '（' + e.message + '）' : '');
      render();
    });
  }

  window.__yzInit = init;
  window.__yzRefresh = function () { state.loaded = false; init(); };
})();