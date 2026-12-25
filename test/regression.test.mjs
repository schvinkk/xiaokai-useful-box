/* 回归自检：守住这次修的两个坑
   1) 备考不能锁 body —— body 一锁，整个站点滚不动，用户看着像卡死
   2) 备考/工具箱不能静态加载 —— 107KB+195KB 压在首屏上
   3) exam.js 不用可选链 —— 老微信 X5 内核解析失败会整个文件挂掉
   跑：node test/regression.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const exam = readFileSync(join(root, 'exam.js'), 'utf8');
const html = readFileSync(join(root, 'index.html'), 'utf8');

let bad = 0;
function ok(cond, msg) {
  if (cond) { console.log('ok - ' + msg); }
  else { console.error('FAIL - ' + msg); bad++; }
}

ok(!/body\.style\.overflow/.test(exam), 'exam.js 不再锁 body 滚动');
ok(!/\?\./.test(exam), 'exam.js 没有可选链（老 Android/微信内核能解析）');
ok(!/src="exam\.js"/.test(html), 'index.html 不静态加载 exam.js（按需加载）');
ok(!/src="toolbox\.js"/.test(html), 'index.html 不静态加载 toolbox.js（按需加载）');
ok(/loadScriptOnce\('exam\.js'/.test(html), '进入 #/exam 时才挂 exam.js');
ok(/loadScriptOnce\('toolbox\.js'/.test(html), '进入工具箱时才挂 toolbox.js');
ok(/window\.__examBoot\s*=/.test(exam), 'exam.js 暴露 __examBoot（只跑一次）');
ok(/#examRoot \.onboard\s*\{[^}]*position: absolute/.test(html), '引导层改成 absolute，不再压住站点顶栏底栏');


const worker = readFileSync(join(root, 'worker/src/index.js'), 'utf8');
ok(/id="mfWorkspaceFrame"/.test(html), 'MediaForge 板块提供真正的内嵌工作台 iframe');
ok(/MEDIAFORGE_URL:/.test(html) && /location\.origin \+ '\/mediaforge\/'/.test(html), '主站把工作台指向同域 /mediaforge 路由');
ok(/path\.startsWith\(MEDIAFORGE_PREFIX \+ "\/"\)/.test(worker), 'Worker 将 /mediaforge/* 请求接入同源工作台路由');
ok(worker.includes('"/functions/v1/mediaforge-api"') && /Authorization/.test(worker), 'Worker 将主站账号身份转发到 Supabase MediaForge API');
ok(/X-MediaForge-Backend/.test(worker) && !/MEDIAFORGE_ORIGIN|MEDIAFORGE_NOT_CONFIGURED/.test(worker), 'MediaForge 不再依赖不存在的 Render 上游');
ok(/mediaforge-login/.test(worker) && /mediaforge-api/.test(worker), '工作台登录与数据接口使用独立的限流桶');

if (bad) { console.error('\n' + bad + ' 项未通过'); process.exit(1); }
console.log('\n全部通过：8 项');
