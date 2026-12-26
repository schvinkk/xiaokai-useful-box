/* 羊毛广场：平台主动发放的免费福利。数据走 Worker /yangmao/data（服务端解锁）：
   - 未登录：只返回分类概览（无 title/summary/url），引导登录解锁
   - 已登录：完整清单，分类/类型筛选；过期与风险条目已在服务端过滤
   合规：免费福利本身免费，解锁只用站内账号（邮箱注册），不涉及关注诱导。 */
(function () {
  var state = { data: null, cat: 'all', kind: 'all', loaded: false, err: '' };
  window.__yzData = null;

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

  function load() {
    var key = acctKey();
    var headers = key ? { Authorization: 'Bearer ' + key } : {};
    return fetch('/yangmao/data', { headers: headers }).then(function (r) { return r.json(); }).then(function (d) {
      state.data = d; state.loaded = true; state.err = '';
      window.__yzData = d;
      return d;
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
    if (!d) { body.innerHTML = '<p class="yz-loading">' + (state.err ? esc(state.err) : '正在加载羊毛数据…') + '</p>'; return; }
    if (!d.ok) { body.innerHTML = '<p class="yz-loading">' + esc(d.message || '羊毛数据加载失败，请稍后再试。') + '</p>'; return; }

    if (d.gated) {
      body.innerHTML = headHtml() +
        '<div class="yz-chips">' + catChips() + '</div>' +
        '<div class="yz-gate"><p>完整清单（标题、领取方式、直达链接）需要登录小K账号查看。<br>用邮箱注册一个账号就行，不需要手机号，也不需要关注任何公众号。</p>' +
        '<button type="button" class="pbtn solid" data-home-acct="login">登录 / 注册解锁</button></div>' +
        '<p class="yz-note">以上是分类概览。过期条目与命中红线的风险条目一律不上架。</p>';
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
    load().then(render).catch(function () {
      state.err = '网络不太好用，羊毛数据没加载出来，退出板块再进来一次试试。';
      render();
    });
  }

  window.__yzInit = init;
  window.__yzRefresh = function () { state.loaded = false; init(); };
})();