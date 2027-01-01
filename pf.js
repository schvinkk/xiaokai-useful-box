/* 论文查重 · 原生板块脚本（PaperForge Web Engine，无 iframe）
   设计：
   - 检测在浏览器本地跑（/pf/engine/*.js 由 Worker 从 paperforge 仓库固定 commit 取），原文不上传；
   - 项目库与检测记录走站内账号（acct.key → Supabase RPC rpc_pf_*），不用另注册；
   - 未登录也能做本地检测，只是不能存库/存记录。 */
(function () {
  "use strict";

  var MAX_BYTES = 30 * 1024 * 1024;
  var ENGINE_URL = window.PF_ENGINE_URL || "/pf/engine/index.js";
  var st = {
    mounted: false,
    view: "check",
    eng: null,
    engError: "",
    files: [],          // 待检测：{name, text}
    lib: null,          // 已加载的项目库（含 normText）
    libAt: 0,
    records: null,
    recordsAt: 0,
    result: null,       // 当前展示的结果
    rwMode: "balanced",
    rwEngine: "local",
    rwResult: null,
    pricing: null,
    wallet: null,
    tier: "standard",
    items: ["std_academic", "std_aigc", "std_library"],
    admin: false,
    fmtProfile: "dxat",
    fmtResult: null,
    fmtBytes: null,
    busy: false,
    saving: false
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmt(n) { return (Math.round(Number(n) || 0)).toLocaleString("zh-CN"); }
  function num(v) { var n = Number(v); return isNaN(n) ? 0 : n; }
  function timeTx(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (x) { return x < 10 ? "0" + x : "" + x; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function toast(msg) { try { window.toast && window.toast(msg); } catch (e) {} }

  /* ---------- 账号（与站内其它板块同一套） ---------- */
  function account() { try { return window.acct ? window.acct() : null; } catch (e) { return null; } }
  function accountId() { try { return window.acctId ? window.acctId() : null; } catch (e) { return null; } }
  function loggedIn() { var a = account(); return !!(a && a.key); }
  function identity() {
    var a = account();
    return { p_token: (a && a.key) || "", p_user_id: accountId() ? String(accountId()) : "" };
  }
  /* 主脚本把取数入口挂在 window.__rpc（rpc 本身也在全局，但旧版本只暴露 __rpc） */
  function rpcFn() { return window.__rpc || window.rpc; }

  /* 朱雀（腾讯云 EdgeOne Makers）真 AIGC 检测：走站内 /ai/v1/aigc，key 在服务端 */
  function zhuqueAigc(text) {
    if (!loggedIn()) return Promise.resolve(null);
    var a = account();
    return fetch("/ai/v1/aigc", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + (a && a.key) },
      body: JSON.stringify({ text: String(text || "").slice(0, 4000) })
    }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  function callRpc(name, payload) {
    var body = Object.assign({}, payload || {}, identity());
    if (typeof rpcFn() !== "function") return Promise.reject(new Error("站点脚本未就绪，请刷新后重试"));
    return rpcFn()(name, body).then(function (r) {
      if (!r || r.ok === false) {
        var e = new Error((r && r.msg) || "操作失败，请稍后再试");
        e.code = r && r.code;
        throw e;
      }
      return r;
    });
  }
  function openLogin() {
    try {
      var dlg = document.getElementById("dlgAcct");
      if (dlg && window.openDlg) window.openDlg(dlg);
      else toast("请到「我的」页登录小K账号");
    } catch (e) { toast("请到「我的」页登录小K账号"); }
  }

  /* ---------- 引擎加载 ---------- */
  function ensureEngine() {
    if (st.eng) return Promise.resolve(st.eng);
    return import(ENGINE_URL).then(function (m) {
      st.eng = m;
      return m;
    });
  }

  /* ---------- 文件读取 ---------- */
  function readAsBytes(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(new Uint8Array(fr.result)); };
      fr.onerror = function () { reject(new Error("读取文件失败：" + file.name)); };
      fr.readAsArrayBuffer(file);
    });
  }

  function fileToText(eng, file) {
    var name = String(file.name || "");
    var ext = (name.match(/\.[A-Za-z0-9]+$/) || [""])[0].toLowerCase();
    if (file.size > MAX_BYTES) return Promise.reject(new Error(name + " 超过 30MB"));
    if (ext === ".doc") return Promise.reject(new Error("暂不支持旧版 .doc，请先另存为 .docx"));
    if ([".docx", ".txt", ".md"].indexOf(ext) < 0) return Promise.reject(new Error(name + " 格式不支持，请上传 .docx / .txt / .md"));
    return readAsBytes(file).then(function (bytes) {
      if (ext === ".docx") {
        return eng.extractDocxParagraphs(bytes).then(function (paras) { return paras.join("\n"); });
      }
      return eng.decodeText(bytes);
    });
  }

  /* ---------- 管理员：有 admin 权益就不收钱（标准版本来零成本） ---------- */
  function loadAdminState() {
    if (!loggedIn()) { st.admin = false; return Promise.resolve(false); }
    return callRpc("rpc_access_status", { p_token: (account() && account().key) || "", p_user_id: accountId() ? String(accountId()) : "" })
      .then(function (r) {
        var sc = (r && r.scopes) || [];
        st.admin = sc.some(function (x) { return x && (x.scope === "admin" || x.scope === "all") && (!x.valid_until || new Date(x.valid_until) > new Date()); });
        return st.admin;
      }).catch(function () { st.admin = false; return false; });
  }

  function unlockAdmin() {
    var inp = $("pfAdminPass");
    var pw = inp ? String(inp.value || "").trim() : "";
    if (!pw) { toast("请输入管理密码"); return; }
    if (!loggedIn()) { toast("先登录小K账号"); openLogin(); return; }
    callRpc("rpc_admin_unlock", { p_password: pw }).then(function () {
      st.admin = true;
      toast("管理员已解锁，标准版免费使用");
      renderView();
    }).catch(function (e) { toast((e && e.message) || "管理密码不对"); });
  }

  /* ---------- 版本、价格、钱包（标准版 / 高级版） ---------- */
  function fmtMoney(cents) { return (num(cents) / 100).toFixed(2); }

  /* 无参 RPC 不能带 p_token/p_user_id，否则 PostgREST 找不到函数签名（PGRST202） */
  function callPlain(name, payload) {
    if (typeof rpcFn() !== "function") return Promise.reject(new Error("站点脚本未就绪"));
    return rpcFn()(name, payload || {}).then(function (r) {
      if (!r || r.ok === false) { var e = new Error((r && r.msg) || "操作失败"); e.code = r && r.code; throw e; }
      return r;
    });
  }

  function loadPricing(force) {
    if (!force && st.pricing) return Promise.resolve(st.pricing);
    return callPlain("rpc_pf_pricing", {}).then(function (r) { st.pricing = r; return r; });
  }
  function loadWallet() {
    if (!loggedIn()) { st.wallet = null; return Promise.resolve(null); }
    return callRpc("rpc_pf_wallet", {}).then(function (r) { st.wallet = r; return r; })
      .catch(function () { st.wallet = null; return null; });
  }
  function skuOf(sku) {
    var list = (st.pricing && st.pricing.skus) || [];
    for (var i = 0; i < list.length; i++) if (list[i].sku === sku) return list[i];
    return null;
  }
  function priceLabel(s) {
    if (!s) return "";
    if (s.unit === "free" || s.included) return "包含";
    if (s.unit === "bundle") return fmtMoney(s.priceCents) + " 元/份";
    return (s.priceCents / 100).toFixed(2) + " 元/千字";
  }
  function isIncluded(s) { return !!(s && (s.unit === "free" || s.included)); }

  /* 与 rpc_pf_quote 同一套算术，只用于下单前展示；真正扣多少以服务端下单结果为准 */
  function estimate(items, chars) {
    var k = Math.max(1, Math.ceil(num(chars) / 1000));
    var lines = [];
    var total = 0;
    items.forEach(function (sku) {
      var s = skuOf(sku);
      if (!s) return;
      var amt = s.unit === "bundle" ? s.priceCents
        : (isIncluded(s) ? 0 : Math.max(s.minChargeCents, s.priceCents * k));
      lines.push({ label: s.label, amountCents: amt, priceCents: s.priceCents, included: isIncluded(s) });
      total += amt;
    });
    return { lines: lines, totalCents: total, k: k };
  }

  function previewChars() {
    var docs = currentInputs();
    if (!docs.length) return 0;
    var n = 0;
    docs.forEach(function (d) { n += String(d.text || "").replace(/\s/g, "").length; });
    return n;
  }

  /* 下单 + 支付：先用余额付，付完才跑本地引擎（没用余额跑完也不会白给结果） */
  function payOrder(items, wordCount, label) {
    if (!loggedIn()) return Promise.reject(new Error("先登录小K账号，再用余额支付"));
    return callRpc("rpc_pf_order_create", {
      p_tier: st.tier, p_items: items, p_word_count: wordCount, p_meta: { label: label || "" }
    }).then(function (order) {
      return callRpc("rpc_pf_order_pay", { p_order_no: order.orderNo }).then(function (paid) {
        st.wallet = { balance: paid.balance };
        return { orderNo: order.orderNo, amountCents: order.amountCents, paid: paid };
      }, function (err) {
        if (err && err.code === "E_BALANCE") {
          err.message = "余额不足（这次要 " + fmtMoney(order.amountCents) + " 元）。去「AI 中转站」用兑换码充点余额，或到「我的」页用兑换码换 3 元额度。";
        }
        return Promise.reject(err);
      });
    });
  }

  /* ---------- 项目库 ---------- */
  function loadLibrary(force) {
    if (!loggedIn()) { st.lib = null; return Promise.resolve(null); }
    if (!force && st.lib && Date.now() - st.libAt < 60000) return Promise.resolve(st.lib);
    return callRpc("rpc_pf_library_list", { p_full: true }).then(function (r) {
      st.lib = (r.docs || []).map(function (d) {
        return {
          id: String(d.id), title: d.title, normText: d.normText || "",
          charCount: d.charCount || 0, wordCount: d.wordCount || 0,
          filename: d.filename || "", sourceFormat: d.sourceFormat || "docx", createdAt: d.createdAt
        };
      });
      st.libAt = Date.now();
      return st.lib;
    });
  }

  /* ---------- 检测 ---------- */
  function currentInputs() {
    var textarea = $("pfText");
    var pasted = textarea ? textarea.value : "";
    var docs = st.files.slice();
    if (!docs.length && pasted.trim()) docs.push({ name: "粘贴的文本", text: pasted });
    return docs;
  }

  function runCheck() {
    if (st.busy) return;
    var docs = currentInputs();
    if (!docs.length) { toast("先上传文件或粘贴正文"); return; }
    if (!loggedIn()) { toast("先登录小K账号，再用余额支付"); openLogin(); return; }

    st.busy = true;
    var btn = $("pfRun");
    if (btn) { btn.disabled = true; btn.textContent = "正在下单…"; }
    var outHost = $("pfResult");
    if (outHost) outHost.innerHTML = '<div class="pfx-card pfx-loading">正在下单并支付…</div>';

    var horizontal = docs.length > 1;
    var items = st.items.slice();
    var eng, batch, paidInfo = null;

    ensureEngine().then(function (m) {
      eng = m;
      batch = docs.map(function (d, i) {
        try {
          var parsed = eng.assembleDocument(d.text, d.name);
          return { id: "doc" + (i + 1), title: (parsed.titleHint || d.name || ("文档 " + (i + 1))).slice(0, 60), filename: d.name, text: parsed.text, parsed: parsed };
        } catch (e) {
          throw new Error((d.name || "文档") + "：" + (e && e.message ? e.message : "解析失败"));
        }
      });
      var wordCount = batch[0].parsed.wordCount;
      /* 横向互查（多篇）走 std_library，同一批只收一次；管理员直接放行 */
      var orderItems = horizontal ? ["std_library"] : items;
      if (btn) btn.textContent = "正在支付…";
      if (st.admin) return { orderNo: null, amountCents: 0, admin: true };
      return payOrder(orderItems, wordCount, batch[0].title);
    }).then(function (paid) {
      paidInfo = paid;
      if (btn) btn.textContent = "检测中…";
      /* 学术源预检（选了才跑）：只把检索片段发给 Worker，摘要回浏览器本地比对 */
      var wantsAcademic = !horizontal && items.indexOf("std_academic") >= 0;
      var acadPromise = wantsAcademic ? academicPrecheck(batch[0].text, batch[0].title) : Promise.resolve(null);
      var libPromise = (!horizontal && items.indexOf("std_library") >= 0) ? loadLibrary(false).catch(function () { return null; }) : Promise.resolve(null);
      return Promise.all([acadPromise, libPromise]);
    }).then(function (both) {
      var acad = both[0], lib = both[1];
      var main = batch[0];
      var res = {
        kind: horizontal ? "horizontal" : "check",
        title: main.title,
        createdAt: new Date().toISOString(),
        doc: {
          charCount: main.parsed.charCount, wordCount: main.parsed.wordCount,
          paragraphCount: main.parsed.paragraphs.length, filename: main.filename
        },
        library: null, aigc: null, horizontal: null, academic: null, docCount: batch.length,
        tier: "standard",
        paid: { orderNo: paidInfo ? paidInfo.orderNo : null, amountCents: paidInfo ? paidInfo.amountCents : 0 }
      };
      if (horizontal) {
        res.horizontal = new eng.SimilarityEngine().horizontalCheck(batch.map(function (b) {
          return { id: b.id, title: b.title, text: b.text };
        }));
      } else {
        if (items.indexOf("std_library") >= 0) {
          var useLib = (lib || []).filter(function (d) { return d.normText && d.normText.length >= 40; });
          res.library = new eng.SimilarityEngine().againstLibrary(main.text, useLib.map(function (d) {
            return { id: d.id, title: d.title, text: d.normText, sourceType: "library" };
          }));
          res.libraryDocCount = useLib.length;
        }
        if (acad) res.academic = acad;
        if (items.indexOf("std_aigc") >= 0) res.aigc = eng.detectHeuristic(main.text);
      }
      if (!horizontal) {
        res.paraHits = res.library ? buildParaHits(main.text, main.parsed.paragraphs, res.library.fragments || []) : [];
        res.verdict = verdictOf(res);
      }
      return res;
    }).then(function (res) {
      st.result = res;
      /* 本地启发式有了，再用朱雀做一次「真 AIGC」复核（失败不影响主结果） */
      if (res.aigc && loggedIn()) {
        return zhuqueAigc(main.text).then(function (remote) {
          if (remote && remote.ok) st.result.aigcRemote = remote;
        });
      }
      return null;
    }).then(function () {
      st.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = "用余额支付并检测"; }
      renderResult();
    }).catch(function (err) {
      st.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = "用余额支付并检测"; }
      var host = $("pfResult");
      if (host) {
        host.innerHTML = '<div class="pfx-card pfx-err"><b>这次没跑成</b><p>' + esc(err && err.message ? err.message : "未知错误") + '</p>' +
          (err && err.code === "E_BALANCE" ? '<p><a class="pfx-linkbtn" href="#/llmproxy">去 AI 中转站充值 ›</a></p>' : '') + '</div>';
      }
    });
  }

  /* 公开学术源预检：挑最多 6 段当检索词，Worker 查 OpenAlex 回题录+摘要，这里本地比对 */
  function pickSnippets(text, title) {
    var clean = String(text || "").replace(/\s+/g, " ");
    var paras = clean.split(/[。！？!?\n]/).map(function (x) { return x.trim(); }).filter(function (x) { return x.length >= 30; });
    if (!paras.length) paras = [clean];
    var out = [];
    /* 第一段检索词：标题 + 开头几句 —— 比随便抽一段命中率高得多 */
    if (title && String(title).trim().length >= 4) {
      out.push((String(title).trim() + " " + paras[0]).slice(0, 300));
    }
    var want = Math.min(6, paras.length);
    var step = Math.max(1, Math.floor(paras.length / want));
    for (var i = 0; i < paras.length && out.length < 6; i += step) out.push(paras[i].slice(0, 300));
    return out;
  }

  /* 题录相似度：中文按字符二元组 Dice，英文按词集 Dice。
     中文论文配英文摘要时不参与字符级比对（语言不同必然为 0），改用题录相似度给参考。 */
  function titleSim(a, b) {
    var na = String(a || "").toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
    var nb = String(b || "").toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
    if (na.length < 4 || nb.length < 4) return 0;
    var hasCjk = /[\u4e00-\u9fff]/.test(na + nb);
    function grams(x) {
      var set = {};
      if (hasCjk) {
        var y = x.replace(/\s+/g, "");
        for (var i = 0; i < y.length - 1; i++) set[y.slice(i, i + 2)] = 1;
      } else {
        x.split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 2; }).forEach(function (w) { set[w] = 1; });
      }
      return set;
    }
    var ga = grams(na), gb = grams(nb);
    var ka = Object.keys(ga), kb = Object.keys(gb);
    if (!ka.length || !kb.length) return 0;
    var inter = 0;
    ka.forEach(function (k) { if (gb[k]) inter += 1; });
    return Math.round((2 * inter / (ka.length + kb.length)) * 1000) / 10;
  }

  function academicPrecheck(text, docTitle) {
    return ensureEngine().then(function (eng) {
      var snippets = pickSnippets(text, docTitle);
      return fetch("/pf/academic", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snippets: snippets })
      }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.msg) || "学术源预检没连上");
        var srcs = (d.sources || []).map(function (x) {
          return {
            id: x.id, title: (x.title || "（无标题）") + (x.year ? "（" + x.year + "）" : ""),
            text: (x.title || "") + " " + (x.abstract || ""),
            sourceType: "academic", url: x.url, extra: { doi: x.doi, year: x.year }
          };
        });
        var engine = new eng.SimilarityEngine();
        var out = engine.againstLibrary(text, srcs);
        out.queryCount = d.queries || snippets.length;
        out.sourcesTotal = srcs.length;

        /* 每条文献再算一个「题录相似度」（标题 vs 本文标题），用来排相关度 */
        var byId = {};
        (out.sources || []).forEach(function (x) { byId[x.id] = x; });
        srcs.forEach(function (src) {
          var tsim = titleSim(docTitle, src.title);
          if (byId[src.id]) byId[src.id].titleSimilarity = tsim;
        });
        out.sources = (out.sources || []).slice().sort(function (x, y) {
          return (num(y.matchedChars) + num(y.titleSimilarity) * 10) - (num(x.matchedChars) + num(x.titleSimilarity) * 10);
        });
        out.topRelated = (out.sources || []).filter(function (x) { return num(x.titleSimilarity) >= 12; }).slice(0, 5)
          .map(function (x) { return { title: x.title, url: x.url, titleSimilarity: x.titleSimilarity }; });
        out.degraded = !!d.degraded;
        out.upstream = d.upstream || null;
        if (d.degraded) {
          out.note = "学术源这次没连上（上游限流或超时，已自动试过 OpenAlex 与 Crossref），没有取到文献——这不等于没有重复，过一会儿再点一次。";
          return out;
        }
        out.note = srcs.length
          ? ("公开学术源（OpenAlex / Crossref）比对题录与摘要，共取回 " + srcs.length + " 条文献。" +
             (out.fragments && out.fragments.length
               ? "有 " + out.fragments.length + " 处摘要命中，已按原文位置高亮。"
               : "没有摘要级别的字面命中——中文论文配的多是英文摘要，语言不同本来就比不出重复；" +
                 (out.topRelated.length ? "下面给出了题录相近的文献，供你逐条核对。" : "")) +
             " 这不是全库查重，学校系统里的重复照样可能查不到。")
          : "这次没在公开学术源里检索到相关文献，不代表没有重复。";
        return out;
      });
    });
  }

  /* ---------- 结果渲染 ---------- */
  function highlight(excerpt, start, end) {
    var s = esc(excerpt);
    if (!excerpt || start == null || end == null || end <= start) return s;
    /* 先转义再切分：按原始位置切片更安全（转义后长度会变） */
    var before = esc(String(excerpt).slice(0, start));
    var mid = esc(String(excerpt).slice(start, end));
    var after = esc(String(excerpt).slice(end));
    return before + "<mark>" + mid + "</mark>" + after;
  }

  function scoreTone(v) {
    v = num(v);
    if (v < 20) return "ok";
    if (v < 45) return "mid";
    return "high";
  }


  /* ---------- 结论带 / 逐段对照（UI 层，纯前端派生，不改引擎） ----------
     verdictOf：把已有 KPI 收成一句人话结论；
     buildParaHits：把命中片段按「原文位置」归并到段落，得到逐段对照表。
     两处都只用引擎已经算出来的数字，不新增任何推断字段。 */
  function simOf(res){
    var a = res.academic ? num(res.academic.similarity) : 0;
    var l = res.library ? num(res.library.similarity) : 0;
    return Math.max(a, l);
  }
  function buildParaHits(text, paragraphs, fragments){
    try {
      var paras = Array.isArray(paragraphs) ? paragraphs : [];
      if (!paras.length || !fragments || !fragments.length) return [];
      /* 逐段在原文里定位起点，得到每段 [start,end) 区间 */
      var spans = [], cur = 0, src = String(text || "");
      for (var i = 0; i < paras.length; i++) {
        var t = String(paras[i] || "");
        var key = t.trim().slice(0, 24);
        var at = key ? src.indexOf(key, cur) : -1;
        if (at < 0) at = cur;
        spans.push({ i: i + 1, start: at, end: at + t.length, len: t.length, head: key });
        cur = at + t.length;
      }
      var hits = {};
      fragments.forEach(function (f) {
        var off = (f.offset != null) ? Number(f.offset) : -1;
        var idx = -1;
        if (off >= 0) {
          for (var j = 0; j < spans.length; j++) {
            if (off >= spans[j].start && off < spans[j].end) { idx = j; break; }
          }
        }
        if (idx < 0 && f.excerpt) {
          var pos = src.indexOf(String(f.excerpt).slice(0, 18));
          for (var k = 0; k < spans.length; k++) {
            if (pos >= 0 && pos >= spans[k].start && pos < spans[k].end) { idx = k; break; }
          }
        }
        if (idx < 0) idx = 0;
        var row = hits[idx] || (hits[idx] = { i: spans[idx].i, head: spans[idx].head, chars: 0, len: spans[idx].len, sources: [], best: 0 });
        row.chars += num(f.matchedChars) || 0;
        if (f.sourceTitle && row.sources.indexOf(f.sourceTitle) < 0) row.sources.push(f.sourceTitle);
        row.best = Math.max(row.best, num(f.matchedChars) || 0);
      });
      return Object.keys(hits).map(function (k) {
        var r = hits[k];
        r.ratio = r.len > 0 ? Math.min(100, r.chars / r.len * 100) : 0;
        return r;
      }).sort(function (a, b) { return b.ratio - a.ratio; }).slice(0, 20);
    } catch (e) { return []; }
  }
  function verdictOf(res){
    var sim = simOf(res);
    var aigc = res.aigc ? num(res.aigc.score) : null;
    var tone = sim < 20 ? "low" : (sim < 45 ? "mid" : "high");
    var head = tone === "low" ? "整体可控，逐句过一遍就行"
      : tone === "mid" ? "有重复，先改命中段落再交"
      : "重复偏高，提交前必须逐段改写";
    var hot = (res.paraHits || []).filter(function (r) { return r.ratio >= 30; }).length;
    var bits = ["相似度 " + num(sim).toFixed(1) + "%"];
    if (aigc != null) bits.push("AIGC 疑似 " + num(aigc).toFixed(0));
    if (hot) bits.push(hot + " 段需要优先处理");
    else if ((res.paraHits || []).length) bits.push((res.paraHits || []).length + " 段有命中");
    if (res.library && num(res.library.citationRate) > 0) bits.push("引用率估算 " + num(res.library.citationRate).toFixed(1) + "%");
    return { tone: tone, head: head, detail: bits.join(" · "),
      icon: tone === "low" ? "✓" : (tone === "mid" ? "!" : "▲") };
  }

  function renderResult() {
    var host = $("pfResult");
    if (!host) return;
    var res = st.result;
    if (!res) { host.innerHTML = ""; return; }
    if (!res.verdict && !res.horizontal) res.verdict = verdictOf(res);
    var html = [];

    /* 一句话结论：放在所有卡片之前，先给判断再给细节 */
    if (res.verdict && !res.horizontal) {
      html.push('<div class="pfx-verdict v-' + res.verdict.tone + '">' +
        '<span class="v-ic" aria-hidden="true">' + esc(res.verdict.icon) + '</span>' +
        '<span class="v-tx"><b>' + esc(res.verdict.head) + '</b>' +
        '<span>' + esc(res.verdict.detail) + '</span></span></div>');
    }

    if (res.horizontal) {
      var h = res.horizontal;
      html.push('<div class="pfx-card">');
      html.push('<div class="pfx-head"><b>横向互查 · ' + fmt(h.documentCount) + ' 篇</b><span class="pfx-sub">同学之间两两比对，只在本次内存中完成</span></div>');
      html.push('<div class="pfx-kpis">');
      html.push(kpi("最高相似度", num(h.similarity).toFixed(1) + "%", scoreTone(h.similarity)));
      html.push(kpi("相似文档对", fmt(h.pairCount), "plain"));
      html.push(kpi("文档数", fmt(h.documentCount), "plain"));
      html.push('</div></div>');

      if (h.pairs && h.pairs.length) {
        html.push('<div class="pfx-card"><div class="pfx-head"><b>相似文档对</b><span class="pfx-sub">点开看命中片段</span></div>');
        html.push('<div class="pfx-pairs">');
        h.pairs.slice(0, 40).forEach(function (p, i) {
          html.push('<details class="pfx-pair"' + (i < 3 ? " open" : "") + '>');
          html.push('<summary><span class="pfx-pair-tx">' + esc(p.docATitle) + ' ↔ ' + esc(p.docBTitle) + '</span>' +
            '<b class="pfx-badge ' + scoreTone(p.similarity) + '">' + num(p.similarity).toFixed(1) + '%</b></summary>');
          html.push('<div class="pfx-frags">');
          (p.fragments || []).forEach(function (f) {
            html.push('<div class="pfx-frag"><div class="pfx-frag-tx">' + highlight(f.excerpt, f.matchStart, f.matchEnd) + '</div>' +
              '<div class="pfx-frag-meta">' + esc(f.fromDocTitle) + ' → ' + esc(f.againstDocTitle) + ' · ' + fmt(f.matchedChars) + ' 字命中</div></div>');
          });
          if (!(p.fragments || []).length) html.push('<p class="pfx-empty-line">没有达到阈值的片段</p>');
          html.push('</div></details>');
        });
        html.push('</div></div>');
      } else {
        html.push('<div class="pfx-card"><p class="pfx-empty-line">这批文档之间没有发现达到阈值的相似片段。</p></div>');
      }

      if (h.byDoc && h.byDoc.length) {
        html.push('<div class="pfx-card"><div class="pfx-head"><b>每篇最高相似度</b></div><div class="pfx-list">');
        h.byDoc.forEach(function (d) {
          html.push('<div class="pfx-row"><span class="pfx-row-t">' + esc(d.title) + '</span>' +
            (d.topMatchTitle ? '<span class="pfx-row-s">最像：' + esc(d.topMatchTitle) + '</span>' : '<span class="pfx-row-s">无重合</span>') +
            '<b class="pfx-badge ' + scoreTone(d.maxSimilarity) + '">' + num(d.maxSimilarity).toFixed(1) + '%</b></div>');
        });
        html.push('</div></div>');
      }
    }

    if (res.academic) {
      var ac = res.academic;
      html.push('<div class="pfx-card">');
      html.push('<div class="pfx-head"><b>公开学术源查重</b><span class="pfx-sub">OpenAlex 题录与摘要 · 检索 ' +
        fmt(ac.queryCount || 0) + ' 段 · 取回 ' + fmt(ac.sourcesTotal || 0) + ' 条文献</span></div>');
      html.push('<div class="pfx-kpis">');
      html.push(kpi("摘要相似度", num(ac.similarity).toFixed(1) + "%", scoreTone(ac.similarity)));
      html.push(kpi("命中字数", fmt(ac.matchedChars), "plain"));
      html.push(kpi("命中文献", fmt((ac.sources || []).length), "plain"));
      html.push('</div>');
      if (ac.note) html.push('<p class="pfx-note">' + esc(ac.note) + '</p>');
      if ((ac.fragments || []).length) {
        html.push('<div class="pfx-frags">');
        ac.fragments.slice(0, 20).forEach(function (f) {
          html.push('<div class="pfx-frag"><div class="pfx-frag-tx">' + highlight(f.excerpt, f.matchStart, f.matchEnd) + '</div>' +
            '<div class="pfx-frag-meta">文献：' + (f.sourceUrl ? '<a href="' + esc(f.sourceUrl) + '" target="_blank" rel="noopener">' + esc(f.sourceTitle || "查看") + '</a>' : esc(f.sourceTitle || "")) +
            ' · ' + fmt(f.matchedChars) + ' 字命中</div></div>');
        });
        html.push('</div>');
      }
      if ((ac.sources || []).length) {
        html.push('<div class="pfx-sub-h">相关文献（按相关度排：摘要命中的字多、题录越接近越靠前）</div>');
        html.push('<div class="pfx-list pfx-src-list">');
        ac.sources.slice(0, 12).forEach(function (s0) {
          var hit = num(s0.matchedChars);
          var tsim = num(s0.titleSimilarity);
          var right = hit > 0
            ? ('<span class="pfx-row-s">摘要命中 ' + fmt(hit) + ' 字</span><b class="pfx-badge ' + scoreTone(s0.similarity) + '">' + num(s0.similarity).toFixed(1) + '%</b>')
            : ('<span class="pfx-row-s">无摘要字面命中</span><b class="pfx-badge ' + (tsim >= 25 ? 'mid' : 'plain') + '">题录 ' + tsim.toFixed(0) + '%</b>');
          html.push('<div class="pfx-row"><span class="pfx-row-t">' + (s0.url ? '<a href="' + esc(s0.url) + '" target="_blank" rel="noopener">' + esc(s0.title) + '</a>' : esc(s0.title)) + '</span>' + right + '</div>');
        });
        html.push('</div>');
      }
      if ((ac.topRelated || []).length) {
        html.push('<div class="pfx-sub-h">题录相近（建议逐条打开核对是否真重复）</div><div class="pfx-list">');
        ac.topRelated.forEach(function (r0) {
          html.push('<div class="pfx-row"><span class="pfx-row-t">' + (r0.url ? '<a href="' + esc(r0.url) + '" target="_blank" rel="noopener">' + esc(r0.title) + '</a>' : esc(r0.title)) + '</span>' +
            '<span class="pfx-row-s">题录相似</span><b class="pfx-badge mid">' + num(r0.titleSimilarity).toFixed(0) + '%</b></div>');
        });
        html.push('</div>');
      }
      html.push('</div>');
    }

    if (res.library || (res.kind === "check" && !res.horizontal)) {
      var lib = res.library || { similarity: 0, fragments: [], sources: [], note: "" };
      html.push('<div class="pfx-card">');
      html.push('<div class="pfx-head"><b>项目库互查</b><span class="pfx-sub">和你自己的往届论文 / 资料库比' +
        (res.libraryDocCount != null ? ' · 库内 ' + fmt(res.libraryDocCount) + ' 篇' : '') + '</span></div>');
      html.push('<div class="pfx-kpis">');
      html.push(kpi("相似度", num(lib.similarity).toFixed(1) + "%", scoreTone(lib.similarity)));
      html.push(kpi("命中字数", fmt(lib.matchedChars), "plain"));
      html.push(kpi("引用率估算", num(lib.citationRate).toFixed(1) + "%", "plain"));
      html.push('</div>');
      /* 引用豁免：只做「粗估」，把算式写出来，不让用户以为这是精确口径 */
      if (num(lib.citationRate) > 0) {
        var est2 = num(lib.similarity) * (1 - num(lib.citationRate) / 100);
        html.push('<p class="pfx-note">其中引用率估算 ' + num(lib.citationRate).toFixed(1) + '%，' +
          '扣除引用后的相似度约 ' + est2.toFixed(1) + '%（粗估 = 相似度 ×（1 − 引用率），仅供参考；' +
          '学校系统会按自己的引用识别规则重算）。</p>');
      }
      if (lib.note) html.push('<p class="pfx-note">' + esc(lib.note) + '</p>');
      if ((lib.fragments || []).length) {
        html.push('<div class="pfx-frags">');
        lib.fragments.forEach(function (f) {
          html.push('<div class="pfx-frag"><div class="pfx-frag-tx">' + highlight(f.excerpt, f.matchStart, f.matchEnd) + '</div>' +
            '<div class="pfx-frag-meta">来源：' + esc(f.sourceTitle || "库内文档") + ' · ' + fmt(f.matchedChars) + ' 字命中' +
            (f.offset != null ? ' · 原文第 ' + fmt(f.offset) + ' 字起' : '') + '</div></div>');
        });
        html.push('</div>');
      }
      if ((lib.sources || []).length) {
        html.push('<div class="pfx-list pfx-src-list">');
        lib.sources.slice(0, 20).forEach(function (s) {
          html.push('<div class="pfx-row"><span class="pfx-row-t">' + esc(s.title) + '</span>' +
            '<span class="pfx-row-s">' + fmt(s.matchedChars) + ' 字 · ' + fmt(s.fragmentCount || 0) + ' 段</span>' +
            '<b class="pfx-badge ' + scoreTone(s.similarity) + '">' + num(s.similarity).toFixed(1) + '%</b></div>');
        });
        html.push('</div>');
      }
      html.push('</div>');
    }

    if ((res.paraHits || []).length) {
      html.push('<div class="pfx-card">');
      html.push('<div class="pfx-head"><b>逐段对照</b><span class="pfx-sub">命中片段按原文位置归并 · 共 ' +
        fmt(res.paraHits.length) + ' 段 · 占比 = 该段命中字数 ÷ 该段字数（粗估）</span></div>');
      html.push('<table class="pfx-ptable"><thead><tr><th>段号</th><th>段首</th><th>来源</th>' +
        '<th style="text-align:right">命中字</th><th style="text-align:right">段内占比</th></tr></thead><tbody>');
      res.paraHits.forEach(function (r) {
        var tone2 = r.ratio < 20 ? "low" : (r.ratio < 45 ? "mid" : "high");
        html.push('<tr><td class="pn">第 ' + fmt(r.i) + ' 段</td>' +
          '<td class="pt">' + esc(r.head || "") + '…</td>' +
          '<td>' + esc((r.sources || []).slice(0, 2).join("、") || "库内文档") + '</td>' +
          '<td style="text-align:right">' + fmt(r.chars) + '</td>' +
          '<td style="text-align:right"><span class="ps ' + tone2 + '">' + num(r.ratio).toFixed(1) + '%</span></td></tr>');
      });
      html.push('</tbody></table></div>');
    }

    if (res.aigc) {
      var a = res.aigc;
      html.push('<div class="pfx-card">');
      html.push('<div class="pfx-head"><b>AIGC 疑似度预检</b><span class="pfx-sub">本地可解释启发式 ' + esc(a.engineVersion || "") + '</span></div>');
      html.push('<div class="pfx-kpis">');
      html.push(kpi("疑似度参考分", num(a.score).toFixed(1), a.band === "low" ? "ok" : (a.band === "medium" ? "mid" : "high")));
      html.push(kpi("风险分级", esc(a.bandLabel || ""), "plain"));
      html.push(kpi("平均句长", num(a.metrics && a.metrics.avgSentenceLength).toFixed(1) + " 字", "plain"));
      html.push('</div>');
      html.push('<p class="pfx-note">' + esc(a.summary || "") + '</p>');
      if (res.aigcRemote) {
        var q = res.aigcRemote;
        html.push('<div class="pfx-kpis" style="margin-top:12px">' +
          kpi("朱雀 AIGC 疑似", (q.ai_percent == null ? "-" : num(q.ai_percent).toFixed(1)) + "%", (q.ai_percent >= 60 ? "high" : q.ai_percent >= 35 ? "mid" : "ok")) +
          kpi("检测字数", fmt(q.char_count) + " 字", "plain") +
          kpi("模型", esc(q.provider || "zhuque-text"), "plain") + '</div>' +
          '<p class="pfx-note">朱雀这一段是把正文发到腾讯云 EdgeOne 的 zhuque-text 模型做真实判定（不是本地猜测）；结果仅供参考，学校查 AIGC 的标准可能更严。</p>');
        if ((q.segments || []).length) {
          html.push('<div class="pfx-sub-h">分段判定（前 5 段）</div><div class="pfx-frags">');
          (q.segments || []).slice(0, 5).forEach(function (sg) {
            html.push('<div class="pfx-frag"><div class="pfx-frag-tx">' + esc(String(sg.text || "").slice(0, 120)) + '</div>' +
              '<div class="pfx-frag-meta">疑似度 ' + num((sg.conf || 0) * 100).toFixed(1) + '% · 判定 ' + (sg.label === 2 ? "偏 AI" : sg.label === 1 ? "混合" : "偏人写") + '</div></div>');
          });
          html.push('</div>');
        }
      }
      if (a.signals && a.signals.length) {
        html.push('<div class="pfx-signals">');
        a.signals.forEach(function (s) {
          var w = Math.max(4, Math.min(100, (num(s.score) / 14) * 100));
          html.push('<div class="pfx-signal"><div class="pfx-signal-h"><span>' + esc(s.label) + '</span><b>' + num(s.score).toFixed(1) +
            (s.impact === "down" ? " ↓" : "") + '</b></div>' +
            '<div class="pfx-bar"><i class="' + (s.impact === "down" ? "down" : "") + '" style="width:' + w.toFixed(0) + '%"></i></div>' +
            '<div class="pfx-signal-d">' + esc(s.description || "") + '</div></div>');
        });
        html.push('</div>');
      }
      if (a.highRiskParagraphs && a.highRiskParagraphs.length) {
        html.push('<div class="pfx-sub-h">需要重点复核的段落（' + fmt(a.highRiskParagraphCount) + ' 段）</div>');
        html.push('<div class="pfx-frags">');
        a.highRiskParagraphs.forEach(function (p) {
          html.push('<div class="pfx-frag"><div class="pfx-frag-tx">' + esc(p.excerpt) + '</div>' +
            '<div class="pfx-frag-meta">' + esc(p.risk) + ' · ' + num(p.score).toFixed(1) + ' 分' +
            (p.reasons && p.reasons.length ? ' · ' + esc(p.reasons.join("；")) : "") + '</div></div>');
        });
        html.push('</div>');
      }
      if (a.suggestions && a.suggestions.length) {
        html.push('<div class="pfx-sub-h">修改建议</div><ul class="pfx-sugg">');
        a.suggestions.forEach(function (s) { html.push('<li>' + esc(s) + '</li>'); });
        html.push('</ul>');
      }
      html.push('</div>');
    }

    /* 高级版锁定预览（升级引导）：标准版报告天生缺这一块，明着告诉用户缺什么 */
    if (res.kind === "check" && !res.horizontal) {
      html.push('<div class="pfx-card pfx-locked">' +
        '<div class="pfx-head"><b>PaperPass 全库比对 <i class="pfx-lock">可选加购</i></b><span class="pfx-sub">升级解锁</span></div>' +
        '<div class="pfx-kpis">' +
          '<div class="pfx-kpi plain"><b>🔒</b><span>全库相似度</span></div>' +
          '<div class="pfx-kpi plain"><b>🔒</b><span>相似来源清单</span></div>' +
          '<div class="pfx-kpi plain"><b>🔒</b><span>逐段对照</span></div>' +
        '</div>' +
        '<p class="pfx-note">这次跑的是标准版：公开学术源（OpenAlex 题录与摘要）+ 本地 AIGC 预检 + 项目库互检。' +
          '要和 PaperPass 全库比对，需要单独加购——目前没有可用的代理渠道，这项暂不开卖；标准版+增强包不依赖它。</p>' +
        '<div class="pfx-acts"><button type="button" class="pbtn solid" data-pfx-act="goto-premium">去看看增强包</button></div>' +
      '</div>');
    }

    /* 文档信息 + 操作 */
    html.push('<div class="pfx-card pfx-foot">');
    html.push('<div class="pfx-meta">' + esc(res.title || "未命名") +
      ' · ' + fmt(res.doc && res.doc.wordCount) + ' 字 · ' + fmt(res.doc && res.doc.paragraphCount) + ' 段' +
      (res.createdAt ? ' · ' + esc(timeTx(res.createdAt)) : '') +
      (res.paid && res.paid.amountCents != null ? ' · 已付 ' + fmtMoney(res.paid.amountCents) + ' 元' + (res.paid.orderNo ? '（' + esc(res.paid.orderNo) + '）' : '') : '') + '</div>');
    html.push('<div class="pfx-acts">');
    html.push('<button type="button" class="pbtn solid" data-pfx-act="save">保存到检测记录</button>');
    html.push('<button type="button" class="pbtn" data-pfx-act="html">导出 HTML</button>');
    html.push('<button type="button" class="pbtn" data-pfx-act="md">导出 Markdown</button>');
    html.push('<button type="button" class="pbtn" data-pfx-act="docx">导出 Word</button>');
    html.push('<button type="button" class="pbtn" data-pfx-act="json">导出 JSON</button>');
    html.push('</div>');
    html.push('<p class="pfx-disc">检测结果为提交前自查参考：项目库互查只比对你自己入库的文档，公开学术库与学校官方系统不在比对范围内；' +
      'AIGC 分值由本地文本特征估算，不等同于任何第三方检测结论。不承诺“保证通过查重 / 降低 AI 率”。</p>');
    html.push('</div>');

    host.innerHTML = html.join("");
  }

  function kpi(label, value, tone) {
    return '<div class="pfx-kpi ' + (tone || "plain") + '"><b>' + value + '</b><span>' + esc(label) + '</span></div>';
  }

  /* ---------- 导出 ---------- */
  function download(filename, blob) {
    try {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 800);
    } catch (e) { toast("导出失败，浏览器可能阻止了下载"); }
  }

  function reportBlocks(res) {
    var blocks = [];
    blocks.push({ text: "论文查重预检报告", heading: true });
    blocks.push({ text: "文档：" + (res.title || "未命名") + "（" + fmt(res.doc && res.doc.wordCount) + " 字 / " + fmt(res.doc && res.doc.paragraphCount) + " 段）" });
    blocks.push({ text: "生成时间：" + timeTx(res.createdAt || new Date().toISOString()) });
    if (res.library) {
      blocks.push({ text: "一、项目库互查", heading: true });
      blocks.push({ text: "相似度 " + num(res.library.similarity).toFixed(1) + "%，命中 " + fmt(res.library.matchedChars) +
        " 字，引用率估算 " + num(res.library.citationRate).toFixed(1) + "%（库内 " + fmt(res.libraryDocCount || 0) + " 篇）" });
      if (res.library.note) blocks.push({ text: res.library.note });
      (res.library.fragments || []).forEach(function (f, i) {
        blocks.push({ text: "片段 " + (i + 1) + "：" + f.excerpt });
        blocks.push({ text: "    来源：" + (f.sourceTitle || "库内文档") + " · " + f.matchedChars + " 字命中" });
      });
    }
    if (res.horizontal) {
      blocks.push({ text: "一、横向互查（" + res.horizontal.documentCount + " 篇）", heading: true });
      blocks.push({ text: "最高相似度 " + num(res.horizontal.similarity).toFixed(1) + "%，相似文档对 " + res.horizontal.pairCount + " 组" });
      (res.horizontal.pairs || []).slice(0, 20).forEach(function (p) {
        blocks.push({ text: p.docATitle + " ↔ " + p.docBTitle + "：" + num(p.similarity).toFixed(1) + "%" });
      });
    }
    if (res.aigc) {
      blocks.push({ text: (res.horizontal || res.library ? "二" : "一") + "、AIGC 疑似度预检", heading: true });
      blocks.push({ text: "参考分 " + num(res.aigc.score).toFixed(1) + "（" + (res.aigc.bandLabel || "") + "）：" + (res.aigc.summary || "") });
      (res.aigc.signals || []).forEach(function (s) {
        blocks.push({ text: "· " + s.label + "：" + num(s.score).toFixed(1) + " 分 — " + (s.description || "") });
      });
      (res.aigc.suggestions || []).forEach(function (s) { blocks.push({ text: "建议：" + s }); });
    }
    blocks.push({ text: "免责声明：本报告为提交前自查参考，不等同于学校或任何官方检测机构结论；不承诺“保证通过查重 / 降低 AI 率”。" });
    return blocks;
  }

  function reportMarkdown(res) {
    return reportBlocks(res).map(function (b) {
      return b.heading ? ("\n## " + b.text + "\n") : (b.text + "\n");
    }).join("");
  }

  function reportHtml(res) {
    var body = reportBlocks(res).map(function (b) {
      if (b.heading) return "<h2>" + esc(b.text) + "</h2>";
      if (/^\d+\.\s/.test(b.text)) return "<p>" + esc(b.text).replace(/^(\d+\.\s)/, '<span class="idx">$1</span>') + "</p>";
      return "<p>" + esc(b.text) + "</p>";
    }).join("\n");
    return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">" +
      "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
      "<title>论文查重预检报告 · " + esc(res.title || "") + "</title>" +
      "<style>body{font:15px/1.85 -apple-system,\"PingFang SC\",\"Microsoft YaHei\",sans-serif;color:#1c2b26;background:#f5f7f6;margin:0;padding:28px 16px}" +
      "main{max-width:760px;margin:0 auto;background:#fff;border:1px solid #e2e8e5;border-radius:16px;padding:26px 30px}" +
      "h1{font-size:20px;margin:0 0 18px}h2{font-size:16px;margin:26px 0 10px;padding-left:10px;border-left:3px solid #2f9e7a}" +
      "p{margin:6px 0;color:#33403c;word-break:break-word}.idx{color:#2f9e7a;font-weight:700}" +
      "footer{margin-top:22px;color:#7d8b86;font-size:12.5px}</style></head><body><main><h1>" + esc("论文查重预检报告") + "</h1>" +
      body + "<footer>小K的小匣子 · 论文查重（PaperForge Web Engine）</footer></main></body></html>";
  }

  function exportResult(kind) {
    var res = st.result;
    if (!res) return;
    var base = (res.title || "查重报告").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
    if (kind === "json") {
      download(base + "_查重结果.json", new Blob([JSON.stringify(res, null, 2)], { type: "application/json" }));
      return;
    }
    if (kind === "md") {
      download(base + "_查重报告.md", new Blob([reportMarkdown(res)], { type: "text/markdown;charset=utf-8" }));
      return;
    }
    if (kind === "html") {
      download(base + "_查重报告.html", new Blob([reportHtml(res)], { type: "text/html;charset=utf-8" }));
      return;
    }
    if (kind === "docx") {
      ensureEngine().then(function (eng) {
        var bytes = eng.buildDocx(reportBlocks(res));
        download(base + "_查重报告.docx", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      }).catch(function () { toast("Word 导出失败"); });
    }
  }

  function copyRewrite() {
    var el = $("pfRwResult");
    if (!el) return;
    var text = el.value || "";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast("已复制"); }, function () { fallbackCopy(el); });
    } else fallbackCopy(el);
  }
  function fallbackCopy(el) {
    try { el.select(); document.execCommand("copy"); toast("已复制"); }
    catch (e) { toast("复制失败，长按选择文本复制"); }
  }
  function exportRewriteDocx() {
    var r = st.rwResult;
    if (!r) return;
    ensureEngine().then(function (eng) {
      var blocks = [{ text: "改写结果（" + (r.mode || "") + " 档）", heading: true }];
      String(r.rewrittenText).split(/\n+/).forEach(function (p) { if (p.trim()) blocks.push({ text: p.trim() }); });
      blocks.push({ text: "本文件由本地规则改写生成，请逐句核对事实、术语、引用与数字。" });
      download("改写结果.docx", new Blob([eng.buildDocx(blocks)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    }).catch(function () { toast("导出失败"); });
  }

  /* ---------- 记录 ---------- */
  function recordPayload(res) {
    var payload = {
      engineVersion: st.eng ? st.eng.ENGINE_VERSION : "",
      kind: res.kind, docCount: res.docCount || 1, doc: res.doc || null,
      library: null, horizontal: null, aigc: null, academic: null,
      tier: res.tier || "standard", paid: res.paid || null
    };
    if (res.academic) {
      payload.academic = {
        similarity: res.academic.similarity, matchedChars: res.academic.matchedChars,
        queryCount: res.academic.queryCount, sourcesTotal: res.academic.sourcesTotal, note: res.academic.note,
        sources: (res.academic.sources || []).slice(0, 12),
        fragments: (res.academic.fragments || []).slice(0, 20)
      };
    }
    if (res.library) {
      payload.library = {
        similarity: res.library.similarity, matchedChars: res.library.matchedChars,
        citationRate: res.library.citationRate, note: res.library.note,
        libraryDocCount: res.libraryDocCount || 0,
        sources: (res.library.sources || []).slice(0, 20),
        fragments: (res.library.fragments || []).slice(0, 30)
      };
    }
    if (res.horizontal) {
      payload.horizontal = {
        documentCount: res.horizontal.documentCount, pairCount: res.horizontal.pairCount,
        similarity: res.horizontal.similarity,
        pairs: (res.horizontal.pairs || []).slice(0, 20),
        byDoc: (res.horizontal.byDoc || []).slice(0, 20)
      };
    }
    if (res.aigc) {
      payload.aigc = {
        score: res.aigc.score, band: res.aigc.band, bandLabel: res.aigc.bandLabel,
        summary: res.aigc.summary, engineVersion: res.aigc.engineVersion,
        metrics: res.aigc.metrics, signals: res.aigc.signals,
        highRiskParagraphs: (res.aigc.highRiskParagraphs || []).slice(0, 5),
        highRiskParagraphCount: res.aigc.highRiskParagraphCount,
        suggestions: res.aigc.suggestions
      };
    }
    return payload;
  }

  function saveRecord() {
    var res = st.result;
    if (!res) return;
    if (!loggedIn()) { toast("登录小K账号后就能保存记录"); openLogin(); return; }
    if (st.saving) return;
    st.saving = true;
    var payload = recordPayload(res);
    var similarity = res.horizontal ? num(res.horizontal.similarity) : num(res.library && res.library.similarity);
    var aigcScore = res.aigc ? num(res.aigc.score) : null;
    callRpc("rpc_pf_report_add", {
      p_kind: res.kind, p_title: String(res.title || "未命名检测").slice(0, 120),
      p_doc_chars: num(res.doc && res.doc.charCount), p_word_count: num(res.doc && res.doc.wordCount),
      p_similarity: similarity, p_aigc_score: aigcScore,
      p_summary: {
        kind: res.kind, docCount: res.docCount || 1,
        similarity: similarity, aigcScore: aigcScore,
        bandLabel: res.aigc ? res.aigc.bandLabel : null,
        fragmentCount: res.library ? (res.library.fragments || []).length : 0
      },
      p_payload: payload
    }).then(function () {
      st.saving = false;
      st.records = null;
      toast("已保存到检测记录");
      if (st.view === "records") renderView();
    }).catch(function (e) {
      st.saving = false;
      toast(e && e.message ? e.message : "保存失败");
    });
  }

  function loadRecords(force) {
    if (!loggedIn()) { st.records = null; return Promise.resolve(null); }
    if (!force && st.records && Date.now() - st.recordsAt < 20000) return Promise.resolve(st.records);
    return callRpc("rpc_pf_report_list", { p_limit: 60 }).then(function (r) {
      st.records = r.reports || [];
      st.recordsAt = Date.now();
      return st.records;
    });
  }

  /* ---------- 各视图 ---------- */
  function tierBar() {
    var tiers = (st.pricing && st.pricing.tiers) || [];
    if (!tiers.length) return "";
    return '<div class="pfx-tiers" id="pfTiers">' + tiers.map(function (t) {
      return '<button type="button" class="pfx-tier' + (st.tier === t.key ? " on" : "") + '" data-pfx-tier="' + esc(t.key) + '">' +
        '<b>' + esc(t.label) + '</b><i>' + esc(t.live ? "可用" : (t.tagline || "预约中")) + '</i></button>';
    }).join("") + '</div>';
  }

  function itemChips() {
    var order = ["std_academic", "std_aigc", "std_library"];
    return order.map(function (sku) {
      var s0 = skuOf(sku);
      if (!s0) return "";
      var inc = isIncluded(s0);
      var on = inc || st.items.indexOf(sku) >= 0;
      return '<label class="pfx-opt' + (on ? " on" : "") + '">' +
        '<input type="checkbox" data-pf-item="' + esc(sku) + '"' + (on ? " checked" : "") + (inc ? " disabled" : "") + '>' +
        esc(s0.label) + ' <i class="pfx-price">' + esc(priceLabel(s0)) + '</i></label>';
    }).join("");
  }

  function quoteHtml() {
    if (st.tier !== "standard") return "";
    var chars = previewChars();
    var items = st.items.slice();
    var est = estimate(items, chars);
    var bal = st.wallet ? num(st.wallet.balance) : null;
    var short = bal !== null && bal * 100 < est.totalCents;
    var rows = est.lines.map(function (l) {
      return '<div class="pfx-ql"><span>' + esc(l.label) + '</span><b>' +
        (l.included ? "包含" : (fmtMoney(l.amountCents) + " 元")) + '</b></div>';
    }).join("");
    if (st.admin) {
      return '<div class="pfx-quote pfx-admin-quote">' +
        '<div class="pfx-qh"><b>管理员模式</b><span class="pfx-sub">标准版零成本，管理员免费使用（已解锁 30 天）</span></div>' +
        '<div class="pfx-qt"><span>合计</span><b>免费</b></div>' +
      '</div>';
    }
    return '<div class="pfx-quote">' +
      '<div class="pfx-qh"><b>费用预估</b><span class="pfx-sub">' +
        (chars ? (fmt(chars) + " 字符 ≈ " + est.k + " 千字（每项按千字计费，向上取整）") : "上传或粘贴后按字数自动估算") +
      '</span></div>' +
      rows +
      '<div class="pfx-qt"><span>合计</span><b>' + fmtMoney(est.totalCents) + ' 元</b></div>' +
      '<div class="pfx-qw">' +
        (loggedIn()
          ? ('<span class="pfx-sub">当前余额 <b>' + (bal === null ? "…" : fmtMoney(bal * 100) + " 元") + '</b>' +
             (short ? ' · 不够，<a href="#/llmproxy">去中转站用兑换码充值</a>' : '') +
             ' · <button type="button" class="pfx-linkbtn" data-pfx-act="admin-toggle">管理员入口</button></span>')
          : '<span class="pfx-sub">还没登录：<button type="button" class="pfx-linkbtn" data-pfx-act="login">登录小K账号</button> 后用余额支付</span>') +
        '<div class="pfx-admin-box" id="pfAdminBox" hidden>' +
          '<input class="pfx-input" id="pfAdminPass" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="管理密码">' +
          '<button type="button" class="pbtn" data-pfx-act="admin-go">验证</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function fillQuote() {
    var host = $("pfQuote");
    if (host) host.innerHTML = quoteHtml();
  }

  function cmpRows() {
    var items = ["check", "aigc", "rewrite", "library", "format"];
    var names = { check: "查重", aigc: "AIGC 检测", rewrite: "降重 / 改写", library: "项目库互检", format: "学校规则排版", preflight: "论文体检" };
    return items.map(function (it) {
      var std = null, pre = null;
      ((st.pricing && st.pricing.skus) || []).forEach(function (x) {
        if (x.item !== it) return;
        if (x.tier === "standard" && (!std || x.sort < std.sort)) std = x;
        if (x.tier === "premium" && (!pre || x.sort < pre.sort)) pre = x;
      });
      return '<div class="pfx-cmp-row"><span>' + esc(names[it] || it) + '</span>' +
        '<b>' + esc(std ? priceLabel(std) : "-") + '</b>' +
        '<b class="lock">' + esc(pre ? priceLabel(pre) : "-") + '</i></b></div>';
    }).join("");
  }

  function premiumPanel() {
    var cnt = (st.pricing && st.pricing.waitlistCount) || 0;
    return '<div class="pfx-card pfx-premium">' +
      '<div class="pfx-head"><b>增强包 <i class="pfx-lock">已可购买</i></b><span class="pfx-sub">在标准版之上放开：朱雀 AIGC 真实检测、BunnyScholar 专业改写、学术源上限提升</span></div>' +
      '<p class="pfx-note">增强包<b>不再等 PaperPass</b>：朱雀 AIGC 已接通（按千字计费），BunnyScholar 改写充值后即开。PaperPass 全库暂无可用的代理渠道，<b>不放进售卖的承诺里</b>；等以后接通会单独作为加购项出现。</p>' +
      '<div class="pfx-cmp">' +
        '<div class="pfx-cmp-row head"><span>项目</span><b>标准版</b><b>增强包</b></div>' +
        cmpRows() +
      '</div>' +
      '<div class="pfx-acts">' +
        '<input class="pfx-input" id="pfWaitEmail" type="email" maxlength="120" placeholder="邮箱（选填，开卖时通知你）">' +
        '<button type="button" class="pbtn solid" data-pfx-act="waitlist">加入增强包候补（选填邮箱）</button>' +
      '</div>' +
      '<div class="pfx-sub" id="pfWaitMsg" role="status">已有 ' + fmt(cnt) + ' 人预约</div>' +
    '</div>';
  }

  function viewCheck() {
    var libHint = loggedIn()
      ? '<span class="pfx-sub" id="pfLibHint">正在读取项目库…</span>'
      : '<span class="pfx-sub">登录小K账号后用余额支付；检测在浏览器本地跑</span>';
    if (st.tier === "premium") {
      return tierBar() + premiumPanel() + '<div id="pfResult"></div>';
    }
    return '' +
      tierBar() +
      '<div class="pfx-card">' +
        '<div class="pfx-head"><b>上传或粘贴论文</b>' + libHint + '</div>' +
        '<div class="pfx-src">' +
          '<label class="pbtn pfx-file">选择文件<input type="file" id="pfFile" accept=".docx,.txt,.md" multiple hidden></label>' +
          '<span class="pfx-files" id="pfFiles">支持 .docx / .txt / .md，可多选（多篇即横向互查）</span>' +
        '</div>' +
        '<textarea id="pfText" class="pfx-ta" rows="6" placeholder="也可以直接把正文粘贴到这里……"></textarea>' +
        '<div class="pfx-opts" id="pfItems">' + itemChips() + '</div>' +
        '<div id="pfQuote"></div>' +
        '<div class="pfx-acts">' +
          '<button type="button" class="pbtn solid" id="pfRun">' + (st.admin ? "开始检测（管理员免费）" : "用余额支付并检测") + '</button>' +
          '<button type="button" class="pbtn" id="pfClear">清空</button>' +
          '<span class="pfx-hint">原文只在本机浏览器处理，不上传；只有检索片段会发给学术源</span>' +
        '</div>' +
      '</div>' +
      '<div id="pfResult"></div>';
  }

  function viewLibrary() {
    if (!loggedIn()) {
      return '<div class="pfx-card pfx-gate"><b>项目库跟着小K账号走</b>' +
        '<p>登录后可以把自己往届的论文、课程作业入库，下次检测直接比对。一个账号通用，不用另外注册。</p>' +
        '<button type="button" class="pbtn solid" data-pfx-act="login">登录 / 注册小K账号</button></div>';
    }
    return '' +
      '<div class="pfx-card">' +
        '<div class="pfx-head"><b>添加文档到项目库</b><span class="pfx-sub">最多 30 篇 · 只存规范化正文用于比对</span></div>' +
        '<div class="pfx-src">' +
          '<label class="pbtn pfx-file">选择文件<input type="file" id="pfLibFile" accept=".docx,.txt,.md" multiple hidden></label>' +
          '<span class="pfx-files" id="pfLibFileTx">还没选文件（可以一次选多篇批量入库）</span>' +
        '</div>' +
        '<input type="text" id="pfLibTitle" class="pfx-input" maxlength="80" placeholder="标题（例如：2022 届 张三 毕业论文）">' +
        '<textarea id="pfLibText" class="pfx-ta" rows="4" placeholder="或者直接把正文粘贴到这里（不选文件时用它）"></textarea>' +
        '<div class="pfx-acts"><button type="button" class="pbtn solid" data-pfx-act="lib-add">入库</button>' +
        '<span class="pfx-hint">入库内容只用于你自己的检测，不会公开</span></div>' +
      '</div>' +
      '<div class="pfx-card"><div class="pfx-head"><b>库内文档</b><span class="pfx-sub" id="pfLibStat">加载中…</span></div>' +
        '<input type="text" id="pfLibSearch" class="pfx-input" maxlength="60" placeholder="按标题搜（比如：2022 届）">' +
        '<div id="pfLibList" class="pfx-list"><p class="pfx-empty-line">加载中…</p></div></div>';
  }

  function viewRewrite() {
    var modes = [["light", "轻度"], ["balanced", "均衡"], ["deep", "深度"]];
    return '' +
      '<div class="pfx-card">' +
        '<div class="pfx-head"><b>辅助改写（降重润色）</b><span class="pfx-sub">只改表达，不改事实 · 数字 / 引用 / 英文术语原样保留</span></div>' +
        '<textarea id="pfRwText" class="pfx-ta" rows="7" placeholder="粘贴需要润色的段落……"></textarea>' +
        '<div class="pfx-opts" id="pfRwModes">' +
          modes.map(function (m) {
            return '<button type="button" class="chip' + (m[0] === st.rwMode ? " on" : "") + '" data-pfx-mode="' + m[0] + '">' + m[1] + '</button>';
          }).join("") +
        '</div>' +
        '<div class="pfx-opts" id="pfRwEngines">' +
          '<button type="button" class="chip' + (st.rwEngine !== "bunny" ? " on" : "") + '" data-pfx-engine="local">本地规则（免费·不外发）</button>' +
          '<button type="button" class="chip' + (st.rwEngine === "bunny" ? " on" : "") + '" data-pfx-engine="bunny">BunnyScholar 专业改写（按字符扣费）</button>' +
        '</div>' +
        '<div class="pfx-acts">' +
          '<button type="button" class="pbtn solid" data-pfx-act="rewrite">开始改写</button>' +
          '<span class="pfx-hint">本地规则引擎，原文不外发；改写结果请逐句核对</span>' +
        '</div>' +
      '</div>' +
      '<div id="pfRwOut"></div>';
  }

  function renderRewriteOut() {
    var host = $("pfRwOut");
    if (!host) return;
    var r = st.rwResult;
    if (!r) { host.innerHTML = ""; return; }
    var html = '<div class="pfx-card">' +
      '<div class="pfx-head"><b>改写结果</b><span class="pfx-sub">' + r.changesCount + ' 处调整 · ' +
      (r.changed ? "内容有变化" : "这段没找到可改写的地方") + '</span></div>' +
      '<div class="pfx-kpis">' +
        kpi("改动处数", fmt(r.changesCount), "plain") +
        kpi("涉及段落", fmt(r.changedParagraphs), "plain") +
        kpi("疑似度参考", num(r.heuristics.aigcBefore).toFixed(1) + " → " + num(r.heuristics.aigcAfter).toFixed(1),
          num(r.heuristics.aigcAfter) <= num(r.heuristics.aigcBefore) ? "ok" : "plain") +
      '</div>' +
      '<textarea id="pfRwResult" class="pfx-ta" rows="8">' + esc(r.rewrittenText) + '</textarea>' +
      '<div class="pfx-acts"><button type="button" class="pbtn solid" data-pfx-act="rw-copy">复制改写结果</button>' +
      '<button type="button" class="pbtn" data-pfx-act="rw-docx">导出 Word</button></div>';
    if (r.changes && r.changes.length) {
      html += '<div class="pfx-sub-h">改动明细</div><div class="pfx-changes">';
      r.changes.slice(0, 30).forEach(function (c) {
        html += '<div class="pfx-change"><span class="pfx-change-o">' + esc(c.original) + '</span>' +
          '<span class="pfx-change-a">' + esc(c.replacement) + '</span>' +
          '<span class="pfx-change-r">' + esc(c.reason || "") + '</span></div>';
      });
      html += '</div>';
    }
    html += '<p class="pfx-disc">' + esc((r.disclaimers || []).join(" ")) + '</p></div>';
    host.innerHTML = html;
  }

  function doRewrite() {
    var el = $("pfRwText");
    var text = el ? el.value : "";
    if (!text.trim()) { toast("先粘贴要改写的正文"); return; }
    if (text.length > 60000) { toast("一次最多 6 万字，分几次来更稳"); return; }
    if (!loggedIn()) { toast("先登录小K账号，再用余额支付"); openLogin(); return; }
    var btn = document.querySelector('[data-pfx-act="rewrite"]');
    if (st.rwEngine === "bunny") { return doBunnyRewrite(text, btn); }
    if (btn) { btn.disabled = true; btn.textContent = "正在支付…"; }
    var wordCount = 0;
    ensureEngine().then(function (eng) {
      var parsed = eng.assembleDocument(text, "past.txt");
      wordCount = parsed.wordCount;
      return payOrder(["std_rewrite"], wordCount, "辅助改写");
    }).then(function () {
      if (btn) btn.textContent = "改写中…";
      return ensureEngine();
    }).then(function (eng) {
      st.rwResult = eng.rewriteTextLocal(text, st.rwMode || "balanced");
      st.rwResult.paid = true;
      if (btn) { btn.disabled = false; btn.textContent = "开始改写"; }
      renderRewriteOut();
    }).catch(function (err) {
      if (btn) { btn.disabled = false; btn.textContent = "开始改写"; }
      toast((err && err.message) || "改写没跑成");
    });
  }

  /* BunnyScholar 专业改写（走 /ai/v1/rewrite，key 在服务端；按字符计费由账号余额出） */
  function doBunnyRewrite(text, btn) {
    if (text.length > 2000) { toast("BunnyScholar 单次最多 2000 计费字符，请先分段"); return; }
    var a = account();
    var quality = st.rwMode === "deep" ? "high" : (st.rwMode === "light" ? "low" : "medium");
    if (btn) { btn.disabled = true; btn.textContent = "改写中…"; }
    fetch("/ai/v1/rewrite", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + ((a && a.key) || "") },
      body: JSON.stringify({ text: text, quality: quality })
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (btn) { btn.disabled = false; btn.textContent = "开始改写"; }
        var j = res.j || {};
        if (!res.ok || !j.ok) {
          var code = j.code || (j.detail ? "error" : "failed");
          toast(code === "insufficient_balance" ? "BunnyScholar 余额不足，需要先在开放平台充值" : (j.msg || j.detail || "改写失败"));
          return;
        }
        var out = (j.data && j.data.text) || "";
        if (!out) { toast("BunnyScholar 没返回文本"); return; }
        st.rwResult = {
          rewrittenText: out, changesCount: 0, changed: out !== text, changedParagraphs: 0,
          changes: [], engine: "bunnyscholar",
          heuristics: { aigcBefore: 0, aigcAfter: 0 },
          disclaimers: ["BunnyScholar 专业改写（" + quality + " 档）· 按计费字符扣费 " + ((j.usage && j.usage.amount) != null ? j.usage.amount + " 元" : "见账单") + "。改写后请逐句核对事实。"],
          paid: true
        };
        renderRewriteOut();
        toast("改写完成");
      }).catch(function (e) {
        if (btn) { btn.disabled = false; btn.textContent = "开始改写"; }
        toast((e && e.message) || "改写没跑成");
      });
  }

  /* 高级版预约 */
  function addWaitlist(btn) {
    if (!loggedIn()) { toast("先登录小K账号再预约"); openLogin(); return; }
    var emailEl = $("pfWaitEmail");
    var email = emailEl ? emailEl.value.trim() : "";
    if (btn) { btn.disabled = true; btn.textContent = "提交中…"; }
    callRpc("rpc_pf_waitlist_add", { p_email: email, p_note: "" }).then(function (r) {
      if (btn) { btn.disabled = false; btn.textContent = "已预约"; }
      if (emailEl) emailEl.value = "";
      var msg = $("pfWaitMsg");
      if (msg) msg.textContent = "预约成功" + (email ? "（开卖时发邮件到 " + email + "）" : "") + " · 已有 " + fmt(r.waitlistCount) + " 人预约";
      st.pricing = null;
      toast("已预约高级版");
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = "预约高级版"; }
      toast((e && e.message) || "预约失败");
    });
  }

  /* ---------- 学校规则排版（标准版免费包含，只改格式不改文字） ---------- */
  function viewFormat() {
    var profs = [["dxat", "滇西应用技术大学"], ["generic", "通用中文学位论文"]];
    return '' +
      '<div class="pfx-card">' +
        '<div class="pfx-head"><b>学校规则排版</b><span class="pfx-sub">只改格式：字体 / 字号 / 行距 / 缩进 / 标题层级 / 页边距，正文一个字不动</span></div>' +
        '<div class="pfx-opts" id="pfFmtProfiles">' +
          profs.map(function (m) {
            return '<button type="button" class="chip' + (m[0] === st.fmtProfile ? " on" : "") + '" data-pfx-fmt="' + m[0] + '">' + m[1] + '</button>';
          }).join("") +
        '</div>' +
        '<div class="pfx-src">' +
          '<label class="pbtn pfx-file">选择 .docx<input type="file" id="pfFmtFile" accept=".docx" hidden></label>' +
          '<span class="pfx-files" id="pfFmtFileTx">排版要用 Word 原文件（.docx），不要 PDF</span>' +
        '</div>' +
        '<div class="pfx-acts">' +
          '<button type="button" class="pbtn solid" data-pfx-act="fmt-run">开始排版</button>' +
          '<span class="pfx-hint">标准版免费包含；排完会校验正文与原文完全一致，不一致就不输出</span>' +
        '</div>' +
      '</div>' +
      '<div id="pfFmtOut"></div>';
  }

  function renderFormatOut() {
    var host = $("pfFmtOut");
    if (!host) return;
    var r = st.fmtResult;
    if (!r) { host.innerHTML = ""; return; }
    var c = r.counts || {};
    host.innerHTML = '<div class="pfx-card">' +
      '<div class="pfx-head"><b>排版完成</b><span class="pfx-sub">' + esc(r.profileLabel) + ' · 共 ' + fmt(r.paragraphs) + ' 段</span></div>' +
      '<div class="pfx-kpis">' +
        kpi("题目", fmt(c.title), "plain") + kpi("章标题", fmt(c.h1), "plain") + kpi("节/小节", fmt(num(c.h2) + num(c.h3)), "plain") +
      '</div>' +
      '<div class="pfx-list" style="margin-top:12px">' +
        row("正文段落", fmt(c.body) + " 段") +
        row("图表题注", fmt(c.caption) + " 条") +
        row("参考文献条目", fmt(c.refs) + " 条") +
        row("正文一致性校验", r.textUnchanged ? "✅ 与原文完全一致（逐段比对）" : "❌ 不一致") +
        row("页面设置", "A4 · 上下 " + (r.page.top / 567).toFixed(2) + "cm · 左 " + (r.page.left / 567).toFixed(2) + "cm · 右 " + (r.page.right / 567).toFixed(2) + "cm") +
      '</div>' +
      '<ul class="pfx-sugg" style="margin-top:12px">' + (r.rules || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join("") + '</ul>' +
      '<div class="pfx-acts" style="margin-top:12px"><button type="button" class="pbtn solid" data-pfx-act="fmt-download">下载排版后的 Word</button>' +
      '<span class="pfx-hint">在 Word / WPS 里打开，按 F9 可以刷新目录页码</span></div>' +
      '<p class="pfx-disc">排版只动格式：字号字体、行距、缩进、标题层级与页边距。文字内容、图片、表格与页码域都原样保留；' +
      '如学校模板还要求封面、页眉页脚或特殊目录格式，请在下载后的文档里补一下。</p>' +
      '</div>';
  }

  function row(label, value) {
    return '<div class="pfx-row"><span class="pfx-row-t">' + esc(label) + '</span><span class="pfx-row-s">' + esc(value) + '</span></div>';
  }

  function bindFormatView() {
    var f = $("pfFmtFile");
    if (f) {
      f.onchange = function () {
        st.fmtFile = (f.files || [])[0] || null;
        var tx = $("pfFmtFileTx");
        if (tx) tx.textContent = st.fmtFile ? st.fmtFile.name : "排版要用 Word 原文件（.docx），不要 PDF";
      };
    }
  }

  function runFormat() {
    if (!st.fmtFile) { toast("先选一个 .docx 文件"); return; }
    var f = st.fmtFile;
    if (!/\.docx$/i.test(f.name || "")) { toast("排版只接受 .docx（旧版 .doc 请先另存为 .docx）"); return; }
    if (f.size > 30 * 1024 * 1024) { toast("文件超过 30MB"); return; }
    var out = $("pfFmtOut");
    if (out) out.innerHTML = '<div class="pfx-card pfx-loading">正在套用规则并校验正文…</div>';
    ensureEngine().then(function (eng) {
      return f.arrayBuffer().then(function (buf) {
        return eng.applySchoolRules(new Uint8Array(buf), st.fmtProfile);
      }).then(function (res) {
        st.fmtBytes = res.bytes;
        st.fmtResult = { profile: res.profile, profileLabel: res.profileLabel, paragraphs: res.paragraphs, counts: res.counts, page: res.page, textUnchanged: res.textUnchanged, rules: eng.FORMAT_RULES_TEXT || [] };
        renderFormatOut();
        toast("排版完成，正文已逐段校验");
      });
    }).catch(function (e) {
      if (out) out.innerHTML = '<div class="pfx-card pfx-err"><b>这次没排成</b><p>' + esc((e && e.message) || "未知错误") + '</p></div>';
    });
  }

  function downloadFormatted() {
    if (!st.fmtBytes) { toast("还没有排版结果"); return; }
    var base = ((st.fmtFile && st.fmtFile.name) || "论文").replace(/\.docx$/i, "");
    download(base + "_排版后.docx", new Blob([st.fmtBytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
  }

  /* ---------- 论文体检（结构/引用/行文/规范，本地计算，免费） ---------- */
  function viewPreflight() {
    return '' +
      '<div class="pfx-card">' +
        '<div class="pfx-head"><b>论文体检</b><span class="pfx-sub">结构 40 · 引用 25 · 行文 20 · 学术规范 15，满分 100；本地算，不联网</span></div>' +
        '<div class="pfx-src">' +
          '<label class="pbtn pfx-file">选择 .docx<input type="file" id="pfPffFile" accept=".docx,.txt,.md" hidden></label>' +
          '<span class="pfx-files" id="pfPffFileTx">也可以直接粘贴正文</span>' +
        '</div>' +
        '<textarea id="pfPffText" class="pfx-ta" rows="5" placeholder="粘贴论文正文，或上传 .docx（会先抽正文）"></textarea>' +
        '<div class="pfx-acts">' +
          '<button type="button" class="pbtn solid" data-pfx-act="pff-run">开始体检</button>' +
          '<span class="pfx-hint">纯本地检查：章节齐不齐、引用对不对得上、有没有占位符等</span>' +
        '</div>' +
      '</div>' +
      '<div id="pfPffOut"></div>';
  }

  function renderPreflightOut() {
    var host = $("pfPffOut");
    if (!host) return;
    var r = st.pffResult;
    if (!r) { host.innerHTML = ""; return; }
    var html = ['<div class="pfx-card">'];
    html.push('<div class="pfx-head"><b>体检结果 · ' + esc(r.grade) + '</b><span class="pfx-sub">' + fmt(r.file.wordCount) + ' 字 · ' + fmt(r.file.paragraphCount) + ' 段 · ' + esc(r.engineVersion) + '</span></div>');
    html.push('<div class="pfx-kpis">' + kpi("综合得分", r.score + " / 100", r.score >= 85 ? "ok" : (r.score >= 70 ? "mid" : "high")) +
      kpi("章节", r.structure.presentCount + " / " + r.structure.expectedCount, "plain") +
      kpi("参考文献", fmt(r.citations.referenceCount) + " 条", "plain") + '</div>');
    html.push('<div class="pfx-list" style="margin-top:12px">');
    (r.dimensions || []).forEach(function (d) {
      html.push('<div class="pfx-row"><span class="pfx-row-t">' + esc(d.label) + '</span><span class="pfx-row-s">' + esc(d.summary) + '</span>' +
        '<b class="pfx-badge ' + (d.score / d.max >= 0.85 ? "ok" : d.score / d.max >= 0.6 ? "mid" : "high") + '">' + d.score + ' / ' + d.max + '</b></div>');
    });
    html.push('</div>');
    if ((r.structure.missing || []).length) {
      html.push('<div class="pfx-sub-h">缺少的章节</div><div class="pfx-list">');
      r.structure.missing.forEach(function (m) {
        html.push('<div class="pfx-row"><span class="pfx-row-t">' + esc(m.label) + (m.required ? ' <i class="pfx-kind">必需</i>' : ' <i class="pfx-kind">可选</i>') + '</span><span class="pfx-row-s">' + esc(m.hint) + '</span></div>');
      });
      html.push('</div>');
    }
    if ((r.actions || []).length) {
      html.push('<div class="pfx-sub-h">建议处理</div><div class="pfx-list">');
      r.actions.slice(0, 12).forEach(function (a) {
        html.push('<div class="pfx-row"><span class="pfx-row-t">' + esc(a.title) + '</span><span class="pfx-row-s">' + esc(a.detail) + '</span></div>');
      });
      html.push('</div>');
    }
    html.push('<div class="pfx-acts" style="margin-top:12px"><button type="button" class="pbtn solid" data-pfx-act="pff-save">保存到检测记录</button>' +
      '<span class="pfx-hint">' + esc(r.grade || "") + ' · 综合 ' + r.score + ' 分</span></div>');
    html.push('<p class="pfx-disc">' + esc(r.disclaimer || "") + '</p>');
    html.push('</div>');
    host.innerHTML = html.join("");
  }

  function bindPreflightView() {
    var f = $("pfPffFile");
    if (f) {
      f.onchange = function () {
        var file = (f.files || [])[0];
        if (!file) return;
        var tx = $("pfPffFileTx");
        if (tx) tx.textContent = "正在读取 " + file.name + "…";
        ensureEngine().then(function (eng) {
          return fileToText(eng, file).then(function (text) {
            var ta = $("pfPffText");
            if (ta) ta.value = text;
            if (tx) tx.textContent = file.name + " · " + fmt(text.length) + " 字符";
          });
        }).catch(function (e) { if (tx) tx.textContent = (e && e.message) || "读取失败"; });
      };
    }
  }

  function runPreflight() {
    var ta = $("pfPffText");
    var text = ta ? ta.value : "";
    if (text.trim().length < 40) { toast("粘贴或上传正文后再体检"); return; }
    ensureEngine().then(function (eng) {
      var parsed = eng.assembleDocument(text, "paste.txt");
      st.pffResult = eng.preflightText(parsed.text, parsed.paragraphs, { wordCount: parsed.wordCount, titleHint: parsed.titleHint });
      renderPreflightOut();
    }).catch(function (e) { toast((e && e.message) || "体检没跑成"); });
  }

  function savePreflightRecord(btn) {
    var r = st.pffResult;
    if (!r) return;
    if (!loggedIn()) { toast("登录小K账号后就能保存记录"); openLogin(); return; }
    if (btn) { btn.disabled = true; btn.textContent = "保存中…"; }
    var payload = { preflight: r };
    callRpc("rpc_pf_report_add", {
      p_kind: "preflight",
      p_title: (r.file && r.file.titleHint ? r.file.titleHint : "论文体检").slice(0, 120),
      p_doc_chars: num(r.file && r.file.charCount), p_word_count: num(r.file && r.file.wordCount),
      p_similarity: 0, p_aigc_score: null,
      p_summary: { kind: "preflight", score: r.score, grade: r.grade, dims: (r.dimensions || []).map(function (d) { return [d.label, d.score, d.max]; }) },
      p_payload: payload
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = "已保存"; }
      toast("已保存到检测记录");
      st.records = null;
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = "保存到检测记录"; }
      toast((e && e.message) || "保存失败");
    });
  }

  function viewRecords() {
    if (!loggedIn()) {
      return '<div class="pfx-card pfx-gate"><b>检测记录跟着小K账号走</b>' +
        '<p>登录后保存的检测报告会留在账号里，换设备也能看。</p>' +
        '<button type="button" class="pbtn solid" data-pfx-act="login">登录 / 注册小K账号</button></div>';
    }
    return '<div class="pfx-card"><div class="pfx-head"><b>检测记录</b><span class="pfx-sub" id="pfRecStat">加载中…</span></div>' +
      '<div id="pfRecList" class="pfx-list"><p class="pfx-empty-line">加载中…</p></div></div>';
  }

  function renderView() {
    var pane = $("pfPane");
    if (!pane) return;
    if (st.view === "library") pane.innerHTML = viewLibrary();
    else if (st.view === "records") pane.innerHTML = viewRecords();
    else if (st.view === "rewrite") pane.innerHTML = viewRewrite();
    else if (st.view === "format") pane.innerHTML = viewFormat();
    else if (st.view === "preflight") pane.innerHTML = viewPreflight();
    else pane.innerHTML = viewCheck();
    var tabs = $("pfTabs");
    if (tabs) {
      Array.prototype.forEach.call(tabs.querySelectorAll("button"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-pfx-tab") === st.view);
      });
    }
    if (st.view === "check") {
      bindCheckView();
      fillQuote();
      if (st.result) renderResult();
      if (loggedIn()) {
        loadLibrary(false).then(function (lib) {
          var hint = $("pfLibHint");
          if (!hint) return;
          var n = (lib || []).length;
          hint.textContent = n ? ("项目库已有 " + n + " 篇，检测时会自动比对") : "项目库还是空的，先到「项目库」添加往届论文";
        }).catch(function () {});
      }
    } else if (st.view === "library") {
      bindLibraryView();
    } else if (st.view === "rewrite") {
      renderRewriteOut();
    } else if (st.view === "format") {
      bindFormatView();
      renderFormatOut();
    } else if (st.view === "preflight") {
      bindPreflightView();
      renderPreflightOut();
    } else {
      bindRecordsView();
    }
  }

  function bindCheckView() {
    var file = $("pfFile");
    if (file) {
      file.onchange = function () {
        st.files = [];
        var names = [];
        var list = Array.prototype.slice.call(file.files || []);
        if (!list.length) { updateFilesTx(); return; }
        var tx = $("pfFiles");
        if (tx) tx.textContent = "正在读取 " + list.length + " 个文件…";
        ensureEngine().then(function (eng) {
          var chain = Promise.resolve();
          list.forEach(function (f) {
            chain = chain.then(function () {
              return fileToText(eng, f).then(function (text) {
                st.files.push({ name: f.name, text: text });
                names.push(f.name);
              }).catch(function (e) {
                names.push((f.name || "文件") + "（" + (e.message || "读取失败") + "）");
              });
            });
          });
          return chain;
        }).then(function () {
          updateFilesTx();
        }).catch(function (e) {
          toast((e && e.message) || "读取文件失败");
          updateFilesTx();
        });
      };
    }
    /* 检测项勾选：至少留一项；改了就重算报价 */
    Array.prototype.forEach.call(document.querySelectorAll("[data-pf-item]"), function (cb) {
      if (cb.disabled) return;
      cb.onchange = function () {
        var sku = cb.getAttribute("data-pf-item");
        var i = st.items.indexOf(sku);
        if (cb.checked && i < 0) st.items.push(sku);
        if (!cb.checked && i >= 0) st.items.splice(i, 1);
        if (!st.items.length) { cb.checked = true; st.items.push(sku); toast("至少留一项检测"); }
        var lab = cb.closest("label");
        if (lab) lab.classList.toggle("on", cb.checked);
        fillQuote();
      };
    });
    var ta = $("pfText");
    if (ta) ta.oninput = function () { fillQuote(); };
    var runBtn = $("pfRun");
    if (runBtn) runBtn.onclick = runCheck;
    var clearBtn = $("pfClear");
    if (clearBtn) clearBtn.onclick = function () {
      st.files = []; st.result = null;
      var t = $("pfText"); if (t) t.value = "";
      var f = $("pfFile"); if (f) f.value = "";
      updateFilesTx();
      renderResult();
    };
  }

  function updateFilesTx() {
    var tx = $("pfFiles");
    if (!tx) return;
    if (!st.files.length) { tx.textContent = "支持 .docx / .txt / .md，可多选（多篇即横向互查）"; return; }
    tx.innerHTML = st.files.map(function (f) {
      return '<span class="pfx-filechip">' + esc(f.name) + ' · ' + fmt(f.text.replace(/\s/g, "").length) + ' 字符</span>';
    }).join("");
  }

  function bindLibraryView() {
    var fileInput = $("pfLibFile");
    var pickedList = [];
    if (fileInput) {
      fileInput.onchange = function () {
        pickedList = Array.prototype.slice.call(fileInput.files || []);
        var tx = $("pfLibFileTx");
        if (tx) {
          tx.innerHTML = pickedList.length
            ? pickedList.map(function (f) { return '<span class="pfx-filechip">' + esc(f.name) + '</span>'; }).join("")
            : "还没选文件（可以一次选多篇批量入库）";
        }
        var title = $("pfLibTitle");
        if (title && pickedList.length === 1 && !title.value.trim()) {
          title.value = pickedList[0].name.replace(/\.[A-Za-z0-9]+$/, "").slice(0, 80);
        }
      };
    }
    st._pickedLibFiles = function () { return pickedList; };
    var search = $("pfLibSearch");
    if (search) search.oninput = function () { renderLibraryList(st.lib || []); };
    loadLibrary(true).then(function (lib) {
      renderLibraryList(lib || []);
    }).catch(function (e) {
      var host = $("pfLibList");
      if (host) host.innerHTML = '<p class="pfx-empty-line">' + esc((e && e.message) || "读取失败") + '</p>';
    });
  }

  function renderLibraryList(list) {
    var host = $("pfLibList");
    if (!host) return;
    var stat = $("pfLibStat");
    if (stat) stat.textContent = list.length ? ("共 " + list.length + " 篇 / 上限 30") : "还是空的";
    if (!list.length) {
      host.innerHTML = '<p class="pfx-empty-line">还没有文档。把你往届的论文或课程作业加进来，之后检测新论文就能比对了。</p>';
      return;
    }
    var kw = (($("pfLibSearch") || {}).value || "").trim().toLowerCase();
    var shown = kw ? list.filter(function (d) { return String(d.title || "").toLowerCase().indexOf(kw) >= 0; }) : list;
    if (stat) stat.textContent = kw ? ("匹配 " + shown.length + " / 共 " + list.length + " 篇") : ("共 " + list.length + " 篇 / 上限 30");
    if (!shown.length) { host.innerHTML = '<p class="pfx-empty-line">没有匹配「' + esc(kw) + '」的文档。</p>'; return; }
    host.innerHTML = shown.map(function (d) {
      return '<div class="pfx-row"><span class="pfx-row-t">' + esc(d.title) + '</span>' +
        '<span class="pfx-row-s">' + fmt(Math.round(num(d.normText ? d.normText.length : d.charCount))) + ' 有效字符 · ' +
        esc(timeTx(d.createdAt)) + '</span>' +
        '<button type="button" class="pfx-mini" data-pfx-del="' + esc(d.id) + '">删除</button></div>';
    }).join("");
  }

  function bindRecordsView() {
    loadRecords(true).then(function (list) {
      renderRecordsList(list || []);
    }).catch(function (e) {
      var host = $("pfRecList");
      if (host) host.innerHTML = '<p class="pfx-empty-line">' + esc((e && e.message) || "读取失败") + '</p>';
    });
  }

  function renderRecordsList(list) {
    var host = $("pfRecList");
    if (!host) return;
    var stat = $("pfRecStat");
    if (stat) stat.textContent = list.length ? ("最近 " + list.length + " 条") : "";
    if (!list.length) {
      host.innerHTML = '<p class="pfx-empty-line">还没有检测记录。跑一次检测后点「保存到检测记录」。</p>';
      return;
    }
    var kinds = { check: "检测", horizontal: "横向互查", preflight: "论文体检", rewrite: "改写" };
    host.innerHTML = list.map(function (r) {
      var sim = num(r.similarity).toFixed(1) + "%";
      var aigc = r.aigcScore == null ? "" : ' · AIGC ' + num(r.aigcScore).toFixed(1);
      return '<div class="pfx-row"><span class="pfx-row-t">' + esc(r.title) +
        ' <i class="pfx-kind">' + esc(kinds[r.kind] || r.kind) + '</i></span>' +
        '<span class="pfx-row-s">' + esc(sim) + esc(aigc) + ' · ' + fmt(r.wordCount) + ' 字 · ' + esc(timeTx(r.createdAt)) + '</span>' +
        '<button type="button" class="pfx-mini" data-pfx-open="' + esc(r.id) + '">查看</button>' +
        '<button type="button" class="pfx-mini" data-pfx-delrec="' + esc(r.id) + '">删除</button></div>';
    }).join("");
  }

  /* ---------- 事件委托 ---------- */
  function onClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var tab = t.closest("[data-pfx-tab]");
    if (tab) { st.view = tab.getAttribute("data-pfx-tab"); renderView(); return; }
    var fmtBtn = t.closest("[data-pfx-fmt]");
    if (fmtBtn) {
      st.fmtProfile = fmtBtn.getAttribute("data-pfx-fmt") === "generic" ? "generic" : "dxat";
      Array.prototype.forEach.call(document.querySelectorAll("[data-pfx-fmt]"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-pfx-fmt") === st.fmtProfile);
      });
      return;
    }
    var eng = t.closest("[data-pfx-engine]");
    if (eng) {
      st.rwEngine = eng.getAttribute("data-pfx-engine");
      Array.prototype.forEach.call(document.querySelectorAll("[data-pfx-engine]"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-pfx-engine") === st.rwEngine);
      });
      return;
    }
    var mode = t.closest("[data-pfx-mode]");
    if (mode) {
      st.rwMode = mode.getAttribute("data-pfx-mode");
      Array.prototype.forEach.call(document.querySelectorAll("[data-pfx-mode]"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-pfx-mode") === st.rwMode);
      });
      if (st.rwResult) { st.rwResult = null; renderRewriteOut(); }
      return;
    }
    var tierBtn = t.closest("[data-pfx-tier]");
    if (tierBtn) {
      st.tier = tierBtn.getAttribute("data-pfx-tier") === "premium" ? "premium" : "standard";
      renderView();
      return;
    }
    var act = t.closest("[data-pfx-act]");
    if (act) {
      var a = act.getAttribute("data-pfx-act");
      if (a === "login") openLogin();
      else if (a === "waitlist") addWaitlist(act);
      else if (a === "admin-toggle") { var box = $("pfAdminBox"); if (box) { box.hidden = !box.hidden; if (!box.hidden) { var ip = $("pfAdminPass"); if (ip) ip.focus(); } } }
      else if (a === "admin-go") unlockAdmin();
      else if (a === "goto-premium") { st.tier = "premium"; st.view = "check"; renderView(); }
      else if (a === "rw-pay") doRewrite();
      else if (a === undefined) {}
      else if (a === "rewrite") doRewrite();
      else if (a === "fmt-run") runFormat();
      else if (a === "pff-run") runPreflight();
      else if (a === "pff-save") savePreflightRecord(act);
      else if (a === "fmt-download") downloadFormatted();
      else if (a === "rw-copy") copyRewrite();
      else if (a === "rw-docx") exportRewriteDocx();
      else if (a === "save") saveRecord();
      else if (a === "html" || a === "md" || a === "docx" || a === "json") exportResult(a);
      else if (a === "lib-add") addLibraryDoc(act);
      return;
    }
    var del = t.closest("[data-pfx-del]");
    if (del) { removeLibraryDoc(del.getAttribute("data-pfx-del"), del); return; }
    var delRec = t.closest("[data-pfx-delrec]");
    if (delRec) { removeRecord(delRec.getAttribute("data-pfx-delrec"), delRec); return; }
    var open = t.closest("[data-pfx-open]");
    if (open) { openRecord(open.getAttribute("data-pfx-open")); return; }
  }

  function addLibraryDoc(btn) {
    if (!loggedIn()) { openLogin(); return; }
    var picked = st._pickedLibFiles ? st._pickedLibFiles() : [];
    var titleEl = $("pfLibTitle");
    var title = titleEl ? titleEl.value.trim() : "";
    var textEl = $("pfLibText");
    var pasted = textEl ? textEl.value : "";
    if (!picked.length && !pasted.trim()) { toast("先选文件，或把正文粘贴进来"); return; }
    btn.disabled = true;
    var oldTx = btn.textContent;
    var done = 0, failed = [];
    var jobs = picked.length ? picked.slice() : null;

    ensureEngine().then(function (eng) {
      function one(job) {
        var source = jobs ? fileToText(eng, job).then(function (t) { return { name: job.name, text: t }; })
                          : Promise.resolve({ name: "粘贴的文本.txt", text: pasted });
        return source.then(function (item) {
          var parsed = eng.assembleDocument(item.text, item.name);
          if (parsed.wordCount < 30) throw new Error(item.name + " 内容太短（至少 30 字）");
          var normText = eng.normalizeForMatch(parsed.text).norm;
          return callRpc("rpc_pf_library_add", {
            p_title: (jobs && jobs.length > 1 ? (parsed.titleHint || item.name) : (title || parsed.titleHint || item.name)).slice(0, 80),
            p_norm_text: normText,
            p_char_count: parsed.charCount, p_word_count: parsed.wordCount,
            p_filename: item.name, p_source_format: parsed.sourceFormat
          });
        }).then(function () { done += 1; }, function (e) { failed.push(itemName(job) + "：" + ((e && e.message) || "失败")); });
      }
      function itemName(job) { return job ? (job.name || "文件") : "粘贴的文本"; }
      if (!jobs) return one(null);
      var chain = Promise.resolve();
      jobs.forEach(function (job, i) {
        chain = chain.then(function () {
          btn.textContent = "入库中 " + (i + 1) + "/" + jobs.length + "…";
          return one(job);
        });
      });
      return chain;
    }).then(function () {
      btn.disabled = false; btn.textContent = oldTx;
      toast(done ? ("已入库 " + done + " 篇" + (failed.length ? "，" + failed.length + " 篇失败" : "")) : "一篇都没入库成功");
      if (failed.length) { var host = $("pfLibStat"); if (host) host.textContent = failed.join("；").slice(0, 120); }
      var ti = $("pfLibTitle"); if (ti) ti.value = "";
      var fi = $("pfLibFile"); if (fi) fi.value = "";
      var tx = $("pfLibFileTx"); if (tx) tx.textContent = "还没选文件（可以一次选多篇批量入库）";
      var lt = $("pfLibText"); if (lt) lt.value = "";
      st._pickedLibFiles = function () { return []; };
      st.lib = null;
      loadLibrary(true).then(function (lib) { renderLibraryList(lib || []); }).catch(function () {});
    }).catch(function (e) {
      btn.disabled = false; btn.textContent = oldTx;
      toast((e && e.message) || "入库失败");
    });
  }

  function removeLibraryDoc(id, btn) {
    if (!id) return;
    btn.disabled = true;
    callRpc("rpc_pf_library_del", { p_id: Number(id) }).then(function () {
      toast("已删除");
      st.lib = null;
      return loadLibrary(true);
    }).then(function (lib) {
      renderLibraryList(lib || []);
    }).catch(function (e) {
      btn.disabled = false;
      toast((e && e.message) || "删除失败");
    });
  }

  function removeRecord(id, btn) {
    if (!id) return;
    btn.disabled = true;
    callRpc("rpc_pf_report_del", { p_id: Number(id) }).then(function () {
      toast("已删除");
      st.records = null;
      return loadRecords(true);
    }).then(function (list) {
      renderRecordsList(list || []);
    }).catch(function (e) {
      btn.disabled = false;
      toast((e && e.message) || "删除失败");
    });
  }

  function openRecord(id) {
    callRpc("rpc_pf_report_get", { p_id: Number(id) }).then(function (r) {
      var rep = r.report;
      var p = rep.payload || {};
      /* 体检记录：直接回体检页签显示 */
      if (p.preflight) {
        st.pffResult = p.preflight;
        st.view = "preflight";
        renderView();
        var pfHost = $("pfPffOut") || $("pfFmtOut"); if (pfHost && pfHost.scrollIntoView) try { pfHost.scrollIntoView({ block: "start" }); } catch (e) {}
        return;
      }
      var res = {
        kind: p.kind || rep.kind, title: rep.title, createdAt: rep.createdAt,
        doc: p.doc || { charCount: rep.docChars, wordCount: rep.wordCount, paragraphCount: null },
        library: p.library || null, horizontal: p.horizontal || null, aigc: p.aigc || null,
        academic: p.academic || null, tier: p.tier || "standard", paid: p.paid || null,
        docCount: p.docCount || 1,
        libraryDocCount: p.library && p.library.libraryDocCount != null ? p.library.libraryDocCount : null
      };
      st.result = res;
      st.view = "check";
      renderView();
      var host = $("pfResult");
      if (host && host.scrollIntoView) try { host.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (err) {}
    }).catch(function (e) {
      toast((e && e.message) || "打开失败");
    });
  }

  /* ---------- 挂载 ---------- */
  function mount() {
    var root = document.getElementById("pfRoot");
    if (!root) return;
    if (!st.mounted) {
      root.innerHTML = '<div class="pfx-wrap">' +
        '<div class="seg pfx-tabs" id="pfTabs" role="tablist">' +
          '<button type="button" data-pfx-tab="check" class="on">检测</button>' +
          '<button type="button" data-pfx-tab="library">项目库</button>' +
          '<button type="button" data-pfx-tab="rewrite">改写</button>' +
          '<button type="button" data-pfx-tab="format">排版</button>' +
          '<button type="button" data-pfx-tab="preflight">体检</button>' +
          '<button type="button" data-pfx-tab="records">记录</button>' +
        '</div>' +
        '<div id="pfPane"></div>' +
        '</div>';
      root.addEventListener("click", onClick);
      st.mounted = true;
    }
    loadPricing(false).catch(function () { return null; }).then(function () {
      return Promise.all([loadWallet(), loadAdminState().catch(function () { return false; })]);
    }).then(function () {
      if (st.mounted) renderView();
    });
    renderView();
    ensureEngine().catch(function () {
      var pane = $("pfPane");
      if (pane) pane.innerHTML = '<div class="pfx-card pfx-err"><b>检测引擎没加载成功</b><p>请检查网络后重试；仍不行就刷新页面。</p></div>';
    });
  }

  window.__pfMount = mount;
  /* 账号状态变化（登录 / 退出）后重画当前视图 */
  window.addEventListener("storage", function (e) {
    if (e.key === "xz_acct") {
      st.lib = null; st.records = null;
      if (st.mounted) renderView();
    }
  });
})();
