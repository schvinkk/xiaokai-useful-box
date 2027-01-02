/* 板块集成 · 纯函数层
   这里只放"给定数据、算出结果"的逻辑：不读 env、不发请求，可以在 node 里直接跑测试。
   Worker 侧（worker/src/index.js）负责取数（按 commit pin 拉 raw）与缓存，本文件负责算。

   刻意与 ExamBoost 的 app/eqbank.py::search_knowledge() 保持同一份返回契约：
   {items:[{knowledge,count}], total, limit, offset, has_more, query, suggestions}
   这样前端从"自建服务"切到"网站板块"时，字段一个都不用改。 */

/** 安全取整数：非法值一律回落默认值，不抛异常（接口层不该因为脏参数 500）。 */
export function toInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

/** 年级匹配：题库里年级可能是 1 / "1" / "一年级"，前端可能传 3、"3" 或 "三年级"。 */
const CN_DIGITS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 把 "七年级" / "十一" / "12" / 12 统一成数字；识别不了返回 null（不瞎猜）。 */
export function gradeNumber(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  const s = String(value).trim();
  if (!s) return null;
  const arabic = s.match(/\d+/);
  if (arabic) return Number(arabic[0]);
  // 十 / 十一 / 十二 以及 一…九年级
  const cn = s.match(/[一二三四五六七八九十]+/);
  if (!cn) return null;
  const t = cn[0];
  if (t.length === 1) return CN_DIGITS[t] || null;
  if (t[0] === "十") return 10 + (CN_DIGITS[t[1]] || 0); // 十一、十二
  if (t[1] === "十") return (CN_DIGITS[t[0]] || 0) * 10 + (t[2] ? CN_DIGITS[t[2]] || 0 : 0); // 二十、二十一
  return null;
}

export function gradeMatches(candidate, wanted) {
  const a = gradeNumber(candidate);
  const b = gradeNumber(wanted);
  return a != null && b != null && a === b;
}

/** 兼容两种输入：{items:[...]} 或直接是数组。任何畸形输入都返回空索引而不是抛错。 */
export function normalizeKnowledgeIndex(payload) {
  const list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.items) ? payload.items : []);
  const items = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const knowledge = String(raw.knowledge || raw.name || "").trim();
    if (!knowledge) continue;
    items.push({
      knowledge,
      count: toInt(raw.count, 0, 0, 1e9),
      stages: Array.isArray(raw.stages) ? raw.stages.map(String) : [],
      subjects: Array.isArray(raw.subjects) ? raw.subjects.map(String) : [],
      grades: Array.isArray(raw.grades) ? raw.grades : [],
      chapters: Array.isArray(raw.chapters) ? raw.chapters.map(String) : [],
    });
  }
  return items;
}

/** 知识点检索：关键词 + 学段/科目/年级/章节过滤 → 真分页 + 无结果时的相近条件建议。 */
export function knowledgeSearch(items, params = {}) {
  const limit = toInt(params.limit, 20, 1, 200);
  const offset = toInt(params.offset, 0, 0, 1e9);
  const kw = String(params.q || "").trim().toLowerCase();
  const stage = String(params.stage || "").trim();
  const subject = String(params.subject || "").trim();
  const grade = String(params.grade || "").trim();
  const chapter = String(params.chapter || "").trim();

  const base = (Array.isArray(items) ? items : []).filter((it) => {
    if (stage && !it.stages.some((s) => s === stage)) return false;
    if (subject && !it.subjects.some((s) => s === subject)) return false;
    if (grade && !it.grades.some((g) => gradeMatches(g, grade))) return false;
    if (chapter && !it.chapters.some((c) => c === chapter || c.includes(chapter))) return false;
    return true;
  });

  const matched = kw ? base.filter((it) => it.knowledge.toLowerCase().includes(kw)) : base.slice();
  matched.sort((a, b) => (b.count - a.count) || a.knowledge.localeCompare(b.knowledge));

  const total = matched.length;
  const page = matched.slice(offset, offset + limit);
  const hasMore = offset + limit < total;

  const suggestions = { stages: [], subjects: [], chapters: [], alias_hint: "" };
  if (total === 0) {
    const uniq = (arr) => Array.from(new Set(arr.filter(Boolean))).sort();
    suggestions.stages = uniq(base.flatMap((it) => it.stages));
    suggestions.subjects = uniq(base.flatMap((it) => it.subjects));
    suggestions.chapters = uniq(base.flatMap((it) => it.chapters)).slice(0, 40);
    suggestions.alias_hint = base.length
      ? "当前范围里没有匹配“" + String(params.q || "").trim() + "”的知识点，可换关键词或放宽学段/科目/章节。"
      : "当前学段/科目/章节组合下暂无知识点，先把筛选放宽一层再试。";
  }

  return {
    items: page.map((it) => ({ knowledge: it.knowledge, count: it.count })),
    total,
    limit,
    offset,
    has_more: hasMore,
    query: String(params.q || ""),
    suggestions,
  };
}

/* ---------------- 能力清单摘要 ---------------- */

const CAPABILITY_GROUPS = {
  automated_verified: "可自动化验证",
  implemented: "已实现·未自动化",
  needs_real_credentials: "需真实凭据",
  planned: "仅计划",
};

/** MediaForge capabilities.json（真实结构是 {entries:[...]}）→ 分组计数；任何缺字段按 0 处理。 */
export function summarizeCapabilities(payload) {
  const caps = payload && Array.isArray(payload.entries) ? payload.entries
    : (payload && Array.isArray(payload.capabilities) ? payload.capabilities : []);
  const counts = { automated_verified: 0, implemented: 0, needs_real_credentials: 0, planned: 0, other: 0 };
  for (const cap of caps) {
    const status = String((cap && cap.status) || "");
    if (status in counts) counts[status] += 1;
    else counts.other += 1;
  }
  const total = caps.length;
  const verifiedRate = total ? Math.round((counts.automated_verified / total) * 1000) / 10 : 0;
  return {
    total,
    counts,
    verifiedRate,
    schemaVersion: (payload && payload.schema_version) || "",
    verificationDate: (payload && payload.verification_date) || "",
    groups: CAPABILITY_GROUPS,
  };
}

/* ---------------- 平台规则可信度摘要 ---------------- */

/** platform_rules.json → 已核验 / 待核验两栏。trusted 只认布尔真值，不认"看起来像真的"。 */
export function summarizePlatformRules(payload) {
  const list = payload && Array.isArray(payload.platforms) ? payload.platforms : [];
  const trusted = [];
  const pending = [];
  for (const p of list) {
    if (!p || typeof p !== "object") continue;
    const row = {
      id: String(p.id || ""),
      label: String(p.label || p.id || ""),
      source_url: String(p.source_url || ""),
      verified_date: String(p.verified_date || ""),
    };
    if (p.trusted === true && p.needs_verification !== true) trusted.push(row);
    else pending.push(row);
  }
  return {
    trusted,
    pending,
    total: trusted.length + pending.length,
    verified_date: (payload && payload.verified_date) || "",
  };
}

/* ---------------- 发布状态摘要 ---------------- */

/** publish_states.json → 七状态；unknown_outcome 必须显式标注"不可重投"才算合规。 */
export function summarizePublishStates(payload) {
  const list = payload && Array.isArray(payload.states) ? payload.states : [];
  const states = list.filter((s) => s && typeof s === "object").map((s) => ({
    id: String(s.id || ""),
    label: String(s.label || s.id || ""),
    terminal: s.terminal === true,
    retry_allowed: s.retry_allowed === true,
    note: String(s.note || ""),
  }));
  const unknown = states.find((s) => s.id === "unknown_outcome") || null;
  return {
    states,
    unknown_outcome: unknown,
    unknownOutcomeSafe: Boolean(unknown) && unknown.retry_allowed === false,
    note: (payload && payload.unknown_outcome_note) || "",
  };
}

/* ---------------- 版本提示 ---------------- */

/** 板块版本与主站版本是否不一致；两边都拿不到时不误报。 */
export function versionDrift(meta) {
  if (!meta || typeof meta !== "object") return { drift: false, known: false };
  const site = String(meta.site || "");
  const blocks = [String(meta.mediaforge || ""), String(meta.examboost || "")].filter(Boolean);
  if (!site || !blocks.length) return { drift: false, known: false };
  const short = (s) => s.slice(0, 7);
  const drift = blocks.some((b) => short(b) !== short(site));
  return { drift, known: true };
}
