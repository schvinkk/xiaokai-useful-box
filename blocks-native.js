/* 板块原生融合 · 宿主运行时（blocks-native.js）
   ============================================================================
   把「AI 备考（ExamBoost）」与「小K自媒体工坊（DSH MediaForge）」挂进主站同一个
   文档里——不是 iframe，没有小窗口、没有第二条滚动条、没有"点不动"。

   做法（四步，全部同源、全部失败可降级）：
     1. 取子应用的 HTML 片段（Worker 按 commit pin 回源），去掉 <script>/<link> 后
        把 DOM 节点直接 importNode 进挂载根 —— 同一份文档、同一套导航。
     2. 取 Worker 现算的 fusion.css（子应用样式已加上 `#xkb*Mount` 作用域前缀）。
     3. 取 Worker 现算的 fusion.js（已把 location.hash / /api 前缀 / 撞名 id 改掉）。
     4. 挂原生状态条：版本与 pin（板块版本 ≠ 主站版本必须看得见）、能力清单三档、
        平台规则可信度、发布七状态、知识点分页检索 —— 数据拿不到就整块隐藏，
        不报错、不阻塞。

   对外只暴露 window.__xkbBlocks：
     .open(view)   由主站 setView 调用（v==='exam' | 'mediaforge'）
     .status()     各块当前状态（调试/自检用）
     .retry(block) 失败后重试
   ========================================================================== */
(function () {
  "use strict";

  var VERSION = 1;
  if (window.__xkbBlocks && window.__xkbBlocks.version >= VERSION) return;

  /* 主站页面里已有的同名 id（与 worker/src/block-fusion.js 的清单保持一致）——
     Worker 侧已经把子应用里的撞名 id 加了前缀，这里只做兜底校验。 */
  var CFG = {
    meta: "/blocks-meta.json",
    exam: {
      mount: "xkbExamMount",
      frag: "/examboost-app/index.html",
      css: "/examboost-app/fusion.css?v=1",
      js: "/examboost-app/fusion.js?v=1",
      extra: ["/examboost-app/static/docx.js?v=4.5.0"],
      cls: "xkb-fused embed-mode",
      standalone: "/examboost-app/",
      /* 与主站撞名的 id（主站 index.html 里已有同名节点，不改名 getElementById 会先命中主站那个 → 点不动）。
         与 worker/src/block-fusion.js 的 EXAM_ID_COLLISIONS 保持一致，脚本里的引用也同前缀改过。 */
      prefix: "xkbEx-",
      collide: ["toast", "chatInput", "v-exam", "v-home"],
      title: "备考工作台"
    },
    studio: {
      mount: "xkbStudioMount",
      frag: "/mediaforge/index.html",
      css: "/mediaforge/fusion.css?v=1",
      js: "/mediaforge/fusion.js?v=1",
      extra: [],
      cls: "xkb-fused mf-embed",
      standalone: "/mediaforge/",
      prefix: "xkbSt-",
      collide: ["toast", "view-overview"],
      title: "自媒体工坊"
    }
  };

  var state = {
    exam: { status: "idle", error: "" },
    studio: { status: "idle", error: "" }
  };
  var metaCache = null;

  /* ---------------- 小工具 ---------------- */

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function short(sha) { return String(sha || "").slice(0, 7); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  /* 超时也当失败：绝不无限期挂着一个转圈。 */
  function getJSON(url, timeoutMs) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 8000) : null;
    return fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", credentials: "same-origin", signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (timer) clearTimeout(timer);
        if (!r.ok) throw new Error("http_" + r.status);
        return r.json();
      }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }
  function getText(url) {
    return fetch(url, { cache: "no-store", credentials: "same-origin" }).then(function (r) {
      if (!r.ok) throw new Error("http_" + r.status);
      return r.text();
    });
  }
  function settle(p) { return p.then(function (v) { return v; }, function () { return null; }); }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("script_failed")); };
      document.head.appendChild(s);
    });
  }
  function loadStylesheet(href) {
    return new Promise(function (resolve) {
      var existing = document.querySelector('link[data-xkb-fusion="' + href.replace(/"/g, "") + '"]');
      if (existing) { resolve(); return; }
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.setAttribute("data-xkb-fusion", href);
      link.onload = function () { resolve(); };
      link.onerror = function () { resolve(); }; /* 样式挂了一块没有的，不该阻塞 DOM */
      /* 关键：fusion.css 必须排在 blocks-native.css 前面。子应用的 embed 色板（#xkbExamMount.embed-mode{--p:青绿}）
         和我们 v12 皮肤（#xkbExamMount.xkb-fused{--p:橙红}）特异度相同（1,1,0），谁后加载谁号令；
         放在前面，v12 的纸墨橙才是最终生效的那一层。 */
      var own = document.querySelector('link[href^="blocks-native.css"]');
      if (own && own.parentNode) own.parentNode.insertBefore(link, own);
      else document.head.appendChild(link);
    });
  }

  /* ---------------- 原生状态条 ---------------- */

  function chip(text, kind, title) {
    var c = el("span", "xn-chip" + (kind ? " " + kind : ""));
    c.innerHTML = text; /* 只由本文件拼出，字符串都已 esc */
    if (title) c.title = title;
    return c;
  }

  function ensureBar(root, id) {
    var bar = document.getElementById(id);
    if (!bar) {
      bar = el("div", "xn-bar");
      bar.id = id;
      bar.hidden = true;
      /* 放在挂载根「前面」而不是里面：子应用的 CSS 有 `button{width:100%}` 这类全局规则（已被加了 #xkbExamMount 前缀），
         宿主自带的筹码/搜索面板要是长在根里就会被子应用样式带歪——放在根外面，两边各管各的。 */
      if (root.parentNode) root.parentNode.insertBefore(bar, root); else root.insertBefore(bar, root.firstChild);
    }
    return bar;
  }

  function renderExamBar(root, manifest) {
    var bar = ensureBar(root, "xnExamBar");
    clear(bar);
    var snap = (manifest && manifest.data_snapshot) || {};
    var cov = (manifest && manifest.coverage) || {};
    if (!manifest) { bar.hidden = true; return; }

    if (manifest.source_version) bar.appendChild(chip("备考 <b>v" + esc(manifest.source_version) + "</b>"));
    if (snap.total_questions) bar.appendChild(chip("题库 <b>" + Number(snap.total_questions).toLocaleString("zh-CN") + "</b> 题"));
    if (snap.k12_topics) bar.appendChild(chip("知识点 <b>" + Number(snap.k12_topics).toLocaleString("zh-CN") + "</b>"));
    if (snap.k12_dependencies) bar.appendChild(chip("先修 <b>" + Number(snap.k12_dependencies).toLocaleString("zh-CN") + "</b> 条"));
    if (cov.cells_total) {
      bar.appendChild(chip(
        "年级×学科覆盖 <b>" + esc(cov.cells_filled) + "/" + esc(cov.cells_total) + "</b> · " + esc(cov.fill_rate) + "%",
        "", "≥1 题即计为已覆盖；未覆盖维度：" + ((cov.unpopulated_dimensions || []).join(" / ") || "无")));
    }
    if (cov.chapter_cells_total) {
      bar.appendChild(chip("章节 <b>" + esc(cov.chapter_cells_filled) + "/" + esc(cov.chapter_cells_total) + "</b>"));
    }
    appendDriftChip(bar, metaCache, "examboost");
    bar.hidden = false;
  }

  /* 备考：版本清单 + 覆盖矩阵明细（都来自 pinned version_manifest.json；拿不到就整块不出） */
  function renderExamDetails(root, manifest, meta) {
    if (!manifest || document.getElementById("xnExamDetail")) return;
    var snap = manifest.data_snapshot || {}, cov = manifest.coverage || {};
    var chips = [];
    function c(t, k) { chips.push('<span class="xn-chip ' + (k || "") + '">' + t + "</span>"); }
    if (manifest.schema_version) c("清单 schema <b>" + esc(manifest.schema_version) + "</b>");
    if (manifest.taxonomy_version) c("分类法 <b>" + esc(manifest.taxonomy_version) + "</b>");
    if (manifest.api_contract_version) c("接口契约 <b>" + esc(manifest.api_contract_version) + "</b>");
    if (manifest.bank_commit) c("题库快照 <b>" + esc(short(manifest.bank_commit)) + "</b>", "", manifest.bank_commit);
    if (snap.data_sha256) c("数据指纹 <b>" + esc(String(snap.data_sha256).slice(0, 10)) + "…</b>", "", snap.data_sha256);
    if (snap.builtin_bank_questions) c("内置题库 <b>" + Number(snap.builtin_bank_questions).toLocaleString("zh-CN") + "</b> 题");
    if (snap.k12_questions) c("K12 题库 <b>" + Number(snap.k12_questions).toLocaleString("zh-CN") + "</b> 题");
    if (cov.semester_cells_total) c("学期覆盖 <b>" + esc(cov.semester_cells_filled) + "/" + esc(cov.semester_cells_total) + "</b> · " + esc(cov.semester_fill_rate) + "%");
    if (cov.chapter_fill_rate != null) c("章节覆盖 <b>" + esc(cov.chapter_fill_rate) + "%</b>");
    if (cov.zero_grade_subject_cells != null) c("尚未铺题的 年级×学科 格 <b>" + esc(cov.zero_grade_subject_cells) + "</b> 个", "plan");
    if (cov.zero_chapters != null) c("空章节 <b>" + esc(cov.zero_chapters) + "</b> 个", cov.zero_chapters ? "plan" : "ok");
    var und = (cov.unpopulated_dimensions || []);
    if (und.length) c("未覆盖维度：" + esc(und.join(" / ")), "plan", "覆盖矩阵在这里是空的，因为题库数据里没有这几个字段——不编造。");
    if (meta && meta.examboost) c("板块 pin <b>" + esc(short(meta.examboost)) + "</b>");
    if (meta && meta.bank) c("题库 pin <b>" + esc(short(meta.bank)) + "</b>");

    var d = el("details", "xn-panel");
    d.id = "xnExamDetail";
    d.innerHTML = '<summary><b>版本清单与覆盖矩阵</b><span>' + chips.length + " 项 · 机器可读契约</span></summary>" +
      '<div class="xn-results">' + chips.join("") + "</div>" +
      '<p class="xn-hint">覆盖矩阵按 学段 × 科目 的格子统计「至少 1 题」；章节 100% 只说明每章都有题，不代表题量均衡。</p>';
    var kp = document.getElementById("xnKpPanel");
    if (root.parentNode) {
      if (kp && kp.parentNode === root.parentNode) root.parentNode.insertBefore(d, kp);
      else root.parentNode.insertBefore(d, root);
    } else root.insertBefore(d, root.firstChild);
  }

  function appendDriftChip(bar, meta, key) {
    if (!meta || !meta.site || !meta[key]) return;
    if (short(meta.site) === short(meta[key])) return;
    bar.appendChild(chip(
      "板块 <b>" + esc(short(meta[key])) + "</b> ≠ 主站 <b>" + esc(meta.site) + "</b>",
      "warn",
      "两个板块与主站各自按 commit pin 独立发布，版本不一致是正常的；这里显示的是线上实际跑的提交。"));
  }

  function renderStudioBar(root, caps, rules, states) {
    var bar = ensureBar(root, "xnStudioBar");
    clear(bar);
    if (!caps && !rules && !states) { bar.hidden = true; return; }

    if (caps) {
      var list = Array.isArray(caps.entries) ? caps.entries : [];
      var av = 0, nc = 0, pl = 0;
      list.forEach(function (c) {
        var s = c && c.status;
        if (s === "automated_verified") av += 1;
        else if (s === "needs_real_credentials") nc += 1;
        else if (s === "planned") pl += 1;
      });
      if (list.length) {
        var rate = Math.round((av / list.length) * 1000) / 10;
        bar.appendChild(chip("可自动化验证 <b>" + av + "/" + list.length + "</b> · " + rate + "%", "ok"));
        if (nc) bar.appendChild(chip("需真实凭据 <b>" + nc + "</b>", "warn", "这些能力要真的账号/密钥跑通才算数，当前没有替代验证"));
        if (pl) bar.appendChild(chip("仅计划 <b>" + pl + "</b>", "plan", "还没做，只是规划"));
      }
    }
    if (rules && Array.isArray(rules.platforms)) {
      var trusted = rules.platforms.filter(function (p) { return p && p.trusted === true && p.needs_verification !== true; });
      var pending = rules.platforms.filter(function (p) { return !(p && p.trusted === true && p.needs_verification !== true); });
      bar.appendChild(chip("平台规则已核验 <b>" + trusted.length + "/" + rules.platforms.length + "</b>",
        trusted.length ? "ok" : "warn",
        "只有拿到官方文档的才标已核验：" + trusted.map(function (p) { return p.label || p.id; }).join("、")));
      if (pending.length) {
        bar.appendChild(chip("待核验 <b>" + pending.length + "</b>（超限只提示不拦截）", "",
          pending.map(function (p) { return p.label || p.id; }).join("、") + " 未取得现行官方数值文档，不编造上限"));
      }
    }
    if (states && Array.isArray(states.states) && states.states.length) {
      var unknown = null;
      for (var i = 0; i < states.states.length; i++) if (states.states[i].id === "unknown_outcome") unknown = states.states[i];
      bar.appendChild(chip("发布状态 <b>" + states.states.length + "</b> 态"));
      if (unknown) {
        bar.appendChild(chip(
          "unknown_outcome：去平台核对，不要重复提交",
          unknown.retry_allowed === false ? "danger" : "warn",
          "发布结果未知时重投会造成重复发布。状态机当前" + (unknown.retry_allowed === false ? "已禁止自动重投。" : "没禁止重投——需人工核对。")));
      }
    }
    appendDriftChip(bar, metaCache, "mediaforge");
    bar.hidden = false;
  }

  /* ---------------- 备考：原生知识点检索（/api/knowledge/search 真分页） ---------------- */

  function renderKpSearch(root) {
    if (document.getElementById("xnKpPanel")) return;
    var panel = el("details", "xn-panel xn-kp-panel");
    panel.id = "xnKpPanel";
    panel.innerHTML =
      '<summary><b>按知识点找题</b><span>4,000+ 个知识点 · 关键词分页检索</span></summary>' +
      '<p class="xn-hint">输入关键词翻知识点，点一下直接带着它去「练 / 组卷」；没有命中会给可放宽的学科 / 阶段。</p>' +
      '<form class="xn-search" id="xnKpForm" novalidate>' +
        '<input id="xnKpQ" type="search" autocomplete="off" placeholder="例如：一元一次方程、分数乘法、光合作用" aria-label="搜索知识点">' +
        '<button type="submit" id="xnKpGo">搜索</button>' +
        '<button type="button" class="ghost" id="xnKpClear">清空</button>' +
      '</form>' +
      '<div class="xn-results" id="xnKpResults" hidden></div>' +
      '<div class="xn-more" id="xnKpMore" hidden><span id="xnKpStat"></span><button type="button" class="ghost" id="xnKpNext">加载更多</button></div>';
    /* 插在状态条后面、挂载根前面（和状态条同属宿主，不吃子应用的 CSS） */
    if (root.parentNode) root.parentNode.insertBefore(panel, root);
    else root.insertBefore(panel, root.firstChild);

    var form = panel.querySelector("#xnKpForm");
    var input = panel.querySelector("#xnKpQ");
    var results = panel.querySelector("#xnKpResults");
    var more = panel.querySelector("#xnKpMore");
    var stat = panel.querySelector("#xnKpStat");
    var next = panel.querySelector("#xnKpNext");
    var st = { offset: 0, limit: 20, loading: false };

    function kpItem(it) {
      var b = el("button", "xn-kp");
      b.type = "button";
      b.innerHTML = esc(it.knowledge) + ' <i>' + esc(it.count) + ' 题</i>';
      b.title = "点一下＝把这个知识点带进「练 / 组卷」的筛选";
      b.addEventListener("click", function () {
        /* 首选子应用自己的知识点关键词框（它会把 /api/knowledge/search 的结果填进下拉）；
           没有这个框就退回直接选中已存在的 option。两条都走不通就什么也不做，不报错。 */
        var kw = document.getElementById("fKnowledgeKw");
        if (kw) {
          kw.value = it.knowledge;
          kw.dispatchEvent(new Event("input", { bubbles: true }));
          kw.dispatchEvent(new Event("change", { bubbles: true }));
          if (kw.scrollIntoView) kw.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        var sel = document.getElementById("fKnowledge");
        if (!sel) return;
        var hit = Array.prototype.slice.call(sel.options).filter(function (o) { return o.value === it.knowledge; })[0];
        if (hit) {
          sel.value = it.knowledge;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          if (sel.scrollIntoView) sel.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });
      return b;
    }

    function paint(res, append) {
      if (!append) clear(results);
      var items = res.items || [];
      if (!items.length && !append) {
        var hint = (res.suggestions && res.suggestions.alias_hint) || "没有匹配的知识点，换个关键词试试。";
        results.appendChild(el("span", "xn-empty", hint));
        var sug = (res.suggestions && res.suggestions.subjects) || [];
        if (sug.length) results.appendChild(el("span", "xn-empty", "　可放宽范围：" + sug.slice(0, 6).join("、")));
        results.hidden = false;
        more.hidden = true;
        return;
      }
      items.forEach(function (it) { results.appendChild(kpItem(it)); });
      results.hidden = false;
      more.hidden = false;
      stat.textContent = "已显示 " + results.querySelectorAll(".xn-kp").length + " / 共 " + res.total + " 个知识点";
      next.hidden = !res.has_more;
    }

    function query(reset) {
      if (st.loading) return;
      var q = (input.value || "").trim();
      if (!q) { results.hidden = true; more.hidden = true; return; }
      st.loading = true;
      var offset = reset ? 0 : st.offset;
      var url = "/api/knowledge/search?q=" + encodeURIComponent(q) + "&limit=" + st.limit + "&offset=" + offset;
      getJSON(url)
        .then(function (res) {
          st.offset = offset + st.limit;
          paint(res, !reset);
        })
        .catch(function () {
          if (!reset) return;
          clear(results);
          results.appendChild(el("span", "xn-empty", "知识点检索暂时不可用（接口没回应）。板块里「练 / 组卷」按章节筛选不受影响。"));
          results.hidden = false;
          more.hidden = true;
        })
        .then(function () { st.loading = false; });
    }

    form.addEventListener("submit", function (e) { e.preventDefault(); query(true); });
    panel.querySelector("#xnKpClear").addEventListener("click", function () {
      input.value = ""; clear(results); results.hidden = true; more.hidden = true;
    });
    next.addEventListener("click", function () { query(false); });
  }

  /* ---------------- 挂载 ---------------- */

  function setStatus(block, status) { state[block].status = status; }

  function showFallback(root, block, message) {
    var old = root.querySelector(".xn-fallback");
    if (old) old.remove();
    var box = el("div", "xn-fallback");
    box.innerHTML =
      "<b>" + esc(CFG[block].title) + "没加载出来</b>" +
      "<p>" + esc(message || "多半是网络抖动或上游仓库暂时连不上，不是你操作的问题。") + "</p>" +
      '<div class="xn-acts"><button type="button" class="xn-btn solid" data-xkb-retry="' + block + '">重试</button>' +
      '<a class="xn-btn" href="' + CFG[block].standalone + '" target="_blank" rel="noopener">新窗口打开 ↗</a></div>';
    root.appendChild(box);
    box.querySelector("[data-xkb-retry]").addEventListener("click", function () { retry(block); });
    setStatus(block, "error");
  }

  /* github.io 只是静态镜像，没有 Worker：原生挂载要同源接口，镜像上直接把人送到主站的同一板块。 */
  var IS_MIRROR = location.hostname === "schvinkk.github.io";
  var MAIN = "https://xiaokai-useful-box.us.ci";

  function mirrorCard(root, block) {
    var old = root.querySelector(".xn-fallback");
    if (old) old.remove();
    var hash = block === "exam" ? "#/exam" : "#/mediaforge";
    var box = el("div", "xn-fallback");
    box.innerHTML =
      "<b>" + esc(CFG[block].title) + "在主站</b>" +
      "<p>这里是 GitHub Pages 镜像，没有后端接口；板块要靠 Worker 现算样式和拉数据，所以镜像上不挂载。点一下到主站就是同一个界面。</p>" +
      '<div class="xn-acts"><a class="xn-btn solid" href="' + MAIN + "/" + hash + '">去主站打开 ↗</a>' +
      '<a class="xn-btn" href="' + CFG[block].standalone + '" target="_blank" rel="noopener">独立页 ↗</a></div>';
    root.appendChild(box);
    setStatus(block, "mirror");
  }

  function mount(block) {
    var cfg = CFG[block];
    var root = document.getElementById(cfg.mount);
    if (!root) return Promise.resolve();
    if (IS_MIRROR) { mirrorCard(root, block); return Promise.resolve(); }

    var prev = root.querySelector(".xn-loading");
    if (prev) prev.remove();
    var loading = el("div", "xn-loading");
    loading.innerHTML = "<i></i><span>正在载入" + esc(cfg.title) + "…</span>";
    root.insertBefore(loading, root.firstChild);

    /* 两个板块都要登录主站账号（账号 key 在 localStorage 的 xz_acct，和 iframe 时代同一套）：
       子应用的数据层是 fail-closed 的——没 key 连题单都拿不到，与其让人看一堆「请先登录」的报错，不如先出登录墙。 */
    if (!accountKey()) {
      loading.remove();
      root.appendChild(gateCard(root, block));
      setStatus(block, "gate");
      return Promise.resolve();
    }

    viewOnce(block, cfg.extra).catch(function () { /* 可选依赖失败不致命（docx 导出用） */ });
    if (block === "exam") window.EXAMBOOST_SUPABASE_DATA_ENABLED = true;

    return loadStylesheet(cfg.css)
      .then(function () {
        return Promise.all([
          getText(cfg.frag),
          settle(getJSON(CFG.meta)),
          block === "exam" ? settle(getJSON("/examboost-app/version_manifest.json")) : Promise.resolve(null)
        ]);
      })
      .then(function (arr) {
        var html = arr[0];
        metaCache = arr[1];
        var manifest = arr[2];
        var doc = new DOMParser().parseFromString(html, "text/html");
        /* 撞名 id 改名：主站已有 #toast / #chatInput / #v-exam / #v-home / #view-overview，
           不改名子应用拿到的是主站节点（就是 iframe 时代"点不动"的根源之一）。fusion.js 里的引用已同前缀改好。 */
        Array.prototype.forEach.call(doc.body.querySelectorAll("[id]"), function (n) {
          if (cfg.collide.indexOf(n.id) >= 0) n.id = cfg.prefix + n.id;
        });
        var moved = 0;
        Array.prototype.forEach.call(doc.body.children, function (node) {
          /* 子应用的 <script>/<link> 一律不搬：脚本走 fusion.js（已打补丁），样式走 fusion.css（已加作用域） */
          if (node.tagName === "SCRIPT" || node.tagName === "LINK" || node.tagName === "STYLE") return;
          root.appendChild(document.importNode(node, true));
          moved += 1;
        });
        if (!moved) throw new Error("empty_fragment");
        /* 备考的 embed 形态靠 ?embed=1 触发：把 .botnav 挪到 <main> 前面改成顶部横向胶囊。
           原生挂载时 location.search 不是 embed=1，子应用的这段 JS 没跑，这里补上同一件事。
           （.botnav 的基础样式是 position:fixed 贴视口底部——不挪就会压在主站底栏上、还带负偏移） */
        if (block === "exam") {
          var bn = root.querySelector(".botnav"), mn = root.querySelector("main");
          if (bn && mn && mn.parentNode === root) root.insertBefore(bn, mn);
        }
        root.classList.add("xkb-fused");
        cfg.cls.split(" ").forEach(function (c) { if (c) root.classList.add(c); });
        /* 原生状态条 / 检索面板插在子应用 DOM 之前，视觉上在板块顶部 */
        if (block === "exam") {
          renderExamBar(root, manifest);
          renderKpSearch(root);
          renderExamDetails(root, manifest, metaCache);
        } else {
          renderStudioBar(root, null, null, null);
        }
        return loadScript(cfg.js).then(function () { loadedOnce[block] = "js"; });
      })
      .then(function () {
        loading.remove();
        setStatus(block, "ready");
        if (block === "studio") enrichStudio(root);
        return null;
      })
      .catch(function (err) {
        loading.remove();
        root.classList.remove("xkb-fused");
        /* 清掉半截 DOM，免得留一堆点不动的空壳；挂在根外面的状态条/检索面板也一起撤掉 */
        Array.prototype.slice.call(root.children).forEach(function (n) { n.remove(); });
        ["xnExamBar", "xnKpPanel", "xnExamDetail", "xnStudioBar", "xnStudioDetail"].forEach(function (id) {
          var n = document.getElementById(id);
          if (n && n.parentNode === root.parentNode) n.remove();
        });
        var msg = "加载没有成功（多半是网络抖动或上游仓库暂时连不上）。";
        var m = String((err && err.message) || "");
        if (m.indexOf("fusion") >= 0 || m.indexOf("http_502") === 0) msg = "上游刚更新过、适配层没对上，或脚本被截断了；已安全停用，没有显示半残界面。";
        showFallback(root, block, msg);
        return null;
      });
  }

  var loadedOnce = {};
  function viewOnce(key, urls) {
    if (loadedOnce[key]) return Promise.resolve();
    loadedOnce[key] = true;
    var chain = Promise.resolve();
    (urls || []).forEach(function (u) { chain = chain.then(function () { return loadScript(u); }); });
    return chain;
  }

  function accountKey() {
    try {
      var a = JSON.parse(localStorage.getItem("xz_acct") || "null");
      return a && typeof a.key === "string" ? a.key : "";
    } catch (e) { return ""; }
  }

  function gateCard(root, block) {
    var old = root.querySelector(".xn-fallback");
    if (old) old.remove();
    var box = el("div", "xn-fallback");
    box.innerHTML =
      "<b>先登录主站账号</b>" +
      "<p>" + esc(CFG[block].title) + "和 AI 中转站共用同一个主站账号；登录后这里直接就是工作台，不用再单独注册。</p>" +
      '<div class="xn-acts"><button type="button" class="xn-btn solid" data-go="#/me">去登录</button>' +
      '<a class="xn-btn" href="' + CFG[block].standalone + '" target="_blank" rel="noopener">独立页 ↗</a></div>';
    return box;
  }

  /* 工坊挂上之后再去取三份能力/规则/状态 JSON（拿不到就只留空条，不报错） */
  function enrichStudio(root) {
    Promise.all([
      settle(getJSON("/mediaforge/api/capabilities")),
      settle(getJSON("/mediaforge/api/platform-rules")),
      settle(getJSON("/mediaforge/api/publish-states"))
    ]).then(function (r) {
      renderStudioBar(root, r[0], r[1], r[2]);
      renderStudioDetails(root, r[0], r[1], r[2]);
    });
  }

  function safeUrl(u) { return /^https:\/\//.test(String(u || "")) ? String(u) : ""; }

  function renderStudioDetails(root, caps, rules, states) {
    if (!rules && !states) return;
    if (document.getElementById("xnStudioDetail")) return;
    var d = el("details", "xn-panel");
    d.id = "xnStudioDetail";
    var sum = el("summary");
    sum.innerHTML = "<b>平台规则与发布状态明细</b><span>" +
      (rules && rules.total ? "已核验 " + (rules.trusted || []).length + "/" + rules.total + " · " : "") +
      (states && states.states ? states.states.length + " 个发布状态" : "") + "</span>";
    d.appendChild(sum);
    var html = "";
    if (rules && Array.isArray(rules.platforms)) {
      html += '<p style="margin-top:8px"><b>平台规则（可信度分级）</b></p><div class="xn-results">';
      rules.platforms.forEach(function (p) {
        var ok = p && p.trusted === true && p.needs_verification !== true;
        var link = safeUrl(p && p.source_url);
        html += '<span class="xn-chip ' + (ok ? "ok" : "plan") + '">' + (ok ? "✓ " : "… ") + esc(p.label || p.id) +
          (ok && link ? ' <a href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">官方文档</a>' : "") +
          (ok ? "" : "（待核验，超限只提示）") + "</span>";
      });
      html += "</div>";
      html += '<p style="margin-top:8px">没有拿到现行官方数值文档的平台一律保持「待核验」，不编造上限；命中上限时只出提示，不拦截发布。</p>';
    }
    if (states && Array.isArray(states.states)) {
      html += '<p style="margin-top:10px"><b>发布状态机（' + states.states.length + " 态）</b></p><div class=\"xn-results\">";
      states.states.forEach(function (s) {
        var danger = s.id === "unknown_outcome";
        html += '<span class="xn-chip ' + (danger ? "danger" : (s.terminal ? "plan" : "")) + '">' + esc(s.label || s.id) +
          (danger ? " · 不可重投" : "") + "</span>";
      });
      html += "</div>";
      html += '<p style="margin-top:8px">unknown_outcome = 已经发出请求但没拿到确切回执：去平台后台核对后再决定，不要重复提交。</p>';
    }
    d.insertAdjacentHTML("beforeend", html);
    if (root.parentNode) root.parentNode.insertBefore(d, root);
    else root.insertBefore(d, root.firstChild);
  }

  function retry(block) {
    var root = document.getElementById(CFG[block].mount);
    if (!root) return;
    /* 子应用的 app.js 已经在本页执行过就不能"再执行一次"（顶层 const/let 会二次声明报错），
       这种时候整页重载最干净；没执行过则清空挂载根重新来一遍。 */
    if (loadedOnce[block] === "js") { location.reload(); return; }
    clear(root);
    root.className = "xkb-mount";
    state[block] = { status: "idle", error: "" };
    loadedOnce[block] = false;
    mount(block);
  }

  var openTimes = { exam: 0, studio: 0 };
  function open(view) {
    var block = view === "exam" ? "exam" : (view === "mediaforge" ? "studio" : null);
    if (!block) return;
    openTimes[block] += 1;
    if (state[block].status === "idle") { mount(block); return; }
    if (state[block].status === "gate" && accountKey()) {
      // 登录完成后回到板块：把登录墙换成真实界面
      var root = document.getElementById(CFG[block].mount);
      if (root) { clear(root); root.className = "xkb-mount"; state[block] = { status: "idle", error: "" }; mount(block); }
    }
  }

  /* 账号变化时由主站调用（登录/退出后）：登录墙 → 立即挂上；已挂载但退出了 → 出登录墙提示 */
  function refreshAuth() {
    ["exam", "studio"].forEach(function (block) {
      var root = document.getElementById(CFG[block].mount);
      if (!root) return;
      var authed = !!accountKey();
      if (state[block].status === "gate" && authed) {
        clear(root); root.className = "xkb-mount"; state[block] = { status: "idle", error: "" }; mount(block);
      } else if (state[block].status === "ready" && !authed) {
        var note = el("div", "xn-fallback");
        note.innerHTML = "<b>已退出登录</b><p>重新登录主站账号后，" + esc(CFG[block].title) + "的数据才会跟着账号走。</p>" +
          '<div class="xn-acts"><button type="button" class="xn-btn solid" data-go="#/me">去登录</button></div>';
        note.setAttribute("data-xkb-logout", block);
        root.insertBefore(note, root.firstChild);
      } else if (state[block].status === "ready" && authed) {
        var old = root.querySelector('[data-xkb-logout="' + block + '"]');
        if (old) old.remove();
      }
    });
  }

  window.__xkbBlocks = {
    version: VERSION,
    open: open,
    retry: retry,
    refreshAuth: refreshAuth,
    status: function () {
      return { exam: state.exam.status, studio: state.studio.status, meta: metaCache, opens: openTimes, mirror: IS_MIRROR };
    }
  };

  /* 深链直达（#/exam、#/mediaforge）：blocks-native.js 在 body 末尾，main 的内联脚本可能已经先跑过 setView，
     这里补一次 open，保证刷新后直接落在板块上不会空白。 */
  function selfOpen() {
    var h = String(location.hash || "").replace(/^#\/?/, "").split("?")[0];
    if (h === "exam" || h === "mediaforge") open(h);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", selfOpen);
  else selfOpen();
})();
