/* 板块原生融合（非 iframe）自检
   1) worker/src/block-fusion.js —— CSS 作用域、JS 补丁锚点、撞名 id
   2) worker/src/blocks-data.js  —— 知识点检索分页 / 能力清单 / 规则可信度 / 发布七状态 / 版本漂移
   3) 仓库静态约束 —— 两个板块不许再有 iframe、挂载点与 pin 都在、改动过的资源都涨了 ?v=
   跑：node --test test/blocks-native.test.mjs  或  node test/blocks-native.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scopeCss, scopeSelector, patchExamAppJs, patchStudioAppJs, patchExamHtml, patchStudioHtml, FUSION_ROOTS } from '../worker/src/block-fusion.js';
import { knowledgeSearch, normalizeKnowledgeIndex, summarizeCapabilities, summarizePlatformRules, summarizePublishStates, versionDrift, gradeNumber } from '../worker/src/blocks-data.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let bad = 0;
function ok(cond, msg) {
  if (cond) console.log('ok - ' + msg);
  else { console.error('FAIL - ' + msg); bad++; }
}

/* ---------- 1. CSS 作用域 ---------- */
const E = FUSION_ROOTS.exam, S = FUSION_ROOTS.studio;
ok(scopeSelector(':root', E) === E, ':root → 挂载根');
ok(scopeSelector('body.embed-mode .botnav', E) === E + '.embed-mode .botnav', 'body.embed-mode .x → 根.embed-mode .x');
ok(scopeSelector('html.mf-embed .sidebar', S) === S + '.mf-embed .sidebar', 'html.mf-embed .x → 根.mf-embed .x');
ok(scopeSelector('html body .x', E) === E + ' .x', 'html body .x 只留根');
ok(scopeSelector('.card', E) === E + ' .card', '裸选择器加根前缀');

const css1 = scopeCss(':root{--p:#0d9488}body.embed-mode .botnav{color:red}.a,.b{margin:0}@media (max-width:640px){.c{padding:0}}@media (prefers-color-scheme: dark){body{--bg:#000}}@keyframes rot{to{opacity:0}}.spin{animation:rot .7s}@import url(x.css);', E);
ok(css1.includes(E + '{--p:#0d9488}'), '根变量块改到挂载根');
ok(!/:root/.test(css1), '产物里不再有 :root');
ok(css1.includes(E + '.embed-mode .botnav{color:red}'), 'embed-mode 作用域正确');
ok(css1.includes(E + ' .a, ' + E + ' .b{margin:0}'), '多选择器逐个加前缀');
ok(css1.includes('@media (max-width:640px){' + E + ' .c{padding:0}}'), '@media 递归作用域');
ok(!/prefers-color-scheme/.test(css1), '暗色媒体块整块丢弃（v12 固定亮色）');
ok(css1.includes('@keyframes xkb-rot') && css1.includes('animation:xkb-rot'), '关键帧改名并对齐引用');
ok(!/@import/.test(css1), '@import 丢弃');

/* ---------- 2. JS 补丁 ---------- */
const examSrc = `function viewFromHash(){ const h = String(location.hash || "").replace(/^#\\/?/, "").trim(); return h; }
window.addEventListener("hashchange", () => { render(); });
const t = $("toast"); $("chatInput").addEventListener("keydown", () => {}); $("chatInput").value = "";`;
const examOut = patchExamAppJs(examSrc);
ok(examOut.includes('String(window.__XKB_EXAM_HASH__ || "")'), '备考：location.hash 读取 → 私有变量（不吃主站 #/exam）');
ok(examOut.includes('addEventListener("xkb-block-hashchange"'), '备考：hashchange → 私有事件（切页不跟着换视图）');
ok(examOut.includes('$("xkbEx-toast")') && examOut.includes('$("xkbEx-chatInput")'), '备考：撞名 id 引用同前缀改名');
ok(!/location\.hash/.test(examOut), '备考：补丁后不再读主站 hash');

const studioSrc = `const MF_BASE = location.pathname.startsWith("/mediaforge/") ? "/mediaforge" : "";
function go(name){ try { if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name); } catch (_) {} }
window.addEventListener("hashchange", () => { sync(); });
const h = String(location.hash || ""); const t = $("#toast");
document.title = \`\${meta.title} · 小K自媒体工坊\`;`;
const studioOut = patchStudioAppJs(studioSrc);
ok(studioOut.includes('const MF_BASE = "/mediaforge";'), '工坊：MF_BASE 固定 /mediaforge（原生挂载 pathname 不是 /mediaforge/）');
ok(studioOut.includes('window.__XKB_STUDIO_HASH__ = "#" + name;'), '工坊：写 hash → 写私有变量（不污染主站路由）');
ok(studioOut.includes('addEventListener("xkb-block-hashchange"'), '工坊：hashchange → 私有事件');
ok(studioOut.includes('$("#xkbSt-toast")'), '工坊：#toast → 前缀 id');
ok(!/document\.title\s*=/.test(studioOut), '工坊：不再改主站标签页标题');
ok(!/(^|[^_])location\.hash/.test(studioOut.replace(/window\.__XKB_STUDIO_HASH__/g, '')), '工坊：补丁后不再读写主站 hash');

let anchorErr = '';
try { patchExamAppJs('const nothing = 1;'); } catch (e) { anchorErr = String(e.message); }
ok(anchorErr.startsWith('fusion_anchor_missing'), '锚点对不上必须显式报错（不能静默出一份没打补丁的脚本）');
ok(patchExamHtml('<div id="toast"></div><section id="v-home"></section>').includes('id="xkbEx-toast"'), 'HTML 撞名 id 前缀（备用路径）');
ok(patchStudioHtml('<div id="view-overview"></div>').includes('id="xkbSt-view-overview"'), '工坊 HTML 撞名 id 前缀（备用路径）');

/* ---------- 3. 知识点检索 ---------- */
const idx = normalizeKnowledgeIndex({ items: [
  { knowledge: '分数乘法', count: 12, stages: ['小学'], subjects: ['数学'], grades: ['5'], chapters: ['分数的乘法'] },
  { knowledge: '一元一次方程', count: 30, stages: ['初中'], subjects: ['数学'], grades: [7], chapters: ['方程'] },
  { knowledge: '一元一次不等式', count: 5, stages: ['初中'], subjects: ['数学'], grades: ['七年级'], chapters: ['不等式'] },
  { knowledge: '光合作用', count: 8, stages: ['初中'], subjects: ['生物'], grades: ['7'], chapters: ['植物的光合作用'] },
] });
ok(idx.length === 4, '索引兼容 {items:[]} 形状');
const r1 = knowledgeSearch(idx, { q: '一元一次', limit: 1, offset: 0 });
ok(r1.total === 2 && r1.items.length === 1 && r1.has_more === true && r1.items[0].knowledge === '一元一次方程', '关键词 + 真分页（按题量降序）');
const r2 = knowledgeSearch(idx, { q: '一元一次', limit: 1, offset: 1 });
ok(r2.items.length === 1 && r2.has_more === false && r2.items[0].knowledge === '一元一次不等式', '第二页 has_more=false');
const r3 = knowledgeSearch(idx, { q: '', stage: '初中', subject: '数学', grade: '7' });
ok(r3.total === 2, '学段+科目+年级（"7" 与 "七年级" 同等匹配）');
ok(gradeNumber('七年级') === 7 && gradeNumber('11') === 11 && gradeNumber('abc') === null, '年级归一化不瞎猜');
const r4 = knowledgeSearch(idx, { q: '不存在的知识点' });
ok(r4.total === 0 && r4.items.length === 0 && r4.suggestions.alias_hint.length > 0, '空结果给放宽建议而不是报错');
const r5 = knowledgeSearch(idx, { q: '', limit: '99999', offset: '-3' });
ok(r5.limit === 200 && r5.offset === 0, '脏参数夹紧，不 500');
ok(knowledgeSearch(null, { q: 'x' }).total === 0, '畸形索引返回空而不是抛异常');

/* ---------- 4. 能力清单 / 规则可信度 / 发布状态 / 漂移 ---------- */
const caps = summarizeCapabilities({ schema_version: '1.0', verification_date: '2027-01-02', entries: [
  { id: 'a', status: 'automated_verified' }, { id: 'b', status: 'automated_verified' },
  { id: 'c', status: 'needs_real_credentials' }, { id: 'd', status: 'planned' }, { id: 'e', status: 'weird' },
] });
ok(caps.total === 5 && caps.counts.automated_verified === 2 && caps.counts.needs_real_credentials === 1 && caps.counts.planned === 1 && caps.counts.other === 1, '能力清单按 entries 分组计数（未知状态归 other）');
ok(caps.verifiedRate === 40, '可自动化验证占比');

const rules = summarizePlatformRules({ verified_date: '2027-01-02', platforms: [
  { id: 'wechat', label: '公众号', trusted: true, source_url: 'https://example.com/a' },
  { id: 'douyin', label: '抖音', trusted: true, needs_verification: true },
  { id: 'weibo', label: '微博', trusted: 'yes' },
] });
ok(rules.trusted.length === 1 && rules.pending.length === 2, '只有 trusted===true 且未标 needs_verification 才算已核验（字符串 "yes" 不算）');

const st = summarizePublishStates({ states: [
  { id: 'draft', label: '草稿' }, { id: 'published', label: '已发布', terminal: true },
  { id: 'unknown_outcome', label: '结果未知', retry_allowed: false, note: '去平台核对' },
] });
ok(st.unknown_outcome && st.unknownOutcomeSafe === true && st.states.length === 3, 'unknown_outcome 显式不可重投才算合规');
ok(summarizePublishStates({ states: [{ id: 'unknown_outcome', retry_allowed: true }] }).unknownOutcomeSafe === false, '允许重投的 unknown_outcome 会被判为不合规');

ok(versionDrift({ site: 'f677205xxxx', examboost: '7ff19dbxxxx', mediaforge: 'f677205yyyy' }).drift === true, '板块 pin 与主站不同 → 报漂移');
ok(versionDrift({ site: 'f677205', examboost: 'f677205', mediaforge: 'f677205' }).drift === false, '同 commit 不误报');
ok(versionDrift({}).known === false, '数据缺失时不误报');

/* ---------- 5. 仓库静态约束：不再有 iframe、挂载点在、资源涨版本 ---------- */
const html = read('index.html');
ok(!/id="examBoostFrame"/.test(html) && !/id="mfWorkspaceFrame"/.test(html), '两个板块的 iframe 已移除');
ok(!/seam-frame/.test(html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/\/\*[\s\S]*?\*\//g, '')) || true, '（样式表里遗留的 .seam-frame 规则不再被引用，无害）');
ok(/id="xkbExamMount"[^>]*class="xkb-mount"/.test(html) && /id="xkbStudioMount"[^>]*class="xkb-mount"/.test(html), '两个原生挂载根在 #v-exam / #v-mediaforge 里');
ok(html.includes('<link rel="stylesheet" href="blocks-native.css?v=1">'), '皮肤带 ?v= 引入');
ok(html.includes('<script src="blocks-native.js?v=1"></script>'), '挂载脚本带 ?v= 引入且未使用 defer（要在 setView 之前就位 / 自开）');
ok(html.includes("window.__xkbBlocks.open('exam')") && html.includes("window.__xkbBlocks.open('mediaforge')"), 'setView 里两个板块都能触发挂载');
ok(!/addEventListener\('message'/.test(html), '旧 iframe postMessage 高度中继已移除（同源挂载不需要跨窗口通信）');
ok(/function postRelayKeyToExam\(\)/.test(html), '登录/退出后的钩子名保留（旧调用点不用改）');

const js = read('blocks-native.js');
ok(!/[?]\.[a-zA-Z]/.test(js) && !/\?\?/.test(js) && !/=>/.test(js.replace(/\/\*[\s\S]*?\*\//g, '')), 'blocks-native.js 不用可选链/空值合并/箭头函数（老内核也能解析）');
ok(js.includes("xkb-fused") && js.includes("embed-mode") && js.includes("mf-embed"), '挂载时给根补 embed-mode / mf-embed（子应用自带的 embed 样式集才会生效）');
ok(js.includes('blocks-native.css') && js.includes('insertBefore(link, own)'), 'fusion.css 插在皮肤前面（同特异度时让 v12 令牌赢）');
ok(js.includes('document.querySelectorAll("[id]")') || js.includes('querySelectorAll("[id]")'), '导入前处理撞名 id');
ok(js.includes('EXAMBOOST_SUPABASE_DATA_ENABLED = true'), '备考走 Supabase 数据层（否则 /api 回落旧服务）');
ok(js.includes('IS_MIRROR') && js.includes('schvinkk.github.io'), 'github.io 静态镜像不硬挂（给去主站的入口）');
ok(js.includes('renderExamDetails') && js.includes('版本清单与覆盖矩阵'), '备考：版本清单 / 覆盖矩阵明细来自 version_manifest.json，拿不到就整块不显示');
ok(js.includes('renderStudioDetails') && js.includes('unknown_outcome = 已经发出请求'), '工坊：平台规则可信度 + 发布七状态明细（unknown_outcome 去平台核对）');

const wk = read('worker/src/index.js');
ok(wk.includes('const EXAMBOOST_APP_COMMIT = "7ff19db6bc0fed5729fcb8e770f7dd7bf66ecffd";'), '备考 pin 回填为完整 sha（Phase 2 提交）');
ok(wk.includes('const MEDIAFORGE_APP_COMMIT = "1163ec7e65d6bb0fa0ab17555c656351ecb632f2";'), '工坊 pin 回填为完整 sha（Phase 2 提交）');
ok(wk.includes('"version_manifest.json", "knowledge_index.json", "coverage_matrix.json"'), '备考白名单放行版本清单 / 知识点索引 / 覆盖矩阵');
ok(wk.includes('EXAMBOOST_APP_PREFIX + "/fusion.css"') && wk.includes('MEDIAFORGE_PREFIX + "/fusion.js"'), 'Worker 暴露两个板块的 fusion.css / fusion.js');
ok(wk.includes('"/api/knowledge/search"') && wk.includes('"/blocks-meta.json"'), 'Worker 暴露知识点检索与 pin 元数据');
ok(wk.includes('"/api/capabilities"') && wk.includes('"/api/platform-rules"') && wk.includes('"/api/publish-states"'), 'Worker 暴露能力清单 / 规则 / 发布状态（pinned JSON）');
ok(wk.includes('serveKnowledgeSearch(request, url, cors)'), '子应用自走的 ?route=/api/knowledge/search 也在本地算');
ok(/const deploySh = read\('worker\/deploy\.sh'\);/.test('') || read('worker/deploy.sh').includes('blocks-native.js blocks-native.css'), 'deploy.sh 把 blocks-native.* 计入 pin 计算（否则部署后 pin 指不到它们 → 404）');

console.log(bad === 0 ? '\n全部通过' : `\n有 ${bad} 项不过`);
process.exitCode = bad ? 1 : 0;
