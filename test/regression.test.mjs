/* 回归自检：守住站点与 Worker 的关键不变量
   1) 工具箱按需加载，不压首屏
   2) 备考走 Worker 同源 /examboost-app/ + Supabase /examboost-data/data，不引用 Render
   3) MediaForge 主站内嵌同源工作台，不跳转独立站
   4) Worker 回源 GitHub 静态资源做完整性校验与重试，避免缓存截断响应
   跑：node --test test/regression.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const worker = readFileSync(join(root, 'worker/src/index.js'), 'utf8');

let bad = 0;
let total = 0;
function ok(cond, msg) {
  total++;
  if (cond) { console.log('ok - ' + msg); }
  else { console.error('FAIL - ' + msg); bad++; }
}

/* 工具箱按需加载 */
ok(!/src="toolbox\.js"/.test(html), 'index.html 不静态加载 toolbox.js（按需加载）');
ok(/loadScriptOnce\('toolbox\.js'/.test(html), '进入工具箱时才挂 toolbox.js');

/* 备考：Worker 同源 iframe + Supabase 数据，Render 已退役 */
ok(/id="examBoostFrame"/.test(html) && /\/examboost-app\/\?embed=1/.test(html), '备考板块使用 Worker 同源 /examboost-app/ iframe');
ok(!/exam\.js|exam\.xiaokai-useful-box\.us\.ci/.test(html), '主站不再引用已退役的 Render 备考前端与域名');
ok(/type: 'xkb-account-key'/.test(html), '登录账号 Key 通过 xkb-account-key 传给备考 iframe');
ok(/data\.type === 'examboost-size'/.test(html), '备考 iframe 高度自适应已接线');
ok(worker.includes('EXAMBOOST_APP_PREFIX = "/examboost-app"') &&
   worker.includes('EXAMBOOST_DATA_PREFIX = "/examboost-data"'), 'Worker 提供 /examboost-app/ 与 /examboost-data/ 代理');
ok(/EXAMBOOST_SUPABASE_DATA_ENABLED/.test(worker), 'Worker 注入 Supabase 数据开关，备考不回退到旧后端');

/* MediaForge 主站内嵌 */
ok(/id="mfWorkspaceFrame"/.test(html), 'MediaForge 板块提供真正的内嵌工作台 iframe');
ok(/MEDIAFORGE_URL:/.test(html) && /location\.origin \+ '\/mediaforge\/'/.test(html), '主站把工作台指向同域 /mediaforge 路由');
ok(/path\.startsWith\(MEDIAFORGE_PREFIX \+ "\/"\)/.test(worker), 'Worker 将 /mediaforge/* 请求接入同源工作台路由');
ok(worker.includes('"/functions/v1/mediaforge-api"') && /Authorization/.test(worker), 'Worker 将主站账号身份转发到 Supabase MediaForge API');
ok(/X-MediaForge-Backend/.test(worker) && !/MEDIAFORGE_ORIGIN|MEDIAFORGE_NOT_CONFIGURED/.test(worker), 'MediaForge 不再依赖不存在的 Render 上游');
ok(/mediaforge-login/.test(worker) && /mediaforge-api/.test(worker), '工作台登录与数据接口使用独立的限流桶');

/* Worker 静态资源完整性：防止弱网截断响应污染缓存 */
ok(/fetchVerifiedRaw/.test(worker) && /cachedVerifiedAsset/.test(worker), 'Worker 静态回源做完整性校验与重试');
ok(/cache\.delete\(cacheKey\)/.test(worker) && /if \(!loaded\.cached\) await caches\.default\.put/.test(worker), 'Worker 只缓存完整响应并淘汰损坏缓存');
ok(/fetchGitHubFileViaApi/.test(worker), '主站首页优先走 GitHub contents API 取完整 base64');

/* 羊毛广场：板块接线 + 服务端 gating */
ok(/id="v-yangmao"/.test(html) && /go:'#\/yangmao'/.test(html), '首页注册羊毛广场板块卡与路由');
ok(/loadScriptOnce\('yangmao\.js'/.test(html), '羊毛广场逻辑按需加载 yangmao.js');
ok(/YANGMAO_DATA_PATH = "\/yangmao\/data"/.test(worker) && /proxyYangmaoData/.test(worker), 'Worker 提供 /yangmao/data 数据接口');
ok(/verifySiteAccount/.test(worker) && /gated: true/.test(worker), '羊毛数据未登录只返回分类概览（服务端 gating）');
ok(/assetPath\.startsWith\("data\/"\)/.test(worker), 'data/ 目录禁止经静态路由直连（防绕过 gating）');
ok(/i\.risk_flag/.test(worker) && /effective >= nowBj/.test(worker), '风险条目与过期条目服务端不上架（按精确截止时间）');

/* 2026-12-26 审计修复：冷缓存下的中文资源、密钥边界、鉴权兜底、部署脚本 */
const deploySh = readFileSync(join(root, 'worker/deploy.sh'), 'utf8');
ok(/bytes\.byteLength !== expected/.test(worker), '静态回源按字节比对 content-length（含中文的 js/html 不会被误判截断）');
ok(!/const key = env\.SB_KEY/.test(worker), '公开 /api 代理不再读 SB_KEY（service_role 无法经此绕过 RLS）');
ok(/SB_SERVICE_KEY/.test(worker) && /refundQuota/.test(worker), '额度退款使用 service_role 专用密钥并可回报 refunded');
ok(/AUTH_BASES/.test(html) && /xiaokai-useful-box\.us\.ci\/ai\/ai/.test(html), '鉴权接口有直连 + Worker 双源兜底');
ok(/hardenHtml/.test(worker) && /frame-ancestors 'self'/.test(worker), 'HTML 响应带 Referrer-Policy 与 frame-ancestors');
ok(/wrangler@4/.test(deploySh) && !/wrangler@3/.test(deploySh), '部署脚本用 wrangler@4（@3 会报 provisioned_class 错误）');
ok(/SITE_HTML_COMMIT = \\?"\[0-9a-f\]/.test(deploySh) && /dirty/.test(deploySh), '部署脚本自动对齐 pin 并拒绝未提交的前端改动');

if (bad) { console.error('\n' + bad + ' 项未通过（共 ' + total + ' 项）'); process.exit(1); }
console.log('\n全部通过：' + total + ' 项');
