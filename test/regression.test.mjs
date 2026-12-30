/* 回归自检：守住几条踩过一次的坑
   1) 主站任何脚本都不许锁 body 滚动 —— 锁了整站就滚不动，用户看着像卡死
   2) exam.js / toolbox.js 不静态引入 —— 大脚本按需加载，首屏不背
   3) redeem 两个脚本不用可选链 —— 老微信 X5 内核解析失败会整个文件挂掉
   4) redeem_code.used_by 不能是 NOT NULL —— 生成码时不写它会直接失败
   跑：node test/regression.test.mjs */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let bad = 0;
function ok(cond, msg) {
  if (cond) { console.log('ok - ' + msg); }
  else { console.error('FAIL - ' + msg); bad++; }
}

const html = read('index.html');

ok(!/body\.style\.overflow/.test(html), '主站没有锁 body 滚动（整站卡死的元凶）');
ok(!/src="exam\.js"/.test(html), 'exam.js 不静态引入（按需加载）');
ok(!/src="toolbox\.js"/.test(html), 'toolbox.js 不静态引入（按需加载）');
ok(/function loadScriptOnce\(/.test(html), '按需加载机制还在（loadScriptOnce）');

for (const f of ['redeem-core.js', 'redeem.js']) {
  if (!existsSync(join(root, f))) { ok(false, f + ' 不存在'); continue; }
  ok(!/\?\./.test(read(f)), f + ' 没有可选链（老内核能解析）');
}

const sql = read('sql/06_redeem.sql');
ok(!/used_by\s+text not null/.test(sql), 'redeem_code.used_by 不是 NOT NULL（生成码不会失败）');
ok(/alter column used_by drop not null/i.test(sql), 'SQL 里有补刀语句（老库也能修）');

if (bad) { console.error('\n' + bad + ' 项未通过'); process.exit(1); }
console.log('\n全部通过：8 项');
