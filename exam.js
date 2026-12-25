(function(){
"use strict";
/* ExamBoost AI — 前端逻辑（原生 JS，无构建） */
"use strict";

const EXAM_ROOT = () => document.getElementById("examRoot");
const $ = (id) => { const r = EXAM_ROOT(); if (r) { const el = r.querySelector('[id="' + id + '"]'); if (el) return el; } return document.getElementById(id); };
const exAll = (sel) => { const r = EXAM_ROOT(); return Array.prototype.slice.call((r || document).querySelectorAll(sel)); };
const exOne = (sel) => { const r = EXAM_ROOT(); return (r || document).querySelector(sel); };
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ---------------- API ---------------- */
// 网站嵌入时，前端与后端可不在同一域/同一子路径。
// 优先级：script 标签 data-api-base > /api/config 返回的 api_base > 当前页面 origin
let API_BASE = "https://exam.xiaokai-useful-box.us.ci";
async function _fetchConfig() {
  try {
    const r = await fetch("/api/config", {cache:"no-store"});
    if (r.ok) {
      const d = await r.json();
      if (d && d.api_base) API_BASE = d.api_base.replace(/\/$/,"");
    }
  } catch(e) { /* 忽略，保留默认 */ }
}
_fetchConfig();
/* 设备标识：公网部署时服务端按它隔离每个用户的学习数据（错题本/画像/试卷）。
   生成一次存 localStorage，之后每个 API 请求都带上。 */
function ebDevice() {
  try {
    let d = localStorage.getItem("eb_device");
    if (!d) {
      d = "dev_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
      localStorage.setItem("eb_device", d);
    }
    return d;
  } catch (e) { return "dev_anon"; }
}
const EB_DEVICE = ebDevice();
/* 中转站账号 Key：主站账号已存在 localStorage 的 xz_acct / proxy_key 里（同源），直接读 */
function readRelayKey() {
  try {
    var a = JSON.parse(localStorage.getItem("xz_acct") || "null");
    if (a && a.key) return String(a.key);
  } catch (e) {}
  try { return localStorage.getItem("proxy_key") || ""; } catch (e) { return ""; }
}
let RELAY_KEY = readRelayKey();
window.__examRelaySync = function () {
  var k = readRelayKey();
  if (k !== RELAY_KEY) { RELAY_KEY = k; }
};
async function api(path, opts) {
  const url = (path.startsWith("http") ? "" : API_BASE) + path;
  opts = opts || {};
  opts.headers = Object.assign({ "X-EB-Device": EB_DEVICE }, opts.headers || {});
  if (RELAY_KEY) opts.headers["X-Relay-Key"] = RELAY_KEY;
  let res;
  if (opts.timeout) {
    /* 有些接口宁可超时报错，也不要无限挂着（启动时的画像接口最要命） */
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, opts.timeout);
    opts.signal = ctrl.signal;
    try { res = await fetch(url, opts); } finally { clearTimeout(timer); }
  } else {
    res = await fetch(url, opts);
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; }
  catch (e) { data = { error: `服务返回异常（HTTP ${res.status}）` }; }
  if (!res.ok && !data.error) data.error = `请求失败（HTTP ${res.status}）`;
  return data;
}
const POST = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body || {}),
});

/* ---------------- Toast ---------------- */
let toastTimer = null;
function toast(msg) {
  const t = $("ex-toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 2400);
}

/* ---------------- 弹层 ---------------- */
/* 弹层不锁 body：锁了就是整站滚不动，用户在别的板块也会以为网站卡死。
   遮罩(#ex-mask)本来就盖住全屏，交互已经挡住了。 */
function openSheet(html) {
  $("ex-sheet").innerHTML = '<div class="grip"></div>' + html;
  $("ex-mask").classList.add("on");
}
function closeSheet() {
  $("ex-mask").classList.remove("on");
}

/* ---------------- 视图切换 ---------------- */
// 四个一级入口：home / gen(学) / practice(练) / sources(资料) / settings(我的)
// 次级视图（模考/错题/复习/计划/AI助手）通过「练」页内的 subnav 进入
const VIEWS = {
  home: { label: "🏠 首页" },
  gen: { label: "📥 学" },
  practice: { label: "✏️ 刷题" },
  exam: { label: "📝 模考" },
  mistakes: { label: "📕 错题本" },
  review: { label: "⏰ 复习" },
  plan: { label: "📅 计划" },
  ai: { label: "🤖 AI 助手" },
  sources: { label: "🌐 资料中枢" },
  k12search: { label: "🔍 搜题" },
  k12graph: { label: "📊 知识图谱" },
  paper: { label: "📝 试卷工坊" },
  market: { label: "🧩 插件市场" },
  grade: { label: "✅ 批改" },
  report: { label: "📊 学情报告" },
  settings: { label: "👤 设置" },
};
// 一级入口映射：次级视图归属到哪个底部 tab
const PRIMARY_OF = {
  home: "home", gen: "gen", practice: "practice", exam: "practice",
  mistakes: "practice", review: "practice", plan: "practice", ai: "practice",
  sources: "sources", k12search: "sources", k12graph: "sources", paper: "sources", market: "sources",
  grade: "practice", report: "practice", settings: "settings",
};
let currentView = "home";

// 已移除全局 11 项标签栏 —— 那是"菜单很乱"的根源。
// 次级导航只在「练」页面内部出现，不会和底部导航重复打架。
function renderTabs() {
  // 兼容旧调用：现在只更新「练」页内的 subnav 高亮
  exAll("#practiceSubnav button").forEach((b) => {
    b.classList.toggle("on", b.dataset.v === currentView);
  });
}

function go(view) {
  if (!VIEWS[view]) view = "home";
  currentView = view;
  exAll(".view").forEach((v) => v.classList.remove("on"));
  $("ex-v-" + view).classList.add("on");
  // 底部一级导航高亮（次级视图归到所属一级）
  const primary = PRIMARY_OF[view] || "home";
  exAll(".botnav button").forEach((b) => {
    b.classList.toggle("on", b.dataset.v === primary);
  });
  renderTabs();
  const loaders = {
    home: loadHome, practice: loadPracticeInit, exam: () => {}, mistakes: loadMistakes,
    review: loadReview, plan: loadPlan, ai: loadAiInit, gen: loadGen,
    sources: loadHub, k12search: loadK12Search, k12graph: loadK12Graph,
    paper: loadPaper, market: loadMarket, grade: loadGrade, report: loadReport,
    settings: loadSettings,
  };
  (loaders[view] || (() => { }))();
  // 同步地址栏与记忆当前页
  try { localStorage.setItem("eb_view", view); } catch (e) { }
  window.scrollTo({ top: 0 });
}

/* ============ v2：首启身份引导 ============ */
let obState = { stage: "", goal: "", major: "", has_material: null, target_date: "", step: 1 };
let obProfileData = null;  // 缓存 /api/profile 返回的阶段与选项

async function startOnboard() {
  if (!obProfileData) obProfileData = await api("/api/profile");
  obState = { stage: "", goal: "", major: "", has_material: null, target_date: "", step: 1 };
  const prof = obProfileData.profile || {};
  if (prof.onboarded) {
    obState = { stage: prof.stage || "", goal: prof.goal || "", major: prof.major || "",
      has_material: prof.has_material, target_date: prof.target_date || "", step: 1 };
  }
  renderObStages();
  showObStep(1);
  $("onboard").style.display = "flex";
}
/* 只关引导层本身。以前这里顺手把 body 锁成 overflow:hidden，
   结果整个主站都滚不动 —— 用户在别的板块也会以为网站卡死了。 */
function closeOnboard() { $("onboard").style.display = "none"; }
function renderObStages() {
  $("obStages").innerHTML = (obProfileData.stages || []).map((s) =>
    `<button class="ob-choice ${obState.stage === s.id ? "sel" : ""}" data-stage="${s.id}">
       <span class="ob-ic">${s.icon}</span><b>${s.label}</b><span class="note">${s.desc}</span></button>`).join("");
  $("obStages").querySelectorAll("[data-stage]").forEach((b) => b.onclick = () => {
    obState.stage = b.dataset.stage; renderObStages();
  });
}
function renderObGoals() {
  const goals = (obProfileData.goals || {})[obState.stage] || [];
  $("obGoals").innerHTML = goals.map((g) =>
    `<button class="ob-choice ${obState.goal === g ? "sel" : ""}" data-goal="${esc(g)}">${esc(g)}</button>`).join("");
  $("obGoals").querySelectorAll("[data-goal]").forEach((b) => b.onclick = () => {
    obState.goal = b.dataset.goal; $("obGoalCustom").value = ""; renderObGoals();
  });
}
function showObStep(n) {
  obState.step = n;
  for (let i = 1; i <= 3; i++) $("obStep" + i).style.display = (i === n ? "block" : "none");
  $("obBack").style.display = n > 1 ? "inline-block" : "none";
  $("obNext").textContent = n === 3 ? "完成，开始用 →" : "下一步";
  if (n === 2) { renderObGoals(); $("obGoalCustom").value = obState.goal && !((obProfileData.goals||{})[obState.stage]||[]).includes(obState.goal) ? obState.goal : ""; }
  if (n === 3) {
    $("obMajor").value = obState.major || "";
    $("obDate").value = obState.target_date || "";
  }
}
async function finishOnboard() {
  const custom = $("obGoalCustom").value.trim();
  if (custom) obState.goal = custom;
  obState.major = $("obMajor").value.trim();
  obState.target_date = $("obDate").value.trim();
  const d = await api("/api/profile", POST({ ...obState, onboarded: true }));
  if (d.error) { toast(d.error); return; }
  // 重新拉一次完整 profile（含服务端算好的 greeting）
  obProfileData = await api("/api/profile");
  closeOnboard();
  toast("设置好了，这就按你的情况来");
  go("home");
}
// 在 bind() 之外单独绑定引导按钮（元素始终存在）
function bindOnboard() {
  $("obNext").onclick = async () => {
    if (obState.step === 1) {
      if (!obState.stage) { toast("先选一个你的身份"); return; }
      showObStep(2); return;
    }
    if (obState.step === 2) {
      if (!obState.goal && !$("obGoalCustom").value.trim()) { toast("选一个目标，或自己写一个"); return; }
      showObStep(3); return;
    }
    await finishOnboard();
  };
  $("obBack").onclick = () => showObStep(Math.max(1, obState.step - 1));
  const skipBtn = $("obSkip");
  if (skipBtn) skipBtn.onclick = async () => {
    const d = await api("/api/profile", POST({ skip: true, onboarded: true }));
    obProfileData = await api("/api/profile");
    closeOnboard(); toast("已跳过引导，随时可在「我的」里补充画像"); go("home");
  };
  $("obGoalCustom").oninput = (e) => { if (e.target.value.trim()) obState.goal = ""; };
  exAll(".ob-choice[data-mat]").forEach((b) => b.onclick = () => {
    obState.has_material = b.dataset.mat === "yes";
    exAll(".ob-choice[data-mat]").forEach((x) => x.classList.remove("sel"));
    b.classList.add("sel");
  });
}

/* ============ 首页（按画像个性化） ============ */
function obIcon(stage) {
  const s = ((obProfileData && obProfileData.stages) || []).find((x) => x.id === stage);
  return s ? s.icon : "🎯";
}
function obLabel(stage) {
  const s = ((obProfileData && obProfileData.stages) || []).find((x) => x.id === stage);
  return s ? s.label : "学习者";
}
async function loadHome() {
  if (!obProfileData) obProfileData = await api("/api/profile");
  const prof = obProfileData.profile || {};
  /* 头像格只有 46px，装 3 个汉字会竖成一列（原站就有的毛病）；放角色图标 */
  $("heroAvatar").textContent = obIcon(prof.stage);
  $("heroTitle").textContent = prof.onboarded
    ? `${obLabel(prof.stage)} · ${prof.goal || "备考中"}` : "先认识一下你";
  $("heroGreeting").textContent = obProfileData.greeting || "先告诉我你的情况。";
  renderHomeRecommend(prof);
  const [s, rev] = await Promise.all([api("/api/stats"), api("/api/review")]);
  const st = [
    { n: s.total_answered || 0, l: "已答题", c: "" },
    { n: (s.accuracy || 0) + "%", l: "正确率", c: (s.accuracy || 0) >= 80 ? "ok" : (s.accuracy || 0) >= 60 ? "warn" : "err" },
    { n: s.mistakes_pending || 0, l: "待消灭错题", c: (s.mistakes_pending || 0) > 0 ? "err" : "ok" },
    { n: rev.total_due || 0, l: "今日待复习", c: (rev.total_due || 0) > 0 ? "warn" : "" },
  ];
  $("homeStats").innerHTML = st.map((x) =>
    `<div class="stat"><div class="n ${x.c}">${x.n}</div><div class="l">${x.l}</div></div>`).join("");
  window._homeStats = { s, rev };
  loadHomeAdvice();
}
function renderHomeRecommend(prof) {
  const box = $("recommendActions");
  if (!prof.onboarded) {
    box.innerHTML = `<div class="note">还没设置身份和目标。先花 30 秒设置，我才知道给你什么内容。</div>
      <button class="btn mt8" id="recOnboard">🎯 30 秒设置我的情况</button>`;
    $("recOnboard").onclick = startOnboard;
    return;
  }
  const acts = [];
  if (prof.has_material) acts.push({ i:"📥", t:"导入我的资料", d:"传 PDF/Word/图片，AI 按你的资料出题并标出处", v:"gen" });
  else acts.push({ i:"🌐", t:"帮我找资料", d:"官方平台直达 + 全网检索（外链都实测过能不能开）", v:"sources" });
  acts.push({ i:"✏️", t:"先做几题摸底", d:"系统会据此算出薄弱点，推荐才准", v:"practice" });
  box.innerHTML = acts.map((a) => `<div class="kv"><div><b>${a.i} ${a.t}</b><div class="note">${a.d}</div></div>
    <button class="btn xs" data-go="${a.v}">去</button></div>`).join("");
  box.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => go(b.dataset.go));
}
function loadHomeAdvice() {
  const { s, rev } = window._homeStats || {};
  if (!s) return;
  const list = [];
  if (!s.total_answered) {
    list.push({ i: "🚀", t: "先做 5 题摸清底子", d: "系统会据此算出你的薄弱科目，之后的推荐才准", a: ["去刷题", "practice"] });
  } else {
    if ((rev.total_due || 0) > 0) list.push({ i: "⏰", t: `今天有 ${rev.total_due} 题到期复习`, d: "按 FSRS 记忆曲线复习，比刷新题更划算", a: ["去复习", "review"] });
    if ((s.mistakes_pending || 0) > 0) list.push({ i: "📕", t: `${s.mistakes_pending} 道错题待消灭`, d: "同一道题错两次以上，说明方法没掌握", a: ["去错题本", "mistakes"] });
    if (s.weakest && s.weakest.prob < 0.6) list.push({ i: "🎯", t: `最薄弱：${s.weakest.subject}（${Math.round(s.weakest.prob * 100)}%）`, d: "建议用「只刷薄弱」定向补这块", a: ["刷薄弱", "practice"] });
    if (!s.weakest || (s.weakest.prob >= 0.6 && !rev.total_due && !s.mistakes_pending)) {
      list.push({ i: "📈", t: "基础不错，可以上强度", d: "试试限时模考，或用你的资料让 AI 出模拟卷", a: ["去模考", "exam"] });
    }
  }
  $("adviceList").innerHTML = list.map((x) => `
    <div class="kv"><div><b>${esc(x.t)}</b><div class="note">${esc(x.d)}</div></div>
    <button class="btn xs" data-go="${x.a[1]}">${x.a[0]}</button></div>`).join("");
  $("adviceList").querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => go(b.dataset.go)));
}

/* ============ v2：资料导入 + 溯源出题 ============ */
async function loadGen() {
  const d = await api("/api/materials");
  const mats = d.materials || [];
  $("matList").innerHTML = mats.length
    ? mats.map((m) => `<div class="kv"><div><b>${esc(m.name)}</b>
        <div class="note">${m.char_count} 字 · ${m.exam || "未分类"} · ${esc((m.created||"").slice(0,10))}</div></div>
        <button class="btn xs ghost" data-del="${m.id}">删除</button></div>`).join("")
    : '<div class="empty">还没导入资料。上面粘贴或上传一份试试。</div>';
  $("matList").querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    if (!confirm("删除这份资料？")) return;
    await api("/api/material/" + b.dataset.del, { method: "DELETE" });
    toast("已删除"); loadGen();
  });
  $("genMatId").innerHTML = mats.length
    ? mats.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")
    : '<option value="">（先导入资料）</option>';
  if (!obProfileData) obProfileData = await api("/api/profile");
  if (!$("genSubject").value && ((obProfileData.profile || {}).goal)) $("genSubject").value = obProfileData.profile.goal;
}
async function onFileSelected(e) {
  const f = e.target.files[0];
  if (!f) return;
  $("matFileStatus").textContent = `已选：${f.name}（${(f.size/1024).toFixed(0)} KB），正在提取文字…`;
  $("matFileStatus").classList.remove("err");
  if (!$("matName").value) $("matName").value = f.name.replace(/\.[^.]+$/, "");
  try {
    const text = await extractFileText(f);
    $("matText").value = text;
    const d = await api("/api/analyze-file", POST({ filename: f.name, text }));
    $("matPassageCount").textContent = d.ok ? `提取 ${d.char_count} 字 / ${d.passages} 段` : "";
    $("matFileStatus").textContent = d.ok
      ? `✅ 提取完成，请在下方校对后点「导入」（${d.char_count} 字）`
      : (d.error || "提取完成，请校对");
  } catch (err) {
    $("matFileStatus").textContent = "提取失败：" + err.message + "。可直接把文字粘贴到下方。";
    $("matFileStatus").classList.add("err");
  }
}
async function extractFileText(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return pdfToText(file);
  if (/\.(docx|doc)$/.test(name)) return docxToText(file);
  if (name.endsWith(".txt") || name.endsWith(".md")) return file.text();
  if (/\.(png|jpg|jpeg|webp)$/.test(name)) return imageToText(file);
  throw new Error("暂不支持该格式，请用 PDF/Word/TXT/图片，或粘贴文字");
}
async function loadScript(src) {
  await new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function pdfToText(file) {
  if (!window.pdfjsLib) await loadScript("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs");
  const buf = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
  let out = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    out += `\n【第${i}页】\n` + tc.items.map((x) => x.str).join(" ") + "\n";
  }
  return out.trim();
}
async function docxToText(file) {
  if (!window.mammoth) await loadScript("https://cdn.jsdelivr.net/npm/mammoth@1.9.0/mammoth.browser.min.js");
  const buf = await file.arrayBuffer();
  const r = await window.mammoth.extractRawText({ arrayBuffer: buf });
  return r.value.trim();
}
async function imageToText(file) {
  if (!window.Tesseract) await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js");
  $("matFileStatus").textContent = "图片 OCR 识别中（首次较慢）…";
  const { data } = await window.Tesseract.recognize(file, "chi_sim+eng", {
    logger: (m) => { if (m.status === "recognizing text") $("matFileStatus").textContent = `OCR 识别中 ${Math.round(m.progress*100)}%`; }
  });
  return data.text.trim();
}
async function importMaterial() {
  const text = $("matText").value.trim();
  if (text.length < 20) { toast("资料太短（至少 20 字），请粘贴或上传"); return; }
  const d = await api("/api/materials", POST({
    name: $("matName").value.trim(), text,
    exam: $("genSubject").value.trim(),
  }));
  if (d.error) { toast(d.error); return; }
  toast(`${d.action === "updated" ? "已更新" : "已导入"}：${d.passages} 段`);
  $("matText").value = ""; $("matFile").value = "";
  loadGen();
}
async function generateFromMaterial() {
  const mid = $("genMatId").value;
  if (!mid) { toast("先导入并选择一份资料"); return; }
  const btn = $("btnMatGen"); const old = btn.textContent;
  btn.textContent = "生成中…（免费模型较慢，请等一会儿）"; btn.disabled = true;
  $("genResult").innerHTML = '<div class="note">AI 正在按你的资料出题，逐句标出处，通常需要 30 秒～2 分钟…</div>';
  const d = await api(`/api/material/${mid}/generate`, POST({
    count: +$("genCount").value || 5, subject: $("genSubject").value.trim() || "综合",
  }));
  btn.textContent = old; btn.disabled = false;
  if (d.error) { $("genResult").innerHTML = `<div class="tag err">${esc(d.error)}</div>`; return; }
  const pv = d.provenance || {};
  const qs = d.questions || [];
  const tagOf = { material: ["🟢","来自资料","ok"], ai: ["🟡","AI补充","warn"], generated: ["⚠️","AI生成","err"] };
  $("genResult").innerHTML = `
    <div class="note mb8">生成 ${d.count} 题 · 🟢资料 ${pv.material||0} / 🟡补充 ${pv.ai||0} / ⚠️生成 ${pv.generated||0}</div>
    ${qs.map((q,i) => {
      const t = tagOf[q.provenance] || tagOf.generated;
      return `<div class="gen-q"><div class="row nowrap"><span class="tag ${t[2]}">${t[0]} ${t[1]}</span>
        ${q.source_para ? `<span class="tag plain">出处 ${esc(q.source_para)}</span>` : ""}</div>
        <div class="mt8"><b>${i+1}. ${esc(q.question)}</b></div>
        <div class="note mt8">${esc(q.explanation||"")}</div></div>`;
    }).join("")}
    <div class="row mt8"><button class="btn sm sec" id="btnDownloadGrounded">⬇️ 把题目做成离线刷题网页</button></div>
    <div class="note mt8">点上面按钮会下载一个单独的 HTML 文件，双击就能刷题，答题记录存在浏览器里，下次打开还在，也能发给别人用。</div>`;
  // Download the REAL offline quiz HTML built from the generated questions.
  window._groundedHtml = d.html || '';
  window._groundedTitle = `${mat_name_for_download()}·溯源练习`;
  $("btnDownloadGrounded").onclick = () => {
    if (!window._groundedHtml) { toast('没有可下载的内容，请重新生成'); return; }
    downloadHtml(window._groundedHtml, (window._groundedTitle || '题库') + '.html');
    toast('已下载，双击打开即可离线刷题');
  };
}
function mat_name_for_download() {
  const sel = $('genMatId');
  return (sel && sel.selectedOptions[0] ? sel.selectedOptions[0].text : '我的题库') || '我的题库';
}

/* ============ v2：资料中枢 ============ */
let hubData = null;
/* ============ K12 搜题（文字 + 拍照） ============ */
let k12SearchMode = "text";
async function loadK12Search() {
  const meta = await api("/api/k12/meta");
  $("ex-v-k12search").innerHTML = `<div class="card"><h3>🔍 搜题</h3>
    <p class="note">知识图谱与题库来自 cn-math-taxonomy（CC BY-NC 4.0），共 ${meta.total_questions||0} 道题。文字搜原题，拍照搜题并让 AI 讲解。</p>
    <div class="row mt8">
      <button class="btn sm ${k12SearchMode==="text"?"":"ghost"}" id="btnModeText">⌨️ 文字搜题</button>
      <button class="btn sm ${k12SearchMode==="photo"?"":"ghost"}" id="btnModePhoto">📷 拍照搜题</button>
    </div>
    <div id="k12SearchBody" class="mt8"></div>
    <div id="k12Result" class="mt8"></div></div>`;
  $("btnModeText").onclick = () => { k12SearchMode="text"; loadK12Search(); };
  $("btnModePhoto").onclick = () => { k12SearchMode="photo"; loadK12Search(); };
  renderK12SearchBody();
}
function renderK12SearchBody() {
  const box = $("k12SearchBody");
  if (k12SearchMode === "text") {
    box.innerHTML = `<div class="row"><input id="k12kw" placeholder="输入题目关键词或知识点名称" class="inp"/><button class="btn sm" id="btnK12Search">搜索</button></div>
      <div class="row mt4"><textarea id="k12SolveText" class="inp" rows="3" placeholder="或粘贴完整题目，点「AI 解题」直接讲解"></textarea></div>
      <div class="row mt4"><button class="btn sec sm" id="btnK12Solve">🤖 AI 解题（搜不到原题时）</button></div>`;
    $("btnK12Search").onclick = k12TextSearch;
    $("btnK12Solve").onclick = k12Solve;
  } else {
    box.innerHTML = `<div class="row"><input type="file" id="k12Photo" accept="image/*" capture="environment" class="inp"/>
      <button class="btn sm" id="btnK12PhotoGo">📷 识别并搜题</button></div>
      <div class="note mt4" id="k12PhotoStatus">拍照或选图 → OCR 识别文字 → 搜原题 / AI 讲解</div>`;
    $("btnK12PhotoGo").onclick = k12PhotoSearch;
  }
}
async function k12TextSearch() {
  const kw = $("k12kw").value.trim();
  if (!kw) { toast("请输入关键词"); return; }
  const r = await api("/api/k12/search?kw=" + encodeURIComponent(kw));
  renderK12Hits(r);
}
async function k12Solve() {
  const text = $("k12SolveText").value.trim();
  if (!text) { toast("请粘贴题目"); return; }
  $("k12Result").innerHTML = `<div class="card">AI 解题中…</div>`;
  const r = await api("/api/ai/search-solve", POST({ text }));
  if (r.error) { $("k12Result").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
  let out = "";
  if (r.mode === "bank") {
    const q = r.question;
    out = `<div class="card"><h4>✅ 题库命中原题</h4><div class="qtext">${esc(q.question)}</div>`;
    if (((q.options || []).length)) out += `<div class="opts">${q.options.map(o=>`<span class="o">${esc(o)}</span>`).join("")}</div>`;
    out += `<div class="qsrc">答案：${esc(q.answer)} · ${esc(q.subject)}/${esc(q.stage)} · 难度 ${q.difficulty}</div>`;
    if (q.explanation) out += `<div class="note mt4">解析：${esc(q.explanation)}</div>`;
    out += `</div>`;
  } else {
    out = `<div class="card"><h4>🤖 AI 讲解</h4><div class="qtext" style="white-space:pre-wrap">${esc(r.solution)}</div></div>`;
  }
  if (((r.topics || []).length)) {
    out += `<div class="card"><h4>相关知识点</h4>` + r.topics.slice(0,8).map(t=>`<span class="tag">${esc(t.name)}</span> `).join("") + `</div>`;
  }
  $("k12Result").innerHTML = out;
}
async function k12PhotoSearch() {
  const f = $("k12Photo").files[0];
  if (!f) { toast("请先拍照或选择图片"); return; }
  $("k12PhotoStatus").textContent = "OCR 识别中（首次加载较慢）…";
  try {
    const text = await imageToText(f);
    if (!text || text.length < 5) { $("k12PhotoStatus").textContent = "未识别到文字，请换清晰图片"; return; }
    $("k12PhotoStatus").textContent = "识别成功，正在搜题…";
    const r = await api("/api/ai/search-solve", POST({ text }));
    if (r.error) { $("k12PhotoStatus").textContent = r.error; return; }
    let out = `<div class="card"><div class="note">OCR 识别结果：</div><div class="qtext" style="white-space:pre-wrap;font-size:13px">${esc(text)}</div></div>`;
    if (r.mode === "bank") {
      const q = r.question;
      out += `<div class="card"><h4>✅ 题库命中原题</h4><div class="qtext">${esc(q.question)}</div>`;
      if (((q.options || []).length)) out += `<div class="opts">${q.options.map(o=>`<span class="o">${esc(o)}</span>`).join("")}</div>`;
      out += `<div class="qsrc">答案：${esc(q.answer)} · ${esc(q.subject)}/${esc(q.stage)}</div></div>`;
    } else {
      out += `<div class="card"><h4>🤖 AI 讲解</h4><div class="qtext" style="white-space:pre-wrap">${esc(r.solution)}</div></div>`;
  }
    $("k12Result").innerHTML = out;
    $("k12PhotoStatus").textContent = "完成";
  } catch (e) {
    $("k12PhotoStatus").textContent = "识别失败：" + e.message;
  }
}
function renderK12Hits(r) {
  let out = `<div class="card"><h4>命中题目（${((r.questions || []).length||0)}）</h4>`;
  for (const q of (r.questions||[]).slice(0, 12)) {
    out += `<div class="card tight mt4"><div class="qtext">${esc(q.question)}</div>`;
    if (((q.options || []).length)) out += `<div class="opts">${q.options.map(o=>`<span class="o">${esc(o)}</span>`).join("")}</div>`;
    out += `<div class="qsrc">答案：${esc(q.answer)} · 难度 ${q.difficulty} · ${esc(q.subject)}/${esc(q.stage)}</div></div>`;
  }
  out += `<h4>命中知识点（${((r.topics || []).length)||0}）</h4>`;
  for (const t of (r.topics||[]).slice(0, 12)) {
    out += `<div class="card tight mt4"><div style="font-weight:650">${esc(t.name)}</div>
      <div class="note">${esc(t.stage||"")} ${esc(t.subject_code||"")} · 题数 ${t.questions}</div></div>`;
  }
  out += `</div>`;
  $("k12Result").innerHTML = out;
}

/* ============ K12 知识图谱 ============ */
async function loadK12Graph() {
  const meta = await api("/api/k12/meta");
  let subs = "";
  for (const s of (meta.subjects||[])) {
    subs += `<button class="subjbar button" onclick="loadK12Subject('${s.code}')">${esc(s.name)}(${s.questions}题)</button> `;
  }
  $("ex-v-k12graph").innerHTML = `<div class="card"><h3>📊 K12 知识图谱</h3>
  <p class="note">点击知识点看先修链与相关试题；⚠️ AI 出题标记需教师审核。</p>
  <div class="subjbar" id="k12SubjBar">${subs}</div>
  <div id="k12Graph" class="mt8"></div></div>`;
}
window.loadK12Subject = async (code) => {
  const items = await api("/api/k12/topics?subject=" + code + "&limit=40");
  let html = `<h4>${code} 知识点</h4><div class="grid c3">`;
  for (const t of items.topics||[]) {
    html += `<div class="card tight"><div style="font-weight:600">${esc(t.name)}</div>
      <div class="note">初${t.grade} · ${t.questions}题</div>
      <button class="btn xs ghost" onclick="openK12Detail('${t.id}')">详情/先修链</button></div>`;
  }
  html += `</div>`;
  $("k12Graph").innerHTML = html;
};
window.openK12Detail = async (tid) => {
  const d = await api("/api/k12/topic/" + tid + "?graph=1");
  if (d.error) { toast(d.error); return; }
  let chain = (d.prerequisites||[]).map(t=>esc(t.name)).join(" ◀ ");
  let g = "";
  if (d.graph) {
    const nodes = d.graph.nodes.map(n=>`<li>${esc(n.name)}(${n.grade||""})</li>`).join("");
    const edges = d.graph.edges.map(e=>`${esc(e.from)}→${esc(e.to)}`).join("； ");
    g = `<div class="card tight mt4"><h4>图谱子图（${d.graph.nodes.length} 节点 / ${d.graph.edges.length} 边）</h4>
      <ul>${nodes}</ul><div class="note">先修边：${edges}</div></div>`;
  }
  let qs = "";
  for (const q of (d.questions||[]).slice(0, 8)) {
    qs += `<div class="card tight mt4"><div class="qtext">${esc(q.question)}</div>`;
    if (((q.options || []).length)) qs += `<div class="opts">${q.options.map(o=>`<span class="o">${esc(o)}</span>`).join("")}</div>`;
    qs += `<div class="qsrc">答案：${esc(q.answer)} · ${esc(q.type)}</div></div>`;
  }
  const qsHtml = qs || '<div class="note">暂无题目</div>';
  const descHtml = d.description ? `<div class="note">${esc(d.description)}</div>` : "";
  const chainHtml = chain || "（无，为根知识点）";
  openSheet(`<div class="card"><h3>${esc(d.name)}</h3>
    ${descHtml}
    <div class="mt4"><b>先修链：</b>${chainHtml}</div>
    ${g}
    <h4>相关试题（${((d.questions || []).length||0)}）</h4>${qsHtml}
    <div class="row mt8"><button class="btn sm" id="btnGenReview">🤖 生成知识点复习</button>
      <button class="btn sm ghost" onclick="closeSheet()">关闭</button></div>
    <div id="reviewOut" class="mt8"></div></div>`);
  const gb = $("btnGenReview");
  if (gb) gb.onclick = () => genKnowledgeReview("${tid}", d);
};
window.genKnowledgeReview = async (tid, d) => {
  const out = $("reviewOut");
  out.innerHTML = `<div class="card">AI 生成复习内容中…</div>`;
  const r = await api("/api/ai/knowledge-review", POST({ topicId: tid, knowledge: d.name, subject: d.subject_code, stage: d.stage }));
  if (r.error) { out.innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
  const v = r.review;
  const sec = (title, arr, fmt) => (arr && arr.length) ? `<h4 style="margin:8px 0 2px">${title}</h4>` + arr.map(fmt).join("") : "";
  out.innerHTML = `<div class="card">
    <div class="note">${esc(v.overview || "")}</div>
    ${sec("📌 核心概念", v.concepts, (x)=>`<div class="note">· ${esc(x)}</div>`)}
    ${sec("📐 公式/定理", v.formulas, (x)=>`<div class="note">· ${esc(x)}</div>`)}
    ${sec("🎯 常见考法", v.typical_questions, (x)=>`<div class="note">· ${esc(x)}</div>`)}
    ${sec("⚠️ 易错点", v.mistakes, (x)=>`<div class="note">· ${esc(x)}</div>`)}
    ${sec("🧠 记忆口诀", v.mnemonics, (x)=>`<div class="note">· ${esc(x)}</div>`)}
    ${sec("✍️ 自测", v.self_test, (x)=>`<div class="note">Q：${esc(x.q||"")}<br>A：${esc(x.a||"")}</div>`)}
  </div>`;
};

/* ============ 试卷工坊（组卷 + 模板识别同款 + AI） ============ */
async function loadPaper() {
  const meta = await api("/api/k12/meta");
  window.__ebMeta = meta;
  $("ex-v-paper").innerHTML = `<div class="card"><h3>📝 试卷工坊</h3>
    <p class="note">题库抽取 / AI 生成 / 老师原卷模板同款 → A4 排版 → 浏览器打印/导出 PDF。试卷数据仅存本机。</p>
    <div class="row mt8" style="flex-wrap:wrap;gap:6px">
      <button class="btn" id="btnPaperBank">📚 题库抽取组卷</button>
      <button class="btn sec" id="btnPaperAI">🤖 AI 生成试卷</button>
      <button class="btn ghost" id="btnPaperTpl">📄 识别原卷模板</button>
      <button class="btn ghost" id="btnPaperFromTpl">🧬 模板同款出新卷</button>
    </div>
    <div id="paperResult" class="mt8"></div></div>`;
  $("btnPaperBank").onclick = async () => { openSheet(paperBankSheet(meta)); bindBankGen(); };
  $("btnPaperAI").onclick = async () => { openSheet(paperAISheet()); bindAIGen(); };
  $("btnPaperTpl").onclick = async () => { openSheet(paperTplSheet()); bindTplRecognize(); };
  $("btnPaperFromTpl").onclick = async () => { openSheet(await paperFromTplSheet()); bindFromTplGen(); };
}
function parseBlueprint(text) {
  return String(text||"").split(/[;；\n]/).map(x=>x.trim()).filter(Boolean).map(seg=>{
    const p = seg.split(/[,，]/);
    return { type: (p[0]||"选择题").trim(), count: parseInt(p[1])||5, score: parseInt(p[2])||3 };
  });
}
function bindBankGen() {
  const btn = $("btnPbGen"); if (!btn) return;
  btn.onclick = async () => {
    const bp = parseBlueprint($("pbBp").value);
    if (!bp.length) { toast("蓝图格式：题型,数量,分值;…"); return; }
    $("pbOut").innerHTML = `<div class="card">组卷中…</div>`;
    const r = await api("/api/paper/assemble", POST({
      title: "题库抽取试卷", subject: $("pbSubject").value, stage: $("pbStage").value,
      blueprint: bp,
    }));
    if (r.error && !r.paper) { $("pbOut").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
    $("pbOut").innerHTML = paperResultHtml(r.paper) + (((r.missing || []).length)?`<div class="note">题库不足，缺 ${esc(JSON.stringify(r.missing))}，可改用 AI 生成</div>`:"");
  };
}
function bindAIGen() {
  const btn = $("paGen"); if (!btn) return;
  btn.onclick = async () => {
    $("paOut").innerHTML = `<div class="card">AI 生成整卷中（约 10-40 秒）…</div>`;
    const r = await api("/api/ai/generate-paper", POST({
      title: $("paTitle").value, subject: $("paSubject").value, stage: $("paStage").value,
      knowledge: $("paKp").value, difficulty: $("paDiff").value,
      blueprint: parseBlueprint($("paBp") ? $("paBp").value : "选择题,10,3;填空题,5,4;解答题,4,10"),
    }));
    if (r.error) { $("paOut").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
    $("paOut").innerHTML = paperResultHtml(r.paper);
  };
}
function bindTplRecognize() {
  const btn = $("btnTplRecognize"); if (!btn) return;
  btn.onclick = async () => {
    const text = $("tplText").value.trim();
    if (text.length < 30) { toast("请粘贴完整试卷原文（至少 30 字）"); return; }
    $("tplOut").innerHTML = `<div class="card">AI 识别版式中…</div>`;
    const r = await api("/api/paper/recognize-template", POST({ text, name: $("tplName").value }));
    if (r.error) { $("tplOut").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
    const t = r.template;
    let secs = (t.sections||[]).map(x=>`<div class="card tight mt4"><b>${esc(x.section)}</b> · ${esc(x.type)} · ${x.count} 题 × ${x.score} 分${x.note?` · ${esc(x.note)}`:""}</div>`).join("");
    $("tplOut").innerHTML = `<div class="card"><h4>✅ 识别成功</h4>
      <div class="note">时长 ${t.duration||90} 分钟 · 总分 ${t.total_score||0} · 密封线 ${((t.layout || {}).seal_line)?"有":"无"} · 答题卡 ${((t.layout || {}).answer_card)?"有":"无"}</div>
      ${secs}
      <div class="row mt8"><button class="btn sm" id="btnTplSave">💾 保存模板</button></div>
      <input type="hidden" id="tplSavedJson" value='${esc(JSON.stringify(t))}'/></div>`;
    $("btnTplSave").onclick = async () => {
      const rr = await api("/api/templates", POST({ template: JSON.parse($("tplSavedJson").value) }));
      toast(rr.ok ? "模板已保存，去「模板同款出新卷」使用" : (rr.error||"保存失败"));
    };
  };
  const ocr = $("btnTplOcr");
  if (ocr) ocr.onclick = () => { const fi = document.createElement("input"); fi.type="file"; fi.accept="image/*"; fi.capture="environment";
    fi.onchange = async (e)=>{ const f=e.target.files[0]; if(!f) return; $("tplOut").innerHTML=`<div class="card">OCR 识别中…</div>`;
      try{ const t=await imageToText(f); $("tplText").value=t; $("tplOut").innerHTML=`<div class="note">已填充 OCR 文本，点「AI 识别版式」</div>`; }
      catch(err){ $("tplOut").innerHTML=`<div class="card err">OCR 失败：${esc(err.message)}</div>`; } };
    fi.click(); };
}
function bindFromTplGen() {
  const btn = $("btnFtGen"); if (!btn) return;
  btn.onclick = async () => {
    const tid = $("ftTpl").value;
    if (!tid) { toast("请先选择模板"); return; }
    $("ftOut").innerHTML = `<div class="card">按模板出卷中…</div>`;
    const r = await api("/api/paper/from-template", POST({
      id: tid, source: $("ftSource").value, subject: $("ftSubject").value, stage: $("ftStage").value,
    }));
    if (r.error && !r.paper) { $("ftOut").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
    $("ftOut").innerHTML = paperResultHtml(r.paper);
  };
}
window.paperBankSheet = (meta) => {
  const subs = (meta.subjects||[]).map(s=>`<option value="${s.code}">${esc(s.name)}</option>`).join("");
  return `<div class="card"><h3>题库抽取组卷</h3>
  <div class="row mt4"><label>学段</label><select id="pbStage"><option value="">全部</option><option value="小学">小学</option><option value="初中">初中</option><option value="高中">高中</option></select></div>
  <div class="row mt4"><label>科目</label><select id="pbSubject">${subs}</select></div>
  <div class="row mt4"><label>蓝图（每节：题型,数量,分值，用分号分隔）</label><textarea id="pbBp" class="inp" rows="3">选择题,10,3;填空题,5,4;解答题,4,10</textarea></div>
  <div class="row mt8"><button class="btn" id="btnPbGen">生成试卷</button></div>
  <div id="pbOut" class="mt8"></div></div>`;
};
window.paperAISheet = () => {
  return `<div class="card"><h3>AI 生成试卷</h3>
  <div class="row mt4"><label>标题</label><input id="paTitle" class="inp" value="月考模拟卷"/></div>
  <div class="row mt4"><label>科目</label><input id="paSubject" class="inp" value="数学"/></div>
  <div class="row mt4"><label>学段</label><select id="paStage"><option value="小学">小学</option><option value="初中">初中</option><option value="高中">高中</option></select></div>
  <div class="row mt4"><label>考查知识点（可选）</label><input id="paKp" class="inp" placeholder="如：配方法、二次函数"/></div>
  <div class="row mt4"><label>难度</label><select id="paDiff"><option value="中">中</option><option value="易">易</option><option value="难">难</option></select></div>
  <div class="row mt8"><button class="btn sec" id="paGen">AI 生成整卷</button></div>
  <div id="paOut" class="mt8"></div></div>`;
};
window.paperTplSheet = () => {
  return `<div class="card"><h3>📄 识别原卷模板</h3>
    <p class="note">把老师已有的试卷原文粘贴进来（或先拍照 OCR），AI 自动提取题型结构、分值、版式，存成模板。之后可一键出同款新卷。</p>
    <div class="row mt4"><textarea id="tplText" class="inp" rows="8" placeholder="粘贴整份试卷原文，例如：&#10;一、选择题（每题3分，共30分）&#10;1. ……&#10;二、填空题（每题4分，共20分）&#10;……"></textarea></div>
    <div class="row mt4"><label>模板名称</label><input id="tplName" class="inp" placeholder="如：人教版七年级上期中卷"/></div>
    <div class="row mt8"><button class="btn" id="btnTplRecognize">🔍 AI 识别版式</button>
      <button class="btn ghost sm" id="btnTplOcr">📷 先拍照 OCR</button></div>
    <input type="file" id="tplPhoto" accept="image/*" capture="environment" style="display:none"/>
    <div id="tplOut" class="mt8"></div></div>`;
};
window.paperFromTplSheet = async () => {
  const r = await api("/api/templates");
  const tpls = r.templates || [];
  let opts = tpls.map(t=>`<option value="${t.id}">${esc(t.name)}（${(t.sections||[]).length} 大题 / ${t.total_score||0} 分）</option>`).join("");
  if (!opts) opts = `<option value="">（还没有模板，先去「识别原卷模板」）</option>`;
  return `<div class="card"><h3>🧬 模板同款出新卷</h3>
    <div class="row mt4"><label>选择模板</label><select id="ftTpl">${opts}</select></div>
    <div class="row mt4"><label>出卷方式</label><select id="ftSource"><option value="bank">题库抽取（保证有答案）</option><option value="ai">AI 生成（题型更活）</option></select></div>
    <div class="row mt4"><label>科目（可空）</label><input id="ftSubject" class="inp" placeholder="如：数学"/></div>
    <div class="row mt4"><label>学段（可空）</label><select id="ftStage"><option value="">不限</option><option value="小学">小学</option><option value="初中">初中</option><option value="高中">高中</option></select></div>
    <div class="row mt8"><button class="btn" id="btnFtGen">按模板出卷</button></div>
    <div id="ftOut" class="mt8"></div></div>`;
};
function paperResultHtml(paper) {
  if (!paper) return "";
  const m = paper.meta || {};
  return `<div class="card"><h4>✅ 试卷已生成：${esc(m.title||"")}</h4>
    <div class="note">${esc(m.subject||"")} · ${esc(m.stage||"")} · 时长 ${m.duration||90} 分钟 · 来源：${esc(m.source||"")}</div>
    <div class="row mt8">
      <a class="btn sm" target="_blank" href="/api/paper/${paper.id}?render=1">🖨️ 打开打印/导出 PDF</a>
      <button class="btn sm sec" onclick="savePaper('${paper.id}')">💾 保存到试卷库</button>
    </div></div>`;
}
window.savePaper = async (pid) => {
  const r = await api("/api/papers");
  toast("试卷已保存，共 " + (r.total||0) + " 份");
};
let metaCache = null;
api("/api/k12/meta").then(r=>{ metaCache = r; });

/* ============ 批改 ============ */
async function loadGrade() {
  $("ex-v-grade").innerHTML = `<div class="card"><h3>✅ AI 批改</h3>
    <p class="note">把学生答案逐题贴进来（或拍照 OCR 后粘贴），对照标准答案自动判分 + 点评 + 整体学情总结。适合老师批量阅卷、家长检查作业。</p>
    <div class="row mt4"><textarea id="gradeInput" class="inp" rows="10" placeholder="每行一题，格式：&#10;题目|学生答案|标准答案&#10;例如：&#10;3的后面一个数是几？|4|4&#10;解方程 x+2=5|x=3|x=3"></textarea></div>
    <div class="row mt4"><button class="btn ghost sm" id="btnGradeOcr">📷 拍照 OCR 填充</button>
      <input type="file" id="gradePhoto" accept="image/*" capture="environment" style="display:none"/>
      <button class="btn" id="btnGradeGo">✅ 开始批改</button></div>
    <div class="note mt4" id="gradeStatus"></div>
    <div id="gradeOut" class="mt8"></div></div>`;
  $("btnGradeGo").onclick = runGrade;
  $("btnGradeOcr").onclick = () => $("gradePhoto").click();
  $("gradePhoto").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $("gradeStatus").textContent = "OCR 识别中…";
    try { const t = await imageToText(f); $("gradeInput").value = t; $("gradeStatus").textContent = "已填充 OCR 文本，请核对后点开始批改"; }
    catch (err) { $("gradeStatus").textContent = "OCR 失败：" + err.message; }
  };
}
async function runGrade() {
  const raw = $("gradeInput").value.trim();
  if (!raw) { toast("请粘贴答案"); return; }
  const answers = raw.split("\n").map(l=>l.trim()).filter(Boolean).map(line=>{
    const parts = line.split("|");
    return { question: parts[0]||"", student_answer: parts[1]||"", correct_answer: parts[2]||parts[1]||"", explanation: "" };
  });
  $("gradeOut").innerHTML = `<div class="card">AI 批改中…</div>`;
  const r = await api("/api/ai/grade", POST({ answers }));
  if (r.error) { $("gradeOut").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
  let out = `<div class="card"><h4>批改结果</h4>`;
  for (const x of (r.results||[])) {
    const ok = x.correct;
    out += `<div class="card tight mt4"><b>第 ${x.no} 题</b> <span class="tag ${ok?"g":"r"}">${ok?"✓ 对":"✗ 错"}${x.partial!=null&&x.partial<100&&x.partial>0?` · 部分分 ${x.partial}%`:""}</span>
      <div class="note">${esc(x.comment||"")}</div></div>`;
  }
  out += `</div>`;
  if (r.summary) out += `<div class="card"><h4>📊 整体学情</h4><div class="qtext">${esc(r.summary)}</div></div>`;
  $("gradeOut").innerHTML = out;
}

/* ============ 学情报告（学生版 / 家长版） ============ */
let reportRole = "student";
async function loadReport() {
  const r = await api("/api/report?role=" + reportRole);
  let body = "";
  if (reportRole === "parent") {
    body = (r.parent_brief||[]).map(t=>`<div class="card tight mt4">👉 ${esc(t)}</div>`).join("");
  } else {
    body = (r.student_tips||[]).map(t=>`<div class="card tight mt4">💡 ${esc(t)}</div>`).join("");
  }
  let stats = `<div class="grid c4 mt8">
    <div class="card tight"><div class="note">已答题</div><div style="font-size:20px;font-weight:700">${r.total_answered||0}</div></div>
    <div class="card tight"><div class="note">正确率</div><div style="font-size:20px;font-weight:700">${r.accuracy||0}%</div></div>
    <div class="card tight"><div class="note">待消灭错题</div><div style="font-size:20px;font-weight:700">${r.open_mistakes||0}</div></div>
    <div class="card tight"><div class="note">到期待复习</div><div style="font-size:20px;font-weight:700">${r.due_reviews||0}</div></div>
  </div>`;
  let weak = "";
  if (((r.weak_points || []).length)) {
    weak = `<div class="card mt8"><h4>⚡ 薄弱知识点</h4>` + r.weak_points.map(w=>`<span class="tag r">${esc(w.name)} · ${w.mastery}%</span> `).join("") + `</div>`;
  }
  let subj = "";
  if (((r.subjects || []).length)) {
    subj = `<div class="card mt8"><h4>📚 各科目正确率</h4>` + r.subjects.map(x=>`<div class="row"><span style="flex:1">${esc(x.name)}</span><span>${x.accuracy}%（${x.total} 题）</span></div>`).join("") + `</div>`;
  }
  $("ex-v-report").innerHTML = `<div class="card"><h3>📊 学情报告</h3>
    <div class="row mt8">
      <button class="btn sm ${reportRole==="student"?"":"ghost"}" id="btnRepStu">🧑 学生版</button>
      <button class="btn sm ${reportRole==="parent"?"":"ghost"}" id="btnRepPar">👨‍👩‍👧 家长版</button>
    </div>
    ${stats}
    <div class="mt8"><h4>${reportRole==="parent"?"给家长的辅导建议":"给学生的学习建议"}</h4>${body}</div>
    ${weak}${subj}
    <div class="note mt8">报告基于本机学习数据自动生成，生成时间：${esc(r.generated||"")}</div></div>`;
  $("btnRepStu").onclick = () => { reportRole="student"; loadReport(); };
  $("btnRepPar").onclick = () => { reportRole="parent"; loadReport(); };
}

/* ============ 插件市场 ============ */
async function loadMarket() {
  const r = await api("/api/market");
  let html = `<div class="card"><h3>🧩 插件市场</h3>
  <p class="note">小白友好：点击「安装」按分步指引把能力投喂到 ExamBoost / DSH / 技能中。</p>
  <div class="grid c2" id="marketList"></div></div>`;
  $("ex-v-market").innerHTML = html;
  const box = $("marketList");
  for (const pl of r.plugins||[]) {
    box.innerHTML += `<div class="card tight mt4"><div style="font-weight:600">${esc(pl.name)}</div>
      <div class="note">${esc(pl.desc)}</div>
      <div class="row mt4"><button class="btn sm sec" onclick="installMarket('${pl.id}')">安装</button>
      <button class="btn sm ghost" onclick="viewMarketDetail('${pl.id}')">查看</button></div></div>`;
  }
};
window.installMarket = (id) => { toast("安装指引：查看详情页按步骤操作"); viewMarketDetail(id); };
window.viewMarketDetail = (id) => {
  const r = (metaCache||{});
  openSheet(`<div class="card"><h3>插件详情：${esc(id)}</h3>
    <div class="note">免费模型插件：在设置页填入大模型 API Base URL 与 Key 即可启用。</div>
    <div class="mt4">步骤：1) 获取免费 Key（如 Kilo 网关无需 Key）；2) 设置→模型→填写 Base URL/Key；3) 测试连接；4) 返回首页使用 AI 助手。</div>
    <div class="row mt8"><button class="btn sm" onclick="closeSheet()">关闭</button></div></div>`);
};

async function loadHub() {
  hubData = await api("/api/sources/hub");
  const rec = hubData.recommended || [];
  $("hubRecommended").innerHTML = rec.length
    ? rec.map((s) => sourceCard(s)).join("")
    : '<div class="note">还没设置目标。设置后这里会按你的考试推荐官方源。</div>';
  $("hubOfficial").innerHTML = (hubData.official || []).map((s) => sourceCard(s)).join("");
  loadHubFavs();
  loadOpenResources();
}
async function loadOpenResources() {
  let box = $("openResBox");
  if (!box) {
    const host = $("ex-v-sources");
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `<h3>🌍 开源学习资源导航（全人群·免费）</h3>
      <p class="note">精选优质开源项目，覆盖 K12 / 考公 / 考研 / 自学。标「已集成」的可直接在本工具刷；其余点链接自行克隆个人使用。尊重各自许可，非商业。</p>
      <div id="openResBox"></div>`;
    host.appendChild(card);
    box = $("openResBox");
  }
  const r = await api("/api/open-resources");
  const groups = {};
  for (const x of (r.resources || [])) { (groups[x.group] = groups[x.group] || []).push(x); }
  let html = "";
  for (const g of Object.keys(groups)) {
    html += `<h4 style="margin:10px 0 4px">${esc(g)}</h4>`;
    for (const x of groups[g]) {
      const badge = x.integrated ? '<span class="tag g">已集成</span>' : '<span class="tag plain">入口</span>';
      html += `<div class="kv"><div><b>${esc(x.name)}</b> ${badge}
        <div class="note">${esc(x.desc)}</div>
        <div class="note">许可：${esc(x.license)}</div></div>
        <a class="btn xs" href="${esc(x.url)}" target="_blank" rel="noopener">打开</a></div>`;
    }
  }
  box.innerHTML = html || '<div class="note">暂无资源</div>';
}
function sourceCard(s) {
  const verified = s.verified === true ? '<span class="tag ok">实测可达</span>'
    : s.verified === false ? '<span class="tag err">当前打不开</span>' : '<span class="tag plain">未测</span>';
  const when = s.checked ? `<span class="note"> · 测于 ${esc(s.checked)}</span>` : "";
  return `<div class="kv"><div><b>${esc(s.name)}</b> ${verified}${when}
    <div class="note">${esc(s.exam||"")} · ${esc(s.provides||"")}</div>
    <div class="note mono" style="word-break:break-all">${esc(s.url)}</div></div>
    ${s.url ? `<a class="btn xs" href="${esc(s.url)}" target="_blank" rel="noopener">打开</a>` : ""}</div>`;
}
function renderHubSearch() {
  const kw = $("hubKw").value.trim();
  if (!kw) { toast("输入关键词"); return; }
  const links = (hubData.search || []).filter((s) => s.base).map((s) => {
    const url = s.base + encodeURIComponent(s.tpl.replace("{kw}", kw));
    return `<a class="btn sm sec" style="display:inline-block;margin:4px 6px 0 0" href="${url}" target="_blank" rel="noopener">${esc(s.name)} ↗</a>`;
  }).join("");
  $("hubSearchLinks").innerHTML = links;
  $("hubSearchNote").textContent = `已生成「${kw}」的检索入口，点开后请核对来源可靠性。`;
}
async function loadHubFavs() {
  const d = await api("/api/pan-search");
  const favs = d.favorites || [];
  $("panFavList").innerHTML = favs.length
    ? favs.map((f) => `<div class="kv"><div><b>${esc(f.title)}</b><div class="note mono">${esc(f.url)}</div></div>
        <a class="btn xs" href="${esc(f.url)}" target="_blank" rel="noopener">打开</a></div>`).join("")
    : '<div class="note">还没有收藏。找到好资料可存这里。</div>';
}

/* ============ 亮点：把题库做成离线刷题网页 ============ */
async function openBankSheet() {
  const d = await api("/api/bank/stats");
  const facData = await api("/api/offline-bank?subjects=1");
  const cleanSubjects = facData.subjects || [];
  openSheet(`
    <h3>📦 做离线题库网页</h3>
    <p class="note">下载一个单独的 HTML 文件，双击就能像软件一样刷题。答题记录存在浏览器本地，下次打开还在，可发给别人用。题目自动按科目分栏，可切换。</p>
    <div class="note mt8">当前题库：内置 ${d.builtin||0} + 我的 ${d.user||0} 题</div>
    <label class="mt8">打包范围</label>
    <select id="bankScope">
      <option value="all">全部题目（内置 + 我的）</option>
      <option value="mine">只要我的资料/AI 生成的题</option>
    </select>
    <label class="mt8">只要某一科（可选）</label>
    <select id="bankSubject"><option value="">全部科目</option>${cleanSubjects.map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select>
    <div class="row mt14">
      <button class="btn" id="btnBankDownload">⬇️ 下载离线题库</button>
    </div>
    <button class="btn full mt8" onclick="closeSheet()">关闭</button>`);
  $("btnBankDownload").onclick = () => {
    const scope = $("bankScope").value;
    const subj = $("bankSubject").value;
    const url = `/api/offline-bank?only=${encodeURIComponent(scope)}&subject=${encodeURIComponent(subj)}`;
    const a = document.createElement("a");
    a.href = url; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
    toast("已开始下载，双击 HTML 即可离线刷题");
    closeSheet();
  };
}

/* ---------------- 首页 ---------------- */
function loadHomeAdvice() {
  const { s, rev } = window._homeStats || {};
  if (!s) return;
  const list = [];
  if (!s.total_answered) {
    list.push({ i: "🚀", t: "先做 5 题摸清底子", d: "系统会据此算出你的薄弱科目，之后的推荐才准", a: ["去刷题", "practice"] });
  } else {
    if ((rev.total_due || 0) > 0) list.push({ i: "⏰", t: `今天有 ${rev.total_due} 题到期复习`, d: "按 FSRS 记忆曲线复习，比刷新题更划算", a: ["去复习", "review"] });
    if ((s.mistakes_pending || 0) > 0) list.push({ i: "📕", t: `${s.mistakes_pending} 道错题待消灭`, d: "同一道题错两次以上，说明方法没掌握", a: ["去错题本", "mistakes"] });
  }
  $("adviceList").innerHTML = list.map((x) => `
    <div class="kv"><div><b>${esc(x.t)}</b><div class="note">${esc(x.d)}</div></div>
    <button class="btn xs" data-go="${x.a[1]}">${x.a[0]}</button></div>`).join("");
  $("adviceList").querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => go(b.dataset.go)));
}

/* ---------------- AI 状态条 ---------------- */
let providersCache = [];
async function refreshAiChip() {
  try {
    const d = await api("/api/ai/providers");
    providersCache = d.providers || [];
    const active = providersCache.find((p) => p.id === d.active);
    const chip = $("aiChip");
    if (active) {
      chip.classList.remove("off");
      $("aiChipText").textContent = active.label + (active.anon ? "" : " ✓");
    } else {
      chip.classList.add("off");
      $("aiChipText").textContent = "AI 未就绪";
    }
  } catch (e) {
    $("aiChipText").textContent = "离线";
  }
}
async function refreshAi() {
  toast("正在扫描可用模型…");
  await api("/api/ai/config", POST({ auto: true }));
  await refreshAiChip();
  toast("扫描完成");
}

function openProviderSheet() {
  const rows = providersCache.map((p) => `
    <div class="item">
      <div class="row"><b>${esc(p.label)}</b>
        <span class="tag ${p.available ? "ok" : "plain"}">${p.available ? "可用" : "不可用"}</span>
        ${p.anon ? '<span class="tag">免登录</span>' : ""}</div>
      <div class="note">${esc(p.desc)}${p.error ? "<br>⚠️ " + esc(p.error) : ""}</div>
      <div class="acts">
        <button class="btn xs ${p.id === (window.__activeId || "") ? "" : "sec"}" onclick="chooseProvider('${p.id}')">用这一路</button>
        ${p.switch_hint ? '<span class="note">需先在 DSH 设置里打开「本地转发」</span>' : ""}
      </div>
    </div>`).join("");
  openSheet(`<h3>🤖 选择模型来源</h3>
    <p class="note">按顺序自动回落：排在前面的失败会自动试下一个。免登录池无需任何配置。</p>
    <div class="mt8">${rows || '<div class="empty">没有检测到候选</div>'}</div>
    <button class="btn full mt8" onclick="closeSheet()">关闭</button>`);
}
async function chooseProvider(id) {
  const d = await api("/api/ai/config", POST({ preferred: id }));
  if (d.ok) { toast("已切换：" + (d.label || id)); closeSheet(); await refreshAiChip(); }
  else toast(d.error || "切换失败");
}

/* ---------------- 刷题 ---------------- */
let quiz = { list: [], idx: 0, answered: {}, ok: {}, mode: "normal" };

function filters() {
  return {
    stage: $("fStage").value,
    subject: $("fSubject").value,
    type: $("fType").value,
    difficulty: $("fDiff").value,
    keyword: $("fKeyword").value.trim(),
  };
}

async function loadPracticeInit() {
  const f = await api("/api/facets");
  fillSelect($("fStage"), Object.keys(f.stages || {}), $("fStage").value);
  const stage = $("fStage").value;
  const subs = Object.keys(f.subjects || {}).filter((k) => !stage || k.startsWith(stage + "/"))
    .map((k) => k.split("/")[1]);
  fillSelect($("fSubject"), subs, $("fSubject").value);
  fillSelect($("fType"), Object.keys(f.types || {}), $("fType").value);
  const total = Object.values(f.stages || {}).reduce((a, b) => a + b, 0);
  $("poolCount").textContent = total;
  $("fStage").onchange = () => loadPracticeInit();
}

function fillSelect(sel, values, keep) {
  const cur = keep !== undefined ? keep : sel.value;
  sel.innerHTML = '<option value="">全部</option>' +
    values.map((v) => `<option ${v === cur ? "selected" : ""}>${esc(v)}</option>`).join("");
}

async function drawQuestions(count, extra) {
  const f = filters();
  const qs = new URLSearchParams();
  if (f.stage) qs.set("stage", f.stage);
  if (f.subject) qs.set("subject", f.subject);
  if (f.type) qs.set("type", f.type);
  if (f.difficulty && f.difficulty !== "0") qs.set("difficulty", f.difficulty);
  if (f.keyword) qs.set("keyword", f.keyword);
  if (extra) Object.entries(extra).forEach(([k, v]) => qs.set(k, v));
  qs.set("count", count);
  const d = await api("/api/questions?" + qs.toString());
  if (d.error) { toast(d.error); return; }
  if (!d.questions || !d.questions.length) {
    toast(d.hint || "没有符合条件的题目");
    return;
  }
  quiz = { list: d.questions, idx: 0, answered: {}, ok: {}, mode: d.mode || "normal" };
  renderQuestion();
}

function renderQuestion() {
  const area = $("practiceArea");
  if (!quiz.list.length) { area.innerHTML = ""; return; }
  const q = quiz.list[quiz.idx];
  const done = Object.keys(quiz.answered).length;
  const opts = (q.options || []).map((op, i) => {
    const letter = /^[A-F][..、)）]/.test(op.trim()) ? op.trim()[0].toUpperCase() : String.fromCharCode(65 + i);
    const text = op.replace(/^\s*[A-F]\s*[..、)）]\s*/, "");
    const chosen = quiz.answered[q.id];
    let cls = "opt";
    if (chosen) {
      if (letter === q.answer) cls += " right";
      else if (letter === chosen) cls += " wrong";
    }
    return `<button class="${cls}" data-l="${letter}" ${chosen ? "disabled" : ""}>
      <span class="lt">${letter}</span><span class="tx">${esc(text)}</span></button>`;
  }).join("");
  const chosen = quiz.answered[q.id];
  const okFlag = quiz.ok[q.id] !== undefined ? quiz.ok[q.id] : (chosen === q.answer);
  const isFill = !(q.options && q.options.length);
  const fillBox = isFill
    ? `<div class="mt8"><label>${q.type === "诗句接龙" ? "接下一句" : "填写答案"}</label>
         <div class="row"><input class="inp" id="fillIn" placeholder="输入答案后提交，自动判分"
           value="${chosen ? esc(String(chosen)) : ""}" ${chosen ? "disabled" : ""}>
         <button class="btn" id="fillGo" ${chosen ? "disabled" : ""}>提交</button></div></div>`
    : "";
  const expl = chosen ? explHtml(!!okFlag, q) : "";
  area.innerHTML = `
    <div class="card">
      <div class="row">
        <span class="tag">${quiz.idx + 1} / ${quiz.list.length}</span>
        ${q.subject ? `<span class="tag plain">${esc(q.subject)}</span>` : ""}
        ${q.type ? `<span class="tag plain">${esc(q.type)}</span>` : ""}
        ${q.knowledge ? `<span class="tag ok">${esc(q.knowledge)}</span>` : ""}
        <span class="sp"></span>
        <span class="note">${"★".repeat(q.difficulty || 1)}</span>
      </div>
      <div class="q-text">${esc(q.question)}</div>
      <div class="opts">${opts}${isFill ? "" : ""}</div>
      ${fillBox}
      ${expl}
      <div class="row mt14">
        <button class="btn sm ghost" id="qPrev" ${quiz.idx === 0 ? "disabled" : ""}>← 上一题</button>
        <button class="btn sm ghost" id="qExplain">💡 让 AI 讲解</button>
        <span class="sp"></span>
        <button class="btn sm" id="qNext" ${quiz.idx >= quiz.list.length - 1 ? "disabled" : ""}>下一题 →</button>
      </div>
      ${done === quiz.list.length ? `<div class="alert ok mt8">本组 ${quiz.list.length} 题已完成，正确 ${countRight()} 题。要不要<a href="javascript:go('review')" style="color:inherit">去复习</a>？</div>` : ""}
    </div>`;
  area.querySelectorAll(".opt:not([disabled])").forEach((b) => (b.onclick = () => answer(b.dataset.l)));
  const fgo = $("fillGo");
  if (fgo) fgo.onclick = () => answerFill();
  const fin = $("fillIn");
  if (fin) fin.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); answerFill(); } });
  $("qPrev").onclick = () => { quiz.idx--; renderQuestion(); };
  $("qNext").onclick = () => { if (quiz.idx < quiz.list.length - 1) { quiz.idx++; renderQuestion(); } };
  $("qExplain").onclick = () => explainQuestion(q);
}

function countRight() {
  return Object.entries(quiz.answered).filter(([id, a]) => {
    const q = quiz.list.find((x) => x.id === id);
    return q && a === q.answer;
  }).length;
}

function explHtml(ok, q) {
  return `<div class="expl ${ok ? "ok" : "err"}">
    <div class="h">${ok ? "✅ 回答正确" : "❌ 回答错误 · 正确答案 " + esc(q.answer)}</div>
    ${esc(q.explanation || "这题没有解析。可以让 AI 讲解一下。")}</div>`;
}

async function answer(letter) {
  const q = quiz.list[quiz.idx];
  if (quiz.answered[q.id]) return;
  const d = await api("/api/answer", POST({
    id: q.id, answer: letter, reason: "未分类",
  }));
  if (d.error) { toast(d.error); return; }
  if (d.self_grade) {
    quiz.answered[q.id] = letter;
    renderQuestion();
    toast("本题无标准答案，请自评");
    return;
  }
  quiz.ok[q.id] = !!d.correct;
  quiz.answered[q.id] = letter;
  renderQuestion();
  if (!d.correct) setTimeout(() => {
    const bad = exOne(".opt.wrong");
    if (bad) bad.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, 60);
}

async function answerFill() {
  const q = quiz.list[quiz.idx];
  if (!q || quiz.answered[q.id]) return;
  const el = $("fillIn");
  const v = (el && el.value ? el.value : "").trim();
  if (!v) { toast("先输入答案再提交"); if (el) el.focus(); return; }
  await answer(v);
}

async function explainQuestion(q) {
  toast("AI 正在讲解…");
  const d = await api("/api/ai/explain", POST({ question: q.question + "\n选项：" + (q.options || []).join(" ") }));
  if (d.error) { toast(d.error); return; }
  openSheet(`<h3>💡 AI 讲解</h3>
    <div class="q-text" style="font-size:14px">${esc(q.question)}</div>
    <div class="expl ok">${esc(d.content)}</div>
    <button class="btn full mt8" onclick="closeSheet()">知道了</button>`);
}

/* ---------------- 模考 ---------------- */
let exam = null;

async function startExam() {
  const count = parseInt($("examCount").value) || 20;
  const f = filters();
  const qs = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => { if (v && v !== "0") qs.set(k, v); });
  qs.set("count", count);
  const d = await api("/api/questions?" + qs.toString());
  if (!d.questions || !d.questions.length) { toast("没有可用题目"); return; }
  exam = {
    list: d.questions, answers: {}, idx: 0,
    deadline: Date.now() + Math.max(3, Math.round(d.questions.length * 1.2)) * 60000,
    submitted: false,
  };
  renderExam();
  exam.timer = setInterval(renderExamClock, 1000);
}

function renderExamClock() {
  if (!exam || exam.submitted) return;
  const left = Math.max(0, exam.deadline - Date.now());
  const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
  const el = $("examClock");
  if (el) {
    el.textContent = `${m}:${String(s).padStart(2, "0")}`;
    el.style.color = left < 60000 ? "var(--err)" : "";
  }
  if (left === 0) submitExam(true);
}

function renderExam() {
  const area = $("examArea");
  if (!exam) { area.innerHTML = ""; return; }
  const q = exam.list[exam.idx];
  const opts = (q.options || []).map((op, i) => {
    const L = /^[A-F][..、)）]/.test(op.trim()) ? op.trim()[0].toUpperCase() : String.fromCharCode(65 + i);
    const sel = exam.answers[q.id] === L ? " sel" : "";
    return `<button class="opt${sel}" data-l="${L}"><span class="lt">${L}</span>
      <span class="tx">${esc(op.replace(/^\s*[A-F]\s*[..、)）]\s*/, ""))}</span></button>`;
  }).join("");
  const nav = exam.list.map((it, i) =>
    `<button class="btn xs ${i === exam.idx ? "" : "ghost"}" style="${exam.answers[it.id] ? "background:var(--p);color:#fff" : ""}"
      onclick="examJump(${i})">${i + 1}</button>`).join(" ");
  area.innerHTML = `
    <div class="card">
      <div class="row">
        <span class="tag">${exam.idx + 1} / ${exam.list.length}</span>
        <span class="sp"></span>
        <span class="note">剩余 <b class="mono" id="examClock">--:--</b></span>
      </div>
      <div class="q-text">${esc(q.question)}</div>
      <div class="opts">${opts}</div>
      ${(q.options && q.options.length) ? "" : `<div class="mt8"><label>${q.type === "诗句接龙" ? "接下一句" : "作答"}</label>
        <input class="inp" id="examFill" placeholder="输入答案（交卷后统一判分）" value="${esc(String(exam.answers[q.id] || ""))}"></div>`}
      <div class="row mt14">
        <button class="btn sm ghost" onclick="examJump(${exam.idx - 1})" ${exam.idx === 0 ? "disabled" : ""}>← 上一题</button>
        <button class="btn sm ghost" onclick="examJump(${exam.idx + 1})" ${exam.idx >= exam.list.length - 1 ? "disabled" : ""}>下一题 →</button>
        <span class="sp"></span>
        <button class="btn sm err" onclick="submitExam(false)">交卷</button>
      </div>
    </div>
    <div class="card tight"><h3>答题卡</h3><div class="row" style="gap:6px">${nav}</div></div>`;
  area.querySelectorAll(".opt").forEach((b) => (b.onclick = () => {
    exam.answers[q.id] = b.dataset.l; renderExam(); renderExamClock();
  }));
  const ef = $("examFill");
  if (ef) ef.addEventListener("input", () => { exam.answers[q.id] = ef.value; });
  renderExamClock();
}
window.examJump = (i) => { if (exam && i >= 0 && i < exam.list.length) { exam.idx = i; renderExam(); } };

async function submitExam(auto) {
  if (!exam || exam.submitted) return;
  exam.submitted = true;
  clearInterval(exam.timer);
  const payload = exam.list.map((q) => ({ id: q.id, answer: exam.answers[q.id] || "" }));
  const d = await api("/api/answer-batch", POST({ answers: payload }));
  const right = exam.list.filter((q) => exam.answers[q.id] === q.answer).length;
  const blank = exam.list.filter((q) => !exam.answers[q.id]).length;
  const detail = exam.list.map((q, i) => {
    const a = exam.answers[q.id];
    const ok = a === q.answer;
    return `<div class="item"><div class="row"><span class="tag ${ok ? "ok" : "err"}">${i + 1} ${ok ? "✓" : "✗"}</span>
      <span class="note">${esc(q.subject || "")} ${esc(q.knowledge || "")}</span></div>
      <div class="q" style="margin-top:7px">${esc(q.question)}</div>
      <div class="meta">你的答案：${a || "未作答"} · 正确：${esc(q.answer)}</div>
      ${q.explanation ? `<div class="expl ${ok ? "ok" : "err"}" style="margin-top:8px">${esc(q.explanation)}</div>` : ""}</div>`;
  }).join("");
  $("examArea").innerHTML = `
    <div class="card hero"><h3 style="color:#fff">${auto ? "⏰ 时间到，已自动交卷" : "📝 交卷完成"}</h3>
      <div class="grid c3" style="margin-top:10px">
        <div class="stat"><div class="n">${right}</div><div class="l">答对</div></div>
        <div class="stat"><div class="n err">${exam.list.length - right - blank}</div><div class="l">答错</div></div>
        <div class="stat"><div class="n warn">${blank}</div><div class="l">未作答</div></div>
      </div>
      <p class="mt8">正确率 ${Math.round(right / exam.list.length * 100)}%，错题已自动进错题本与复习队列。</p>
    </div>
    <div class="card"><h3>逐题解析</h3>${detail}</div>`;
  toast("成绩已记录");
}

async function offlineExamPack() {
  toast("正在组卷…");
  const f = filters();
  const qs = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => { if (v && v !== "0") qs.set(k, v); });
  qs.set("count", "30");
  const d = await api("/api/questions?" + qs.toString());
  if (!d.questions || !d.questions.length) { toast("没有可用题目"); return; }
  const g = await api("/api/generate-tool", POST({
    title: (f.subject || f.stage || "综合") + " 练习卷",
    subject: f.subject || f.stage || "综合",
    questions: d.questions,
  }));
  if (g.error) { toast(g.error); return; }
  downloadHtml(g.html, g.title + ".html");
  toast(`已生成 ${g.count} 题离线包`);
}

/* ---------------- 错题本 ---------------- */
let mistakeFilter = "";
async function loadMistakes() {
  const qs = mistakeFilter ? "?status=" + encodeURIComponent(mistakeFilter) : "";
  const d = await api("/api/mistakes" + qs);
  const list = $("mistakeList");
  const items = (d.mistakes || []).slice().reverse();
  if (!items.length) {
    list.innerHTML = `<div class="card"><div class="empty"><div class="big">🎉</div>这里没有错题${mistakeFilter ? "（当前筛选）" : ""}</div></div>`;
    return;
  }
  window.__mistakes = items;
  list.innerHTML = items.map((m, mi) => {
    const opts = (m.options || []).map((op) => {
      const L = /^[A-F][..、)）]/.test(String(op).trim()) ? String(op).trim()[0].toUpperCase() : "";
      let cls = "opt";
      if (L && L === m.correct_answer) cls += " right";
      else if (L && L === m.answer) cls += " wrong";
      return `<div class="${cls}" style="cursor:default"><span class="lt">${L || "?"}</span>
        <span class="tx">${esc(String(op).replace(/^\s*[A-F]\s*[..、)）]\s*/, ""))}</span></div>`;
    }).join("");
    return `<div class="item">
      <div class="row"><span class="tag plain">${esc(m.subject || m.stage || "错题")}</span>
        ${m.knowledge ? `<span class="tag ok">${esc(m.knowledge)}</span>` : ""}
        ${m.count > 1 ? `<span class="tag err">错 ${m.count} 次</span>` : ""}
        <span class="tag ${m.status === "已消灭" ? "ok" : "warn"}">${esc(m.status)}</span></div>
      <div class="q mt8">${esc(m.question)}</div>
      ${opts ? `<div class="opts mt8">${opts}</div>` : ""}
      ${m.explanation ? `<div class="expl err">${esc(m.explanation)}</div>` : ""}
      <div class="meta">你的答案：${esc(m.answer || "—")} · 正确：${esc(m.correct_answer || "—")} · 错因：${esc(m.reason || "未分类")}
        · ${esc((m.created || "").slice(0, 10))}</div>
      <div class="acts">
        <button class="btn xs sec" onclick="relearn('${esc(m.qid || "")}','${esc(m.id)}')">重做这题</button>
        <button class="btn xs" onclick="genVariant(${mi})">🔁 变式练习（举一反三）</button>
        <button class="btn xs ghost" onclick="clearMistake('${esc(m.id)}')">${m.status === "已消灭" ? "恢复为待消灭" : "标记已掌握"}</button>
      </div></div>`;
  }).join("");
}
window.genVariant = async (mi) => {
  const m = (window.__mistakes || [])[mi];
  if (!m) { toast("题目数据丢失"); return; }
  openSheet(`<div class="card"><h3>🔁 变式练习 · 举一反三</h3>
    <p class="note">原错题：${esc(String(m.question || "").slice(0, 120))}</p>
    <div class="row mt8"><label>生成几道</label><select id="varCount"><option>3</option><option>5</option></select>
      <button class="btn sm" id="btnVarGo">生成变式题</button></div>
    <div id="varOut" class="mt8"></div>
    <div class="row mt8"><button class="btn ghost sm" onclick="closeSheet()">关闭</button></div></div>`);
  $("btnVarGo").onclick = async () => {
    $("varOut").innerHTML = `<div class="card">AI 出题中…</div>`;
    const r = await api("/api/ai/variant", POST({
      question: m.question, answer: m.correct_answer || m.answer,
      knowledge: m.knowledge, count: parseInt($("varCount").value) || 3,
    }));
    if (r.error) { $("varOut").innerHTML = `<div class="card err">${esc(r.error)}</div>`; return; }
    let html = "";
    (r.questions || []).forEach((q, i) => {
      html += `<div class="card tight mt4"><b>变式 ${i + 1}.</b> <span class="qtext">${esc(q.question)}</span>`;
      if (q.options && q.options.length) html += `<div class="opts mt4">${q.options.map(o=>`<span class="o">${esc(o)}</span>`).join("")}</div>`;
      html += `<details style="margin-top:6px"><summary class="note" style="cursor:pointer">看答案与解析</summary>
        <div class="note mt4">答案：${esc(q.answer)}<br>解析：${esc(q.explanation || "")}</div></details></div>`;
    });
    $("varOut").innerHTML = html || `<div class="card">没有生成变式题</div>`;
  };
};
window.clearMistake = async (id) => {
  await api("/api/mistakes/clear", POST({ id }));
  toast("已更新"); loadMistakes();
};
window.relearn = async (qid, mid) => {
  if (!qid) { toast("该题已不在题库中，无法重做"); return; }
  const q = await api("/api/question/" + encodeURIComponent(qid));
  if (q.error || !q.question) { toast("题目已不存在"); return; }
  quiz = { list: [q], idx: 0, answered: {}, ok: {}, mode: "retry" };
  go("practice");
  renderQuestion();
  toast("已载入，重新作答");
};

/* ---------------- 复习 ---------------- */
async function loadReview() {
  const d = await api("/api/review");
  $("rvTotal").textContent = d.total_cards;
  $("rvDue").textContent = d.total_due;
  const list = $("reviewList");
  if (!d.due.length) {
    list.innerHTML = `<div class="card"><div class="empty"><div class="big">${d.total_cards ? "✅" : "🗓"}</div>
      ${d.total_cards ? "今日复习已完成，队列里还有 " + d.total_cards + " 题" : "复习队列为空<br><span class='note'>答错的题会自动进入队列</span>"}</div></div>`;
    return;
  }
  list.innerHTML = d.due.map((c) => `
    <div class="card">
      <div class="row"><span class="tag plain">${esc(c.subject || "")}</span>
        ${c.knowledge ? `<span class="tag ok">${esc(c.knowledge)}</span>` : ""}
        <span class="sp"></span><span class="note">已复习 ${c.repetitions || 0} 次</span></div>
      <div class="q-text">${esc(c.question)}</div>
      <div class="opts">${(c.options || []).map((op, i) => {
        const L = /^[A-F][..、)）]/.test(String(op).trim()) ? String(op).trim()[0].toUpperCase() : String.fromCharCode(65 + i);
        return `<div class="opt${L === c.answer ? " right" : ""}" style="cursor:default">
          <span class="lt">${L}</span><span class="tx">${esc(String(op).replace(/^\s*[A-F]\s*[..、)）]\s*/, ""))}</span></div>`;
      }).join("")}</div>
      ${c.explanation ? `<div class="expl ok">${esc(c.explanation)}</div>` : ""}
      <label class="mt8">回忆得怎么样？</label>
      <div class="row">
        <button class="btn sm err" onclick="gradeCard('${esc(c.id)}',1)">😵 忘了</button>
        <button class="btn sm" style="background:var(--warn)" onclick="gradeCard('${esc(c.id)}',3)">🤔 模糊</button>
        <button class="btn sm ok" onclick="gradeCard('${esc(c.id)}',5)">😄 记得</button>
      </div>
    </div>`).join("");
}
window.gradeCard = async (id, quality) => {
  const d = await api("/api/review/submit", POST({ id, quality }));
  if (d.error) { toast(d.error); return; }
  toast(`已记录，下次 ${d.card.interval} 天后复习`);
  loadReview();
};

/* ---------------- 计划 ---------------- */
async function loadPlan() {
  const d = await api("/api/plan");
  if (d.plan) renderPlan(d.plan);
}
async function genPlan() {
  const d = await api("/api/plan", POST({
    exam_date: $("planDate").value,
    daily_hours: parseFloat($("planHours").value) || 3,
    subject: $("planSubject").value || "综合",
  }));
  if (d.error) { toast(d.error); return; }
  renderPlan(d.plan);
  toast("计划已生成并保存");
}
function renderPlan(p) {
  const phases = p.phases.map((x) => `
    <div class="card" style="border-left:4px solid var(--p)">
      <h3>${esc(x.name)}<span class="sp"></span><span class="tag plain">${x.days} 天 · ${x.hours} 小时</span></h3>
      <div class="note">${esc(x.start)} ~ ${esc(x.end)}</div>
      <p class="mt8">${esc(x.focus)}</p>
      <ul style="margin:8px 0 0 18px;font-size:13px;color:var(--mu);line-height:1.8">
        ${x.tasks.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
    </div>`).join("");
  const weeks = (p.weekly || []).slice(0, 12).map((w) =>
    `<div class="kv"><span>第 ${w.week} 周 · ${esc(w.phase)} <span class="note">${esc(w.start)}</span></span>
     <b>${w.hours}h</b></div>`).join("");
  $("planArea").innerHTML = `
    <div class="card hero"><h3 style="color:#fff">📅 ${esc(p.subject)} 冲刺计划</h3>
      <div class="grid c3" style="margin-top:10px">
        <div class="stat"><div class="n">${p.days_left}</div><div class="l">剩余天数</div></div>
        <div class="stat"><div class="n">${p.daily_hours}h</div><div class="l">每日投入</div></div>
        <div class="stat"><div class="n">${p.total_hours}</div><div class="l">总时长</div></div>
      </div>
      <p class="mt8">考试日 ${esc(p.exam_date)}。按基础 → 强化 → 冲刺推进，每周末回看错题本清零。</p>
    </div>${phases}
    <div class="card"><h3>🗓 每周里程碑</h3>${weeks || '<div class="note">周期太短，无需按周拆分</div>'}</div>`;
}

/* ---------------- AI 助手 ---------------- */
const chatHistory = [];
const QUICKS = [
  "帮我出 5 道行测资料分析题",
  "讲讲申论归纳概括的采分点",
  "用口诀帮我记马原唯物论",
  "结构化面试综合分析怎么搭框架",
  "把这段知识点编成 3 道选择题",
  "我高数薄弱，给一周补强安排",
];
function loadAiInit() {
  if (!$("aiQuick").dataset.done) {
    $("aiQuick").innerHTML = QUICKS.map((q) => `<button>${esc(q)}</button>`).join("");
    $("aiQuick").querySelectorAll("button").forEach((b) => (b.onclick = () => {
      $("ex-chatInput").value = b.textContent; sendChat();
    }));
    $("aiQuick").dataset.done = "1";
  }
}
async function sendChat() {
  const text = $("ex-chatInput").value.trim();
  if (!text) return;
  $("ex-chatInput").value = "";
  const box = $("chatBox");
  box.insertAdjacentHTML("beforeend",
    `<div class="msg me"><div class="av">我</div><div class="bub">${esc(text)}</div></div>`);
  const loadId = "ld" + Date.now();
  box.insertAdjacentHTML("beforeend",
    `<div class="msg" id="${loadId}"><div class="av">🤖</div><div class="bub"><span class="spin dark"></span> 正在思考…</div></div>`);
  box.scrollTop = box.scrollHeight;
  chatHistory.push({ role: "user", content: text });
  const d = await api("/api/ai/chat", POST({ messages: chatHistory.slice(-12) }));
  const node = $(loadId);
  if (node) node.remove();
  if (d.ok) {
    chatHistory.push({ role: "assistant", content: d.content });
    $("aiUsedTag").textContent = d.provider || "";
    box.insertAdjacentHTML("beforeend",
      `<div class="msg"><div class="av">🤖</div><div class="bub">${esc(d.content)}
        ${d.fallbacks ? `<div class="note mt8" style="opacity:.7">（已自动回落 ${d.fallbacks} 次）</div>` : ""}</div></div>`);
  } else {
    box.insertAdjacentHTML("beforeend",
      `<div class="msg"><div class="av">⚠️</div><div class="bub err">${esc(d.error || "调用失败")}
        <div class="row mt8"><button class="btn xs" onclick="go('settings')">去检查模型配置</button></div></div></div>`);
  }
  box.scrollTop = box.scrollHeight;
}

/* ---------------- 生成刷题 ---------------- */
async function genFromText() {
  const text = $("genText").value.trim();
  if (text.length < 10) { toast("请先粘贴学习资料（至少 10 字）"); return; }
  $("genResult").innerHTML = '<div class="alert info"><span class="spin"></span> AI 正在出题，资料长时可能需要 1-2 分钟…</div>';
  $("btnGenAi").disabled = true;
  const d = await api("/api/ai/generate", POST({
    text, count: parseInt($("genCount").value) || 10,
    subject: $("genSubject").value || "综合",
    title: $("genTitle").value || "模拟试卷",
    type: $("genType").value,
  }));
  $("btnGenAi").disabled = false;
  if (d.error) {
    $("genResult").innerHTML = `<div class="alert err">${esc(d.error)}</div>
      ${d.raw ? `<details><summary class="note" style="cursor:pointer">查看模型原始返回</summary>
      <div class="mono" style="white-space:pre-wrap;font-size:11px">${esc(d.raw)}</div></details>` : ""}`;
    return;
  }
  window.__lastGen = d;
  $("genResult").innerHTML = `
    <div class="alert ok">✅ 已生成 ${d.count} 道题（模型：${esc(d.provider || "—")}）</div>
    <div class="row">
      <button class="btn sm" onclick="downloadGen()">⬇️ 下载离线刷题包</button>
      <button class="btn sm sec" onclick="saveGenToBank()">存进我的题库</button>
      <button class="btn sm ghost" onclick="previewGen()">预览题目</button>
    </div>`;
}
function downloadGen() {
  const d = window.__lastGen;
  if (!d) return;
  downloadHtml(d.html, (d.title || "试卷") + ".html");
  toast("已下载，双击即可离线刷题");
}
async function saveGenToBank() {
  const d = window.__lastGen;
  if (!d) return;
  const r = await api("/api/questions/import", POST({ questions: d.questions, source: "ai" }));
  if (r.error) { toast(r.error); return; }
  toast(`已入库 ${r.added} 题${r.skipped ? "（跳过重复 " + r.skipped + "）" : ""}`);
}
function previewGen() {
  const d = window.__lastGen;
  if (!d) return;
  openSheet(`<h3>👀 题目预览（${d.count} 题）</h3>` +
    d.questions.map((q, i) => `<div class="item"><div class="q"><b>${i + 1}.</b> ${esc(q.question)}</div>
      <div class="opts mt8">${(q.options || []).map((op) => `<div class="opt" style="cursor:default"><span class="tx">${esc(op)}</span></div>`).join("")}</div>
      <div class="meta">答案 ${esc(q.answer)} · ${esc(q.knowledge || "")}</div></div>`).join("") +
    `<button class="btn full mt8" onclick="closeSheet()">关闭</button>`);
}
async function analyzeMaterial() {
  const text = $("genText").value.trim();
  if (text.length < 20) { toast("资料太短，无法拆解"); return; }
  $("genResult").innerHTML = '<div class="alert info"><span class="spin"></span> 正在拆解知识点…</div>';
  const d = await api("/api/ai/analyze-material", POST({ text }));
  if (d.error) { $("genResult").innerHTML = `<div class="alert err">${esc(d.error)}</div>`; return; }
  if (!d.points.length) {
    $("genResult").innerHTML = `<div class="alert warn">没解析出结构化结果，模型原始输出：<div class="mono mt8">${esc(d.raw || "")}</div></div>`;
    return;
  }
  $("genResult").innerHTML = `<div class="alert ok">✅ 拆出 ${d.points.length} 个知识点</div>` +
    d.points.map((p) => `<div class="item"><b>${esc(p.knowledge || "")}</b>
      <ul style="margin:6px 0 0 18px;font-size:13px;color:var(--mu)">${(p.points || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      ${p.exam ? `<div class="meta">可能考法：${esc(p.exam)}</div>` : ""}</div>`).join("") +
    `<button class="btn full mt8" onclick="closeSheet()">完成</button>`;
}
async function importJson(makeQuiz) {
  let items;
  try { items = JSON.parse($("genJson").value.trim()); }
  catch (e) { $("genJsonResult").innerHTML = `<div class="alert err">JSON 格式错误：${esc(e.message)}</div>`; return; }
  if (!Array.isArray(items) || !items.length) {
    $("genJsonResult").innerHTML = '<div class="alert err">请粘贴题目数组（以 [ 开头）</div>'; return;
  }
  const r = await api("/api/questions/import", POST({ questions: items, source: "custom" }));
  if (r.error) { $("genJsonResult").innerHTML = `<div class="alert err">${esc(r.error)}</div>`; return; }
  let msg = `<div class="alert ok">✅ 入库 ${r.added} 题，跳过 ${r.skipped} 题</div>`;
  if (makeQuiz) {
    const g = await api("/api/generate-tool", POST({
      title: $("genTitle").value || "手动组卷", subject: $("genSubject").value || "综合", questions: items,
    }));
    if (g.html) { downloadHtml(g.html, (g.title || "试卷") + ".html"); msg += `<div class="note">离线包已下载（${g.count} 题）</div>`; }
    else msg += `<div class="alert err">${esc(g.error || "生成失败")}</div>`;
  }
  $("genJsonResult").innerHTML = msg;
}
function downloadHtml(html, filename) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- 资源中心 ---------------- */
let allSources = [], srcFilter = "";
async function loadSources() {
  const d = await api("/api/sources");
  allSources = d.sources || [];
  renderSources();
}
function renderSources() {
  const list = $("sourceList");
  let items = srcFilter ? allSources.filter((s) => (s.category || "自定义") === srcFilter) : allSources;
  if (!items.length) { list.innerHTML = '<div class="card"><div class="empty">该分类暂无信息源</div></div>'; return; }
  const groups = { "官方": "🏛️ 官方考试平台（公告 / 考纲）", "培训机构": "🎓 培训机构（资源 / 资料）", "自定义": "➕ 自定义" };
  list.innerHTML = Object.entries(groups).map(([g, title]) => {
    const arr = items.filter((s) => (s.category || "自定义") === g);
    if (!arr.length) return "";
    return `<div class="card tight"><h3>${title}</h3>` + arr.map((s) => `
      <div class="kv"><div style="min-width:0"><b>${esc(s.name)}</b>
        <div class="note">${esc(s.desc || "")}${s.note ? " · ⚠️ " + esc(s.note) : ""}</div></div>
        <div class="row nowrap"><span class="tag plain">${esc(s.exam || "")}</span>
          <a class="btn xs" href="${esc(s.url)}" target="_blank" rel="noopener">打开</a>
          ${s.custom ? `<button class="btn xs ghost" onclick="delSource('${esc(s.id)}')">删</button>` : ""}</div></div>`).join("") + "</div>";
  }).join("");
}
window.delSource = async (id) => {
  await api("/api/sources", POST({ action: "delete", id }));
  await api("/api/sources/delete", POST({ id }));
  loadSources();
};
function addSourceSheet() {
  openSheet(`<h3>➕ 添加信息源</h3>
    <label>名称 *</label><input id="nsName" placeholder="如：某省人事考试网">
    <label>网址 *</label><input id="nsUrl" placeholder="https://…">
    <label>分类</label><select id="nsCat"><option>官方</option><option>培训机构</option><option>自定义</option></select>
    <label>适用考试</label><input id="nsExam" placeholder="如：公务员">
    <label>说明</label><input id="nsDesc" placeholder="这个网站提供什么">
    <button class="btn full mt8" onclick="saveSource()">保存</button>`);
}
window.saveSource = async () => {
  const d = await api("/api/sources", POST({
    name: $("nsName").value.trim(), url: $("nsUrl").value.trim(),
    category: $("nsCat").value, exam: $("nsExam").value.trim(), desc: $("nsDesc").value.trim(),
  }));
  if (d.error) { toast(d.error); return; }
  closeSheet(); toast("已添加"); loadSources();
};

/* ---------------- 网盘搜 ---------------- */
let panServices = [];
async function loadPan() {
  const d = await api("/api/pan-search");
  panServices = d.services || [];
  const sel = $("panService");
  sel.innerHTML = panServices.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  renderPanDetail();
  renderPanFav(d.favorites || []);
}
function renderPanDetail() {
  const s = panServices.find((x) => x.id === $("panService").value);
  if (!s) { $("panSvcDetail").textContent = ""; return; }
  $("panSvcDetail").innerHTML = `${esc(s.desc)}<br>作者：${esc(s.author)} · ${esc(s.license)} ·
    <a href="${esc(s.repo)}" target="_blank" rel="noopener">仓库</a>
    ${s.docker && s.docker.startsWith("docker") ? `<div class="mono mt8" style="background:var(--bg);padding:8px;border-radius:8px;overflow-x:auto">${esc(s.docker)}</div>` : ""}`;
}
function panSearch() {
  const kw = $("panKw").value.trim();
  if (!kw) { toast("请输入关键词"); return; }
  const s = panServices.find((x) => x.id === $("panService").value);
  if (!s) return;
  window.open((s.search || s.home).replace("{kw}", encodeURIComponent(kw)), "_blank");
}
function renderPanFav(favs) {
  $("panFavCount").textContent = favs.length;
  const list = $("panFavList");
  if (!favs.length) { list.innerHTML = '<div class="empty">还没有收藏</div>'; return; }
  list.innerHTML = favs.slice().reverse().map((f) => `
    <div class="kv"><div style="min-width:0"><b>${esc(f.title)}</b>
      ${f.desc ? `<div class="note">${esc(f.desc)}</div>` : ""}</div>
      <div class="row nowrap"><a class="btn xs" href="${esc(f.url)}" target="_blank" rel="noopener">打开</a>
        <button class="btn xs ghost" onclick="delFav('${esc(f.id)}')">删</button></div></div>`).join("");
}
window.delFav = async (id) => {
  await api("/api/pan-search", POST({ action: "delete", id }));
  loadPan();
};

/* ---------------- 设置 ---------------- */
async function loadSettings() {
  const [cfg, prov] = await Promise.all([api("/api/ai/config"), api("/api/ai/providers")]);
  providersCache = prov.providers || [];
  window.__activeId = cfg.active ? cfg.active.id : "";
  const list = $("providerList");
  list.innerHTML = providersCache.map((p) => `
    <div class="item"><div class="row"><b>${esc(p.label)}</b>
      <span class="tag ${p.available ? "ok" : "plain"}">${p.available ? "可用" : "不可用"}</span>
      ${cfg.active && cfg.active.id === p.id ? '<span class="tag">使用中</span>' : ""}
      ${p.anon ? '<span class="tag plain">免登录</span>' : ""}</div>
      <div class="note">${esc(p.desc)}${p.error ? "<br>⚠️ " + esc(p.error) : ""}</div>
      <div class="acts"><button class="btn xs ${cfg.active && cfg.active.id === p.id ? "" : "sec"}"
        onclick="chooseProvider('${p.id}')">${cfg.active && cfg.active.id === p.id ? "正在使用" : "切换到这里"}</button></div></div>`).join("");

  $("llmUrl").value = cfg.base_url || "";
  $("llmModel").value = cfg.model || "";
  if (cfg.has_key) $("llmKey").placeholder = `已设置（${cfg.key_fingerprint}），留空不修改`;

  const bank = await api("/api/bank/stats");
  $("myBankCount").textContent = bank.user;
  renderQrPlatforms();
  bindQrActions();
}
async function saveLlm() {
  const body = { base_url: $("llmUrl").value.trim(), model: $("llmModel").value.trim() };
  if ($("llmKey").value) body.api_key = $("llmKey").value.trim();
  const d = await api("/api/ai/config", POST(body));
  if (d.error) { $("llmResult").innerHTML = `<div class="alert err">${esc(d.error)}</div>`; return; }
  $("llmResult").innerHTML = `<div class="alert ok">✅ 已保存${d.label ? "，当前使用：" + esc(d.label) : ""}</div>`;
  await refreshAiChip(); await loadSettings();
}
async function testLlm() {
  await saveLlm();
  $("llmResult").innerHTML = '<div class="alert info"><span class="spin"></span> 正在连接…</div>';
  const d = await api("/api/ai/test");
  if (d.ok) {
    $("llmResult").innerHTML = `<div class="alert ok">✅ 连接成功，${d.count} 个模型：<div class="row mt8" style="gap:5px">
      ${d.models.slice(0, 20).map((m) => `<span class="tag plain">${esc(m)}</span>`).join("")}</div></div>`;
    if (d.models.length && !$("llmModel").value) $("llmModel").value = d.models[0];
  } else {
    $("llmResult").innerHTML = `<div class="alert err">❌ ${esc(d.error || "连接失败")}</div>`;
  }
}
async function viewMyBank() {
  const d = await api("/api/questions?source=user&count=100");
  const box = $("myBankList");
  if (!d.questions.length) { box.innerHTML = '<div class="note">还没有自己的题目</div>'; return; }
  box.innerHTML = d.questions.map((q) => `
    <div class="kv"><div style="min-width:0"><div class="note" style="font-size:12.5px">${esc(q.question.slice(0, 60))}</div>
      <span class="tag plain">${esc(q.subject || "")}</span></div>
      <button class="btn xs ghost" onclick="delQuestion('${esc(q.id)}')">删除</button></div>`).join("");
}
window.delQuestion = async (id) => {
  const d = await api("/api/question/" + encodeURIComponent(id), { method: "DELETE" });
  if (d.ok) { toast("已删除"); viewMyBank(); } else toast(d.error || "删除失败");
};
async function clearMyBank() {
  if (!confirm("确定清空自己导入的所有题目？错题与统计不受影响。")) return;
  const d = await api("/api/questions?source=user&count=500");
  for (const q of d.questions) {
    await api("/api/question/" + encodeURIComponent(q.id), { method: "DELETE" });
  }
  toast("已清空"); loadSettings();
}
function about() {
  openSheet(`<h3>ℹ️ 关于 ExamBoost</h3>
    <p class="note">综合备考学习引擎 v1.0.0 · MIT 开源</p>
    <div class="mt8">
      <div class="kv"><span>形态</span><b>独立软件 + Skill + dsh-go 原生插件</b></div>
      <div class="kv"><span>数据</span><b>全部存本机 data/，不上传</b></div>
      <div class="kv"><span>依赖</span><b>Python 3 标准库，零第三方</b></div>
      <div class="kv"><span>AI</span><b>本机免费模型 → 匿名池自动回落</b></div>
      <div class="kv"><span>题目</span><b>模拟原创题，非真题</b></div>
    </div>
    <div class="alert warn mt8">免费模型池可能记录请求内容，请勿粘贴身份证号等敏感信息。</div>
    <button class="btn full mt8" onclick="closeSheet()">关闭</button>`);
}
async function resetData() {
  if (!confirm("这会删除全部答题记录、错题、复习队列与计划。确认？")) return;
  const d = await api("/api/reset", POST({ confirm: "YES" }));
  if (d.ok) { toast("已清空，可重新开始"); go("home"); } else toast(d.error || "失败");
}

/* ---------------- 绑定 ---------------- */
function bind() {
  exAll(".botnav button").forEach((b) => (b.onclick = () => go(b.dataset.v)));
  exAll("#practiceSubnav button").forEach((b) => (b.onclick = () => go(b.dataset.v)));
  $("btnPick1").onclick = () => drawQuestions(1);
  $("btnPick5").onclick = () => drawQuestions(5);
  $("btnPick10").onclick = () => drawQuestions(10);
  $("btnWeak").onclick = () => drawQuestions(10, { mode: "weak" });
  $("btnMistakeMode").onclick = () => drawQuestions(20, { mode: "mistakes" });
  $("btnPoolRefresh").onclick = async () => { await loadPracticeInit(); toast("统计已刷新"); };
  $("btnExamStart").onclick = startExam;
  $("btnExamOffline").onclick = offlineExamPack;
  $("btnPlanGen").onclick = genPlan;
  $("btnChatSend").onclick = sendChat;
  $("ex-chatInput").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(); } });
  // —— v2 新增：画像 / 资料 / 溯源出题 / 资料中枢 ——
  $("btnEditProfile").onclick = startOnboard;
  $("hlFind").onclick = () => go("sources");
  $("hlBank").onclick = openBankSheet;
  $("btnRefreshAdvice").onclick = loadHomeAdvice;
  $("btnMatImport").onclick = importMaterial;
  $("matFile").onchange = onFileSelected;
  $("btnMatGen").onclick = generateFromMaterial;
  $("btnHubSearch").onclick = renderHubSearch;
  $("hubKw").addEventListener("keydown", (e) => { if (e.key === "Enter") renderHubSearch(); });
  $("btnPanFav").onclick = async () => {
    const d = await api("/api/pan-search", POST({ action: "add", title: $("panFavTitle").value.trim(), url: $("panFavUrl").value.trim() }));
    if (d.error) { toast(d.error); return; }
    $("panFavTitle").value = ""; $("panFavUrl").value = ""; toast("已收藏"); loadHubFavs();
  };
  $("btnRescan").onclick = async () => { await refreshAi(); await loadSettings(); toast("扫描完成"); };
  $("btnLlmSave").onclick = saveLlm;
  $("btnLlmTest").onclick = testLlm;
  $("btnMyBankView").onclick = viewMyBank;
  $("btnMyBankClear").onclick = clearMyBank;
  $("btnAbout").onclick = about;
  $("btnReset").onclick = resetData;
  exAll("#mkFilter button").forEach((b) => (b.onclick = () => {
    mistakeFilter = b.dataset.f;
    exAll("#mkFilter button").forEach((x) => x.className = "btn xs sec");
    b.className = "btn xs";
    loadMistakes();
  }));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSheet();
    if (/^[1-6]$/.test(e.key) && currentView === "practice" && !e.target.matches("input,textarea,select")) {
      const q = quiz.list[quiz.idx];
      if (q && !quiz.answered[q.id]) {
        const i = +e.key - 1;
        if (i < (q.options || []).length) {
          const L = /^[A-F][..、)）]/.test(q.options[i].trim()) ? q.options[i].trim()[0].toUpperCase() : String.fromCharCode(65 + i);
          answer(L);
        }
      }
    }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && currentView === "practice") {
      const btn = e.key === "ArrowLeft" ? $("qPrev") : $("qNext");
      if (btn && !btn.disabled) btn.click();
    }
  });
}

/* ============ 扫码添加大模型 ============ */
const QR_LIBS = [
  "https://cdn.jsdelivr.net/gh/davidshimjs/qrcodejs/qrcode.min.js",
  "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",
];
let _qrLibsLoaded = false;
async function ensureQrLibs() {
  if (_qrLibsLoaded && window.QRCode && window.jsQR) return true;
  try {
    for (const src of QR_LIBS) { if (!window.QRCode || !window.jsQR) await loadScript(src); }
    _qrLibsLoaded = !!(window.QRCode && window.jsQR);
  } catch (e) { _qrLibsLoaded = false; }
  return _qrLibsLoaded;
}
const QR_PLATFORMS = [
  { name: "Kilo 免费网关", desc: "无需 Key、无需登录，29+ 免费模型。扫码了解，回到工具直接选它即可用。", url: "https://kilo.ai" },
  { name: "DeepSeek 开放平台", desc: "低成本国产模型，扫码打开 API Key 页面获取 Key。", url: "https://platform.deepseek.com/api_keys" },
  { name: "阿里云百炼（通义千问）", desc: "新用户有免费额度，扫码打开 API-KEY 页面。", url: "https://bailian.console.aliyun.com/?apiKey=1" },
  { name: "硅基流动 SiliconFlow", desc: "含免费模型的开放平台，扫码查看模型与 Key。", url: "https://cloud.siliconflow.cn/models" },
];
async function renderQrPlatforms() {
  const box = $("qrPlatforms");
  if (!box) return;
  const ok = await ensureQrLibs();
  if (!ok) {
    box.innerHTML = `<div class="card tight"><div class="note">二维码库加载失败（需联网）。可直接点链接打开平台：<br>` +
      QR_PLATFORMS.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)} ↗</a>`).join(" · ") + `</div></div>`;
    return;
  }
  box.innerHTML = QR_PLATFORMS.map((p, i) => `
    <div class="card tight"><b>${esc(p.name)}</b>
      <div class="note">${esc(p.desc)}</div>
      <div id="qrPlat${i}" style="display:flex;justify-content:center;margin:8px 0"></div>
      <a class="btn xs ghost" href="${esc(p.url)}" target="_blank" rel="noopener" style="width:100%;text-align:center">或直接打开 ↗</a>
    </div>`).join("");
  QR_PLATFORMS.forEach((p, i) => {
    const el = $("qrPlat" + i);
    if (el) { try { new window.QRCode(el, { text: p.url, width: 120, height: 120, correctLevel: window.QRCode.CorrectLevel.M }); } catch (e) { el.innerHTML = `<span class="note">二维码生成失败</span>`; } }
  });
}
function _llmConfigPayload() {
  return {
    type: "examboost-llm",
    base_url: $("llmUrl").value.trim(),
    model: $("llmModel").value.trim(),
    api_key: $("llmKey").value.trim(),
  };
}
async function genMyQr() {
  const box = $("qrMineBox");
  const ok = await ensureQrLibs();
  const payload = _llmConfigPayload();
  const codeStr = "EXAMBOOST_LLM:" + JSON.stringify(payload);
  if (!payload.base_url) { toast("请先在上方填写 Base URL 和模型 ID"); return; }
  if (!ok) {
    box.innerHTML = `<div class="card tight"><div class="note">二维码库未加载，复制下面的配置码文本发给另一台设备粘贴导入：</div>
      <textarea class="inp mt4" rows="3" readonly>${esc(codeStr)}</textarea></div>`;
    return;
  }
  box.innerHTML = `<div class="card tight"><div class="note">用另一台设备「扫码/传图导入」扫这个码即可同步配置（含 Key，勿公开）：</div>
    <div id="qrMine" style="display:flex;justify-content:center;margin:8px 0"></div>
    <details><summary class="note" style="cursor:pointer">或复制配置码文本</summary>
    <textarea class="inp mt4" rows="3" readonly>${esc(codeStr)}</textarea></details></div>`;
  const el = $("qrMine");
  try { new window.QRCode(el, { text: codeStr, width: 160, height: 160, correctLevel: window.QRCode.CorrectLevel.M }); }
  catch (e) { el.innerHTML = `<span class="note">生成失败，请用下方文本</span>`; }
}
function _applyLlmConfig(obj) {
  if (!obj || obj.type !== "examboost-llm") return false;
  if (obj.base_url) $("llmUrl").value = obj.base_url;
  if (obj.model) $("llmModel").value = obj.model;
  if (obj.api_key) $("llmKey").value = obj.api_key;
  return true;
}
function _parseConfigText(text) {
  const t = String(text || "").trim();
  const i = t.indexOf("{");
  if (i < 0) return null;
  try { return JSON.parse(t.slice(i)); } catch (e) { return null; }
}
async function scanImportFile(file) {
  const box = $("qrScanBox");
  const ok = await ensureQrLibs();
  if (!ok) { box.innerHTML = `<div class="card tight err">二维码识别库加载失败（需联网）。可改用下方粘贴配置码。</div>`; return; }
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = async () => {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = window.jsQR(data.data, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    if (!code || !code.data) { box.innerHTML = `<div class="card tight err">没识别到二维码，换清晰的图或直接用粘贴导入</div>`; return; }
    const obj = _parseConfigText(code.data);
    if (obj && _applyLlmConfig(obj)) {
      box.innerHTML = `<div class="card tight ok">✅ 已识别配置：${esc(obj.base_url || "")} · ${esc(obj.model || "")}。点上方「保存」生效。</div>`;
      toast("配置已填入，记得点保存");
    } else {
      box.innerHTML = `<div class="card tight err">二维码内容不是 ExamBoost 配置码</div>`;
    }
  };
  img.onerror = () => { box.innerHTML = `<div class="card tight err">图片加载失败</div>`; };
  img.src = url;
}
function bindQrActions() {
  const bm = $("btnQrMine");
  if (bm && !bm.__bound) { bm.__bound = true; bm.onclick = genMyQr; }
  const bs = $("btnQrScan");
  const fi = $("qrScanFile");
  if (bs && fi && !bs.__bound) {
    bs.__bound = true;
    bs.onclick = () => fi.click();
    fi.onchange = (e) => { const f = e.target.files[0]; if (f) scanImportFile(f); };
  }
  // 粘贴导入入口（追加到扫码卡片）
  const box = $("qrScanBox");
  if (box && !box.__init) {
    box.__init = true;
    box.innerHTML = `<div class="card tight"><div class="note">或粘贴配置码文本导入：</div>
      <textarea id="qrPasteBox" class="inp mt4" rows="2" placeholder="粘贴 EXAMBOOST_LLM:{...} 配置码"></textarea>
      <button class="btn sm sec mt4" id="btnQrPaste">导入粘贴的配置</button></div>`;
    $("btnQrPaste").onclick = () => {
      const obj = _parseConfigText($("qrPasteBox").value);
      if (obj && _applyLlmConfig(obj)) { toast("配置已填入，记得点保存"); $("qrScanBox").querySelector(".card").classList.add("ok"); }
      else toast("配置码格式不对");
    };
  }
}

/* ---------------- 启动 ---------------- */
function viewFromHash() {
  const h = String(location.hash || "").replace(/^#\/?/, "").trim();
  return VIEWS[h] ? h : null;
}

/* 启动按需触发：主站进 #/exam 才加载本文件并调一次。
   以前这段跟着页面一起跑，顺手把 body 锁成 overflow:hidden —— 整站跟着滚不动。 */
window.__examBoot = async function () {
  if (window.__examBooted) return;
  window.__examBooted = true;
  bind();
  bindOnboard();
  renderTabs();
  // 先加载画像，决定是否弹引导；接口在另一台服务器上，8 秒不回来就当它没起来
  try {
    obProfileData = await api("/api/profile", { timeout: 8000 });
    if (!obProfileData || obProfileData.error) throw new Error(obProfileData && obProfileData.error);
  } catch (e) {
    showExamDown();
    return;
  }
  const prof = obProfileData.profile || {};
  if (!prof.onboarded) {
    startOnboard();   // 首启：先问身份，不上来刷题
    return;
  }
  // 入口优先级：地址栏 hash（PWA 快捷方式）> 上次停留页 > 首页
  loadHome();
  const s = await api("/api/status", { timeout: 8000 });
  if (s && s.version) $("topSub").textContent = `综合备考引擎 v${s.version} · ${s.total_questions || 0} 题`;
  await refreshAiChip();
};

/* 后端没起来时给一句人话 + 重试按钮：整页空白最像“卡死” */
function showExamDown() {
  const v = $("ex-v-home");
  if (!v) return;
  v.innerHTML = '<div class="card"><h3>备考服务暂时连不上</h3>' +
    '<p class="note">题库接口在另一台服务器上，可能正在冷启动。稍后再试，或点下面重试。</p>' +
    '<button class="btn" id="exRetry" style="width:auto;margin-top:10px">重新加载备考</button></div>';
  const b = $("exRetry");
  if (b) b.onclick = function () { location.reload(); };
}

window.__examGo = function(v){ try{ go(v); }catch(e){} };
window.__examCloseSheet = function(){ try{ closeSheet(); }catch(e){} };
})();
