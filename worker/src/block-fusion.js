/* 板块原生融合 · 构建期变换（纯函数，可单测）
   ============================================================================
   目的：把两个子应用（ExamBoost / DSH MediaForge）的静态资源改造成"能挂进主站
   同一个文档里"的形态——不改子应用仓库的任何一个字，全部在 Worker 回源时做。

   三件事：
   1. scopeCss(css, root)  给子应用整份样式加作用域前缀：样式只作用于挂载根，
      主站的样式也不会串进去（图片/背景等继承属性除外，那些由主站令牌兜）。
      顺带丢掉 prefers-color-scheme:dark 块——v12 整站固定亮色，不跟着系统变暗。
   2. patchExamAppJs / patchStudioAppJs  只改最少的几处：
      - location.hash 读写 → 挂载专用的私有变量（主站 hash 路由器是 #/exam，会打架）
      - hashchange 监听 → 私有事件（主站切路由时子应用不该跟着跳视图）
      - MediaForge 的 /api 前缀 → 固定走 /mediaforge（原生挂载时 pathname 不是 /mediaforge/）
      - 撞名的元素 id 前缀化（主站也有 #v-exam / #v-home / #toast …）
      每个补丁都有"锚点必须存在"，缺了就抛错 → 上层返回 503 → 前端出降级卡片，
      绝不"静默跑一个半残的应用"。
   3. patchExamHtml / patchStudioHtml  把片段里撞名的 id 改掉。
   ========================================================================== */

/* ---------------- CSS 作用域 ---------------- */

function isSpace(ch) { return ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\f"; }

/** 从 start 起找第一个"顶层"（不在字符串/注释/括号里）出现的目标字符，返回下标或 -1。 */
function findTopLevel(css, start, targets) {
  let depthParen = 0;
  let depthBracket = 0;
  for (let i = start; i < css.length; i++) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      for (i = i + 1; i < css.length; i++) {
        if (css[i] === "\\") { i++; continue; }
        if (css[i] === q) break;
      }
      continue;
    }
    if (ch === "(") { depthParen++; continue; }
    if (ch === ")") { if (depthParen) depthParen--; continue; }
    if (ch === "[") { depthBracket++; continue; }
    if (ch === "]") { if (depthBracket) depthBracket--; continue; }
    if (depthParen === 0 && depthBracket === 0 && targets.includes(ch)) return i;
  }
  return -1;
}

/** 从 '{' 位置开始找到配对的 '}'（忽略字符串/注释里的花括号）。 */
function matchBrace(css, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < css.length; i++) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      for (i = i + 1; i < css.length; i++) {
        if (css[i] === "\\") { i++; continue; }
        if (css[i] === q) break;
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return css.length;
}

/** 顶层逗号切分（:is(a,b) / :not(a,b) 里的逗号不算）。 */
function splitSelectors(list) {
  const parts = [];
  let depth = 0;
  let buf = "";
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) { parts.push(buf); buf = ""; continue; }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf);
  return parts;
}

const ROOT_TOKEN = /^(html|body|:root)(?![\w-])/;

/**
 * 给单个选择器加前缀。
 *   html.mf-embed .x   → <root>.mf-embed .x
 *   body.embed-mode .x → <root>.embed-mode .x
 *   html body .x       → <root> .x
 *   :root              → <root>
 *   .card              → <root> .card
 */
export function scopeSelector(selector, root) {
  let s = selector.trim();
  if (!s) return "";
  // 1) 第一个 token 是 html/body/:root → 换成 root
  let m = s.match(ROOT_TOKEN);
  if (m) {
    s = root + s.slice(m[0].length);
    // 2) 后面紧跟的 html/body（html body .x / html > body .x）一并去掉
    for (;;) {
      const rest = s.slice(root.length);
      const mm = rest.match(/^\s*(?:>\s*)?(?:html|body)(?![\w-])/);
      if (!mm) break;
      s = root + rest.slice(mm[0].length);
    }
    // 3) 只剩 root 或 root 后直接跟伪类/属性（如 :root{…}、body::before）
    return s.trim() || root;
  }
  return root + " " + s;
}

/**
 * 把整份 CSS 限定在 root 作用域下。
 * - @media / @supports / @layer / @container 递归处理
 * - @media (prefers-color-scheme: dark) 整块丢弃（v12 整站固定亮色）
 * - @keyframes / @font-face 原样保留（关键帧名做前缀，避免和主站动画同名）
 * - @import 丢弃（会把全局样式再拉进来）
 */
export function scopeCss(css, root) {
  if (typeof css !== "string" || !css) return "";
  const keyframes = new Set();
  const kfRe = /@(?:-webkit-)?keyframes\s+([\w-]+)/g;
  let km;
  while ((km = kfRe.exec(css))) keyframes.add(km[1]);

  const renamed = new Map();
  for (const name of keyframes) renamed.set(name, "xkb-" + name);

  let out = "";
  let i = 0;
  const n = css.length;
  while (i < n) {
    const ch = css[i];
    if (isSpace(ch)) { out += ch; i++; continue; }
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const j = end === -1 ? n : end + 2;
      out += css.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "@") {
      const stop = findTopLevel(css, i, "{;");
      if (stop === -1) { out += css.slice(i); break; }
      const prelude = css.slice(i, stop).trim();
      if (css[stop] === ";") {
        i = stop + 1;
        if (/^@(import|charset|namespace)/i.test(prelude)) continue; // 丢掉
        out += prelude + ";\n";
        continue;
      }
      const close = matchBrace(css, stop);
      const inner = css.slice(stop + 1, close);
      const name = ((prelude.match(/^@([\w-]+)/) || [null, ""])[1] || "").toLowerCase();
      if (name === "media") {
        const dark = /prefers-color-scheme\s*:\s*dark/i.test(prelude);
        const light = /prefers-color-scheme\s*:\s*light/i.test(prelude);
        if (dark && !light) {
          /* 整块丢弃：v12 固定亮色 */
        } else {
          out += prelude + "{" + scopeCss(inner, root) + "}";
        }
      } else if (name === "supports" || name === "layer" || name === "container" || name === "document") {
        out += prelude + "{" + scopeCss(inner, root) + "}";
      } else if (name === "keyframes" || name === "-webkit-keyframes") {
        const kfName = prelude.replace(/^@[-\w]+\s+/, "").trim();
        const newName = renamed.get(kfName) || kfName;
        out += prelude.replace(kfName, newName) + "{" + inner + "}";
      } else {
        out += prelude + "{" + inner + "}"; // @font-face / @page / …
      }
      i = close + 1;
      continue;
    }
    // 普通规则
    const brace = findTopLevel(css, i, "{");
    if (brace === -1) { out += css.slice(i); break; }
    const selectorRaw = css.slice(i, brace);
    const close = matchBrace(css, brace);
    let body = css.slice(brace + 1, close);
    // 关键帧名同步：animation / animation-name 里引用到的做同样前缀
    if (renamed.size) {
      body = body.replace(/(animation(?:-name)?\s*:[^;{}]*)/g, (seg) => {
        let s2 = seg;
        for (const [oldName, newName] of renamed) {
          /* 名字可能紧跟冒号（animation:rot .7s）或逗号（animation:a, rot 1s）：分隔符要带 : */
          s2 = s2.replace(new RegExp("([\\s,:])" + oldName.replace(/[-\\^$*+?.()|[\]{}]/g, "\\$&") + "(?=[\\s,;]|$)", "g"), "$1" + newName);
        }
        return s2;
      });
    }
    const scoped = splitSelectors(selectorRaw).map((s) => scopeSelector(s, root)).filter(Boolean).join(", ");
    out += (scoped || root) + "{" + body + "}";
    i = close + 1;
  }
  return out;
}

/* ---------------- id 撞名 ---------------- */

/* 主站 index.html 里已有的同名 id（2027-01 实测）；子应用里同名的节点必须改名，
   否则 document.getElementById 会先命中主站那个，子应用直接"点不动"。 */
export const EXAM_ID_COLLISIONS = ["toast", "chatInput", "v-exam", "v-home"];
export const STUDIO_ID_COLLISIONS = ["toast", "view-overview"];

function renameHtmlIds(html, ids, prefix) {
  let out = html;
  for (const id of ids) {
    const needle = 'id="' + id + '"';
    out = out.split(needle).join('id="' + prefix + id + '"');
  }
  return out;
}

/** ExamBoost 片段：撞名 id 前缀化为 xkbEx-。 */
export function patchExamHtml(html) {
  return renameHtmlIds(html, EXAM_ID_COLLISIONS, "xkbEx-");
}

/** MediaForge 片段：撞名 id 前缀化为 xkbSt-。 */
export function patchStudioHtml(html) {
  return renameHtmlIds(html, STUDIO_ID_COLLISIONS, "xkbSt-");
}

/* ---------------- JS 补丁 ---------------- */

function mustReplace(src, from, to, label) {
  if (!src.includes(from)) throw new Error("fusion_anchor_missing:" + label);
  return src.split(from).join(to);
}

/**
 * ExamBoost app.js：
 *  1. location.hash 读取 → window.__XKB_EXAM_HASH__（主站 hash 是路由，不能被子应用读/写）
 *  2. hashchange 监听 → xkb-block-hashchange（主站切页面时子应用别跟着切视图）
 *  3. $("toast") / $("chatInput") → 前缀化后的 id（宿主导入 DOM 时也把同名的 id 加了同样前缀）
 */
export function patchExamAppJs(src) {
  let out = src;
  out = mustReplace(out,
    'const h = String(location.hash || "").replace(/^#\\/?/, "").trim();',
    'const h = String(window.__XKB_EXAM_HASH__ || "").replace(/^#\\/?/, "").trim();',
    "exam.hashRead");
  out = mustReplace(out,
    'window.addEventListener("hashchange", () => {',
    'window.addEventListener("xkb-block-hashchange", () => {',
    "exam.hashListener");
  out = mustReplace(out, '$("toast")', '$("xkbEx-toast")', "exam.toastRef");
  out = mustReplace(out, '$("chatInput")', '$("xkbEx-chatInput")', "exam.chatInputRef");
  return out;
}

/**
 * MediaForge app.js：
 *  1. MF_BASE 固定成 /mediaforge（原生挂载时 pathname 不是 /mediaforge/）
 *  2. location.hash 的三处：写 hash 改成写私有变量 __XKB_STUDIO_HASH__；读改成读它
 *  3. hashchange → xkb-block-hashchange
 *  4. $("#toast") → 前缀 id；document.title 的写入删掉（标签页标题归主站）；document.title 的写入删掉（标签页标题归主站）
 */
export function patchStudioAppJs(src) {
  let out = src;
  out = mustReplace(out,
    'const MF_BASE = location.pathname.startsWith("/mediaforge/") ? "/mediaforge" : "";',
    'const MF_BASE = "/mediaforge";',
    "studio.mfBase");
  out = mustReplace(out,
    'if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);',
    'window.__XKB_STUDIO_HASH__ = "#" + name;',
    "studio.hashWrite");
  out = mustReplace(out,
    'window.addEventListener("hashchange", () => {',
    'window.addEventListener("xkb-block-hashchange", () => {',
    "studio.hashListener");
  out = out.split('String(location.hash || "")').join('String(window.__XKB_STUDIO_HASH__ || "")');
  out = mustReplace(out, '$("#toast")', '$("#xkbSt-toast")', "studio.toastRef");
  /* 标签页标题归主站管：原生挂载后 document.title 会被子应用写掉（"总览 · 小K自媒体工坊"），
     把主站原本的「小K自媒体工坊 · 小K的小匣子」冲掉。两处赋值改成注释（不再抛锚点错，改不到就算了）。 */
  out = out.split('document.title = "小K自媒体工坊 · 创作者工作台";').join("/* 原生融合：document.title 归主站 */");
  out = out.split("document.title = `${meta.title} · 小K自媒体工坊`;").join("/* 原生融合：document.title 归主站 */");
  return out;
}

/** 供 Worker 侧统一入口：type ∈ exam-js / studio-js / exam-css / studio-css / exam-html / studio-html */
export const FUSION_ROOTS = { exam: "#xkbExamMount", studio: "#xkbStudioMount" };

export function fusionTransform(kind, source) {
  switch (kind) {
    case "exam-css": return scopeCss(source, FUSION_ROOTS.exam);
    case "studio-css": return scopeCss(source, FUSION_ROOTS.studio);
    case "exam-js": return patchExamAppJs(source);
    case "studio-js": return patchStudioAppJs(source);
    case "exam-html": return patchExamHtml(source);
    case "studio-html": return patchStudioHtml(source);
    default: throw new Error("unknown_fusion_kind:" + kind);
  }
}
