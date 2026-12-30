/* ============================================================
   小K的小匣子 · 万能工具箱（从微信小程序「万能工具箱」移植）
   ------------------------------------------------------------
   25 个工具，原来在小程序 packageTools/ 里是本机处理，这里同样是纯前端：
   - 全部在本机浏览器里算，文件不上传、不联网
   - 用 hash 路由 #/toolbox 进入，工具在 #/tool/<id> 里打开
   - 工具依赖的库按需加载（vendor/jsQR.js、vendor/pdf-lib.min.js）
   ============================================================ */
(function(){
'use strict';

/* ---------- 基础工具函数 ---------- */
function tbEsc(v){
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; });
}
function tb$(s, root){ return (root || document).querySelector(s); }
function tb$$(s, root){ return Array.prototype.slice.call((root || document).querySelectorAll(s)); }
function tbToast(msg){
  if (typeof window.toast === 'function') { window.toast(msg); return; }
  var t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(tbToast._t);
  tbToast._t = setTimeout(function(){ t.classList.remove('show'); }, 2200);
}
function tbCopy(text){
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function(){ tbToast('已复制'); }, function(){ tbFallbackCopy(text); });
  } else tbFallbackCopy(text);
}
function tbFallbackCopy(text){
  var ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px';
  document.body.appendChild(ta); ta.select();
  var ok = false;
  try { ok = document.execCommand('copy'); } catch (e) {}
  document.body.removeChild(ta);
  if (ok) tbToast('已复制'); else window.prompt('请长按复制：', text);
}
function tbFmtSize(bytes){
  var b = Number(bytes) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(2) + ' MB';
}
function tbHex2rgb(hex){
  var h = String(hex || '').replace('#', '');
  if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
  return [parseInt(h.slice(0,2),16) || 0, parseInt(h.slice(2,4),16) || 0, parseInt(h.slice(4,6),16) || 0];
}

/* 新版浏览器里小工具页面是同步 DOM；所有工具在 mount 时绑定事件、在离开时清理。 */
var TB_CLEANUP = [];
function tbOnCleanup(fn){ TB_CLEANUP.push(fn); }
function tbRunCleanup(){
  for (var i = 0; i < TB_CLEANUP.length; i++) { try { TB_CLEANUP[i](); } catch (e) {} }
  TB_CLEANUP = [];
}

/* ---------- 隐藏的通用画布 ---------- */
function tbCanvas(w, h){
  var cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return cv;
}
function tbLoadImage(src){
  return new Promise(function(resolve, reject){
    var im = new Image();
    im.onload = function(){ resolve(im); };
    im.onerror = function(){ reject(new Error('图片加载失败')); };
    im.src = src;
  });
}
function tbCanvasBlob(cv, type, quality){
  return new Promise(function(resolve, reject){
    cv.toBlob(function(blob){
      if (blob) resolve(blob); else reject(new Error('导出失败'));
    }, type || 'image/jpeg', quality === undefined ? 0.92 : quality);
  });
}
/* 弹出下载：blob → <a download> */
function tbDownloadBlob(blob, name){
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = name || 'download';
  document.body.appendChild(a); a.click();
  setTimeout(function(){ document.body.removeChild(a); URL.revokeObjectURL(url); }, 400);
}
function tbFileToImage(file){
  return new Promise(function(resolve, reject){
    var url = URL.createObjectURL(file);
    var im = new Image();
    im.onload = function(){ resolve({ img: im, url: url }); };
    im.onerror = function(){ URL.revokeObjectURL(url); reject(new Error('图片打不开')); };
    im.src = url;
  });
}
function tbFileSizeText(bytes){ return tbFmtSize(bytes); }

/* ---------- 小程序里的剪贴板 / 下载按钮通用渲染 ---------- */
function tbCopyBtn(text){
  var b = document.createElement('button');
  b.type = 'button'; b.className = 'tb-btn ghost';
  b.textContent = '复制结果';
  b.addEventListener('click', function(){ tbCopy(text); });
  return b;
}
function tbSetActiveChip(root, cls, target){
  tb$$('.' + cls, root).forEach(function(x){ x.classList.toggle('on', x === target); });
}

/* ============================================================
   工具定义表（对应小程序 pages/toolsBox/toolsBox.js 的 GROUPS）
   ============================================================ */
var TB_GROUPS = [
  { key:'ai', icon:'✍️', title:'AI 改写', desc:'降重 · 降 AI 率 · 只改表达不改内容',
    tools:['aiRewrite'] },
  { key:'sci', icon:'🔬', title:'科研工具', desc:'配液 · 统计 · 临床速查 · 纯本地计算',
    tools:['solCalc','centrifuge','clinScale','clinFormula','sciStat','randGroup'] },
  { key:'image', icon:'🖼️', title:'图片处理', desc:'本机裁剪压缩 · 原图不外传',
    tools:['idPhoto','imgCompress','imgConvert','imgEdit','imgStitch','imgSplit','paperRestore'] },
  { key:'doc', icon:'📄', title:'文档处理', desc:'PDF 本机合成 · 资料随手归档',
    tools:['img2pdf','pdfTool','pdfPageNum'] },
  { key:'util', icon:'⚡', title:'效率工具', desc:'即开即用 · 不联网也算得准',
    tools:['qrcode','qrDecode','dateCalc','unitCalc','password','imgSize'] },
  { key:'fun', icon:'🌸', title:'上岸专属', desc:'给自己叠点运气 · 纯娱乐放松',
    tools:['avatarFrame','drawLots','luckCard'] }
];
var TB_INFO = {
  solCalc:{ name:'配液计算器', icon:'🧪', desc:'摩尔浓度 · 稀释 · 梯度 · 核酸换算 · 百分浓度' },
  centrifuge:{ name:'离心机换算', icon:'🌀', desc:'RPM ↔ RCF · g·min 等效 · 常用条件速查' },
  clinScale:{ name:'临床评分量表', icon:'🩺', desc:'GCS · CURB-65 · qSOFA · Wells · PHQ-9 等 10 个量表' },
  clinFormula:{ name:'临床公式', icon:'💉', desc:'BMI · CrCl · eGFR · AG · MAP · QTc 等 20 条' },
  sciStat:{ name:'统计计算器', icon:'📊', desc:'描述统计 · t 检验 · 卡方 · 相关回归 · 信度 · 样本量' },
  randGroup:{ name:'随机分组', icon:'🎯', desc:'完全随机 · 区组随机 · 分层随机 · 可复现种子' },
  idPhoto:{ name:'证件照换底', icon:'🪪', desc:'四边漫水填充换底色 · 固定规格输出' },
  imgCompress:{ name:'图片压缩', icon:'🗜️', desc:'最多 9 张 · 最长边 + 质量双控' },
  imgConvert:{ name:'格式转换', icon:'🔄', desc:'JPG ↔ PNG · 透明检测' },
  imgEdit:{ name:'加水印打码', icon:'🖊️', desc:'文字水印 · 手指涂抹马赛克' },
  imgStitch:{ name:'长图拼接', icon:'🧩', desc:'2~9 张竖/横拼接 · 调序删图 · 间距背景' },
  imgSplit:{ name:'九宫格切图', icon:'🔲', desc:'一张图切 3×3 · 正方形/原比例' },
  paperRestore:{ name:'试卷还原', icon:'📄', desc:'灰度 · Otsu 二值化 · 纸面变白字迹保留' },
  img2pdf:{ name:'图片转PDF', icon:'📚', desc:'最多 9 张 · 每张一页 · 页面尺寸边距' },
  pdfTool:{ name:'PDF工具箱', icon:'📑', desc:'合并 · 提取页 · 删除页 · 旋转' },
  pdfPageNum:{ name:'PDF加页码', icon:'🔢', desc:'底部/顶部 · 样式 · 起始号 · 字号' },
  qrcode:{ name:'二维码生成', icon:'🔳', desc:'文本/网址 · WiFi · 联系方式' },
  qrDecode:{ name:'二维码解码', icon:'🔍', desc:'摄像头扫码 · 图片本机解码' },
  dateCalc:{ name:'考试倒计时', icon:'⏳', desc:'倒计时 · 天数推算 · 考试日历' },
  unitCalc:{ name:'单位换算', icon:'📐', desc:'长度重量面积体积温度数据时间 7 类' },
  password:{ name:'密码生成', icon:'🔑', desc:'本机随机 · 熵值强度 · 历史' },
  imgSize:{ name:'图片尺寸换算', icon:'📏', desc:'px ↔ mm/cm/inch · 常见规格' },
  avatarFrame:{ name:'逢考必过头像框', icon:'🎓', desc:'圆形裁切 + 渐变环 + 祝福条' },
  drawLots:{ name:'抽签决定', icon:'🎲', desc:'预设场景 · 自定义候选 · 滚动动画' },
  luckCard:{ name:'逢考必过符', icon:'🧧', desc:'600×900 上岸符 · 主题 · 祝福语' },
  aiRewrite:{ name:'AI 改写 · 降重', icon:'✍️', desc:'降重 / 降 AI 率 · 按次数计费' }
};

/* ============================================================
   入口页渲染
   ============================================================ */
function tbRenderHome(root){
  var h = '';
  h += '<div class="tb-hero">' +
    '<div class="tb-hero-top">' +
      '<div class="tb-hero-left"><span class="tb-hero-icon">🧰</span>' +
        '<div class="tb-hero-text"><b class="tb-hero-title">小K的万能工具箱</b>' +
        '<span class="tb-hero-sub">全部在本机处理 · 文件不上传 · 打开即用</span></div></div>' +
    '</div>' +
    '<p class="tb-hero-note">26 个工具，分 AI 改写 / 科研 / 图片 / 文档 / 效率 / 上岸专属六组。' +
    '除 AI 改写外，其余工具都在你自己的浏览器里算，不联网、不上传文件；AI 改写会把文本发到站点的 AI 服务。</p>' +
  '</div>';
  for (var gi = 0; gi < TB_GROUPS.length; gi++) {
    var g = TB_GROUPS[gi];
    h += '<section class="tb-group">' +
      '<div class="tb-group-head"><span class="tb-group-icon">' + g.icon + '</span>' +
      '<div class="tb-group-titlewrap"><b class="tb-group-title">' + tbEsc(g.title) + '</b>' +
      '<span class="tb-group-desc">' + tbEsc(g.desc) + '</span></div></div>' +
      '<div class="tb-grid">';
    for (var ti = 0; ti < g.tools.length; ti++) {
      var id = g.tools[ti], info = TB_INFO[id];
      h += '<a class="tb-cell" href="#/tool/' + encodeURIComponent(id) + '" data-tool="' + tbEsc(id) + '">' +
        '<span class="tb-cell-icon">' + (info ? info.icon : '🔧') + '</span>' +
        '<span class="tb-cell-name">' + tbEsc(info ? info.name : id) + '</span>' +
        '<span class="tb-cell-desc">' + tbEsc(info ? info.desc : '') + '</span>' +
      '</a>';
    }
    h += '</div></section>';
  }
  h += '<p class="tb-foot">除 AI 改写外，其余工具均在本机运行，不联网、不上传文件；AI 改写会把文本发到站点的 AI 服务，结果仅供参考，正式材料请以官方要求为准。</p>';
  root.innerHTML = h;
}

/* ============================================================
   工具页壳子
   ============================================================ */
function tbMountTool(id, root){
  var info = TB_INFO[id];
  if (!info) { root.innerHTML = '<div class="tb-empty">没有这个工具</div>'; return; }
  root.innerHTML =
    '<div class="tb-tool">' +
      '<div class="tb-tool-head">' +
        '<a class="tb-back" href="#/toolbox">‹ 工具箱</a>' +
        '<div class="tb-tool-title"><span class="tb-tool-icon">' + info.icon + '</span>' +
        '<div><b>' + tbEsc(info.name) + '</b><small>' + tbEsc(info.desc) + '</small></div></div>' +
      '</div>' +
      '<div class="tb-tool-body" id="tbBody"></div>' +
    '</div>';
  var body = tb$('#tbBody', root);
  var impl = TB_IMPL[id];
  if (!impl) { body.innerHTML = '<div class="tb-empty">这个工具还没接上</div>'; return; }
  try { impl(body); } catch (e) { body.innerHTML = '<div class="tb-empty">工具打开失败：' + tbEsc(e && e.message || e) + '</div>'; }
}
function tbBodyEls(body){ return { html: function(s){ body.innerHTML = s; } }; }
/* 统一的「分段按钮」HTML */
function tbSegHtml(name, opts, cur){
  var h = '<div class="seg tb-seg" role="tablist">';
  for (var i = 0; i < opts.length; i++) {
    h += '<button type="button" role="tab" class="' + (i === cur ? 'on' : '') + '" data-' + name + '="' + i + '">' + tbEsc(opts[i]) + '</button>';
  }
  return h + '</div>';
}
function tbBindSeg(root, attr, cb){
  tb$$('[data-' + attr + ']', root).forEach(function(b){
    b.addEventListener('click', function(){
      tb$$('[data-' + attr + ']', root).forEach(function(x){ x.classList.toggle('on', x === b); });
      cb(Number(b.getAttribute('data-' + attr)));
    });
  });
}
/* 统一的「结果块」 */
function tbResultBox(id){
  return '<div class="tb-result" id="' + id + '" hidden></div>';
}
function tbShowResult(el, html){ if (!el) return; el.hidden = false; el.innerHTML = html; }
function tbHideResult(el){ if (el) { el.hidden = true; el.innerHTML = ''; } }
function tbField(label, inner){
  return '<label class="tb-field"><span class="tb-field-l">' + label + '</span>' + inner + '</label>';
}
function tbRow(html){ return '<div class="tb-row">' + html + '</div>'; }
function tbNum(id, ph, val){
  return '<input class="tool-input tb-num" id="' + id + '" type="number" step="any" inputmode="decimal" placeholder="' + tbEsc(ph || '') + '" value="' + tbEsc(val === undefined ? '' : val) + '">';
}
function tbText(id, ph, val, max){
  return '<input class="tool-input" id="' + id + '" type="text" maxlength="' + (max || 100) + '" placeholder="' + tbEsc(ph || '') + '" value="' + tbEsc(val || '') + '">';
}
function tbArea(id, ph, val, rows, max){
  return '<textarea class="tool-input" id="' + id + '" rows="' + (rows || 5) + '" maxlength="' + (max || 2000) + '" placeholder="' + tbEsc(ph || '') + '">' + tbEsc(val || '') + '</textarea>';
}
function tbSelect(id, opts, cur){
  var h = '<select class="tool-input" id="' + id + '">';
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    var v = (typeof o === 'object') ? o.v : i;
    var t = (typeof o === 'object') ? o.t : o;
    h += '<option value="' + tbEsc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + tbEsc(t) + '</option>';
  }
  return h + '</select>';
}
function tbNote(s){ return '<p class="tool-note tb-foot-note">' + s + '</p>'; }

/* ============================================================
   1. 配液计算器 solCalc
   ============================================================ */
var ATOMIC = {
  H:1.008,He:4.003,Li:6.94,Be:9.012,B:10.81,C:12.011,N:14.007,O:15.999,F:18.998,
  Ne:20.180,Na:22.990,Mg:24.305,Al:26.982,Si:28.085,P:30.974,S:32.06,Cl:35.45,
  Ar:39.948,K:39.098,Ca:40.078,Ti:47.867,V:50.942,Cr:51.996,Mn:54.938,Fe:55.845,
  Co:58.933,Ni:58.693,Cu:63.546,Zn:65.38,Ga:69.723,Ge:72.630,As:74.922,Se:78.971,
  Br:79.904,Kr:83.798,Rb:85.468,Sr:87.62,Y:88.906,Zr:91.224,Nb:92.906,Mo:95.95,
  Ru:101.07,Rh:102.91,Pd:106.42,Ag:107.87,Cd:112.41,In:114.82,Sn:118.71,Sb:121.76,
  Te:127.60,I:126.90,Xe:131.29,Cs:132.91,Ba:137.33,La:138.91,Ce:140.12,Pr:140.91,
  Nd:144.24,Sm:150.36,Eu:151.96,Gd:157.25,Tb:158.93,Dy:162.50,Ho:164.93,Er:167.26,
  Tm:168.93,Yb:173.05,Lu:174.97,Hf:178.49,Ta:180.95,W:183.84,Re:186.21,Os:190.23,
  Ir:192.22,Pt:195.08,Au:196.97,Hg:200.59,Tl:204.38,Pb:207.2,Bi:208.98,Th:232.04,U:238.03
};
function solParseCompound(str){
  var tokens = [], i = 0;
  while (i < str.length) {
    var ch = str[i];
    if (ch === '(') {
      var depth = 1, j = i + 1;
      while (j < str.length && depth > 0) {
        if (str[j] === '(') depth++;
        if (str[j] === ')') depth--;
        j++;
      }
      if (depth !== 0) return -1;
      var inner = solParseCompound(str.slice(i + 1, j - 1));
      if (inner < 0) return -1;
      var m = /^\d*(?:\.\d+)?/.exec(str.slice(j));
      var cnt = m && m[0] ? parseFloat(m[0]) : 1;
      tokens.push(inner * cnt);
      i = j + (m && m[0] ? m[0].length : 0);
    } else if (/[A-Z]/.test(ch)) {
      var sym = ch;
      if (i + 1 < str.length && /[a-z]/.test(str[i + 1])) { sym += str[i + 1]; i += 2; }
      else i++;
      if (!(sym in ATOMIC)) return -1;
      var m2 = /^\d*(?:\.\d+)?/.exec(str.slice(i));
      var c2 = m2 && m2[0] ? parseFloat(m2[0]) : 1;
      tokens.push(ATOMIC[sym] * c2);
      i += m2 && m2[0] ? m2[0].length : 0;
    } else {
      return -1;
    }
  }
  var sum = 0;
  for (var k = 0; k < tokens.length; k++) sum += tokens[k];
  return sum;
}
function solParseFormula(s){
  if (!s) return -1;
  var t = String(s).replace(/\s+/g, '');
  var parts = t.split(/[·•*xX．.]/);
  var total = 0;
  for (var i = 0; i < parts.length; i++) {
    var seg = parts[i];
    if (!seg) continue;
    var lead = /^\d+/.exec(seg);
    var coef = lead ? parseInt(lead[0], 10) : 1;
    var body = lead ? seg.slice(lead[0].length) : seg;
    if (!body) return -1;
    var mw = solParseCompound(body);
    if (mw < 0) return -1;
    total += mw * coef;
  }
  return total > 0 ? total : -1;
}
function solFmtNum(x){
  if (!isFinite(x)) return '';
  var a = Math.abs(x);
  if (a === 0) return '0';
  if (a >= 1e5 || a < 1e-3) {
    var e = Math.floor(Math.log10(a));
    return (x / Math.pow(10, e)).toFixed(3) + ' × 10^' + e;
  }
  var s;
  if (a >= 100) s = x.toFixed(1);
  else if (a >= 1) s = x.toFixed(3);
  else s = x.toFixed(4);
  if (s.indexOf('.') > -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}
function tbImplSolCalc(body){
  var html =
    '<div class="tb-tabs" id="solTabs">' +
      '<button type="button" class="on" data-st="0">摩尔浓度称量</button>' +
      '<button type="button" data-st="1">稀释 C1V1=C2V2</button>' +
      '<button type="button" data-st="2">梯度稀释</button>' +
      '<button type="button" data-st="3">核酸换算</button>' +
      '<button type="button" data-st="4">百分浓度</button>' +
    '</div>' +
    '<div id="solPane"></div>' +
    tbNote('计算在本机完成，不上传任何数据。结果仅供参考，正式实验请以试剂说明书与导师要求为准。');
  body.innerHTML = html;
  var pane = tb$('#solPane', body);
  var tab = 0;
  var lastText = '';
  function paint(){
    if (tab === 0) {
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">目标液配制</b>' +
        tbRow(tbField('目标浓度', tbNum('solC', '如 10') + '<span class="tb-unit">mM</span>') +
              tbField('配制体积', tbNum('solV', '如 500') + '<span class="tb-unit">mL</span>')) +
        tbField('分子式', tbText('solF', '选填，如 C6H12O6', '', 60)) +
        '<div class="tb-err" id="solFErr"></div>' +
        tbField('分子量', tbNum('solMw', '如 180.16') + '<span class="tb-unit">g/mol</span>') +
        '</div>' +
        '<div class="tb-result" id="solR" hidden></div>';
      var calc = function(){
        var c = parseFloat(tb$('#solC').value), v = parseFloat(tb$('#solV').value), mw = parseFloat(tb$('#solMw').value);
        var r = tb$('#solR');
        if (!(c > 0) || !(v > 0) || !(mw > 0)) { r.hidden = true; return; }
        var mg = c * v * mw / 1000, umol = c * v / 1000, mgml = mg / v;
        lastText = '称取 ' + (mg >= 0.01 ? mg.toFixed(3) : mg.toExponential(3)) + ' mg（' + umol.toFixed(2) + ' μmol）';
        r.hidden = false;
        r.innerHTML = '<b>需称取 ' + (mg >= 0.01 ? mg.toFixed(3) : mg.toExponential(3)) + ' mg</b>' +
          '<div class="tb-sub">对应溶质摩尔量 ' + umol.toFixed(2) + ' μmol；折合 ' + solFmtNum(mgml) + ' mg/mL</div>';
      };
      tb$('#solC').addEventListener('input', calc);
      tb$('#solV').addEventListener('input', calc);
      tb$('#solMw').addEventListener('input', function(){ tb$('#solF').value = ''; tb$('#solFErr').textContent=''; calc(); });
      tb$('#solF').addEventListener('input', function(){
        var s = this.value;
        if (!s) { tb$('#solMw').value = ''; tb$('#solFErr').textContent = ''; calc(); return; }
        var mw = solParseFormula(s);
        if (mw < 0) tb$('#solFErr').textContent = '无法识别该分子式，请检查写法（如 C6H12O6、Na2HPO4·12H2O）';
        else { tb$('#solFErr').textContent = ''; tb$('#solMw').value = mw.toFixed(2); }
        calc();
      });
      calc();
    } else if (tab === 1) {
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">稀释计算 · 填任意 3 项留空 1 项</b>' +
        tbRow(tbField('原液浓度 C1', tbNum('solC1', '留空自动求')) + tbField('原液体积 V1', tbNum('solV1', '留空自动求'))) +
        tbRow(tbField('目标浓度 C2', tbNum('solC2', '留空自动求')) + tbField('目标体积 V2', tbNum('solV2', '留空自动求'))) +
        '</div><div class="tb-result" id="solR" hidden></div>';
      var calc1 = function(){
        var vals = { c1: parseFloat(tb$('#solC1').value), v1: parseFloat(tb$('#solV1').value), c2: parseFloat(tb$('#solC2').value), v2: parseFloat(tb$('#solV2').value) };
        var empty = ['c1','v1','c2','v2'].filter(function(k){ return !(String(tb$('#sol' + k[0].toUpperCase() + k[1]).value).length) || isNaN(vals[k]); });
        var r = tb$('#solR');
        if (empty.length !== 1) {
          r.hidden = false;
          r.innerHTML = '<div class="tb-sub">' + (empty.length === 0 ? '四个值都填了，留空一个想求的值即可' : '填写任意 3 个值，留空 1 个自动求解') + '</div>';
          lastText = '';
          return;
        }
        var k = empty[0], out = NaN;
        if (k === 'c1') out = vals.c2 * vals.v2 / vals.v1;
        if (k === 'v1') out = vals.c2 * vals.v2 / vals.c1;
        if (k === 'c2') out = vals.c1 * vals.v1 / vals.v2;
        if (k === 'v2') out = vals.c1 * vals.v1 / vals.c2;
        var name = { c1:'初始浓度 C1', v1:'所需原液体积 V1', c2:'目标浓度 C2', v2:'目标体积 V2' }[k];
        if (!isFinite(out)) { r.hidden = false; r.innerHTML = '<div class="tb-sub">除数不能为 0</div>'; lastText=''; return; }
        lastText = name + ' = ' + solFmtNum(out);
        r.hidden = false;
        r.innerHTML = '<b>' + lastText + '</b><div class="tb-sub">依据 C1V1 = C2V2</div>';
      };
      ['solC1','solV1','solC2','solV2'].forEach(function(id){ tb$('#'+id).addEventListener('input', calc1); });
      calc1();
    } else if (tab === 2) {
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">连续梯度稀释</b>' +
        tbRow(tbField('起始浓度', tbNum('solS0', '如 1000')) + tbField('稀释倍数', tbNum('solFold', '2', 2))) +
        tbRow(tbField('管数', tbNum('solTubes', '6', 6)) + tbField('每管终体积', tbNum('solVt', '100', 100) + '<span class="tb-unit">μL</span>')) +
        '</div><div class="tb-result" id="solR" hidden></div>';
      var calc2 = function(){
        var c0 = parseFloat(tb$('#solS0').value), fold = parseFloat(tb$('#solFold').value);
        var n = parseInt(tb$('#solTubes').value, 10), vt = parseFloat(tb$('#solVt').value);
        var r = tb$('#solR');
        if (!(c0 > 0) || !(fold > 1) || !(n >= 1) || !(vt > 0)) {
          r.hidden = false; r.innerHTML = '<div class="tb-sub">请填写起始浓度、稀释倍数（>1）、管数与每管终体积</div>'; lastText=''; return;
        }
        if (n > 12) n = 12;
        var tr = vt / fold, dil = vt - tr, conc = c0, rows = [];
        rows.push('#0 = ' + solFmtNum(c0));
        var table = '<table class="tb-table"><tr><th>管</th><th>浓度</th><th>从上一管取</th><th>稀释液</th></tr>' +
          '<tr><td>0</td><td>' + solFmtNum(c0) + '</td><td>—</td><td>—</td></tr>';
        for (var i = 1; i <= n; i++) {
          conc = conc / fold;
          rows.push('#' + i + ' = ' + solFmtNum(conc));
          table += '<tr><td>' + i + '</td><td>' + solFmtNum(conc) + '</td><td>' + tr.toFixed(1) + ' μL</td><td>' + dil.toFixed(1) + ' μL</td></tr>';
        }
        table += '</table>';
        lastText = '梯度稀释：' + rows.join(' / ');
        r.hidden = false;
        r.innerHTML = table + '<div class="tb-sub">每管终体积 ' + vt + ' μL；各管从上一管取 ' + tr.toFixed(1) + ' μL + 稀释液 ' + dil.toFixed(1) + ' μL（1:' + fold + ' 稀释）</div>';
      };
      ['solS0','solFold','solTubes','solVt'].forEach(function(id){ tb$('#'+id).addEventListener('input', calc2); });
      calc2();
    } else if (tab === 3) {
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">DNA 拷贝数</b>' +
        tbRow(tbField('质量', tbNum('solNg', '如 10') + '<span class="tb-unit">ng</span>') +
              tbField('片段长度', tbNum('solBp', '如 1000') + '<span class="tb-unit">bp</span>')) +
        '<div class="tb-result" id="solR1" hidden></div></div>' +
        '<div class="tb-card"><b class="tb-card-t">dsDNA ng/μL ↔ nM</b>' +
        tbRow(tbField('浓度', tbNum('solDn', '如 50') + '<span class="tb-unit">ng/μL</span>') +
              tbField('片段长度', tbNum('solDb', '如 1000') + '<span class="tb-unit">bp</span>')) +
        '<div class="tb-result" id="solR2" hidden></div></div>' +
        '<div class="tb-card"><b class="tb-card-t">引物母液配制</b>' +
        tbRow(tbField('合成量', tbNum('solPn', '如 6') + '<span class="tb-unit">nmol</span>') +
              tbField('目标浓度', tbNum('solPc', '如 100') + '<span class="tb-unit">μM</span>')) +
        '<div class="tb-result" id="solR3" hidden></div></div>';
      var calc3 = function(){
        var ng = parseFloat(tb$('#solNg').value), bp = parseFloat(tb$('#solBp').value);
        var r1 = tb$('#solR1');
        if (ng > 0 && bp > 0) {
          var n = ng / (bp * 660) * 6.022e14;
          lastText = solFmtNum(n) + ' copies';
          r1.hidden = false; r1.innerHTML = '<b>' + lastText + '</b><div class="tb-sub">按双链 DNA 平均 660 g/mol/bp 估算</div>';
        } else r1.hidden = true;
        var dn = parseFloat(tb$('#solDn').value), db = parseFloat(tb$('#solDb').value);
        var r2 = tb$('#solR2');
        if (db > 0 && dn > 0) {
          var nm = dn * 1e6 / (db * 660);
          lastText = solFmtNum(nm) + ' nM';
          r2.hidden = false; r2.innerHTML = '<b>' + lastText + '</b><div class="tb-sub">双链 DNA：nM = (ng/μL × 10⁶) ÷ (bp × 660)</div>';
        } else r2.hidden = true;
        var pn = parseFloat(tb$('#solPn').value), pc = parseFloat(tb$('#solPc').value);
        var r3 = tb$('#solR3');
        if (pn > 0 && pc > 0) {
          var w = pn / pc * 1000;
          lastText = '加无核酸酶水 ' + solFmtNum(w) + ' μL';
          r3.hidden = false; r3.innerHTML = '<b>' + lastText + '</b><div class="tb-sub">加水体积 = 合成量(nmol) ÷ 目标浓度(μM) × 1000</div>';
        } else r3.hidden = true;
      };
      ['solNg','solBp','solDn','solDb','solPn','solPc'].forEach(function(id){ tb$('#'+id).addEventListener('input', calc3); });
      calc3();
    } else {
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">百分浓度配制</b>' +
        tbSegHtml('pt', ['w/v 质量体积比', 'v/v 体积比'], 0) +
        tbRow(tbField('浓度', tbNum('solPct', '如 0.9') + '<span class="tb-unit">%</span>') +
              tbField('体积', tbNum('solPv', '如 100') + '<span class="tb-unit">mL</span>')) +
        '<div class="tb-result" id="solR" hidden></div></div>';
      var pType = 0;
      tbBindSeg(pane, 'pt', function(i){ pType = i; calc4(); });
      var calc4 = function(){
        var pct = parseFloat(tb$('#solPct').value), vol = parseFloat(tb$('#solPv').value), r = tb$('#solR');
        if (!(pct > 0) || !(vol > 0)) { r.hidden = true; return; }
        var x = pct * vol / 100;
        r.hidden = false;
        if (pType === 0) {
          lastText = solFmtNum(pct) + '% (w/v) 溶液 ' + vol + ' mL 需溶质 ' + solFmtNum(x) + ' g（定容至 ' + vol + ' mL）';
          r.innerHTML = '<b>称取 ' + solFmtNum(x) + ' g</b><div class="tb-sub">' + lastText + '</div>';
        } else {
          lastText = solFmtNum(pct) + '% (v/v) 溶液 ' + vol + ' mL 需原液 ' + solFmtNum(x) + ' mL（加溶剂定容）';
          r.innerHTML = '<b>取原液 ' + solFmtNum(x) + ' mL</b><div class="tb-sub">' + lastText + '</div>';
        }
      };
      tb$('#solPct').addEventListener('input', calc4);
      tb$('#solPv').addEventListener('input', calc4);
      calc4();
    }
  }
  var actions = document.createElement('div');
  actions.className = 'tool-acts';
  actions.innerHTML = '<button type="button" class="ghost" id="solCopy">复制结果</button>';
  body.appendChild(actions);
  tb$('#solCopy').addEventListener('click', function(){ if (lastText) tbCopy(lastText); else tbToast('先输入数据算出结果'); });
  tb$$('#solTabs button', body).forEach(function(b){
    b.addEventListener('click', function(){
      tab = Number(b.getAttribute('data-st'));
      tb$$('#solTabs button', body).forEach(function(x){ x.classList.toggle('on', x === b); });
      lastText = '';
      paint();
    });
  });
  paint();
  /* 标签切换时,把复制按钮移回底部 */
}

/* ============================================================
   2. 离心机换算 centrifuge
   ============================================================ */
var CF_PRESETS = [
  { name:'1.5 mL 微量', r:7.5 }, { name:'2 mL 圆底', r:8.5 }, { name:'0.2 mL PCR', r:6.0 },
  { name:'15 mL 尖底', r:10.5 }, { name:'50 mL 尖底', r:14.5 }, { name:'96 孔板', r:6.0 }, { name:'6 孔板', r:8.0 }
];
var CF_TABLE = [
  { t:'细胞沉淀（传代/收细胞）', rcf:'300 ~ 500 × g', time:'5 ~ 10 min', note:'过低易残留、过高易压碎' },
  { t:'血液分离血清 / 血浆', rcf:'1000 ~ 2000 × g', time:'10 min', note:'室温，避免溶血' },
  { t:'细菌菌体收集', rcf:'5000 ~ 8000 × g', time:'5 ~ 10 min', note:'4 ℃ 更利于保活' },
  { t:'质粒提取（菌体收菌）', rcf:'8000 ~ 12000 × g', time:'2 ~ 5 min', note:'试剂盒常给 12000 × g' },
  { t:'DNA / RNA 沉淀', rcf:'12000 ~ 16000 × g', time:'10 ~ 30 min', note:'低温、加乙醇/异丙醇' },
  { t:'细胞核沉淀', rcf:'600 ~ 1000 × g', time:'10 min', note:'低转速保留核完整性' },
  { t:'线粒体沉淀', rcf:'8000 ~ 12000 × g', time:'10 ~ 20 min', note:'差速离心常用档' },
  { t:'蛋白沉淀（硫酸铵）', rcf:'10000 ~ 15000 × g', time:'15 ~ 30 min', note:'4 ℃' },
  { t:'外泌体（超速）', rcf:'100000 ~ 120000 × g', time:'60 ~ 90 min', note:'需超速离心机' }
];
function tbImplCentrifuge(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">换算模式</b>' +
    tbSegHtml('cfm', ['转速 → 离心力', '离心力 → 转速'], 0) +
    '<div id="cfMode0">' + tbField('转速', tbNum('cfRpm', '如 12000') + '<span class="tb-unit">rpm</span>') + '</div>' +
    '<div id="cfMode1" hidden>' + tbField('相对离心力', tbNum('cfRcf', '如 15000') + '<span class="tb-unit">× g</span>') + '</div>' +
    tbField('转子半径', tbNum('cfRad', '离心管中轴到转轴的距离，如 8.5') + '<span class="tb-unit">cm</span>') +
    '<div class="tb-chips" id="cfPresets"></div>' +
    '<div class="tb-result" id="cfR" hidden></div>' +
    '</div>' +
    '<div class="tb-card"><b class="tb-card-t">g·min 等效离心</b>' +
    tbRow(tbField('离心力', tbNum('cfEqRcf', '如 1000') + '<span class="tb-unit">× g</span>') +
          tbField('时间', tbNum('cfEqT', '如 10') + '<span class="tb-unit">min</span>')) +
    tbField('换算到（新的离心力）', tbNum('cfTarget', '如 12000') + '<span class="tb-unit">× g</span>') +
    '<div class="tb-result" id="cfEqR" hidden></div></div>' +
    '<div class="tb-card"><b class="tb-card-t">常用离心条件速查（点击展开）</b>' +
    '<button type="button" class="ghost tb-btn" id="cfTableBtn">展开速查表</button>' +
    '<div id="cfTableBox" hidden><table class="tb-table">' +
    CF_TABLE.map(function(x){ return '<tr><td>' + tbEsc(x.t) + '</td><td>' + tbEsc(x.rcf) + '</td><td>' + tbEsc(x.time) + '</td><td>' + tbEsc(x.note) + '</td></tr>'; }).join('') +
    '</table><p class="tool-note">以上为常见方案的经验值，具体请以实验方案或说明书为准。</p></div></div>' +
    '<div class="tool-acts"><button type="button" class="ghost" id="cfCopy">复制结果</button></div>' +
    tbNote('换算在本机完成，不上传任何数据。文献标注 × g 时请勿直接填 rpm，务必换算后对齐转子半径。');

  var mode = 0, activePreset = -1, lastText = '';
  var radEl = tb$('#cfRad'), rEl = tb$('#cfR');
  function calc(){
    var r = parseFloat(radEl.value);
    if (!(r > 0)) { rEl.hidden = true; lastText = ''; return; }
    var K = 1.118e-5 * r;
    if (mode === 0) {
      var rpm = parseFloat(tb$('#cfRpm').value);
      if (!(rpm > 0)) { rEl.hidden = true; lastText=''; return; }
      var rcf = K * rpm * rpm;
      lastText = 'RCF = 1.118×10⁻⁵ × ' + r + ' cm × ' + rpm + '² = ' + rcf.toFixed(0);
      rEl.hidden = false;
      rEl.innerHTML = '<b>' + rcf.toFixed(0) + ' × g</b><div class="tb-sub">' + lastText + '</div>';
    } else {
      var rcf2 = parseFloat(tb$('#cfRcf').value);
      if (!(rcf2 > 0)) { rEl.hidden = true; lastText=''; return; }
      var rpm2 = Math.sqrt(rcf2 / K);
      lastText = 'RPM = √(RCF ÷ (1.118×10⁻⁵ × ' + r + ' cm)) = ' + Math.round(rpm2);
      rEl.hidden = false;
      rEl.innerHTML = '<b>' + Math.round(rpm2).toLocaleString() + ' rpm</b><div class="tb-sub">' + lastText + '</div>';
    }
  }
  function calcEq(){
    var rcf = parseFloat(tb$('#cfEqRcf').value), t = parseFloat(tb$('#cfEqT').value), tr = parseFloat(tb$('#cfTarget').value);
    var box = tb$('#cfEqR'), parts = [];
    if (rcf > 0 && t > 0) {
      var g = rcf * t;
      parts.push('离心力积分 g·min = ' + (g >= 1000 ? Math.round(g).toLocaleString() : g.toFixed(1)) + ' g·min');
    }
    if (rcf > 0 && t > 0 && tr > 0) {
      var tt = (rcf * t) / tr;
      parts.push('等效时间 = ' + (tt >= 60 ? Math.floor(tt / 60) + ' 小时 ' + Math.round(tt % 60) + ' 分' : tt.toFixed(1) + ' 分钟'));
    }
    if (parts.length) { box.hidden = false; box.innerHTML = '<b>' + parts[0] + '</b>' + (parts[1] ? '<div class="tb-sub">' + parts[1] + '</div>' : ''); }
    else box.hidden = true;
    return parts.join('；');
  }
  tb$('#cfPresets').innerHTML = CF_PRESETS.map(function(p, i){
    return '<button type="button" class="chip" data-cfp="' + i + '">' + tbEsc(p.name) + ' · ' + p.r + ' cm</button>';
  }).join('');
  tb$('#cfPresets').addEventListener('click', function(e){
    var b = e.target.closest('[data-cfp]'); if (!b) return;
    var i = Number(b.getAttribute('data-cfp'));
    radEl.value = CF_PRESETS[i].r;
    activePreset = i; calc();
  });
  var seg = tb$('.tb-seg', body);
  tbBindSeg(seg, 'cfm', function(i){
    mode = i;
    tb$('#cfMode0').hidden = i !== 0;
    tb$('#cfMode1').hidden = i !== 1;
    calc();
  });
  ['#cfRpm','#cfRcf','#cfRad'].forEach(function(s){ tb$(s).addEventListener('input', calc); });
  ['#cfEqRcf','#cfEqT','#cfTarget'].forEach(function(s){ tb$(s).addEventListener('input', calcEq); });
  tb$('#cfTableBtn').addEventListener('click', function(){
    var b = tb$('#cfTableBox'); b.hidden = !b.hidden;
    this.textContent = b.hidden ? '展开速查表' : '收起速查表';
  });
  tb$('#cfCopy').addEventListener('click', function(){
    var t = lastText ? ('离心换算：' + lastText) : '';
    var eq = calcEq();
    if (eq) t += (t ? '\n' : '') + eq;
    if (t) tbCopy(t); else tbToast('先算出结果再复制');
  });
  if (radEl && radEl.value === '') { /* 默认空 */ }
  calc();
  calcEq();
}

/* ============================================================
   3. 临床评分量表 clinScale
   ============================================================ */
var CL_SCALES = [
  { key:'gcs', name:'GCS', type:'gcs', src:'Teasdale & Jennett(1974)' },
  { key:'curb', name:'CURB-65', type:'check', max:5, src:'Lim 等 BTS 指南(2003)', title:'社区获得性肺炎 CURB-65（点击勾选，各 1 分）', items:[
    { label:'意识混乱（Confusion）', w:1 }, { label:'尿素 > 7 mmol/L（Urea）', w:1 },
    { label:'呼吸频率 ≥ 30 次/分（Respiratory）', w:1 }, { label:'收缩压 < 90 或 舒张压 ≤ 60 mmHg（BP）', w:1 },
    { label:'年龄 ≥ 65 岁（Age）', w:1 }
  ]},
  { key:'qsofa', name:'qSOFA', type:'check', max:3, src:'Sepsis-3（JAMA 2016）', title:'脓毒症快速筛查 qSOFA（疑似感染时，各 1 分）', items:[
    { label:'呼吸频率 ≥ 22 次/分', w:1 }, { label:'意识状态改变（GCS < 15）', w:1 }, { label:'收缩压 ≤ 100 mmHg', w:1 }
  ]},
  { key:'wells', name:'Wells-DVT', type:'check', max:9, src:'Wells 等(1997/2003)', title:'深静脉血栓 Wells 评分（点击勾选）', items:[
    { label:'活动性肿瘤（6 个月内治疗或姑息）', w:1 }, { label:'瘫痪、轻瘫或近期下肢石膏固定', w:1 },
    { label:'卧床 > 3 天，或 4 周内大手术', w:1 }, { label:'沿深静脉走行的局部压痛', w:1 },
    { label:'整个下肢肿胀', w:1 }, { label:'小腿肿胀（较健侧周径 > 3 cm）', w:1 },
    { label:'患肢凹陷性水肿', w:1 }, { label:'浅静脉侧支循环（非静脉曲张）', w:1 },
    { label:'既往确诊 DVT', w:1 }, { label:'其他诊断可能性 ≥ DVT', w:-2 }
  ]},
  { key:'alvarado', name:'Alvarado', type:'check', max:10, src:'Alvarado(1986)', title:'急性阑尾炎 Alvarado 评分（点击勾选）', items:[
    { label:'右下腹压痛转移（游走性）', w:1 }, { label:'厌食', w:1 }, { label:'恶心 / 呕吐', w:1 },
    { label:'右下腹压痛', w:2 }, { label:'反跳痛', w:1 }, { label:'体温升高（> 37.3 ℃）', w:1 },
    { label:'白细胞升高（> 10×10⁹/L）', w:2 }, { label:'中性粒细胞左移（> 75%）', w:1 }
  ]},
  { key:'cha', name:'CHA₂DS₂-VASc', type:'check', max:9, src:'Lip 等(2010)', title:'房颤卒中风险 CHA₂DS₂-VASc（点击勾选）', items:[
    { label:'充血性心力衰竭 / 左心功能不全', w:1 }, { label:'高血压', w:1 }, { label:'年龄 ≥ 75 岁', w:2 },
    { label:'糖尿病', w:1 }, { label:'既往卒中 / TIA / 血栓栓塞', w:2 },
    { label:'血管疾病（心梗、外周动脉病、主动脉斑块）', w:1 }, { label:'年龄 65 ~ 74 岁', w:1 }, { label:'女性', w:1 }
  ]},
  { key:'phq9', name:'PHQ-9', type:'radio', max:27, src:'Kroenke 等(2001)', title:'抑郁自评 PHQ-9（评估最近两周，9 项）', items:[
    { label:'做事时提不起劲或没有兴趣' }, { label:'感到心情低落、沮丧或绝望' }, { label:'入睡困难、睡不安稳或睡眠过多' },
    { label:'感觉疲倦或没有活力' }, { label:'食欲不振或吃得太多' }, { label:'觉得自己很糟，或很失败、让家人失望' },
    { label:'难以集中注意力（如读报、看电视）' }, { label:'动作/说话缓慢被察觉，或烦躁坐立不安' }, { label:'有不如死掉或伤害自己的念头' }
  ]},
  { key:'gad7', name:'GAD-7', type:'radio', max:21, src:'Spitzer 等(2006)', title:'广泛性焦虑 GAD-7（评估最近两周，7 项）', items:[
    { label:'感到紧张、焦虑或急切' }, { label:'不能停止或控制担忧' }, { label:'对各种各样的事担忧过多' },
    { label:'很难放松下来' }, { label:'由于不安而无法静坐' }, { label:'变得容易烦恼或急躁' }, { label:'感到似乎会有可怕的事发生' }
  ]},
  { key:'mmrc', name:'mMRC', type:'radio', max:4, src:'mMRC 呼吸困难量表', title:'呼吸困难 mMRC（选择最符合的一项）', items:[
    { label:'呼吸困难程度' }
  ]},
  { key:'child', name:'Child-Pugh', type:'radio', max:15, src:'Child(1964)/Pugh(1973)', title:'肝硬化 Child-Pugh 分级（每项按程度选 1/2/3 分）', items:[
    { label:'肝性脑病', opts:[{t:'无',v:1},{t:'1~2 级',v:2},{t:'3~4 级',v:3}] },
    { label:'腹水', opts:[{t:'无',v:1},{t:'少量 / 易控制',v:2},{t:'中大量 / 难控制',v:3}] },
    { label:'总胆红素 μmol/L', opts:[{t:'< 34',v:1},{t:'34 ~ 51',v:2},{t:'> 51',v:3}] },
    { label:'白蛋白 g/L', opts:[{t:'> 35',v:1},{t:'28 ~ 35',v:2},{t:'< 28',v:3}] },
    { label:'凝血酶原时间延长 / INR', opts:[{t:'< 4 s',v:1},{t:'4 ~ 6 s',v:2},{t:'> 6 s',v:3}] }
  ]}
];
var CL_FREQ_OPTS = ['完全不会（0分）', '好几天（1分）', '一半以上天数（2分）', '几乎每天（3分）'];
var CL_MMRC_OPTS = ['0 · 仅剧烈运动时气促', '1 · 快走或上缓坡时气促', '2 · 平路比同龄人慢或需停下', '3 · 平路约 100 米 / 几分钟需停', '4 · 因气促不能离家，或穿衣时气促'];
var CL_GCS = {
  eye: ['自动睁眼（4分）', '呼唤睁眼（3分）', '刺痛睁眼（2分）', '无反应（1分）'],
  verb: ['回答切题（5分）', '回答错乱（4分）', '答非所问（3分）', '只能发音（2分）', '无反应（1分）'],
  mot: ['遵嘱动作（6分）', '刺痛定位（5分）', '刺痛躲避（4分）', '刺痛屈曲（3分）', '刺痛伸展（2分）', '无反应（1分）']
};
function clOptText(s, it, idx){
  if (idx < 0) return '选择 ▾';
  if (s.key === 'phq9' || s.key === 'gad7') return CL_FREQ_OPTS[idx];
  if (s.key === 'mmrc') return CL_MMRC_OPTS[idx];
  return it.opts[idx].t;
}
function clInterpCheck(key, t){
  if (key === 'curb') {
    if (t <= 1) return { level:'低危（0~1 分）', detail:'可考虑门诊治疗，注意随访', cls:'ok' };
    if (t === 2) return { level:'中危（2 分）', detail:'建议短程住院或密切随访', cls:'warn' };
    return { level:'高危（≥3 分）', detail: t >= 4 ? '需住院；4~5 分考虑 ICU 评估' : '需住院治疗并评估重症风险', cls:'bad' };
  }
  if (key === 'qsofa') {
    if (t >= 2) return { level:'高风险（≥2 分）', detail:'警惕脓毒症，尽快评估感染灶与器官功能（SOFA），早期干预', cls:'bad' };
    return { level:'低风险（0~1 分）', detail:'未达 qSOFA 阳性标准，仍需结合临床判断', cls:'ok' };
  }
  if (key === 'wells') {
    if (t >= 2) return { level:'DVT 可能性大（≥2 分）', detail:'建议行下肢静脉超声；阳性即可诊断', cls:'bad' };
    return { level:'DVT 可能性小（≤1 分）', detail:'可结合 D-二聚体：阴性基本排除，阳性再行超声', cls:'ok' };
  }
  if (key === 'alvarado') {
    if (t >= 7) return { level:'很可能（≥7 分）', detail:'阑尾炎可能性高，建议外科评估，必要时手术', cls:'bad' };
    if (t >= 4) return { level:'可能（4~6 分）', detail:'需影像学（超声/CT）与动态观察', cls:'warn' };
    return { level:'可能性低（0~3 分）', detail:'阑尾炎可能性较低，注意排除其他腹痛病因', cls:'ok' };
  }
  if (key === 'cha') {
    if (t === 0) return { level:'低危', detail:'年卒中风险约 0.2%；一般无需抗凝（依指南综合判断）', cls:'ok' };
    if (t === 1) return { level:'中危', detail:'年卒中风险约 0.6%~2.2%；建议结合出血风险个体化评估抗凝', cls:'warn' };
    return { level:'高危（≥2 分）', detail:'年卒中风险约 3% 起并随分上升；建议评估口服抗凝，权衡出血风险', cls:'bad' };
  }
  return { level:'', detail:'', cls:'ok' };
}
function clInterpRadio(key, t, arr){
  if (key === 'phq9') {
    var lv, cls;
    if (t <= 4) { lv = '无 / 最小抑郁（0~4）'; cls = 'ok'; }
    else if (t <= 9) { lv = '轻度抑郁（5~9）'; cls = 'warn'; }
    else if (t <= 14) { lv = '中度抑郁（10~14）'; cls = 'warn'; }
    else if (t <= 19) { lv = '中重度抑郁（15~19）'; cls = 'bad'; }
    else { lv = '重度抑郁（20~27）'; cls = 'bad'; }
    var warn = (arr[8] >= 0 && arr[8] > 0) ? '第 9 条阳性：有自伤/自杀念头，请尽快联系精神心理专业机构或急诊' : '';
    return { level: lv, detail:'≥10 分建议进一步专业评估；此为筛查工具，不构成诊断', cls: cls, warn: warn };
  }
  if (key === 'gad7') {
    var l2, c2;
    if (t <= 4) { l2 = '最小焦虑（0~4）'; c2 = 'ok'; }
    else if (t <= 9) { l2 = '轻度焦虑（5~9）'; c2 = 'warn'; }
    else if (t <= 14) { l2 = '中度焦虑（10~14）'; c2 = 'warn'; }
    else { l2 = '重度焦虑（≥15）'; c2 = 'bad'; }
    return { level: l2, detail:'≥10 分建议进一步专业评估；此为筛查工具，不构成诊断', cls: c2 };
  }
  if (key === 'mmrc') {
    var l3, c3;
    if (t <= 1) { l3 = 'mMRC ' + t + ' 级'; c3 = 'ok'; }
    else if (t === 2) { l3 = 'mMRC 2 级'; c3 = 'warn'; }
    else { l3 = 'mMRC ' + t + ' 级'; c3 = 'bad'; }
    return { level: l3, detail:'≥2 级提示症状负担较重，常见于 COPD 等，影响生活质量', cls: c3 };
  }
  if (key === 'child') {
    var l4, c4;
    if (t <= 6) { l4 = 'A 级（5~6 分）'; c4 = 'ok'; }
    else if (t <= 9) { l4 = 'B 级（7~9 分）'; c4 = 'warn'; }
    else { l4 = 'C 级（10~15 分）'; c4 = 'bad'; }
    return { level: l4, detail:'分级反映肝功能储备；预后与手术风险评估需结合临床', cls: c4 };
  }
  return { level:'', detail:'', cls:'ok' };
}
function tbImplClinScale(body){
  var sIdx = 0;
  var checks = {}, radios = {};
  CL_SCALES.forEach(function(s){
    if (s.type === 'check') checks[s.key] = s.items.map(function(){ return false; });
    if (s.type === 'radio') radios[s.key] = s.items.map(function(){ return -1; });
  });
  var gcs = { eye:-1, verb:-1, mot:-1 };
  body.innerHTML =
    '<div class="tb-scales" id="clScaleList"></div>' +
    '<div class="tb-card" id="clCard"></div>' +
    '<div class="tb-result" id="clR" hidden></div>' +
    '<div class="tool-acts"><button type="button" class="ghost" id="clCopy">复制结果</button></div>' +
    tbNote('评分在本机完成，不上传任何数据。量表结果仅供学习与筛查参考，临床决策以医生判断为准。');
  var list = tb$('#clScaleList', body);
  list.innerHTML = CL_SCALES.map(function(s, i){ return '<button type="button" class="chip' + (i===0?' on':'') + '" data-cs="' + i + '">' + tbEsc(s.name) + '</button>'; }).join('');
  var card = tb$('#clCard', body), res = tb$('#clR', body);
  var curResult = null;
  function show(r){ curResult = r; res.hidden = false; res.innerHTML = '<div class="tb-result-top"><b>' + r.total + ' / ' + r.max + ' 分</b><span class="tb-tag ' + r.cls + '">' + tbEsc(r.level) + '</span></div>' + (r.detail ? '<div class="tb-sub">' + tbEsc(r.detail) + '</div>' : '') + (r.warn ? '<div class="tb-warn">' + tbEsc(r.warn) + '</div>' : '') + '<div class="tb-sub">' + tbEsc(CL_SCALES[sIdx].src) + '</div>'; }
  function clearR(){ curResult = null; res.hidden = true; res.innerHTML = ''; }
  function recalc(){
    var s = CL_SCALES[sIdx];
    if (s.type === 'gcs') {
      if (gcs.eye < 0 || gcs.verb < 0 || gcs.mot < 0) return clearR();
      var t = (4 - gcs.eye) + (5 - gcs.verb) + (6 - gcs.mot), lv, cls, dt;
      if (t >= 13) { lv = '轻型（13~15 分）'; cls = 'ok'; dt = '意识障碍较轻，密切观察意识变化'; }
      else if (t >= 9) { lv = '中型（9~12 分）'; cls = 'warn'; dt = '中度意识障碍，需加强监护与病因排查'; }
      else { lv = '重型（3~8 分）'; cls = 'bad'; dt = '重度意识障碍；≤8 分常需评估气道保护与气管插管'; }
      return show({ total:t, max:15, level:lv, detail:dt, cls:cls });
    }
    if (s.type === 'check') {
      var arr = checks[s.key], tt = 0;
      s.items.forEach(function(it, k){ if (arr[k]) tt += it.w; });
      var r = clInterpCheck(s.key, tt);
      return show({ total:tt, max:s.max, level:r.level, detail:r.detail, cls:r.cls });
    }
    // radio
    var a2 = radios[s.key], total = 0, done = true;
    s.items.forEach(function(it, k){ if (a2[k] < 0) done = false; else { if (s.key === 'phq9' || s.key === 'gad7' || s.key === 'mmrc') total += a2[k]; else total += it.opts[a2[k]].v; } });
    if (!done) return clearR();
    var r2 = clInterpRadio(s.key, total, a2);
    return show({ total:total, max:s.max, level:r2.level, detail:r2.detail, cls:r2.cls, warn:r2.warn });
  }
  function paintCard(){
    var s = CL_SCALES[sIdx];
    if (s.type === 'gcs') {
      card.innerHTML = '<b class="tb-card-t">格拉斯哥昏迷评分 GCS</b>' +
        tbField('睁眼反应', tbSelect('clEye', CL_GCS.eye, gcs.eye < 0 ? '' : gcs.eye)) +
        tbField('语言反应', tbSelect('clVerb', CL_GCS.verb, gcs.verb < 0 ? '' : gcs.verb)) +
        tbField('运动反应', tbSelect('clMot', CL_GCS.mot, gcs.mot < 0 ? '' : gcs.mot));
      tb$('#clEye').addEventListener('change', function(){ gcs.eye = Number(this.value); recalc(); });
      tb$('#clVerb').addEventListener('change', function(){ gcs.verb = Number(this.value); recalc(); });
      tb$('#clMot').addEventListener('change', function(){ gcs.mot = Number(this.value); recalc(); });
    } else if (s.type === 'check') {
      card.innerHTML = '<b class="tb-card-t">' + tbEsc(s.title) + '</b>' +
        s.items.map(function(it, k){
          return '<label class="tb-check"><input type="checkbox" data-ci="' + k + '"' + (checks[s.key][k] ? ' checked' : '') + '>' +
            '<span>' + tbEsc(it.label) + '</span><em>' + (it.w > 0 ? '+' : '') + it.w + '</em></label>';
        }).join('');
      tb$$('input[data-ci]', card).forEach(function(cb){
        cb.addEventListener('change', function(){ checks[s.key][Number(cb.getAttribute('data-ci'))] = cb.checked; recalc(); });
      });
    } else {
      var html = '<b class="tb-card-t">' + tbEsc(s.title) + '</b>';
      s.items.forEach(function(it, k){
        var opts = (s.key === 'phq9' || s.key === 'gad7') ? CL_FREQ_OPTS : (s.key === 'mmrc' ? CL_MMRC_OPTS : it.opts.map(function(o){ return o.t; }));
        html += '<div class="tb-field"><span class="tb-field-l">' + tbEsc(it.label) + '</span><select class="tool-input" data-ri="' + k + '"><option value="-1">选择 ▾</option>' +
          opts.map(function(o, oi){ return '<option value="' + oi + '"' + (radios[s.key][k] === oi ? ' selected' : '') + '>' + tbEsc(o) + '</option>'; }).join('') + '</select></div>';
      });
      card.innerHTML = html;
      tb$$('select[data-ri]', card).forEach(function(sel){
        sel.addEventListener('change', function(){ radios[s.key][Number(sel.getAttribute('data-ri'))] = Number(sel.value); recalc(); });
      });
    }
  }
  list.addEventListener('click', function(e){
    var b = e.target.closest('[data-cs]'); if (!b) return;
    sIdx = Number(b.getAttribute('data-cs'));
    tb$$('[data-cs]', list).forEach(function(x){ x.classList.toggle('on', x === b); });
    paintCard(); clearR(); recalc();
  });
  tb$('#clCopy').addEventListener('click', function(){
    if (!curResult) { tbToast('先选好再复制'); return; }
    tbCopy(CL_SCALES[sIdx].name + ' = ' + curResult.total + ' 分（' + curResult.level + '）');
  });
  paintCard(); recalc();
}

/* ============================================================
   4. 临床公式 clinFormula
   ============================================================ */
var CLF_CATS = [
  { key:'body', name:'体格代谢', items:[
    { key:'bmi', name:'BMI 体质指数', fields:[{k:'w',l:'体重',u:'kg'},{k:'h',l:'身高',u:'cm'}] },
    { key:'bsa', name:'体表面积 BSA', fields:[{k:'w',l:'体重',u:'kg'},{k:'h',l:'身高',u:'cm'}] },
    { key:'ibw', name:'理想体重 IBW', fields:[{k:'h',l:'身高',u:'cm'},{k:'sex',l:'性别',type:'select',opts:['男','女']}] },
    { key:'adjbw', name:'校正体重 AdjBW', fields:[{k:'h',l:'身高',u:'cm'},{k:'w',l:'实际体重',u:'kg'},{k:'sex',l:'性别',type:'select',opts:['男','女']}] }
  ]},
  { key:'renal', name:'肾功能', items:[
    { key:'crcl', name:'肌酐清除率 CrCl', fields:[{k:'age',l:'年龄',u:'岁'},{k:'w',l:'体重',u:'kg'},{k:'scr',l:'血肌酐',u:'μmol/L'},{k:'sex',l:'性别',type:'select',opts:['男','女']}] },
    { key:'egfr', name:'eGFR 肾小球滤过率', fields:[{k:'age',l:'年龄',u:'岁'},{k:'scr',l:'血肌酐',u:'μmol/L'},{k:'sex',l:'性别',type:'select',opts:['男','女']}] }
  ]},
  { key:'blood', name:'血气电解质', items:[
    { key:'ag', name:'阴离子间隙 AG', fields:[{k:'na',l:'血钠',u:'mmol/L'},{k:'cl',l:'血氯',u:'mmol/L'},{k:'hco3',l:'HCO₃⁻',u:'mmol/L'},{k:'alb',l:'白蛋白',u:'g/L',opt:true}] },
    { key:'osm', name:'血浆渗透压', fields:[{k:'na',l:'血钠',u:'mmol/L'},{k:'glu',l:'血糖',u:'mmol/L'},{k:'bun',l:'尿素',u:'mmol/L'}] },
    { key:'cna', name:'校正血钠（高血糖）', fields:[{k:'na',l:'实测血钠',u:'mmol/L'},{k:'glu',l:'血糖',u:'mmol/L'}] },
    { key:'pf', name:'氧合指数 P/F', fields:[{k:'pao2',l:'PaO₂',u:'mmHg'},{k:'fio2',l:'FiO₂',u:'%'}] },
    { key:'aa', name:'A-a 氧梯度', fields:[{k:'pao2',l:'PaO₂',u:'mmHg'},{k:'paco2',l:'PaCO₂',u:'mmHg'},{k:'fio2',l:'FiO₂',u:'%'},{k:'age',l:'年龄',u:'岁'}] }
  ]},
  { key:'cardio', name:'心血管', items:[
    { key:'map', name:'平均动脉压 MAP', fields:[{k:'sbp',l:'收缩压',u:'mmHg'},{k:'dbp',l:'舒张压',u:'mmHg'}] },
    { key:'shi', name:'休克指数', fields:[{k:'hr',l:'心率',u:'次/分'},{k:'sbp',l:'收缩压',u:'mmHg'}] },
    { key:'qtc', name:'QTc 校正 QT', fields:[{k:'qt',l:'QT 间期',u:'ms'},{k:'hr',l:'心率',u:'次/分'},{k:'sex',l:'性别',type:'select',opts:['男','女']}] }
  ]},
  { key:'conv', name:'单位换算', items:[
    { key:'c_scr', name:'肌酐', fields:[{k:'v',l:'数值'}], a:'mg/dL', b:'μmol/L', mul:88.4, note:'1 mg/dL = 88.4 μmol/L' },
    { key:'c_glu', name:'血糖', fields:[{k:'v',l:'数值'}], a:'mg/dL', b:'mmol/L', mul:1/18.016, note:'1 mmol/L = 18.016 mg/dL' },
    { key:'c_bil', name:'胆红素', fields:[{k:'v',l:'数值'}], a:'mg/dL', b:'μmol/L', mul:17.1, note:'1 mg/dL = 17.1 μmol/L' },
    { key:'c_chol', name:'总胆固醇', fields:[{k:'v',l:'数值'}], a:'mg/dL', b:'mmol/L', mul:1/38.67, note:'1 mmol/L = 38.67 mg/dL' },
    { key:'c_tg', name:'甘油三酯', fields:[{k:'v',l:'数值'}], a:'mg/dL', b:'mmol/L', mul:1/88.57, note:'1 mmol/L = 88.57 mg/dL' },
    { key:'c_hb', name:'血红蛋白', fields:[{k:'v',l:'数值'}], a:'g/dL', b:'g/L', mul:10, note:'1 g/dL = 10 g/L' }
  ]}
];
function clfIDEALBW(hCm, female){
  var inch = hCm / 2.54, over = inch - 60;
  return female ? 45.5 + 2.3 * over : 50 + 2.3 * over;
}
function clfGStage(v){
  if (v >= 90) return { g:'G1 正常或偏高', c:'ok' };
  if (v >= 60) return { g:'G2 轻度下降', c:'ok' };
  if (v >= 45) return { g:'G3a 轻中度下降', c:'warn' };
  if (v >= 30) return { g:'G3b 中重度下降', c:'warn' };
  if (v >= 15) return { g:'G4 重度下降', c:'bad' };
  return { g:'G5 肾衰竭期', c:'bad' };
}
function tbImplClinFormula(body){
  var catIdx = 0, fIdx = 0, dirIdx = 0;
  body.innerHTML =
    '<div class="tb-scales" id="clfCats"></div>' +
    '<div class="tb-scales" id="clfItems" style="margin-top:8px"></div>' +
    '<div class="tb-card" id="clfCard"></div>' +
    '<div class="tb-result" id="clfR" hidden></div>' +
    '<div class="tool-acts"><button type="button" class="ghost" id="clfCopy">复制结果</button></div>' +
    tbNote('结果仅供学习参考，临床决策以医生判断与检验报告为准。');
  var catsEl = tb$('#clfCats', body), itemsEl = tb$('#clfItems', body), card = tb$('#clfCard', body), res = tb$('#clfR', body);
  catsEl.innerHTML = CLF_CATS.map(function(c, i){ return '<button type="button" class="chip' + (i===0?' on':'') + '" data-clfc="' + i + '">' + tbEsc(c.name) + '</button>'; }).join('');
  function paintItems(){
    itemsEl.innerHTML = CLF_CATS[catIdx].items.map(function(f, i){ return '<button type="button" class="chip' + (i===fIdx?' on':'') + '" data-clfi="' + i + '">' + tbEsc(f.name) + '</button>'; }).join('');
  }
  var cur = { res:'', unit:'', grade:'', gcls:'', ref:'', extra:[], src:'' };
  function show(o){ cur = Object.assign({ res:'', unit:'', grade:'', gcls:'', ref:'', extra:[], src:'' }, o);
    res.hidden = false;
    res.innerHTML = '<div class="tb-result-top"><b>' + tbEsc(cur.res) + (cur.unit ? ' ' + tbEsc(cur.unit) : '') + '</b>' +
      (cur.grade ? '<span class="tb-tag ' + cur.gcls + '">' + tbEsc(cur.grade) + '</span>' : '') + '</div>' +
      (cur.ref ? '<div class="tb-sub">参考范围 ' + tbEsc(cur.ref) + '</div>' : '') +
      cur.extra.map(function(x){ return '<div class="tb-sub">· ' + tbEsc(x) + '</div>'; }).join('') +
      (cur.src ? '<div class="tb-sub">公式 · ' + tbEsc(cur.src) + '</div>' : '');
  }
  function clearR(){ cur = { res:'', unit:'', grade:'', gcls:'', ref:'', extra:[], src:'' }; res.hidden = true; res.innerHTML = ''; }
  function buildCard(){
    var f = CLF_CATS[catIdx].items[fIdx];
    var h = '<b class="tb-card-t">' + tbEsc(f.name) + '</b>';
    if (f.a) {
      h += tbSegHtml('clfd', [f.a + ' → ' + f.b, f.b + ' → ' + f.a], 0);
    }
    f.fields.forEach(function(fd){
      if (fd.type === 'select') {
        h += tbField(fd.l, tbSelect('clf_' + fd.k, fd.opts.map(function(o, i){ return { v:i, t:o }; }), 0));
      } else {
        h += tbField(fd.l + (fd.opt ? '（选填）' : ''), tbNum('clf_' + fd.k, '', '') + '<span class="tb-unit">' + (fd.u || '') + '</span>');
      }
    });
    card.innerHTML = h;
    if (f.a) {
      dirIdx = 0;
      tbBindSeg(card, 'clfd', function(i){ dirIdx = i; calc(); });
    }
    f.fields.forEach(function(fd){
      var el = tb$('#clf_' + fd.k, card);
      if (el) el.addEventListener('input', calc);
      if (el && el.tagName === 'SELECT') el.addEventListener('change', calc);
    });
    clearR(); calc();
  }
  function val(k){ var el = tb$('#clf_' + k); return el ? el.value : ''; }
  function num(k){ var x = parseFloat(val(k)); return isFinite(x) ? x : NaN; }
  function calc(){
    var f = CLF_CATS[catIdx].items[fIdx];
    var sexEl = tb$('#clf_sex'); var sex = (sexEl && Number(sexEl.value) === 1) ? '女' : '男';
    var female = (sex === '女');
    if (f.a) {
      var v0 = num('v');
      if (!(v0 > 0)) { clearR(); return; }
      var out = dirIdx === 0 ? v0 * f.mul : v0 / f.mul;
      var fromU = dirIdx === 0 ? f.a : f.b, toU = dirIdx === 0 ? f.b : f.a;
      var outTxt = out >= 100 ? out.toFixed(0) : out.toFixed(out >= 10 ? 1 : 2);
      show({ res: outTxt, unit: toU, ref: f.note, extra: [v0 + ' ' + fromU + ' = ' + outTxt + ' ' + toU], src:'临床检验单位换算系数' });
      return;
    }
    var k = f.key;
    if (k === 'bmi') {
      var w = num('w'), h = num('h');
      if (!(w > 0) || !(h > 0)) { clearR(); return; }
      var bmi = w / Math.pow(h / 100, 2), g, gc;
      if (bmi < 18.5) { g = '偏瘦'; gc = 'warn'; }
      else if (bmi < 24) { g = '正常范围'; gc = 'ok'; }
      else if (bmi < 28) { g = '超重'; gc = 'warn'; }
      else { g = '肥胖'; gc = 'bad'; }
      var lo = 18.5 * Math.pow(h / 100, 2), hi = 23.9 * Math.pow(h / 100, 2);
      show({ res: bmi.toFixed(1), unit:'kg/m²', grade:g, gcls:gc, ref:'18.5 ~ 23.9 kg/m²（中国成人）',
        extra:['该身高对应理想体重 ' + lo.toFixed(1) + ' ~ ' + hi.toFixed(1) + ' kg'], src:'中国成人超重与肥胖症预防控制指南' });
    } else if (k === 'bsa') {
      var w2 = num('w'), h2 = num('h');
      if (!(w2 > 0) || !(h2 > 0)) { clearR(); return; }
      var du = 0.007184 * Math.pow(h2, 0.725) * Math.pow(w2, 0.434);
      var mos = Math.sqrt(h2 * w2 / 3600);
      show({ res: du.toFixed(3), unit:'m²', ref:'成人约 1.5 ~ 1.9 m²', extra:['Mosteller 公式：' + mos.toFixed(3) + ' m²'], src:'Du Bois & Du Bois(1916)；Mosteller(1987)' });
    } else if (k === 'ibw') {
      var h3 = num('h'); if (!(h3 > 0)) { clearR(); return; }
      var ibw = clfIDEALBW(h3, female);
      show({ res: ibw.toFixed(1), unit:'kg', ref:'基于 5 ft(152.4 cm) 起算的 Devine 法', extra:['性别 ' + sex + '；实际体重超此值 20% 以上建议改用「校正体重」'], src:'Devine 公式(1974)' });
    } else if (k === 'adjbw') {
      var h4 = num('h'), w4 = num('w');
      if (!(h4 > 0) || !(w4 > 0)) { clearR(); return; }
      var ibw2 = clfIDEALBW(h4, female), adj = ibw2 + 0.4 * (w4 - ibw2), useAdj = w4 > ibw2;
      show({ res: adj.toFixed(1), unit:'kg', grade: useAdj ? '肥胖者用药更适用' : '实际体重未超理想体重', gcls:'warn',
        ref:'AdjBW = IBW + 0.4 ×(实际 − IBW)',
        extra:['理想体重 ' + ibw2.toFixed(1) + ' kg；实际体重 ' + w4.toFixed(1) + ' kg', useAdj ? '用于氨基糖苷类等水溶性药物剂量估算' : '实际≤理想，按实际体重给药即可'],
        src:'校正体重法（肥胖患者剂量调整）' });
    } else if (k === 'crcl') {
      var age = num('age'), w5 = num('w'), scr = num('scr');
      if (!(age > 0) || !(w5 > 0) || !(scr > 0)) { clearR(); return; }
      var scrMg = scr / 88.4;
      var crcl = (140 - age) * w5 / (72 * scrMg) * (female ? 0.85 : 1);
      var st = clfGStage(crcl);
      show({ res: crcl.toFixed(1), unit:'mL/min', grade:st.g, gcls:st.c, ref:'≥90 mL/min 正常',
        extra:['药物剂量调整常以此为参考；肥胖者建议将体重换成校正体重'], src:'Cockcroft-Gault 公式(1976)' });
    } else if (k === 'egfr') {
      var age2 = num('age'), scr2 = num('scr');
      if (!(age2 > 0) || !(scr2 > 0)) { clearR(); return; }
      var s = scr2 / 88.4, egfr;
      if (!female) egfr = 142 * Math.pow(Math.min(s / 0.9, 1), -0.302) * Math.pow(Math.max(s / 0.9, 1), -1.2) * Math.pow(0.9938, age2);
      else egfr = 142 * Math.pow(Math.min(s / 0.7, 1), -0.241) * Math.pow(Math.max(s / 0.7, 1), -1.2) * Math.pow(0.9938, age2) * 1.012;
      var st2 = clfGStage(egfr);
      show({ res: egfr.toFixed(1), unit:'mL/min/1.73m²', grade:st2.g, gcls:st2.c, ref:'≥90 正常（KDIGO 分期）',
        extra:['分期：G1≥90 · G2 60~89 · G3a 45~59 · G3b 30~44 · G4 15~29 · G5<15'], src:'CKD-EPI 2021（不含种族项）' });
    } else if (k === 'ag') {
      var na = num('na'), cl = num('cl'), hco3 = num('hco3'), alb = num('alb');
      if (!(na > 0) || !(cl > 0) || !(hco3 > 0)) { clearR(); return; }
      var ag = na - (cl + hco3), ex = [], resAg = ag;
      if (alb > 0) { resAg = ag + 2.5 * (40 - alb) / 10; ex.push('实测 AG ' + ag.toFixed(1) + ' mmol/L；白蛋白 ' + alb + ' g/L'); ex.push('白蛋白校正后 AG ' + resAg.toFixed(1) + ' mmol/L（低白蛋白会低估 AG）'); }
      else ex.push('未填白蛋白，按白蛋白 40 g/L 估算；若低白蛋白需上调');
      var ga, gca;
      if (resAg > 16) { ga = '高 AG 代谢性酸中毒'; gca = 'bad'; }
      else if (resAg < 8) { ga = '偏低'; gca = 'warn'; }
      else { ga = '正常范围'; gca = 'ok'; }
      ex.push('>16 常见于乳酸/酮酸/尿毒症/中毒/水杨酸；可结合 ΔAG/ΔHCO₃⁻ 判断混合型');
      show({ res: resAg.toFixed(1), unit:'mmol/L', grade:ga, gcls:gca, ref:'8 ~ 16 mmol/L（白蛋白 40 g/L 时）', extra:ex, src:'AG = Na⁺ −(Cl⁻ + HCO₃⁻)；白蛋白每降 1 g/dL 加 2.5 mmol/L' });
    } else if (k === 'osm') {
      var na2 = num('na'), glu = num('glu'), bun = num('bun');
      if (!(na2 > 0) || !(glu > 0) || !(bun > 0)) { clearR(); return; }
      var osm = 2 * na2 + glu + bun, go, gco;
      if (osm < 275) { go = '偏低（低渗）'; gco = 'warn'; }
      else if (osm <= 295) { go = '正常范围'; gco = 'ok'; }
      else { go = osm > 320 ? '显著高渗，警惕 HHS' : '偏高'; gco = osm > 320 ? 'bad' : 'warn'; }
      show({ res: osm.toFixed(0), unit:'mOsm/kg', grade:go, gcls:gco, ref:'275 ~ 295 mOsm/kg',
        extra:['若手里是 BUN(mg/dL)，先除以 2.8 得 mmol/L 再代入'], src:'2×Na⁺ + 血糖 + 尿素（均 mmol/L）' });
    } else if (k === 'cna') {
      var na3 = num('na'), glu2 = num('glu');
      if (!(na3 > 0) || !(glu2 > 0)) { clearR(); return; }
      var gmg = glu2 * 18.016, cna = na3 + 0.016 * (gmg - 100), cnaH = na3 + 0.024 * (gmg - 100);
      show({ res: cna.toFixed(1), unit:'mmol/L', grade:'高血糖相关假性低钠', gcls:'warn', ref:'血糖每升高 100 mg/dL，血钠校正 +1.6~2.4 mmol/L',
        extra:['实测血钠 ' + na3 + ' mmol/L；血糖 ' + glu2 + ' mmol/L（' + gmg.toFixed(0) + ' mg/dL）',
          'Katz 法 +' + (cna - na3).toFixed(1) + ' → ' + cna.toFixed(1) + '；Hillier 法 +' + (cnaH - na3).toFixed(1) + ' → ' + cnaH.toFixed(1)],
        src:'Katz(1973) / Hillier(1999) 校正公式' });
    } else if (k === 'pf') {
      var pao2 = num('pao2'), fio2 = num('fio2');
      if (!(pao2 > 0) || !(fio2 > 0)) { clearR(); return; }
      var pf = pao2 / (fio2 / 100), gp, gcp;
      if (pf >= 400) { gp = '正常'; gcp = 'ok'; }
      else if (pf >= 300) { gp = '轻度受损'; gcp = 'warn'; }
      else if (pf >= 200) { gp = '轻度 ARDS 范围'; gcp = 'warn'; }
      else if (pf >= 100) { gp = '中度 ARDS 范围'; gcp = 'bad'; }
      else { gp = '重度 ARDS 范围'; gcp = 'bad'; }
      show({ res: pf.toFixed(0), unit:'mmHg', grade:gp, gcls:gcp, ref:'≥400 正常；<300 提示氧合障碍',
        extra:['Berlin 分级：轻 200~300 · 中 100~200 · 重 <100（需 PEEP ≥5 cmH₂O）'], src:'P/F = PaO₂ ÷ FiO₂' });
    } else if (k === 'aa') {
      var pao2b = num('pao2'), paco2 = num('paco2'), fio2b = num('fio2'), age4 = num('age');
      if (!(pao2b > 0) || !(paco2 > 0) || !(fio2b > 0)) { clearR(); return; }
      var pao2Alv = fio2b / 100 * (760 - 47) - paco2 / 0.8;
      var aa = pao2Alv - pao2b;
      var expct = age4 > 0 ? age4 / 4 + 4 : NaN;
      var gaa = '正常范围', gcaa = 'ok';
      if (isFinite(expct) && aa > expct) { gaa = '高于预计值'; gcaa = 'warn'; }
      if (aa < 0) { gaa = '结果异常，请复核输入'; gcaa = 'bad'; }
      show({ res: aa.toFixed(0), unit:'mmHg', grade:gaa, gcls:gcaa, ref:'预计值 ≈ 年龄/4 + 4 mmHg',
        extra:['肺泡氧分压 PAO₂ ' + pao2Alv.toFixed(0) + ' mmHg' + (isFinite(expct) ? '；预计 A-a ' + expct.toFixed(0) + ' mmHg' : ''),
          '增大提示 V/Q 失衡、弥散障碍或分流'],
        src:'PAO₂ = FiO₂×(760 − 47) − PaCO₂/0.8' });
    } else if (k === 'map') {
      var sbp = num('sbp'), dbp = num('dbp');
      if (!(sbp > 0) || !(dbp > 0)) { clearR(); return; }
      var map = (sbp + 2 * dbp) / 3;
      show({ res: map.toFixed(0), unit:'mmHg', grade: map >= 65 ? '≥65，灌注可维持' : '<65，灌注不足', gcls: map >= 65 ? 'ok' : 'bad',
        ref:'≥65 mmHg（一般组织灌注目标）', extra:[], src:'MAP =(SBP + 2×DBP)/3' });
    } else if (k === 'shi') {
      var hr = num('hr'), sbp2 = num('sbp');
      if (!(hr > 0) || !(sbp2 > 0)) { clearR(); return; }
      var shi = hr / sbp2, gs, gcs;
      if (shi <= 0.5) { gs = '正常范围'; gcs = 'ok'; }
      else if (shi < 0.9) { gs = '轻度升高，动态观察'; gcs = 'warn'; }
      else if (shi < 1) { gs = '接近 1，警惕'; gcs = 'warn'; }
      else { gs = '≥1，可能休克/失血，紧急评估'; gcs = 'bad'; }
      show({ res: shi.toFixed(2), unit:'', grade:gs, gcls:gcs, ref:'0.5 ~ 0.7 正常',
        extra:['同时关注血压、意识、尿量与皮肤灌注'], src:'休克指数 = HR ÷ SBP' });
    } else if (k === 'qtc') {
      var qt = num('qt'), hr2 = num('hr');
      if (!(qt > 0) || !(hr2 > 0)) { clearR(); return; }
      var rr = 60 / hr2;
      var bazett = qt / Math.sqrt(rr), fridericia = qt / Math.pow(rr, 1 / 3);
      var lim = female ? 460 : 450, gq, gcq;
      if (bazett >= 500) { gq = '显著延长，高危'; gcq = 'bad'; }
      else if (bazett >= lim) { gq = '延长'; gcq = 'warn'; }
      else { gq = '正常范围'; gcq = 'ok'; }
      show({ res: bazett.toFixed(0), unit:'ms', grade:gq, gcls:gcq, ref:'男 <450 ms；女 <460 ms；≥500 高危',
        extra:['Fridericia 校正：' + fridericia.toFixed(0) + ' ms（心率快时 Bazett 易高估）'], src:'Bazett = QT/√RR；Fridericia = QT/RR^(1/3)' });
    }
  }
  catsEl.addEventListener('click', function(e){
    var b = e.target.closest('[data-clfc]'); if (!b) return;
    catIdx = Number(b.getAttribute('data-clfc')); fIdx = 0;
    tb$$('[data-clfc]', catsEl).forEach(function(x){ x.classList.toggle('on', x === b); });
    paintItems(); buildCard();
  });
  itemsEl.addEventListener('click', function(e){
    var b = e.target.closest('[data-clfi]'); if (!b) return;
    fIdx = Number(b.getAttribute('data-clfi'));
    tb$$('[data-clfi]', itemsEl).forEach(function(x){ x.classList.toggle('on', x === b); });
    buildCard();
  });
  tb$('#clfCopy').addEventListener('click', function(){
    if (!cur.res) { tbToast('先算出结果'); return; }
    var f = CLF_CATS[catIdx].items[fIdx];
    var txt = f.name + '：' + cur.res + (cur.unit ? ' ' + cur.unit : '') + (cur.grade ? '（' + cur.grade + '）' : '');
    tbCopy(txt);
  });
  paintItems(); buildCard();
}

/* ============================================================
   5. 统计计算器 sciStat
   ============================================================ */
function ssGammln(x){
  var cof = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  var j, y = x, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  var ser = 1.000000000190015;
  for (j = 0; j < 6; j++) ser += cof[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function ssBetacf(a, b, x){
  var MAXIT = 200, EPS = 3e-9, FPMIN = 1e-300;
  var qab = a + b, qap = a + 1, qam = a - 1;
  var c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d; var h = d;
  for (var m = 1; m <= MAXIT; m++) {
    var m2 = 2 * m;
    var aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; var del = d * c; h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
function ssBetai(a, b, x){
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  var bt = Math.exp(ssGammln(a + b) - ssGammln(a) - ssGammln(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * ssBetacf(a, b, x) / a : 1 - bt * ssBetacf(b, a, 1 - x) / b;
}
function ssGcf(a, x){
  var FPMIN = 1e-300, b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
  for (var i = 1; i <= 300; i++) {
    var an = -i * (i - a); b += 2; d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; var del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-10) break;
  }
  return Math.exp(-x + a * Math.log(x) - ssGammln(a)) * h;
}
function ssChi2p(x, df){ if (x <= 0) return 1; return ssGcf(df / 2, x / 2); }
function ssTTwoTailP(t, df){ if (df <= 0) return NaN; var x = df / (df + t * t); return ssBetai(df / 2, 0.5, x); }
function ssErf(x){
  var s = x < 0 ? -1 : 1; x = Math.abs(x);
  var t = 1 / (1 + 0.3275911 * x);
  var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
function ssNormSf(z){ return 0.5 * (1 - ssErf(z / Math.SQRT2)); }
function ssParseNums(s){
  var arr = String(s || '').trim().split(/[\s,;，；]+/).filter(function(x){ return x !== ''; });
  var out = [];
  for (var i = 0; i < arr.length; i++) { var v = parseFloat(arr[i]); if (isFinite(v)) out.push(v); }
  return out;
}
function ssMean(a){ var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
function ssVarS(a){ var m = ssMean(a), s = 0; for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m); return s / (a.length - 1); }
function ssQuantile(sorted, p){
  var n = sorted.length; if (n === 1) return sorted[0];
  var idx = (n - 1) * p, lo = Math.floor(idx), frac = idx - lo;
  return sorted[lo] + frac * (sorted[Math.min(lo + 1, n - 1)] - sorted[lo]);
}
function ssRankAvg(a){
  var idx = a.map(function(v, i){ return i; });
  idx.sort(function(i, j){ return a[i] - a[j]; });
  var ranks = new Array(a.length), i = 0;
  while (i < idx.length) {
    var j = i;
    while (j + 1 < idx.length && a[idx[j + 1]] === a[idx[i]]) j++;
    var r = (i + j) / 2 + 1;
    for (var k = i; k <= j; k++) ranks[idx[k]] = r;
    i = j + 1;
  }
  return ranks;
}
function ssPearson(xs, ys){
  var n = xs.length, mx = ssMean(xs), my = ssMean(ys), sxy = 0, sxx = 0, syy = 0;
  for (var i = 0; i < n; i++) { var dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  if (sxx === 0 || syy === 0) return NaN;
  return sxy / Math.sqrt(sxx * syy);
}
function ssCorrP(r, n){
  if (!isFinite(r) || n < 3) return NaN;
  var r2 = r * r; if (r2 >= 1) return 0;
  var t = r * Math.sqrt((n - 2) / (1 - r2));
  return ssTTwoTailP(t, n - 2);
}
function ssFmtP(p){ return isFinite(p) ? (p < 0.0001 ? '< 0.0001' : p.toFixed(4)) : '—'; }
function ssMannWhitney(a, b){
  var n1 = a.length, n2 = b.length, N = n1 + n2, all = a.concat(b), r = ssRankAvg(all), R1 = 0;
  for (var i = 0; i < n1; i++) R1 += r[i];
  var U1 = R1 - n1 * (n1 + 1) / 2, U = Math.min(U1, n1 * n2 - U1);
  var counts = {}, tieSum = 0;
  all.forEach(function(v){ counts[v] = (counts[v] || 0) + 1; });
  Object.keys(counts).forEach(function(v){ var t = counts[v]; if (t > 1) tieSum += t * t * t - t; });
  var mu = n1 * n2 / 2, sigma2 = n1 * n2 / 12 * ((N + 1) - tieSum / (N * (N - 1)));
  if (sigma2 <= 0) return { U:U, z:NaN, p:NaN };
  var z = (U - mu + 0.5) / Math.sqrt(sigma2);
  return { U:U, z:z, p: 2 * ssNormSf(Math.abs(z)) };
}
function ssWilcoxon(diffs){
  var d = diffs.filter(function(x){ return x !== 0; }), n = d.length;
  if (n < 1) return { W:NaN, p:NaN, n:0 };
  var r = ssRankAvg(d.map(Math.abs)), Wp = 0;
  for (var i = 0; i < n; i++) if (d[i] > 0) Wp += r[i];
  var counts = {}, tieSum = 0, abs = d.map(Math.abs);
  abs.forEach(function(v){ counts[v] = (counts[v] || 0) + 1; });
  Object.keys(counts).forEach(function(v){ var t = counts[v]; if (t > 1) tieSum += t * t * t - t; });
  var mu = n * (n + 1) / 4, sigma2 = n * (n + 1) * (2 * n + 1) / 24 - tieSum / 48;
  if (sigma2 <= 0) return { W:Wp, p:NaN, n:n };
  var z = (Wp - mu) / Math.sqrt(sigma2);
  return { W:Wp, z:z, p: 2 * ssNormSf(Math.abs(z)), n:n };
}
function ssFisher2x2(a, b, c, d){
  var n = a + b + c + d, r1 = a + b, c1 = a + c;
  function lf(x){ return ssGammln(x + 1); }
  function prob(aa){
    var bb = r1 - aa, cc = c1 - aa, dd = n - r1 - c1 + aa;
    if (aa < 0 || bb < 0 || cc < 0 || dd < 0) return -1;
    return Math.exp(lf(r1) + lf(n - r1) + lf(c1) + lf(n - c1) - lf(n) - lf(aa) - lf(bb) - lf(cc) - lf(dd));
  }
  var pObs = prob(a); if (pObs < 0) return NaN;
  var sum = 0;
  for (var aa = 0; aa <= n; aa++) { var p = prob(aa); if (p >= 0 && p <= pObs + 1e-12) sum += p; }
  return Math.min(1, sum);
}
function tbImplSciStat(body){
  var tabs = ['描述统计','t 检验','卡方·OR·RR','相关·回归','信度 α','样本量'];
  body.innerHTML =
    '<div class="tb-tabs" id="ssTabs">' + tabs.map(function(t, i){ return '<button type="button" class="' + (i===0?'on':'') + '" data-sst="' + i + '">' + tbEsc(t) + '</button>'; }).join('') + '</div>' +
    '<div id="ssPane"></div>' +
    '<div class="tool-acts"><button type="button" class="ghost" id="ssCopy">复制结果</button></div>' +
    tbNote('计算与 p 值在本机数值求解，不上传任何数据。结果供学习预分析参考，正式统计请以 SPSS/R 等专业软件为准。');
  var pane = tb$('#ssPane', body), tab = 0, lastText = '';
  function paint(){
    if (tab === 0) {
      pane.innerHTML = '<div class="tb-card"><b class="tb-card-t">描述统计</b>' +
        tbField('数据（空格、逗号或换行分隔）', tbArea('ssD', '如：12 15 18 21 17', '', 5, 4000)) +
        '<div class="tb-result" id="ssR" hidden></div></div>';
      var calc = function(){
        var a = ssParseNums(tb$('#ssD').value), r = tb$('#ssR');
        if (a.length < 2) { r.hidden = true; lastText = ''; return; }
        var n = a.length, m = ssMean(a), sd = Math.sqrt(ssVarS(a)),
            sorted = a.slice().sort(function(x, y){ return x - y; }),
            q1 = ssQuantile(sorted, 0.25), med = ssQuantile(sorted, 0.5), q3 = ssQuantile(sorted, 0.75);
        var lines = ['n = ' + n, '均值 = ' + m.toFixed(4) + '，标准差 = ' + sd.toFixed(4),
          '标准误 SE = ' + (sd / Math.sqrt(n)).toFixed(4),
          '中位数 = ' + med.toFixed(4) + '，IQR = ' + q1.toFixed(4) + ' ~ ' + q3.toFixed(4),
          '最小 = ' + sorted[0].toFixed(4) + '，最大 = ' + sorted[n - 1].toFixed(4),
          '变异系数 CV = ' + (m !== 0 ? (sd / Math.abs(m) * 100).toFixed(2) + '%' : '—')];
        lastText = lines.join('；');
        r.hidden = false; r.innerHTML = lines.map(function(x){ return '<div class="tb-sub">' + tbEsc(x) + '</div>'; }).join('');
      };
      tb$('#ssD').addEventListener('input', calc);
      calc();
    } else if (tab === 1) {
      pane.innerHTML = '<div class="tb-card"><b class="tb-card-t">t 检验</b>' +
        tbSegHtml('ssm', ['独立样本','配对样本','单样本'], 0) +
        '<div id="ssTBox"></div><div class="tb-result" id="ssR" hidden></div><div class="tb-result" id="ssR2" hidden></div></div>';
      var mode = 0;
      var paintT = function(){
        var box = tb$('#ssTBox');
        if (mode === 0) box.innerHTML = tbField('A 组数据', tbArea('ssTA', '空格/逗号/换行分隔', '', 4, 4000)) + tbField('B 组数据', tbArea('ssTB', '空格/逗号/换行分隔', '', 4, 4000));
        else if (mode === 1) box.innerHTML = tbField('配对 A（前后对照，用逗号或换行）', tbArea('ssTA', '', '', 3, 4000)) + tbField('配对 B（与 A 等长）', tbArea('ssTB', '', '', 3, 4000));
        else box.innerHTML = tbField('样本数据', tbArea('ssTO', '空格/逗号/换行分隔', '', 4, 4000)) + tbField('比较的均值 μ₀', tbNum('ssMu', '默认 0', '0'));
        tb$$('textarea,input', box).forEach(function(el){ el.addEventListener('input', calcT); });
        calcT();
      };
      var calcT = function(){
        var r = tb$('#ssR'), r2 = tb$('#ssR2');
        r.hidden = true; r2.hidden = true; lastText = '';
        if (mode === 0) {
          var a = ssParseNums(tb$('#ssTA').value), b = ssParseNums(tb$('#ssTB').value);
          if (a.length < 2 || b.length < 2) return;
          var n1 = a.length, n2 = b.length, v1 = ssVarS(a), v2 = ssVarS(b);
          if (v1 === 0 && v2 === 0) { r.hidden = false; r.innerHTML = '<div class="tb-sub">两组数据均无变异，无法检验</div>'; return; }
          var se = Math.sqrt(v1 / n1 + v2 / n2);
          var t = se > 0 ? (ssMean(a) - ssMean(b)) / se : NaN;
          var df = se > 0 ? Math.pow(v1 / n1 + v2 / n2, 2) / (Math.pow(v1 / n1, 2) / (n1 - 1) + Math.pow(v2 / n2, 2) / (n2 - 1)) : NaN;
          var p = ssTTwoTailP(t, df);
          var lines = ['Welch t = ' + t.toFixed(4) + '，df = ' + df.toFixed(2) + '，双侧 p = ' + ssFmtP(p),
            '结论：' + (p < 0.05 ? '两组差异有统计学意义（p < 0.05）' : '按 α=0.05 未见统计学差异')];
          var sp = Math.sqrt(((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2));
          var tp = (ssMean(a) - ssMean(b)) / (sp * Math.sqrt(1 / n1 + 1 / n2));
          var pp = ssTTwoTailP(tp, n1 + n2 - 2);
          var mw = ssMannWhitney(a, b);
          lastText = lines.join('；');
          r.hidden = false; r.innerHTML = lines.map(function(x){ return '<div class="tb-sub">' + tbEsc(x) + '</div>'; }).join('');
          r2.hidden = false;
          r2.innerHTML = '<div class="tb-sub">合并方差 t = ' + tp.toFixed(4) + '，df = ' + (n1 + n2 - 2) + '，p = ' + ssFmtP(pp) + '</div>' +
            '<div class="tb-sub">Mann-Whitney U = ' + mw.U + '，Z = ' + (isFinite(mw.z) ? mw.z.toFixed(3) : '—') + '，p = ' + ssFmtP(mw.p) + '</div>';
        } else if (mode === 1) {
          var a2 = ssParseNums(tb$('#ssTA').value), b2 = ssParseNums(tb$('#ssTB').value);
          if (a2.length < 2 || b2.length < 2) return;
          if (a2.length !== b2.length) { r.hidden = false; r.innerHTML = '<div class="tb-sub">配对样本要求两组数量相同（当前 ' + a2.length + ' 与 ' + b2.length + '）</div>'; return; }
          var diffs = a2.map(function(x, i){ return x - b2[i]; });
          var md = ssMean(diffs), sdDiff = Math.sqrt(ssVarS(diffs));
          if (sdDiff === 0) { r.hidden = false; r.innerHTML = '<div class="tb-sub">差值无变异，无法检验</div>'; return; }
          var tt = md / (sdDiff / Math.sqrt(diffs.length)), dfp = diffs.length - 1, pp2 = ssTTwoTailP(tt, dfp);
          var wx = ssWilcoxon(diffs);
          var l2 = ['配对 t = ' + tt.toFixed(4) + '，df = ' + dfp + '，双侧 p = ' + ssFmtP(pp2),
            '平均差值 = ' + md.toFixed(4) + '，差值 SD = ' + sdDiff.toFixed(4)];
          lastText = l2.join('；');
          r.hidden = false; r.innerHTML = l2.map(function(x){ return '<div class="tb-sub">' + tbEsc(x) + '</div>'; }).join('');
          r2.hidden = false;
          r2.innerHTML = '<div class="tb-sub">Wilcoxon W = ' + (isFinite(wx.W) ? wx.W : '—') + '，p = ' + ssFmtP(wx.p) + '，有效对 n = ' + wx.n + '</div>';
        } else {
          var a3 = ssParseNums(tb$('#ssTO').value), mu = parseFloat(tb$('#ssMu').value || '0');
          if (a3.length < 2) return;
          var sd3 = Math.sqrt(ssVarS(a3));
          if (sd3 === 0) { r.hidden = false; r.innerHTML = '<div class="tb-sub">数据无变异，无法检验</div>'; return; }
          var diff = ssMean(a3) - (isFinite(mu) ? mu : 0), t3 = diff / (sd3 / Math.sqrt(a3.length));
          var p3 = ssTTwoTailP(t3, a3.length - 1);
          var l3 = ['单样本 t = ' + t3.toFixed(4) + '，df = ' + (a3.length - 1) + '，双侧 p = ' + ssFmtP(p3),
            '差值 = ' + diff.toFixed(4) + '，95% CI = ' + (diff - 1.96 * sd3 / Math.sqrt(a3.length)).toFixed(4) + ' ~ ' + (diff + 1.96 * sd3 / Math.sqrt(a3.length)).toFixed(4)];
          lastText = l3.join('；');
          r.hidden = false; r.innerHTML = l3.map(function(x){ return '<div class="tb-sub">' + tbEsc(x) + '</div>'; }).join('');
        }
      };
      tbBindSeg(pane, 'ssm', function(i){ mode = i; paintT(); });
      paintT();
      // 注意：tbBindSeg 会重置 .tb-seg 的 .on 状态
    } else if (tab === 2) {
      pane.innerHTML = '<div class="tb-card"><b class="tb-card-t">卡方 · OR · RR（2×2 四格表）</b>' +
        tbRow(tbField('组1 · 阳性 a', tbNum('ssA', '')) + tbField('组1 · 阴性 b', tbNum('ssB', ''))) +
        tbRow(tbField('组2 · 阳性 c', tbNum('ssC', '')) + tbField('组2 · 阴性 d', tbNum('ssD', ''))) +
        '<div class="tb-result" id="ssR" hidden></div></div>' +
        tbNote('行列：第一行为暴露/试验组，第一列为结局事件。');
      var calc2 = function(){
        var a = parseFloat(tb$('#ssA').value), b = parseFloat(tb$('#ssB').value), c = parseFloat(tb$('#ssC').value), d = parseFloat(tb$('#ssD').value);
        var r = tb$('#ssR');
        if (!(a >= 0) || !(b >= 0) || !(c >= 0) || !(d >= 0)) { r.hidden = true; lastText = ''; return; }
        var n = a + b + c + d;
        var r1 = a + b, r2 = c + d, c1 = a + c, c2 = b + d;
        if (r1 === 0 || r2 === 0 || c1 === 0 || c2 === 0) { r.hidden = false; r.innerHTML = '<div class="tb-sub">存在零边际，无法计算</div>'; lastText = ''; return; }
        var e11 = r1 * c1 / n, e12 = r1 * c2 / n, e21 = r2 * c1 / n, e22 = r2 * c2 / n;
        var chi = Math.pow(a - e11, 2) / e11 + Math.pow(b - e12, 2) / e12 + Math.pow(c - e21, 2) / e21 + Math.pow(d - e22, 2) / e22;
        var yates = Math.pow(Math.abs(a - e11) - 0.5, 2) / e11 + Math.pow(Math.abs(b - e12) - 0.5, 2) / e12 + Math.pow(Math.abs(c - e21) - 0.5, 2) / e21 + Math.pow(Math.abs(d - e22) - 0.5, 2) / e22;
        var pChi = ssChi2p(chi, 1), pYates = ssChi2p(yates, 1), pFisher = ssFisher2x2(a, b, c, d);
        var lines = ['Pearson χ² = ' + chi.toFixed(4) + '，p = ' + ssFmtP(pChi),
          'Yates 校正 χ² = ' + yates.toFixed(4) + '，p = ' + ssFmtP(pYates),
          'Fisher 精确检验双侧 p = ' + ssFmtP(pFisher)];
        var minE = Math.min(e11, e12, e21, e22);
        if (minE < 5) lines.push('（最小期望频数 ' + minE.toFixed(2) + ' < 5，建议以 Fisher 精确检验为准）');
        if (a > 0 && b > 0 && c > 0 && d > 0) {
          var or = (a * d) / (b * c), rr = (a / (a + b)) / (c / (c + d));
          var seOR = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
          var seRR = Math.sqrt(b / (a * (a + b)) + d / (c * (c + d)));
          lines.push('OR = ' + or.toFixed(4) + '（95%CI ' + Math.exp(Math.log(or) - 1.96 * seOR).toFixed(3) + ' ~ ' + Math.exp(Math.log(or) + 1.96 * seOR).toFixed(3) + '）');
          lines.push('RR = ' + rr.toFixed(4) + '（95%CI ' + Math.exp(Math.log(rr) - 1.96 * seRR).toFixed(3) + ' ~ ' + Math.exp(Math.log(rr) + 1.96 * seRR).toFixed(3) + '）');
        }
        lastText = lines.join('；');
        r.hidden = false; r.innerHTML = lines.map(function(x){ return '<div class="tb-sub">' + tbEsc(x) + '</div>'; }).join('');
      };
      ['ssA','ssB','ssC','ssD'].forEach(function(id){ tb$('#' + id).addEventListener('input', calc2); });
      calc2();
    } else if (tab === 3) {
      pane.innerHTML = '<div class="tb-card"><b class="tb-card-t">相关与线性回归</b>' +
        tbRow(tbField('X 数据', tbArea('ssX', '与 Y 等长', '', 4, 4000)) + tbField('Y 数据', tbArea('ssY', '与 X 等长', '', 4, 4000))) +
        '<div class="tb-result" id="ssR" hidden></div></div>';
      var calc3 = function(){
        var xs = ssParseNums(tb$('#ssX').value), ys = ssParseNums(tb$('#ssY').value), r = tb$('#ssR');
        if (xs.length < 3 || ys.length < 3) { r.hidden = true; lastText = ''; return; }
        if (xs.length !== ys.length) { r.hidden = false; r.innerHTML = '<div class="tb-sub">两组数据个数不一致（X 有 ' + xs.length + ' 个，Y 有 ' + ys.length + ' 个），请成对输入</div>'; lastText=''; return; }
        var pr = ssPearson(xs, ys), pp = ssCorrP(pr, xs.length);
        var rx = ssRankAvg(xs), ry = ssRankAvg(ys), sr = ssPearson(rx, ry), sp = ssCorrP(sr, xs.length);
        var mx = ssMean(xs), my = ssMean(ys), sxx = 0, sxy = 0;
        xs.forEach(function(x, i){ sxx += (x - mx) * (x - mx); sxy += (x - mx) * (ys[i] - my); });
        var slope = sxy / sxx, inter = my - slope * mx, r2 = pr * pr;
        var lines = ['Pearson r = ' + pr.toFixed(4) + '，p = ' + ssFmtP(pp),
          'Spearman rs = ' + sr.toFixed(4) + '，p = ' + ssFmtP(sp),
          '线性回归：y = ' + inter.toFixed(4) + ' + ' + slope.toFixed(4) + ' x；R² = ' + r2.toFixed(4)];
        lastText = lines.join('；');
        r.hidden = false; r.innerHTML = lines.map(function(x){ return '<div class="tb-sub">' + tbEsc(x) + '</div>'; }).join('');
      };
      ['ssX','ssY'].forEach(function(id){ tb$('#' + id).addEventListener('input', calc3); });
      calc3();
    } else if (tab === 4) {
      pane.innerHTML = '<div class="tb-card"><b class="tb-card-t">信度 α（Cronbach）</b>' +
        tbField('每行一份问卷，用逗号分隔各题得分', tbArea('ssAlpha', '如：\n3,4,5,4\n2,3,4,3\n4,4,5,5', '', 5, 4000)) +
        '<div class="tb-result" id="ssR" hidden></div></div>';
      var calc4 = function(){
        var rows = String(tb$('#ssAlpha').value || '').split(/\n+/).map(function(x){ return x.trim(); }).filter(Boolean);
        var r = tb$('#ssR');
        if (rows.length < 2) { r.hidden = true; lastText = ''; return; }
        var data = rows.map(function(row){ return ssParseNums(row); });
        var k = data[0].length;
        var same = data.every(function(x){ return x.length === k; });
        if (!same) { r.hidden = false; r.innerHTML = '<div class="tb-sub">每组条目数不一致（应为 ' + k + ' 个）</div>'; lastText=''; return; }
        if (k < 2 || data.length < 2) { r.hidden = false; r.innerHTML = '<div class="tb-sub">至少 3 份问卷 × 2 题</div>'; lastText=''; return; }
        var itemVar = 0;
        for (var j = 0; j < k; j++) { var col = data.map(function(row){ return row[j]; }); itemVar += ssVarS(col); }
        var totals = data.map(function(row){ return row.reduce(function(a, b){ return a + b; }, 0); });
        var totalVar = ssVarS(totals);
        if (totalVar === 0) { r.hidden = false; r.innerHTML = '<div class="tb-sub">总分无变异，无法计算</div>'; lastText=''; return; }
        var alpha = k / (k - 1) * (1 - itemVar / totalVar);
        var lv = alpha >= 0.9 ? '信度很好' : alpha >= 0.8 ? '较好' : alpha >= 0.7 ? '可接受' : alpha >= 0.6 ? '偏低' : '差';
        lastText = "Cronbach's α = " + alpha.toFixed(3) + '（' + data.length + ' 份 × ' + k + ' 题）· ' + lv;
        r.hidden = false; r.innerHTML = '<b>' + tbEsc(lastText) + '</b>';
      };
      tb$('#ssAlpha').addEventListener('input', calc4);
      calc4();
    } else {
      pane.innerHTML = '<div class="tb-card"><b class="tb-card-t">样本量估计</b>' +
        tbSegHtml('sss', ['比例(单组)','均值(两组)','比例(两组)','相关'], 0) +
        '<div id="ssSBox"></div><div class="tb-result" id="ssR" hidden></div></div>';
      var ms = 0;
      var paintS = function(){
        var box = tb$('#ssSBox');
        if (ms === 0) box.innerHTML = tbRow(tbField('置信水平', tbSelect('ssCI', ['90%（Z=1.645）','95%（Z=1.96）','99%（Z=2.576）'], 1)) + tbField('期望误差 e', tbNum('ssE', '如 5') + '<span class="tb-unit">%</span>')) +
          tbField('总体规模 N（选填）', tbNum('ssPop', '可不填'));
        else if (ms === 1) box.innerHTML = tbRow(tbField('标准差 σ', tbNum('ssSig', '如 10')) + tbField('希望检出的差值 δ', tbNum('ssDelta', '如 5'))) + tbField('把握度', tbSelect('ssPow', ['80%（Zβ=0.8416）','90%（Zβ=1.2816）'], 0));
        else if (ms === 2) box.innerHTML = tbRow(tbField('组1 比例 p1', tbNum('ssP1', '如 0.30')) + tbField('组2 比例 p2', tbNum('ssP2', '如 0.15'))) + tbField('把握度', tbSelect('ssPow', ['80%（Zβ=0.8416）','90%（Zβ=1.2816）'], 0));
        else box.innerHTML = tbRow(tbField('预期相关系数 r', tbNum('ssR0', '如 0.3'))) + tbField('把握度', tbSelect('ssPow', ['80%（Zβ=0.8416）','90%（Zβ=1.2816）'], 0));
        tb$$('input,select', box).forEach(function(el){ el.addEventListener('input', calcS5); el.addEventListener('change', calcS5); });
        calcS5();
      };
      var calcS5 = function(){
        var r = tb$('#ssR'), z = [1.645, 1.96, 2.576][Number((tb$('#ssCI') || {value:1}).value) || 1];
        var zb = (Number((tb$('#ssPow') || {value:0}).value) === 1) ? 1.2816 : 0.8416;
        var txt = '', note = '', n = NaN;
        if (ms === 0) {
          var e = parseFloat(tb$('#ssE').value) / 100;
          if (!(e > 0)) { r.hidden = true; lastText = ''; return; }
          var n0 = z * z * 0.25 / (e * e);
          var N = parseFloat(tb$('#ssPop').value);
          n = (N > 0) ? n0 / (1 + (n0 - 1) / N) : n0;
          note = '比例（单组）估计，p=0.5 最保守' + (N > 0 ? '，已做有限总体校正' : '');
        } else if (ms === 1) {
          var sig = parseFloat(tb$('#ssSig').value), delta = parseFloat(tb$('#ssDelta').value);
          if (!(sig > 0) || !(delta > 0)) { r.hidden = true; lastText = ''; return; }
          n = 2 * Math.pow(1.96 + zb, 2) * sig * sig / (delta * delta);
          note = '两组均值比较的每组所需例数';
        } else if (ms === 2) {
          var p1 = parseFloat(tb$('#ssP1').value), p2 = parseFloat(tb$('#ssP2').value);
          if (!(p1 > 0) || !(p2 > 0) || p1 === p2) { r.hidden = true; lastText = ''; return; }
          n = Math.pow(1.96 + zb, 2) * (p1 * (1 - p1) + p2 * (1 - p2)) / Math.pow(p1 - p2, 2);
          note = '两组比例比较的每组所需例数';
        } else {
          var rr = parseFloat(tb$('#ssR0').value);
          if (!(rr > 0) || rr >= 1) { r.hidden = true; lastText = ''; return; }
          var zr = 0.5 * Math.log((1 + rr) / (1 - rr));
          n = Math.pow((1.96 + zb) / zr, 2) + 3;
          note = '相关分析的所需例数';
        }
        txt = '所需样本量 ≈ ' + Math.ceil(n) + ' 例' + (note ? '（' + note + '）' : '');
        lastText = txt;
        r.hidden = false; r.innerHTML = '<b>' + tbEsc(txt) + '</b>';
      };
      tbBindSeg(pane, 'sss', function(i){ ms = i; paintS(); });
      paintS();
    }
  }
  tb$$('#ssTabs button', body).forEach(function(b){
    b.addEventListener('click', function(){
      tab = Number(b.getAttribute('data-sst'));
      tb$$('#ssTabs button', body).forEach(function(x){ x.classList.toggle('on', x === b); });
      lastText = '';
      paint();
    });
  });
  tb$('#ssCopy').addEventListener('click', function(){ if (lastText) tbCopy(lastText); else tbToast('先算出结果'); });
  paint();
}

/* ============================================================
   6. 随机分组 randGroup
   ============================================================ */
function rgStrHash(s){
  var h = 2166136261 >>> 0;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function rgMulberry32(a){
  return function(){
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function rgShuffle(input, rand){
  var a = input.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rand() * (i + 1));
    var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}
function tbImplRandGroup(body){
  var MODES = ['完全随机','区组随机','分层随机'];
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">随机分组</b>' +
    tbSegHtml('rgm', MODES, 1) +
    tbField('名单（每行一个；分层模式每行「姓名,层别」）', tbArea('rgNames', '如：\n小鼠A1\n小鼠A2\n小鼠A3', '', 6, 4000)) +
    tbRow(tbField('分成几组', tbSelect('rgCount', ['2 组','3 组','4 组','5 组','6 组','7 组','8 组','9 组','10 组'], 1)) +
          tbField('区组倍数', tbSelect('rgK', ['2 倍组数','3 倍组数','4 倍组数'], 0))) +
    tbField('随机种子（留空自动生成）', tbText('rgSeed', '如 123456', '', 40)) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="rgGo">开始分组</button></div>' +
    '</div>' +
    '<div class="tb-result" id="rgR" hidden></div>' +
    '<div class="tool-acts"><button type="button" class="ghost" id="rgCopy">复制结果</button></div>' +
    tbNote('随机数在本机生成，不上传任何数据。正式研究如需可审计的随机方案，请使用专业随机化系统。');
  var mode = 1, lastText = '';
  var namesEl = tb$('#rgNames', body), seedEl = tb$('#rgSeed', body);
  function paintHint(){
    namesEl.placeholder = (mode === 2) ? '每行「姓名,层别」，如：\n张三,男\n李四,男\n王五,女\n赵六,女' : '如：\n小鼠A1\n小鼠A2\n小鼠A3\n小鼠B1';
    tb$('#rgK').parentNode.parentNode.style.display = (mode === 1) ? '' : 'none';
  }
  tbBindSeg(body, 'rgm', function(i){ mode = i; paintHint(); });
  paintHint();
  tb$('#rgGo').addEventListener('click', function(){
    var res = tb$('#rgR');
    var lines = String(namesEl.value || '').split(/\n+/).map(function(x){ return x.trim(); }).filter(Boolean);
    if (!lines.length) { tbToast('请先输入名单'); return; }
    var g = Number(tb$('#rgCount').value) + 2;
    var rawSeed = String(seedEl.value || '').trim();
    var autoSeed = !rawSeed;
    var seedStr = rawSeed || String(Date.now()).slice(-9);
    var rand = rgMulberry32(rgStrHash(seedStr));
    var buckets = [];
    for (var i = 0; i < g; i++) buckets.push([]);
    if (mode === 2) {
      var strata = {};
      for (var li = 0; li < lines.length; li++) {
        var parts = lines[li].split(/[,，\t;；]+/).map(function(x){ return x.trim(); });
        if (parts.length < 2) { tbToast('第 ' + (li + 1) + ' 行缺少层别，格式：姓名,层别'); return; }
        var st = parts[1];
        (strata[st] = strata[st] || []).push(parts[0]);
      }
      Object.keys(strata).forEach(function(st){
        var arr = rgShuffle(strata[st], rand);
        for (var k = 0; k < arr.length; k++) buckets[k % g].push(arr[k]);
      });
    } else {
      var arr2 = String(namesEl.value || '').split(/[\n,;，；]+/).map(function(x){ return x.trim(); }).filter(Boolean);
      if (arr2.length < g) { tbToast('人数不能少于组数'); return; }
      if (mode === 1) {
        var blockK = Number(tb$('#rgK').value) + 2;
        var blockSize = g * blockK;
        var idx = 0;
        for (var bi = 0; bi < arr2.length; bi += blockSize) {
          var block = rgShuffle(arr2.slice(bi, bi + blockSize), rand);
          for (var k2 = 0; k2 < block.length; k2++) buckets[(idx + k2) % g].push(block[k2]);
          idx = (idx + block.length) % g;
        }
      } else {
        var arr3 = rgShuffle(arr2, rand);
        for (var k3 = 0; k3 < arr3.length; k3++) buckets[k3 % g].push(arr3[k3]);
      }
    }
    var total = 0, summary = [], html = '';
    buckets.forEach(function(b, i){
      total += b.length;
      summary.push('第' + (i + 1) + '组 ' + b.length + ' 人');
      html += '<div class="tb-group-item"><b>第' + (i + 1) + '组（' + b.length + ' 人）</b><div class="tb-sub">' + tbEsc(b.join('、')) + '</div></div>';
    });
    var now = new Date();
    var dstr = now.getFullYear() + '-' + (now.getMonth() + 1 < 10 ? '0' : '') + (now.getMonth() + 1) + '-' + (now.getDate() < 10 ? '0' : '') + now.getDate() +
      ' ' + (now.getHours() < 10 ? '0' : '') + now.getHours() + ':' + (now.getMinutes() < 10 ? '0' : '') + now.getMinutes() + ':' + (now.getSeconds() < 10 ? '0' : '') + now.getSeconds();
    var seedText = MODES[mode] + ' · 随机种子 ' + seedStr + (autoSeed ? '（自动生成）' : '') + ' · ' + dstr + '。记下种子，填回「随机种子」可复现同一分组结果';
    lastText = buckets.map(function(b, i){ return '第' + (i + 1) + '组（' + b.length + '人）：' + b.join('、'); }).join('\n') + '\n\n' + seedText;
    res.hidden = false;
    res.innerHTML = '<b>' + tbEsc('共 ' + total + ' 人 · ' + summary.join(' ｜ ')) + '</b>' + html + '<div class="tb-sub">' + tbEsc(seedText) + '</div>';
  });
  tb$('#rgCopy').addEventListener('click', function(){ if (lastText) tbCopy(lastText); else tbToast('先分组再复制'); });
}

/* ============================================================
   7. 证件照换底 idPhoto
   ============================================================ */
var IDP_SIZES = [
  { key:'one', name:'一寸', sub:'25×35mm', w:295, h:413 },
  { key:'small', name:'小一寸', sub:'22×32mm', w:260, h:378 },
  { key:'two', name:'二寸', sub:'35×49mm', w:413, h:579 },
  { key:'big', name:'大一寸', sub:'33×48mm', w:390, h:567 }
];
var IDP_COLORS = [
  { name:'蓝底', hex:'#438EDB' }, { name:'红底', hex:'#FF0000' },
  { name:'白底', hex:'#FFFFFF' }, { name:'浅灰底', hex:'#D9D9D9' }
];
function idpReplaceBg(imageData, w, h, tol, rgb){
  var d = imageData.data, n = w * h;
  var br = 0, bg = 0, bb = 0, cnt = 0;
  var corners = [[0,0],[w-1,0],[0,h-1],[w-1,h-1]];
  for (var ci = 0; ci < 4; ci++) {
    var idx = (corners[ci][1] * w + corners[ci][0]) * 4;
    br += d[idx]; bg += d[idx+1]; bb += d[idx+2]; cnt++;
  }
  br /= cnt; bg /= cnt; bb /= cnt;
  var t = tol * 2.2;
  var visited = new Uint8Array(n), stack = [];
  function diffAt(i){
    var j = i * 4;
    return Math.abs(d[j] - br) + Math.abs(d[j+1] - bg) + Math.abs(d[j+2] - bb);
  }
  for (var x = 0; x < w; x++) { stack.push(x); stack.push((h - 1) * w + x); }
  for (var y = 0; y < h; y++) { stack.push(y * w); stack.push(y * w + w - 1); }
  while (stack.length) {
    var p = stack.pop();
    if (visited[p]) continue;
    if (diffAt(p) > t) continue;
    visited[p] = 1;
    var px = p % w, py = (p - px) / w;
    if (px > 0) stack.push(p - 1);
    if (px < w - 1) stack.push(p + 1);
    if (py > 0) stack.push(p - w);
    if (py < h - 1) stack.push(p + w);
  }
  for (var i = 0; i < n; i++) {
    if (!visited[i]) continue;
    var x2 = i % w, y2 = (i - x2) / w, bgN = 0, tot = 0;
    if (x2 > 0) { tot++; if (visited[i - 1]) bgN++; }
    if (x2 < w - 1) { tot++; if (visited[i + 1]) bgN++; }
    if (y2 > 0) { tot++; if (visited[i - w]) bgN++; }
    if (y2 < h - 1) { tot++; if (visited[i + w]) bgN++; }
    var ratio = tot ? bgN / tot : 1;
    var a = ratio > 0.999 ? 1 : 0.35 + ratio * 0.65;
    var j2 = i * 4;
    d[j2] = d[j2] * (1 - a) + rgb[0] * a;
    d[j2+1] = d[j2+1] * (1 - a) + rgb[1] * a;
    d[j2+2] = d[j2+2] * (1 - a) + rgb[2] * a;
  }
  return imageData;
}
function tbImplIdPhoto(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">证件照换底</b>' +
    tbField('选择一张正面照（纯色或浅色背景效果最好）', '<input class="tool-input" type="file" accept="image/*" id="idpFile">') +
    tbField('规格', tbSelect('idpSize', IDP_SIZES.map(function(s){ return { v:s.key, t:s.name + '（' + s.sub + '）' }; }), 'one')) +
    tbField('底色', tbSelect('idpColor', IDP_COLORS.map(function(c, i){ return { v:i, t:c.name }; }), 0)) +
    tbField('容差（数值越大替换范围越广，衣服被误换请调小）', '<input class="tool-input" type="range" id="idpTol" min="10" max="90" value="42"> <span id="idpTolVal">42</span>') +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="idpGo" disabled>生成证件照</button></div>' +
    '<div class="tb-result" id="idpR" hidden></div>' +
    '</div>' +
    tbNote('照片仅在本机处理，不上传服务器，他人不可见。底色替换基于边缘识别；若原图背景复杂，建议改拍纯色墙面前的照片。证件照规格以报考单位或办证机关要求为准。');
  var fileEl = tb$('#idpFile', body), goBtn = tb$('#idpGo', body), res = tb$('#idpR', body);
  var tolEl = tb$('#idpTol', body);
  tolEl.addEventListener('input', function(){ tb$('#idpTolVal').textContent = tolEl.value; });
  var pickedFile = null;
  fileEl.addEventListener('change', function(){ pickedFile = fileEl.files && fileEl.files[0]; goBtn.disabled = !pickedFile; res.hidden = true; });
  goBtn.addEventListener('click', function(){
    if (!pickedFile) { tbToast('请先选择照片'); return; }
    var size = IDP_SIZES.filter(function(s){ return s.key === tb$('#idpSize').value; })[0] || IDP_SIZES[0];
    var color = IDP_COLORS[Number(tb$('#idpColor').value) || 0];
    goBtn.disabled = true; goBtn.textContent = '处理中…';
    tbFileToImage(pickedFile).then(function(x){
      var img = x.img;
      var cv = tbCanvas(size.w, size.h), cx = cv.getContext('2d');
      var scale = Math.max(size.w / img.width, size.h / img.height);
      var dw = img.width * scale, dh = img.height * scale;
      cx.drawImage(img, (size.w - dw) / 2, (size.h - dh) / 2, dw, dh);
      var idata = cx.getImageData(0, 0, size.w, size.h);
      idpReplaceBg(idata, size.w, size.h, Number(tolEl.value) || 42, tbHex2rgb(color.hex));
      cx.putImageData(idata, 0, 0);
      return tbCanvasBlob(cv, 'image/jpeg', 0.95);
    }).then(function(blob){
      URL.revokeObjectURL(x.url);
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<b>' + size.name + ' · ' + size.w + '×' + size.h + ' 像素 · ' + color.name + '</b>' +
        '<img src="' + url + '" alt="证件照预览" style="display:block;max-width:180px;height:auto;border:1px solid var(--line);border-radius:8px;margin:10px 0">' +
        '<button type="button" class="primary" id="idpDown">保存这张</button>';
      tb$('#idpDown').addEventListener('click', function(){ tbDownloadBlob(blob, '证件照_' + size.name + '.jpg'); });
      tbToast('底色已替换 · 本机处理完成');
    }).catch(function(){
      tbToast('处理失败，请换张照片重试');
    }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新生成';
    });
  });
}

/* ============================================================
   8. 图片压缩 imgCompress
   ============================================================ */
function tbImplImgCompress(body){
  var PRESETS = [
    { name:'轻度', note:'清晰优先', maxW:1920, q:0.88 },
    { name:'标准', note:'推荐', maxW:1440, q:0.75 },
    { name:'强力', note:'体积最小', maxW:960, q:0.6 }
  ];
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">图片压缩（最多 9 张）</b>' +
    tbField('选择图片', '<input class="tool-input" type="file" accept="image/*" multiple id="imcFile">') +
    tbField('档位', tbSelect('imcPreset', PRESETS.map(function(p, i){ return { v:i, t:p.name + ' · ' + p.note }; }), 1)) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="imcGo" disabled>开始压缩</button></div>' +
    '<div class="tb-result" id="imcR" hidden></div>' +
    '</div>' +
    tbNote('图片仅在本机处理，不上传服务器，他人不可见。同一张图反复压缩会累积损失画质，建议保留原图后再压。压缩结果仅供参考，正式材料请按要求控制体积。');
  var fileEl = tb$('#imcFile', body), goBtn = tb$('#imcGo', body), res = tb$('#imcR', body);
  var files = [];
  fileEl.addEventListener('change', function(){
    files = Array.prototype.slice.call(fileEl.files || []).slice(0, 9);
    goBtn.disabled = !files.length;
    res.hidden = true;
  });
  goBtn.addEventListener('click', function(){
    if (!files.length) { tbToast('请先选择图片'); return; }
    var preset = PRESETS[Number(tb$('#imcPreset').value) || 1];
    goBtn.disabled = true; goBtn.textContent = '压缩中…';
    var totalBefore = 0, totalAfter = 0, rows = '', tasks = [];
    var outBlobs = [];
    files.forEach(function(file, i){
      tasks.push(tbFileToImage(file).then(function(x){
        var img = x.img;
        var scale = Math.min(1, preset.maxW / Math.max(img.width, img.height));
        var w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
        var cv = tbCanvas(w, h), cx = cv.getContext('2d');
        cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, w, h);
        cx.drawImage(img, 0, 0, w, h);
        return tbCanvasBlob(cv, 'image/jpeg', preset.q).then(function(blob){
          URL.revokeObjectURL(x.url);
          totalBefore += file.size; totalAfter += blob.size;
          var saved = file.size ? Math.max(0, Math.round((1 - blob.size / file.size) * 100)) : 0;
          outBlobs.push({ blob: blob, name: (file.name || ('图片' + (i+1))).replace(/\.[^.]+$/, '') + '.jpg', i: i });
          rows += '<div class="tb-group-item"><b>第 ' + (i + 1) + ' 张：' + tbFmtSize(file.size) + ' → ' + tbFmtSize(blob.size) + '</b>' +
            '<div class="tb-sub">' + w + '×' + h + ' · 节省 ' + saved + '%</div></div>';
        });
      }));
    });
    Promise.all(tasks).then(function(){
      var savedPct = totalBefore ? Math.max(0, Math.round((1 - totalAfter / totalBefore) * 100)) : 0;
      res.hidden = false;
      res.innerHTML = '<b>压缩完成：' + tbFmtSize(totalBefore) + ' → ' + tbFmtSize(totalAfter) + '，省 ' + savedPct + '%</b>' + rows +
        '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="imcDownAll">全部保存</button></div>';
      tb$('#imcDownAll').addEventListener('click', function(){
        outBlobs.forEach(function(o){ setTimeout(function(){ tbDownloadBlob(o.blob, o.name); }, o.i * 250); });
        tbToast('已全部保存（浏览器会逐个下载）');
      });
      tbToast('压缩完成');
    }).catch(function(){
      tbToast('压缩失败，请换图片重试');
    }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新压缩';
    });
  });
}

/* ============================================================
   9. 格式转换 imgConvert
   ============================================================ */
function tbImplImgConvert(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">图片格式转换（JPG ↔ PNG）</b>' +
    tbField('选择图片', '<input class="tool-input" type="file" accept="image/*" id="imvFile">') +
    tbField('目标格式', tbSelect('imvTarget', [{ v:0, t:'JPG · 体积小·无透明' }, { v:1, t:'PNG · 支持透明·体积大' }], 0)) +
    '<div class="tb-result" id="imvInfo" hidden></div>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="imvGo" disabled>开始转换</button></div>' +
    '<div class="tb-result" id="imvR" hidden></div>' +
    '</div>' +
    tbNote('图片在本机转换，不上传任何服务器。转换结果仅供参考，正式材料请以官方要求为准。');
  var fileEl = tb$('#imvFile', body), goBtn = tb$('#imvGo', body), res = tb$('#imvR', body), info = tb$('#imvInfo', body);
  var file = null;
  fileEl.addEventListener('change', function(){
    file = fileEl.files && fileEl.files[0];
    goBtn.disabled = !file; res.hidden = true;
    if (file) { info.hidden = false; info.innerHTML = '<b>' + tbFmtSize(file.size) + '</b>'; }
  });
  goBtn.addEventListener('click', function(){
    if (!file) { tbToast('请先选择图片'); return; }
    var isPng = Number(tb$('#imvTarget').value) === 1;
    goBtn.disabled = true; goBtn.textContent = '转换中…';
    tbFileToImage(file).then(function(x){
      var img = x.img;
      var cv = tbCanvas(img.width, img.height), cx = cv.getContext('2d');
      if (!isPng) { cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, cv.width, cv.height); }
      cx.drawImage(img, 0, 0);
      var hasAlpha = false;
      if (!isPng) {
        /* 检测透明区域（缩到 120 宽抽样） */
        var sw = Math.min(120, img.width), sh = Math.max(1, Math.round(img.height * sw / img.width));
        var small = tbCanvas(sw, sh), sc = small.getContext('2d');
        sc.drawImage(img, 0, 0, sw, sh);
        var sd = sc.getImageData(0, 0, sw, sh).data;
        for (var i = 3; i < sd.length; i += 4) if (sd[i] < 250) { hasAlpha = true; break; }
      }
      return tbCanvasBlob(cv, isPng ? 'image/png' : 'image/jpeg', 0.95).then(function(blob){
        URL.revokeObjectURL(x.url);
        return { blob: blob, w: img.width, h: img.height, hasAlpha: hasAlpha };
      });
    }).then(function(o){
      var pct = file.size ? Math.round((o.blob.size / file.size - 1) * 100) : 0;
      var sizeTxt = pct === 0 ? '体积基本不变' : (pct > 0 ? '增大 ' + pct + '%' : '缩小 ' + Math.abs(pct) + '%');
      res.hidden = false;
      res.innerHTML = '<b>' + o.w + ' × ' + o.h + ' · ' + tbFmtSize(file.size) + ' → ' + tbFmtSize(o.blob.size) + '（' + sizeTxt + '）</b>' +
        (o.hasAlpha ? '<div class="tb-warn">检测到透明区域：转成 JPG 后透明部分会变成白底。如需保留透明，请选择 PNG。</div>' : '') +
        '<div class="tb-sub">照片类图片转 PNG 后体积通常会变大，日常分享建议用 JPG。</div>' +
        '<button type="button" class="primary" id="imvDown" style="margin-top:8px">保存</button>';
      tb$('#imvDown').addEventListener('click', function(){
        tbDownloadBlob(o.blob, (file.name || 'image').replace(/\.[^.]+$/, '') + (isPng ? '.png' : '.jpg'));
      });
    }).catch(function(){ tbToast('转换失败，请重试'); }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新转换';
    });
  });
}

/* ============================================================
   10. 加水印打码 imgEdit
   ============================================================ */
function imgEditDrawWatermark(ctx, W, H, opt){
  var base = Math.max(W, H) / 1000;
  var fs = Math.max(12, Math.round(opt.fontSize * base));
  ctx.font = 'bold ' + fs + 'px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,' + (opt.opacity / 100) + ')';
  ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  var pad = fs * 1.2;
  if (opt.pos === 'tile') {
    var gapX = fs * (String(opt.text).length + 4), gapY = fs * 4;
    var range = Math.ceil(Math.max(W, H) / Math.min(gapX, gapY)) + 2;
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(-30 * Math.PI / 180);
    for (var gy = -range; gy < range; gy++) {
      for (var gx = -range; gx < range; gx++) {
        ctx.fillText(opt.text, gx * gapX, gy * gapY);
      }
    }
    ctx.restore();
  } else {
    var tw = ctx.measureText(opt.text).width;
    var x, y;
    if (opt.pos === 'br') { x = W - pad - tw / 2; y = H - pad - fs / 2; }
    else if (opt.pos === 'bl') { x = pad + tw / 2; y = H - pad - fs / 2; }
    else { x = W / 2; y = H / 2; }
    ctx.save();
    ctx.lineWidth = Math.max(2, fs / 8);
    ctx.strokeStyle = 'rgba(0,0,0,' + (opt.opacity / 100 * 0.5) + ')';
    ctx.strokeText(opt.text, x, y);
    ctx.restore();
    ctx.fillText(opt.text, x, y);
  }
}
function imgEditApplyMosaic(ctx, W, H, marks, viewW, viewH, block){
  var sx = W / viewW, sy = H / viewH;
  var bs = Math.max(4, Math.round(block * sx));
  for (var i = 0; i < marks.length; i++) {
    for (var j = 0; j < marks[i].length; j++) {
      var m = marks[i][j];
      var cx = Math.round(m.x * sx), cy = Math.round(m.y * sy);
      var x0 = Math.max(0, Math.round(cx - bs / 2)), y0 = Math.max(0, Math.round(cy - bs / 2));
      var x1 = Math.min(W, x0 + bs), y1 = Math.min(H, y0 + bs);
      if (x1 <= x0 || y1 <= y0) continue;
      var d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      var r = 0, g = 0, b = 0, n = d.length / 4;
      for (var k = 0; k < d.length; k += 4) { r += d[k]; g += d[k + 1]; b += d[k + 2]; }
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
  }
}
function tbImplImgEdit(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">加水印 / 打码</b>' +
    tbSegHtml('ime', ['文字水印','涂马赛克'], 0) +
    tbField('选择图片', '<input class="tool-input" type="file" accept="image/*" id="imeFile">') +
    '<div id="imeTextBox">' +
      tbField('水印文字（最多 20 字）', tbText('imeText', '仅供办理业务使用', '仅供办理业务使用', 20)) +
      tbRow(tbField('位置', tbSelect('imePos', [{v:'tile',t:'平铺'},{v:'br',t:'右下'},{v:'center',t:'居中'},{v:'bl',t:'左下'}], 'tile')) +
            tbField('字号 (24~80)', tbNum('imeFs', '', 28))) +
      tbField('透明度 (10~100)', '<input class="tool-input" type="range" id="imeOp" min="10" max="100" value="40"> <span id="imeOpVal">40</span>') +
    '</div>' +
    '<div id="imeMosaicBox" hidden>' +
      tbField('马赛克块大小 (6~60)', '<input class="tool-input" type="range" id="imeBlock" min="6" max="60" value="18"> <span id="imeBlockVal">18</span>') +
      '<p class="tool-note">在上方图片上按住拖动即可涂抹；保存的是涂抹后的图片，不还原。</p>' +
      '<div class="tb-canvas-wrap" id="imeCanvasWrap" hidden><canvas id="imeCanvas" class="tb-preview-canvas"></canvas>' +
      '<div class="tb-actions-row"><button type="button" class="ghost tb-btn" id="imeUndo">撤销一笔</button><button type="button" class="ghost tb-btn" id="imeClear">清空涂抹</button></div></div>' +
    '</div>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="imeGo" disabled>生成图片</button></div>' +
    '<div class="tb-result" id="imeR" hidden></div>' +
    '</div>' +
    tbNote('图片在本机处理，不上传任何服务器。请勿用于去除他人作品的水印或标识。');
  var mode = 0, img = null, imgUrl = '', marks = [], drawing = false, curStroke = null;
  var fileEl = tb$('#imeFile', body), goBtn = tb$('#imeGo', body), res = tb$('#imeR', body);
  var cv = tb$('#imeCanvas', body), wrap = tb$('#imeCanvasWrap', body);
  tb$('#imeOp').addEventListener('input', function(){ tb$('#imeOpVal').textContent = this.value; });
  tb$('#imeBlock').addEventListener('input', function(){ tb$('#imeBlockVal').textContent = this.value; });
  tbBindSeg(body, 'ime', function(i){
    mode = i;
    tb$('#imeTextBox').hidden = i !== 0;
    tb$('#imeMosaicBox').hidden = i !== 1;
  });
  fileEl.addEventListener('change', function(){
    var f = fileEl.files && fileEl.files[0];
    goBtn.disabled = !f; res.hidden = true;
    if (!f) return;
    tbFileToImage(f).then(function(x){
      img = x.img; imgUrl = x.url;
      marks = [];
      if (mode === 1) prepCanvas();
    }).catch(function(){ tbToast('图片打不开'); });
  });
  function prepCanvas(){
    if (!img) return;
    var scale = Math.min(1, 460 / img.height);
    var vw = Math.round(img.width * scale), vh = Math.round(img.height * scale);
    cv.width = vw; cv.height = vh;
    wrap.hidden = false;
    var cx = cv.getContext('2d');
    cx.drawImage(img, 0, 0, vw, vh);
    var rect = null;
    function pos(e){
      var r = cv.getBoundingClientRect();
      var scx = cv.width / r.width, scy = cv.height / r.height;
      return { x: (e.clientX - r.left) * scx, y: (e.clientY - r.top) * scy };
    }
    cv.onpointerdown = function(e){
      e.preventDefault();
      drawing = true; curStroke = [];
      marks.push(curStroke);
      cv.setPointerCapture && cv.setPointerCapture(e.pointerId);
      curStroke.push(pos(e));
      redraw();
    };
    cv.onpointermove = function(e){
      if (!drawing) return;
      curStroke.push(pos(e));
      redraw();
    };
    cv.onpointerup = cv.onpointercancel = function(){ drawing = false; curStroke = null; };
  }
  function redraw(){
    if (!img) return;
    var cx = cv.getContext('2d');
    cx.clearRect(0, 0, cv.width, cv.height);
    cx.drawImage(img, 0, 0, cv.width, cv.height);
    /* 预览用半透明色块示意 */
    cx.fillStyle = 'rgba(120,120,120,0.55)';
    var bs = Number(tb$('#imeBlock').value) || 18;
    var sc = cv.width / img.width;
    var bpx = Math.max(4, bs * sc * 0.6);
    marks.forEach(function(st){ st.forEach(function(p){ cx.fillRect(p.x - bpx / 2, p.y - bpx / 2, bpx, bpx); }); });
  }
  tb$('#imeUndo', body).addEventListener('click', function(){ marks.pop(); redraw(); });
  tb$('#imeClear', body).addEventListener('click', function(){ marks = []; redraw(); });
  goBtn.addEventListener('click', function(){
    if (!img) { tbToast('请先选择图片'); return; }
    if (mode === 0) {
      var text = String(tb$('#imeText').value || '').trim();
      if (!text) { tbToast('请先输入水印文字'); return; }
    } else if (!marks.length) { tbToast('请在图上涂抹需要遮挡的区域'); return; }
    goBtn.disabled = true; goBtn.textContent = '处理中…';
    try {
      var cv2 = tbCanvas(img.width, img.height), cx2 = cv2.getContext('2d');
      cx2.drawImage(img, 0, 0);
      if (mode === 0) {
        imgEditDrawWatermark(cx2, img.width, img.height, {
          text: tb$('#imeText').value, fontSize: Number(tb$('#imeFs').value) || 28,
          opacity: Number(tb$('#imeOp').value) || 40, pos: tb$('#imePos').value
        });
      } else {
        imgEditApplyMosaic(cx2, img.width, img.height, marks, cv.width, cv.height, Number(tb$('#imeBlock').value) || 18);
      }
      tbCanvasBlob(cv2, 'image/jpeg', 0.95).then(function(blob){
        var url = URL.createObjectURL(blob);
        res.hidden = false;
        res.innerHTML = '<img src="' + url + '" alt="处理结果" style="display:block;max-width:100%;border-radius:8px;margin-bottom:8px">' +
          '<button type="button" class="primary" id="imeDown">保存到本地</button>';
        tb$('#imeDown').addEventListener('click', function(){ tbDownloadBlob(blob, '处理后的图片.jpg'); });
        tbToast('处理完成');
      }).then(function(){ goBtn.disabled = false; goBtn.textContent = '重新生成'; });
    } catch (e) { tbToast('处理失败，请重试'); goBtn.disabled = false; goBtn.textContent = '生成图片'; }
  });
}

/* ============================================================
   11. 长图拼接 imgStitch
   ============================================================ */
function tbImplImgStitch(body){
  var BGS = [{ name:'白', hex:'#FFFFFF' }, { name:'黑', hex:'#000000' }, { name:'灰', hex:'#F2F3F5' }];
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">长图拼接（2~9 张）</b>' +
    tbField('选择图片', '<input class="tool-input" type="file" accept="image/*" multiple id="istFile">') +
    '<div id="istList" class="tb-mini-list"></div>' +
    tbSegHtml('istd', ['竖向拼接','横向拼接'], 0) +
    tbRow(tbField('背景色', tbSelect('istBg', BGS.map(function(b, i){ return { v:i, t:b.name }; }), 0)) +
          tbField('间距 (0~60 px)', tbNum('istGap', '', 12))) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="istGo" disabled>开始拼接</button></div>' +
    '<div class="tb-result" id="istR" hidden></div>' +
    '</div>' +
    tbNote('图片会自动等比缩放对齐；长图过大时可能被压缩到 4096 像素以内。请勿拼接、传播他人受保护的内容。');
  var files = [], dir = 0;
  var fileEl = tb$('#istFile', body), goBtn = tb$('#istGo', body), res = tb$('#istR', body), listEl = tb$('#istList', body);
  tbBindSeg(body, 'istd', function(i){ dir = i; });
  fileEl.addEventListener('change', function(){
    files = Array.prototype.slice.call(fileEl.files || []).slice(0, 9);
    goBtn.disabled = files.length < 2;
    res.hidden = true;
    paintList();
  });
  function paintList(){
    if (!files.length) { listEl.innerHTML = ''; return; }
    listEl.innerHTML = files.map(function(f, i){
      return '<div class="tb-mini-item"><span class="tb-mini-name">' + (i+1) + '. ' + tbEsc(f.name) + '（' + tbFmtSize(f.size) + '）</span>' +
        '<button type="button" class="tb-x" data-istup="' + i + '">↑</button><button type="button" class="tb-x" data-istdn="' + i + '">↓</button><button type="button" class="tb-x" data-istrm="' + i + '">✕</button></div>';
    }).join('');
  }
  listEl.onclick = function(e){
    var b = e.target.closest('button'); if (!b) return;
    var i;
    if (b.hasAttribute('data-istup')) { i = Number(b.getAttribute('data-istup')); if (i > 0) { var t = files[i-1]; files[i-1] = files[i]; files[i] = t; } }
    else if (b.hasAttribute('data-istdn')) { i = Number(b.getAttribute('data-istdn')); if (i < files.length - 1) { var t2 = files[i+1]; files[i+1] = files[i]; files[i] = t2; } }
    else { i = Number(b.getAttribute('data-istrm')); files.splice(i, 1); }
    goBtn.disabled = files.length < 2;
    paintList();
  };
  goBtn.addEventListener('click', function(){
    if (files.length < 2) { tbToast('至少选择 2 张图片'); return; }
    goBtn.disabled = true; goBtn.textContent = '拼接中…';
    Promise.all(files.map(function(f){ return tbFileToImage(f); })).then(function(arr){
      var imgs = arr.map(function(x){ return x.img; });
      var gap = Math.max(0, Math.min(60, Number(tb$('#istGap').value) || 0));
      var bg = BGS[Number(tb$('#istBg').value) || 0].hex;
      var W, H, sizes = [];
      if (dir === 0) {
        W = Math.max.apply(null, imgs.map(function(i){ return i.width; }));
        H = 0;
        imgs.forEach(function(im){ var h = Math.round(im.height * (W / im.width)); sizes.push({ w: W, h: h }); H += h; });
        H += gap * (imgs.length - 1);
      } else {
        H = Math.max.apply(null, imgs.map(function(i){ return i.height; }));
        W = 0;
        imgs.forEach(function(im){ var w = Math.round(im.width * (H / im.height)); sizes.push({ w: w, h: H }); W += w; });
        W += gap * (imgs.length - 1);
      }
      var MAX = 4096, k = 1;
      if (W > MAX || H > MAX) { k = Math.min(MAX / W, MAX / H); W = Math.floor(W * k); H = Math.floor(H * k); }
      var cv = tbCanvas(W, H), cx = cv.getContext('2d');
      cx.fillStyle = bg; cx.fillRect(0, 0, W, H);
      var off = 0;
      if (dir === 0) {
        imgs.forEach(function(im, i){
          var sw = Math.round(sizes[i].w * k), sh = Math.round(sizes[i].h * k);
          cx.drawImage(im, 0, Math.round(off), sw, sh);
          off += sh + gap * k;
        });
      } else {
        imgs.forEach(function(im, i){
          var sw2 = Math.round(sizes[i].w * k), sh2 = Math.round(sizes[i].h * k);
          cx.drawImage(im, Math.round(off), 0, sw2, sh2);
          off += sw2 + gap * k;
        });
      }
      return tbCanvasBlob(cv, 'image/jpeg', 0.95).then(function(blob){
        arr.forEach(function(x){ URL.revokeObjectURL(x.url); });
        return { blob: blob, w: W, h: H };
      });
    }).then(function(o){
      var url = URL.createObjectURL(o.blob);
      res.hidden = false;
      res.innerHTML = '<b>' + o.w + ' × ' + o.h + ' · ' + tbFmtSize(o.blob.size) + '</b>' +
        '<img src="' + url + '" style="display:block;max-width:100%;border-radius:8px;margin:8px 0">' +
        '<button type="button" class="primary" id="istDown">保存到本地</button>';
      tb$('#istDown').addEventListener('click', function(){ tbDownloadBlob(o.blob, '拼接长图.jpg'); });
      tbToast('拼接完成');
    }).catch(function(){ tbToast('拼接失败，请重试'); }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新拼接';
    });
  });
}

/* ============================================================
   12. 九宫格切图 imgSplit
   ============================================================ */
function tbImplImgSplit(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">九宫格切图</b>' +
    tbField('选择图片', '<input class="tool-input" type="file" accept="image/*" id="ispFile">') +
    tbSegHtml('ispm', ['正方形九宫格（裁中心正方形）','原比例切开（不裁剪内容）'], 0) +
    '<div class="tb-sub" id="ispDim"></div>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="ispGo" disabled>开始切图</button></div>' +
    '<div class="tb-result" id="ispR" hidden></div>' +
    '</div>' +
    tbNote('保存后按 1→9 顺序入相册，发布时依次选择即为九宫格。');
  var mode = 0, img = null, srcUrl = '';
  var fileEl = tb$('#ispFile', body), goBtn = tb$('#ispGo', body), res = tb$('#ispR', body);
  tbBindSeg(body, 'ispm', function(i){ mode = i; paintDim(); });
  fileEl.addEventListener('change', function(){
    var f = fileEl.files && fileEl.files[0];
    goBtn.disabled = !f; res.hidden = true;
    if (!f) return;
    tbFileToImage(f).then(function(x){ img = x.img; srcUrl = x.url; paintDim(); }).catch(function(){ tbToast('图片打不开'); });
  });
  function paintDim(){
    if (!img) { tb$('#ispDim').textContent = ''; return; }
    tb$('#ispDim').textContent = '原图 ' + img.width + ' × ' + img.height + ' px · ' + (mode === 0 ? '将裁中心正方形' : '整图切开');
  }
  goBtn.addEventListener('click', function(){
    if (!img) { tbToast('请先选择图片'); return; }
    goBtn.disabled = true; goBtn.textContent = '切图中…';
    var w = img.width, h = img.height, baseX = 0, baseY = 0, baseW = w, baseH = h;
    if (mode === 0) { var side = Math.min(w, h); baseX = Math.floor((w - side) / 2); baseY = Math.floor((h - side) / 2); baseW = side; baseH = side; }
    var cw = Math.floor(baseW / 3), ch = Math.floor(baseH / 3);
    var tasks = [], pieces = [];
    for (var i = 0; i < 9; i++) {
      (function(i){
        var r = Math.floor(i / 3), col = i % 3;
        var cv = tbCanvas(cw, ch), cx = cv.getContext('2d');
        cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, cw, ch);
        cx.drawImage(img, baseX + col * cw, baseY + r * ch, cw, ch, 0, 0, cw, ch);
        tasks.push(tbCanvasBlob(cv, 'image/jpeg', 0.95).then(function(b){ pieces[i] = b; }));
      })(i);
    }
    Promise.all(tasks).then(function(){
      var html = '<div class="tb-grid3">' + pieces.map(function(b, i){
        return '<div class="tb-grid3-cell"><img src="' + URL.createObjectURL(b) + '" alt="第' + (i+1) + '块"><span>' + (i+1) + '</span></div>';
      }).join('') + '</div><button type="button" class="primary" id="ispDownAll">全部保存（9 张）</button>';
      res.hidden = false; res.innerHTML = html;
      tb$('#ispDownAll').addEventListener('click', function(){
        pieces.forEach(function(b, i){ setTimeout(function(){ tbDownloadBlob(b, '九宫格_' + (i+1) + '.jpg'); }, i * 250); });
        tbToast('9 张已全部保存');
      });
      tbToast('已切成 9 张');
    }).catch(function(){ tbToast('切图失败，请重试'); }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新切图';
    });
  });
}

/* ============================================================
   13. 试卷还原 paperRestore
   ============================================================ */
var PR_LEVELS = [
  { name:'轻度', note:'保留底色', off:-35 },
  { name:'标准', note:'推荐', off:0 },
  { name:'强力', note:'纯白底', off:35 }
];
function tbImplPaperRestore(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">试卷还原</b>' +
    tbField('选择试卷照片（本机还原纸面·字迹保留·不上传）', '<input class="tool-input" type="file" accept="image/*" id="prFile">') +
    tbField('强度', tbSelect('prLevel', PR_LEVELS.map(function(l, i){ return { v:i, t:l.name + ' · ' + l.note }; }), 1)) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="prGo" disabled>开始还原</button></div>' +
    '<div class="tb-result" id="prR" hidden></div>' +
    '</div>' +
    tbNote('图片仅在本机处理，不上传服务器，他人不可见。');
  var fileEl = tb$('#prFile', body), goBtn = tb$('#prGo', body), res = tb$('#prR', body);
  var file = null;
  fileEl.addEventListener('change', function(){ file = fileEl.files && fileEl.files[0]; goBtn.disabled = !file; res.hidden = true; });
  goBtn.addEventListener('click', function(){
    if (!file) { tbToast('请先选择试卷照片'); return; }
    var off = PR_LEVELS[Number(tb$('#prLevel').value) || 1].off;
    goBtn.disabled = true; goBtn.textContent = '处理中…';
    tbFileToImage(file).then(function(x){
      var img = x.img;
      var scale = Math.min(1, 1080 / img.width);
      var w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
      var cv = tbCanvas(w, h), cx = cv.getContext('2d');
      cx.drawImage(img, 0, 0, w, h);
      var idata = cx.getImageData(0, 0, w, h), d = idata.data;
      var n = w * h, gray = new Uint8Array(n), hist = new Uint32Array(256);
      var sum = 0;
      for (var i = 0; i < n; i++) {
        var j = i * 4;
        var g = Math.round((d[j] * 299 + d[j+1] * 587 + d[j+2] * 114) / 1000);
        gray[i] = g; hist[g]++; sum += g;
      }
      var invert = (sum / n) < 127;
      if (invert) { for (var k = 0; k < n; k++) gray[k] = 255 - gray[k]; }
      /* Otsu */
      var total = n, sumAll = 0;
      for (var t = 0; t < 256; t++) sumAll += t * hist[t];
      var wB = 0, sumB = 0, best = -1, threshold = 127;
      for (var t2 = 0; t2 < 256; t2++) {
        wB += hist[t2]; if (!wB) continue;
        var wF = total - wB; if (!wF) break;
        sumB += t2 * hist[t2];
        var mB = sumB / wB, mF = (sumAll - sumB) / wF;
        var v = wB * wF * (mB - mF) * (mB - mF);
        if (v > best) { best = v; threshold = t2; }
      }
      var T = Math.max(60, Math.min(240, threshold + off));
      for (var i2 = 0; i2 < n; i2++) {
        var v2 = gray[i2] > T ? 255 : 0;
        if (invert) v2 = 255 - v2;
        var j2 = i2 * 4;
        d[j2] = v2; d[j2+1] = v2; d[j2+2] = v2;
      }
      cx.putImageData(idata, 0, 0);
      return tbCanvasBlob(cv, 'image/jpeg', 0.92);
    }).then(function(blob){
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<img src="' + url + '" alt="还原结果" style="display:block;max-width:100%;border-radius:8px;margin-bottom:8px">' +
        '<button type="button" class="primary" id="prDown">保存到本地</button>';
      tb$('#prDown').addEventListener('click', function(){ tbDownloadBlob(blob, '试卷还原.jpg'); });
    }).catch(function(){ tbToast('处理失败，请换张照片试试'); }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新还原';
    });
  });
}

/* ============================================================
   14~16. PDF 三件套（共用一个按需加载的 pdf-lib）
   ============================================================ */
var TB_LOADED = {};
function tbLoadScript(src){
  return new Promise(function(resolve, reject){
    if (TB_LOADED[src]) return resolve(true);
    var s = document.createElement('script');
    s.src = src;
    s.onload = function(){ TB_LOADED[src] = true; resolve(true); };
    s.onerror = function(){ reject(new Error('组件加载失败')); };
    document.head.appendChild(s);
  });
}
function tbExactBytes(u8){
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}
function tbParseRange(expr, total){
  var out = [], seen = {};
  String(expr || '').split(/[,，;；\s]+/).forEach(function(seg){
    if (!seg) return;
    var m = seg.match(/^(\d+)[-~－](\d+)$/);
    if (m) {
      var a = parseInt(m[1], 10), b = parseInt(m[2], 10);
      if (a > b) { var t = a; a = b; b = t; }
      for (var i = a; i <= b; i++) { if (i >= 1 && i <= total && !seen[i]) { seen[i] = 1; out.push(i - 1); } }
    } else if (/^\d+$/.test(seg)) {
      var n = parseInt(seg, 10);
      if (n >= 1 && n <= total && !seen[n]) { seen[n] = 1; out.push(n - 1); }
    }
  });
  out.sort(function(a, b){ return a - b; });
  return out;
}

/* ---------- 14. 图片转 PDF ---------- */
var I2P_SIZES = [
  { key:'a4', name:'A4 纵向 595×842' }, { key:'a4l', name:'A4 横向 842×595' }, { key:'auto', name:'按原图尺寸' }
];
var I2P_MARGINS = [ { name:'无', v:0 }, { name:'窄 18', v:18 }, { name:'宽 40', v:40 } ];
function tbImplImg2Pdf(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">图片转 PDF（最多 9 张，每张一页）</b>' +
    tbField('选择图片', '<input class="tool-input" type="file" accept="image/*" multiple id="i2pFile">') +
    '<div id="i2pList" class="tb-mini-list"></div>' +
    tbRow(tbField('页面尺寸', tbSelect('i2pSize', I2P_SIZES.map(function(s){ return { v:s.key, t:s.name }; }), 'a4')) +
          tbField('页边距', tbSelect('i2pMargin', I2P_MARGINS.map(function(m, i){ return { v:i, t:m.name }; }), 1))) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="i2pGo" disabled>生成 PDF</button></div>' +
    '<div class="tb-result" id="i2pR" hidden></div>' +
    '</div>' +
    tbNote('图片与 PDF 文件仅在本机处理，不上传任何服务器。提交材料请以受理单位要求的格式为准。');
  var files = [];
  var fileEl = tb$('#i2pFile', body), goBtn = tb$('#i2pGo', body), res = tb$('#i2pR', body), listEl = tb$('#i2pList', body);
  fileEl.addEventListener('change', function(){
    files = Array.prototype.slice.call(fileEl.files || []).slice(0, 9);
    goBtn.disabled = !files.length; res.hidden = true; paintList();
  });
  function paintList(){
    listEl.innerHTML = files.map(function(f, i){
      return '<div class="tb-mini-item"><span class="tb-mini-name">' + (i+1) + '. ' + tbEsc(f.name) + '（' + tbFmtSize(f.size) + '）</span>' +
        '<button type="button" class="tb-x" data-i2pup="' + i + '">↑</button><button type="button" class="tb-x" data-i2pdn="' + i + '">↓</button><button type="button" class="tb-x" data-i2prm="' + i + '">✕</button></div>';
    }).join('');
  }
  listEl.addEventListener('click', function(e){
    var b = e.target.closest('button'); if (!b) return;
    var i;
    if (b.hasAttribute('data-i2pup')) { i = Number(b.getAttribute('data-i2pup')); if (i > 0) { var t = files[i-1]; files[i-1] = files[i]; files[i] = t; } }
    else if (b.hasAttribute('data-i2pdn')) { i = Number(b.getAttribute('data-i2pdn')); if (i < files.length - 1) { var t2 = files[i+1]; files[i+1] = files[i]; files[i] = t2; } }
    else { i = Number(b.getAttribute('data-i2prm')); files.splice(i, 1); }
    goBtn.disabled = !files.length; paintList();
  });
  goBtn.addEventListener('click', function(){
    if (!files.length) { tbToast('请先选择图片'); return; }
    goBtn.disabled = true; goBtn.textContent = '生成中…';
    var margin = I2P_MARGINS[Number(tb$('#i2pMargin').value) || 0].v;
    var sizeKey = tb$('#i2pSize').value;
    tbLoadScript('vendor/pdf-lib.min.js').then(function(){
      var PDFLib = window.PDFLib;
      if (!PDFLib) throw new Error('PDF 组件不可用');
      return Promise.all(files.map(function(f){ return tbFileToImage(f); })).then(function(arr){
        var docPromise = PDFLib.PDFDocument.create();
        return docPromise.then(function(doc){
          var seq = Promise.resolve();
          arr.forEach(function(x){
            seq = seq.then(function(){
              var img = x.img;
              var cv = tbCanvas(img.width, img.height), cx = cv.getContext('2d');
              cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, cv.width, cv.height);
              cx.drawImage(img, 0, 0);
              return tbCanvasBlob(cv, 'image/jpeg', 0.95).then(function(b){ return b.arrayBuffer(); }).then(function(buf){
                return doc.embedJpg(new Uint8Array(buf)).then(function(jpg){
                  var pw, ph;
                  if (sizeKey === 'auto') { pw = img.width * 0.75 + margin * 2; ph = img.height * 0.75 + margin * 2; }
                  else if (sizeKey === 'a4l') { pw = 841.89; ph = 595.28; }
                  else { pw = 595.28; ph = 841.89; }
                  var page = doc.addPage([pw, ph]);
                  var availW = pw - margin * 2, availH = ph - margin * 2;
                  var s = Math.min(availW / img.width, availH / img.height);
                  var dw = img.width * s, dh = img.height * s;
                  page.drawImage(jpg, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
                });
              });
            });
          });
          return seq.then(function(){ return doc.save(); }).then(function(u8){
            arr.forEach(function(x){ URL.revokeObjectURL(x.url); });
            return new Blob([tbExactBytes(u8)], { type: 'application/pdf' });
          });
        });
      });
    }).then(function(blob){
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<b>PDF 已生成 · ' + files.length + ' 页 · ' + tbFmtSize(blob.size) + '</b>' +
        '<div class="tool-acts" style="margin-top:8px">' +
        '<a class="primary" href="' + url + '" target="_blank" rel="noopener">打开 PDF</a>' +
        '<button type="button" class="ghost" id="i2pDown">下载 PDF</button></div>';
      tb$('#i2pDown').addEventListener('click', function(){ tbDownloadBlob(blob, '图片转PDF.pdf'); });
      tbToast('PDF 已生成');
    }).catch(function(e){
      tbToast('生成失败：' + ((e && e.message) || '可能是图片过大或格式特殊，可先压缩图片后重试'));
    }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新生成';
    });
  });
}

/* ---------- 15. PDF 工具箱 ---------- */
function tbImplPdfTool(body){
  var MODES = ['合并','提取页','删除页','旋转'];
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">PDF 工具箱</b>' +
    tbSegHtml('pdft', MODES, 0) +
    '<div id="pdftBox"></div>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="pdftGo" disabled>处理 PDF</button></div>' +
    '<div class="tb-result" id="pdftR" hidden></div>' +
    '</div>' +
    '<details class="tb-details"><summary>为什么不提供「PDF 压缩」和「PDF 转图片」？</summary>' +
    '<p class="tool-note">本工具不渲染 PDF 页面，所以不做这两项。需要时可打开 PDF 逐页截图 → 用「图片压缩」瘦身 → 用「图片转PDF」重新合成。</p></details>' +
    tbNote('文件只在本机处理，不上传任何服务器。请勿处理含他人隐私或涉密内容的文件。');
  var mode = 0, files = [];
  var box = tb$('#pdftBox', body), goBtn = tb$('#pdftGo', body), res = tb$('#pdftR', body);
  function setFiles(list){ files = list; goBtn.disabled = !canGo(); }
  function canGo(){
    if (mode === 0) return files.length >= 2;
    return files.length >= 1;
  }
  function paintBox(){
    files = [];
    res.hidden = true;
    if (mode === 0) {
      box.innerHTML = tbField('选择多个 PDF（最多 9 个）', '<input class="tool-input" type="file" accept=".pdf,application/pdf" multiple id="pdftFiles">') +
        '<div id="pdftList" class="tb-mini-list"></div>';
      tb$('#pdftFiles').addEventListener('change', function(){ setFiles(Array.prototype.slice.call(this.files || []).slice(0, 9)); paintList(); });
      paintList();
    } else if (mode === 1 || mode === 2) {
      box.innerHTML = tbField('选择一个 PDF', '<input class="tool-input" type="file" accept=".pdf,application/pdf" id="pdftFiles">') +
        tbField(mode === 1 ? '要提取的页码' : '要删除的页码', tbText('pdftRange', '例如：1-3,5,8-10', '', 60)) +
        tbNote('支持单页（5）、区间（1-3），用逗号分隔；超出总页数的页码会被自动忽略。');
      tb$('#pdftFiles').addEventListener('change', function(){ setFiles(Array.prototype.slice.call(this.files || [])); });
    } else {
      box.innerHTML = tbField('选择一个 PDF', '<input class="tool-input" type="file" accept=".pdf,application/pdf" id="pdftFiles">') +
        tbField('旋转角度', tbSelect('pdftAngle', [{v:90,t:'顺时针 90°'},{v:180,t:'180°'},{v:270,t:'逆时针 90°'}], 90));
      tb$('#pdftFiles').addEventListener('change', function(){ setFiles(Array.prototype.slice.call(this.files || [])); });
    }
    goBtn.disabled = !canGo();
  }
  function paintList(){
    var listEl = tb$('#pdftList'); if (!listEl) return;
    listEl.innerHTML = files.map(function(f, i){
      return '<div class="tb-mini-item"><span class="tb-mini-name">' + (i+1) + '. ' + tbEsc(f.name) + '（' + tbFmtSize(f.size) + '）</span>' +
        '<button type="button" class="tb-x" data-pup="' + i + '">↑</button><button type="button" class="tb-x" data-pdn="' + i + '">↓</button><button type="button" class="tb-x" data-prm="' + i + '">✕</button></div>';
    }).join('');
  listEl.onclick = function(e){
    var b = e.target.closest('button'); if (!b) return;
    var i;
    if (b.hasAttribute('data-pup')) { i = Number(b.getAttribute('data-pup')); if (i > 0) { var t = files[i-1]; files[i-1] = files[i]; files[i] = t; } }
    else if (b.hasAttribute('data-pdn')) { i = Number(b.getAttribute('data-pdn')); if (i < files.length - 1) { var t2 = files[i+1]; files[i+1] = files[i]; files[i] = t2; } }
    else { i = Number(b.getAttribute('data-prm')); files.splice(i, 1); }
    goBtn.disabled = !canGo(); paintList();
  };
  }
  tbBindSeg(body, 'pdft', function(i){ mode = i; paintBox(); });
  goBtn.addEventListener('click', function(){
    if (!canGo()) { tbToast(mode === 0 ? '合并至少需要 2 个文件' : '请先选择 PDF 文件'); return; }
    var rangeExpr = mode === 1 || mode === 2 ? String(tb$('#pdftRange').value || '').trim() : '';
    if ((mode === 1 || mode === 2) && !rangeExpr) { tbToast('请输入页码'); return; }
    if (mode === 3 && !tb$('#pdftAngle')) return;    goBtn.disabled = true; goBtn.textContent = '处理中…';
    tbLoadScript('vendor/pdf-lib.min.js').then(function(){
      var PDFLib = window.PDFLib;
      if (!PDFLib) throw new Error('PDF 组件不可用');
      var readFile = function(f){ return f.arrayBuffer().then(function(buf){ return new Uint8Array(buf); }); };
      if (mode === 0) {
        return Promise.all(files.map(readFile)).then(function(bytesArr){
          return PDFLib.PDFDocument.create().then(function(out){
            var seq = Promise.resolve(), total = 0;
            bytesArr.forEach(function(bytes){
              seq = seq.then(function(){
                return PDFLib.PDFDocument.load(bytes).then(function(src){
                  return out.copyPages(src, src.getPageIndices()).then(function(pages){
                    pages.forEach(function(p){ out.addPage(p); });
                    total += pages.length;
                  });
                });
              });
            });
            return seq.then(function(){ return out.save(); }).then(function(u8){
              return { bytes: u8, info: '合并 ' + files.length + ' 个文件 · 共 ' + total + ' 页' };
            });
          });
        });
      }
      if (mode === 1) {
        return readFile(files[0]).then(function(bytes){
          return PDFLib.PDFDocument.load(bytes).then(function(doc){
            var total = doc.getPageCount(), idx = tbParseRange(rangeExpr, total);
            if (!idx.length) { var e = new Error('empty_range'); throw e; }
            return PDFLib.PDFDocument.create().then(function(out){
              return out.copyPages(doc, idx).then(function(pages){
                pages.forEach(function(p){ out.addPage(p); });
                return out.save();
              }).then(function(u8){ return { bytes: u8, info: '原文档 ' + total + ' 页 · 提取 ' + idx.length + ' 页' }; });
            });
          });
        });
      }
      if (mode === 2) {
        return readFile(files[0]).then(function(bytes){
          return PDFLib.PDFDocument.load(bytes).then(function(doc){
            var total = doc.getPageCount(), del = tbParseRange(rangeExpr, total);
            if (!del.length) throw new Error('empty_range');
            var keep = [];
            for (var i = 0; i < total; i++) if (del.indexOf(i) < 0) keep.push(i);
            if (!keep.length) throw new Error('empty_range');
            return PDFLib.PDFDocument.create().then(function(out){
              return out.copyPages(doc, keep).then(function(pages){
                pages.forEach(function(p){ out.addPage(p); });
                return out.save();
              }).then(function(u8){ return { bytes: u8, info: '原文档 ' + total + ' 页 · 删除 ' + (total - keep.length) + ' 页 · 保留 ' + keep.length + ' 页' }; });
            });
          });
        });
      }
      var deg = Number(tb$('#pdftAngle').value) || 90;
      return readFile(files[0]).then(function(bytes){
        return PDFLib.PDFDocument.load(bytes).then(function(doc){
          var pages = doc.getPages(), P = pages.length;
          pages.forEach(function(p){
            var cur = p.getRotation().angle || 0;
            p.setRotation(PDFLib.degrees(((cur + deg) % 360 + 360) % 360));
          });
          return doc.save().then(function(u8){ return { bytes: u8, info: '共 ' + P + ' 页 · 旋转 ' + deg + '°' }; });
        });
      });
    }).then(function(o){
      var blob = new Blob([tbExactBytes(o.bytes)], { type: 'application/pdf' });
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<b>' + tbEsc(o.info) + ' · ' + tbFmtSize(blob.size) + '</b>' +
        '<div class="tool-acts" style="margin-top:8px">' +
        '<a class="primary" href="' + url + '" target="_blank" rel="noopener">打开 PDF</a>' +
        '<button type="button" class="ghost" id="pdftDown">下载 PDF</button></div>';
      tb$('#pdftDown').addEventListener('click', function(){ tbDownloadBlob(blob, 'PDF处理结果.pdf'); });
    }).catch(function(e){
      var msg = (e && e.message) || '';
      if (msg === 'empty_range') tbToast('请输入有效页码，例如 1-3,5（且不要超出总页数）');
      else if (/encrypt/i.test(msg)) tbToast('该 PDF 已加密，需要先解除密码保护。');
      else tbToast('请确认 PDF 未加密、未损坏后重试。');
    }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '处理 PDF';
    });
  });
  paintBox();
}

/* ---------- 16. PDF 加页码 ---------- */
function tbImplPdfPageNum(body){
  var POSITIONS = [{ v:'bc', t:'底部居中' }, { v:'br', t:'底部右侧' }, { v:'bl', t:'底部左侧' }, { v:'tc', t:'顶部居中' }];
  var STYLES = [{ v:'n', t:'1' }, { v:'dash', t:'- 1 -' }, { v:'n_of_m', t:'1 / 10' }];
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">PDF 加页码（纯数字页码）</b>' +
    tbField('选择一个 PDF', '<input class="tool-input" type="file" accept=".pdf,application/pdf" id="ppnFile">') +
    tbRow(tbField('样式', tbSelect('ppnStyle', STYLES, 'n')) + tbField('位置', tbSelect('ppnPos', POSITIONS, 'bc'))) +
    tbRow(tbField('起始页码', tbNum('ppnStart', '1', 1)) + tbField('字号 (7~20)', tbNum('ppnSize', '10', 10))) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="ppnGo" disabled>加上页码</button></div>' +
    '<div class="tb-result" id="ppnR" hidden></div>' +
    '</div>' +
    tbNote('文件只在本机处理，不上传任何服务器。加密的 PDF 无法处理，请先解除加密。');
  var file = null;
  var fileEl = tb$('#ppnFile', body), goBtn = tb$('#ppnGo', body), res = tb$('#ppnR', body);
  fileEl.addEventListener('change', function(){ file = fileEl.files && fileEl.files[0]; goBtn.disabled = !file; res.hidden = true; });
  goBtn.addEventListener('click', function(){
    if (!file) { tbToast('请先选择 PDF 文件'); return; }
    goBtn.disabled = true; goBtn.textContent = '处理中…';
    var style = tb$('#ppnStyle').value, pos = tb$('#ppnPos').value;
    var startNo = parseInt(tb$('#ppnStart').value, 10); if (!(startNo >= 1)) startNo = 1;
    var fontSize = Math.max(7, Math.min(20, parseInt(tb$('#ppnSize').value, 10) || 10));
    file.arrayBuffer().then(function(buf){
      return tbLoadScript('vendor/pdf-lib.min.js').then(function(){
        var PDFLib = window.PDFLib;
        if (!PDFLib) throw new Error('PDF 组件不可用');
        return PDFLib.PDFDocument.load(new Uint8Array(buf), { ignoreEncryption: true }).then(function(doc){
          return doc.embedFont(PDFLib.StandardFonts.Helvetica).then(function(font){
            var pages = doc.getPages(), total = pages.length;
            pages.forEach(function(page, i){
              var n = startNo + i;
              var text = style === 'dash' ? '- ' + n + ' -' : (style === 'n_of_m' ? n + ' / ' + (startNo + total - 1) : String(n));
              var tw = font.widthOfTextAtSize(text, fontSize);
              var pw = page.getWidth(), ph = page.getHeight();
              var m = 28, x, y;
              if (pos === 'bc') { x = (pw - tw) / 2; y = m; }
              else if (pos === 'br') { x = pw - tw - m; y = m; }
              else if (pos === 'bl') { x = m; y = m; }
              else { x = (pw - tw) / 2; y = ph - m - fontSize; }
              page.drawText(text, { x: x, y: y, size: fontSize, font: font, color: PDFLib.rgb(0.35, 0.35, 0.38) });
            });
            return doc.save().then(function(u8){ return { bytes: u8, total: total }; });
          });
        });
      });
    }).then(function(o){
      var blob = new Blob([tbExactBytes(o.bytes)], { type: 'application/pdf' });
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<b>已加上页码 · ' + o.total + ' 页 · ' + tbFmtSize(blob.size) + '</b>' +
        '<div class="tool-acts" style="margin-top:8px">' +
        '<a class="primary" href="' + url + '" target="_blank" rel="noopener">打开 PDF</a>' +
        '<button type="button" class="ghost" id="ppnDown">下载 PDF</button></div>';
      tb$('#ppnDown').addEventListener('click', function(){ tbDownloadBlob(blob, '加了页码.pdf'); });
      tbToast('已加上页码');
    }).catch(function(e){
      var msg = (e && e.message) || '';
      tbToast(/encrypt/i.test(msg) ? '加密的 PDF 无法处理，请先解除加密' : '处理失败：可能是文件加密或格式特殊导致');
    }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新加页码';
    });
  });
}

/* ============================================================
   17. 二维码生成 qrcode
   ============================================================ */
function qrEscWifi(s){ return String(s).replace(/([\\;,:,"])/g, '\\$1'); }
function tbImplQrcode(body){
  var TYPES = ['文本/网址','WiFi','联系方式'];
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">二维码生成</b>' +
    tbSegHtml('qrt', TYPES, 0) +
    '<div id="qrtBox"></div>' +
    tbField('输出尺寸 (240~1000 px)', '<input class="tool-input" type="range" id="qrSize" min="240" max="1000" step="20" value="480"> <span id="qrSizeVal">480</span>') +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="qrGo">生成二维码</button></div>' +
    '<div class="tb-result" id="qrR" hidden></div>' +
    '</div>' +
    tbNote('二维码在本机生成，不上传任何服务器。内容越长，二维码越密集；过长时建议改用短链接。请勿用于制作虚假信息或误导性二维码。');
  var type = 0, lastContent = '';
  var box = tb$('#qrtBox', body), res = tb$('#qrR', body);
  tb$('#qrSize').addEventListener('input', function(){ tb$('#qrSizeVal').textContent = this.value; });
  function paintBox(){
    res.hidden = true;
    if (type === 0) box.innerHTML = tbField('内容', tbArea('qrContent', '粘贴网址，或输入任意文本', '', 3, 1000));
    else if (type === 1) box.innerHTML = tbField('WiFi 名称', tbText('qrWifiName', '', '', 32)) + tbField('密码', tbText('qrWifiPass', '', '', 64)) +
      tbField('加密方式', tbSelect('qrWifiEnc', ['WPA','WEP','NOPASS'], 0)) +
      tbNote('他人扫码即可连接该 WiFi，请勿在公共场合张贴含密码的二维码。');
    else box.innerHTML = tbField('姓名', tbText('qrCName', '', '', 20)) + tbField('电话', tbText('qrCPhone', '', '', 20)) + tbField('单位', tbText('qrCOrg', '', '', 30));
  }
  tbBindSeg(body, 'qrt', function(i){ type = i; paintBox(); });
  paintBox();
  function buildContent(){
    if (type === 0) return String(tb$('#qrContent').value || '').trim();
    if (type === 1) {
      var name = String(tb$('#qrWifiName').value || '').trim(), pass = String(tb$('#qrWifiPass').value || '');
      if (!name) return '';
      var enc = tb$('#qrWifiEnc').value;
      var enc2 = enc === 'NOPASS' ? 'nopass' : enc;
      var pass2 = enc2 === 'nopass' ? '' : pass;
      return 'WIFI:T:' + enc2 + ';S:' + qrEscWifi(name) + ';P:' + qrEscWifi(pass2) + ';;';
    }
    var n = String(tb$('#qrCName').value || '').trim(), p = String(tb$('#qrCPhone').value || '').trim(), o = String(tb$('#qrCOrg').value || '').trim();
    if (!n && !p) return '';
    return 'BEGIN:VCARD\nVERSION:3.0\nFN:' + n + '\nORG:' + o + '\nTEL:' + p + '\nEND:VCARD';
  }
  tb$('#qrGo').addEventListener('click', function(){
    var content = buildContent();
    if (!content) { tbToast('请先填写内容'); return; }
    var px = Number(tb$('#qrSize').value) || 480;
    try {
      var dataUrl = (typeof window.__xzQr === 'function') ? window.__xzQr(content, px) : null;
      if (!dataUrl) throw new Error('QR 组件不可用');
      lastContent = content;
      res.hidden = false;
      res.innerHTML = '<img src="' + dataUrl + '" alt="二维码" style="display:block;width:240px;max-width:100%;height:auto;border:1px solid var(--line);border-radius:8px">' +
        '<div class="tool-acts" style="margin-top:8px"><button type="button" class="ghost" id="qrCopyContent">复制内容</button>' +
        '<a class="primary" id="qrDown" download="二维码.png" href="' + dataUrl + '">保存二维码</a></div>';
      tb$('#qrCopyContent').addEventListener('click', function(){ tbCopy(lastContent); });
      tbToast('已生成');
    } catch (e) { tbToast('生成失败，内容可能过长'); }
  });
}

/* ============================================================
   18. 二维码解码 qrDecode
   ============================================================ */
function tbImplQrDecode(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">二维码解码</b>' +
    tbField('选择二维码图片', '<input class="tool-input" type="file" accept="image/*" id="qrdFile">') +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="qrdGo" disabled>开始解码</button></div>' +
    '<div class="tb-result" id="qrdR" hidden></div>' +
    '</div>' +
    '<div class="tb-card"><b class="tb-card-t">摄像头扫码</b>' +
    '<p class="tool-note">本机摄像头画面不上传；部分浏览器需 HTTPS 才能调用摄像头。</p>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="ghost" id="qrdCamStart">打开摄像头</button><button type="button" class="ghost" id="qrdCamStop" hidden>关闭摄像头</button></div>' +
    '<div id="qrdCamBox" hidden><video id="qrdVideo" style="width:100%;max-width:360px;border-radius:8px" playsinline muted></video></div>' +
    '</div>' +
    tbNote('二维码图片仅在本机处理，不上传服务器，他人不可见。');
  var file = null;
  var fileEl = tb$('#qrdFile', body), goBtn = tb$('#qrdGo', body), res = tb$('#qrdR', body);
  fileEl.addEventListener('change', function(){ file = fileEl.files && fileEl.files[0]; goBtn.disabled = !file; res.hidden = true; });
  function showResult(data){
    var t = /^https?:\/\//i.test(data) ? '网址链接' : (/^WIFI:/i.test(data) ? 'WiFi 信息' : (/^BEGIN:VCARD/i.test(data) ? '名片信息' : '文本内容'));
    res.hidden = false;
    res.innerHTML = '<b>解码结果 · ' + t + '</b><div class="tb-sub" style="word-break:break-all">' + tbEsc(data) + '</div>' +
      '<button type="button" class="ghost" id="qrdCopy" style="margin-top:8px">复制内容</button>';
    tb$('#qrdCopy').addEventListener('click', function(){ tbCopy(data); });
  }
  goBtn.addEventListener('click', function(){
    if (!file) { tbToast('请先选择图片'); return; }
    goBtn.disabled = true; goBtn.textContent = '解码中…';
    tbLoadScript('vendor/jsQR.js').then(function(){
      return tbFileToImage(file);
    }).then(function(x){
      var img = x.img;
      var maxSide = 640, scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      var w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
      var cv = tbCanvas(w, h), cx = cv.getContext('2d');
      cx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(x.url);
      var im = cx.getImageData(0, 0, w, h);
      var code = null;
      try { code = window.jsQR(im.data, w, h, { inversionAttempts: 'dontInvert' }); } catch (e) {}
      if (code && code.data) showResult(code.data);
      else tbToast('未识别到二维码：请确保二维码清晰完整、光线充足后重试');
    }).catch(function(){ tbToast('图片加载失败或解码组件不可用'); }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新解码';
    });
  });
  /* 摄像头扫码 */
  var stream = null, scanning = false, video = tb$('#qrdVideo', body), camBox = tb$('#qrdCamBox', body);
  tb$('#qrdCamStart', body).addEventListener('click', function(){
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { tbToast('这个浏览器不支持摄像头'); return; }
    tbLoadScript('vendor/jsQR.js').then(function(){
      return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    }).then(function(st){
      stream = st; scanning = true;
      camBox.hidden = false; tb$('#qrdCamStop').hidden = false;
      video.srcObject = st; video.play();
      var cv = tbCanvas(640, 480), cx = cv.getContext('2d');
      (function tick(){
        if (!scanning) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          var w = video.videoWidth, h = video.videoHeight;
          if (w && h) {
            var sc = Math.min(1, 640 / Math.max(w, h));
            cv.width = Math.round(w * sc); cv.height = Math.round(h * sc);
            cx.drawImage(video, 0, 0, cv.width, cv.height);
            var im = cx.getImageData(0, 0, cv.width, cv.height);
            var code = null;
            try { code = window.jsQR(im.data, cv.width, cv.height, { inversionAttempts: 'dontInvert' }); } catch (e) {}
            if (code && code.data) {
              showResult(code.data);
              scanning = false;
              if (stream) { stream.getTracks().forEach(function(t){ t.stop(); }); stream = null; }
              camBox.hidden = true; tb$('#qrdCamStop').hidden = true;
              return;
            }
          }
        }
        requestAnimationFrame(tick);
      })();
    }).catch(function(){ tbToast('打不开摄像头（可能没有权限或不是 HTTPS）'); });
  });
  tb$('#qrdCamStop', body).addEventListener('click', function(){
    scanning = false;
    if (stream) { stream.getTracks().forEach(function(t){ t.stop(); }); stream = null; }
    camBox.hidden = true; this.hidden = true;
  });
  tbOnCleanup(function(){ scanning = false; if (stream) { stream.getTracks().forEach(function(t){ t.stop(); }); stream = null; } });
}

/* ============================================================
   19. 考试倒计时 dateCalc
   ============================================================ */
function dcPad(n){ return n < 10 ? '0' + n : '' + n; }
function dcTodayStr(){ var d = new Date(); return d.getFullYear() + '-' + dcPad(d.getMonth() + 1) + '-' + dcPad(d.getDate()); }
function dcParseDay(s){
  var m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
function dcDiffDays(a, b){ return Math.round((b - a) / 86400000); }
var DC_KEY = 'tb_countdown_v1';
function tbImplDateCalc(body){
  body.innerHTML =
    '<div class="tb-seg-wrap">' + tbSegHtml('dct', ['倒计时','天数推算'], 0) + '</div>' +
    '<div id="dcPane"></div>' +
    tbNote('日期计算在本机完成，不上传任何服务器；目标保存在本机浏览器里。');
  var tab = 0, pane = tb$('#dcPane', body);
  function loadSaved(){ try { var o = JSON.parse(localStorage.getItem(DC_KEY) || '[]'); return Array.isArray(o) ? o : []; } catch (e) { return []; } }
  function saveSaved(list){ try { localStorage.setItem(DC_KEY, JSON.stringify(list.slice(0, 20))); } catch (e) {} }
  function paint(){
    if (tab === 0) {
      var saved = loadSaved();
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">倒计时</b>' +
        tbRow(tbField('目标名称', tbText('dcName', '目标名称，例如：考研初试', '', 20)) +
              tbField('目标日期', '<input class="tool-input" type="date" id="dcDate" value="' + dcTodayStr() + '">')) +
        '<div class="tb-result" id="dcRes"></div>' +
        '<div class="tool-acts" style="margin-top:8px"><button type="button" class="ghost" id="dcToday">设为今天</button><button type="button" class="primary" id="dcSave">保存目标</button></div></div>' +
        '<div class="tb-card"><b class="tb-card-t">已保存目标</b><div id="dcList">' +
        (saved.length ? saved.map(function(s, i){
          return '<div class="tb-mini-item"><span class="tb-mini-name">' + tbEsc(s.name) + ' · ' + tbEsc(s.date) + '</span>' +
            '<button type="button" class="tb-x" data-dcuse="' + i + '">查看</button><button type="button" class="tb-x" data-dcdel="' + i + '">✕</button></div>';
        }).join('') : '<div class="tb-sub">还没有保存的目标</div>') + '</div></div>';
      function calcDay(){
        var d = dcParseDay(tb$('#dcDate').value);
        var r = tb$('#dcRes');
        if (!d) { r.hidden = true; return; }
        var n = dcDiffDays(dcParseDay(dcTodayStr()), d);
        var txt = n > 0 ? '还有 ' + n + ' 天' : (n === 0 ? '就是今天' : '已过去 ' + Math.abs(n) + ' 天');
        r.hidden = false; r.innerHTML = '<b style="font-size:20px">' + txt + '</b>';
      }
      tb$('#dcDate').addEventListener('change', calcDay);
      calcDay();
      tb$('#dcToday').addEventListener('click', function(){ tb$('#dcDate').value = dcTodayStr(); calcDay(); });
      tb$('#dcSave').addEventListener('click', function(){
        var name = String(tb$('#dcName').value || '').trim();
        if (!name) { tbToast('请先填写目标名称'); return; }
        var date = tb$('#dcDate').value;
        if (!dcParseDay(date)) { tbToast('请选日期'); return; }
        var list = loadSaved().filter(function(x){ return x.name !== name; });
        list.unshift({ name: name, date: date, updatedAt: Date.now() });
        saveSaved(list);
        tbToast('已保存');
        paint();
      });
      pane.onclick = function(e){
        var b = e.target.closest('button'); if (!b) return;
        var arr = loadSaved(), i;
        if (b.hasAttribute('data-dcuse')) {
          i = Number(b.getAttribute('data-dcuse'));
          if (arr[i]) { tb$('#dcName').value = arr[i].name; tb$('#dcDate').value = arr[i].date; calcDay(); }
        } else if (b.hasAttribute('data-dcdel')) {
          i = Number(b.getAttribute('data-dcdel'));
          arr.splice(i, 1); saveSaved(arr); paint();
        }
      };
    } else {
      pane.innerHTML =
        '<div class="tb-card"><b class="tb-card-t">天数推算</b>' +
        tbField('起始日期', '<input class="tool-input" type="date" id="dcBase" value="' + dcTodayStr() + '">') +
        tbField('偏移天数（负数为往前推）', '<input class="tool-input" type="number" id="dcOff" step="1" value="30">') +
        '<div class="tb-result" id="dcOut"></div>' +
        '<div class="tool-acts" style="margin-top:8px"><button type="button" class="gold" id="dcToCount">把结果设为倒计时目标</button></div></div>';
      function calcOff(){
        var base = dcParseDay(tb$('#dcBase').value), off = parseInt(tb$('#dcOff').value, 10);
        var out = tb$('#dcOut');
        if (!base || !isFinite(off)) { out.hidden = true; return; }
        var d = new Date(base.getTime() + off * 86400000);
        var wk = ['日','一','二','三','四','五','六'][d.getDay()];
        var str = d.getFullYear() + '-' + dcPad(d.getMonth() + 1) + '-' + dcPad(d.getDate());
        var n = dcDiffDays(dcParseDay(dcTodayStr()), d);
        var near = n > 0 ? '距今 还有 ' + n + ' 天' : (n === 0 ? '就是今天' : '距今 已过 ' + Math.abs(n) + ' 天');
        out.hidden = false;
        out.innerHTML = '<b>' + str + '（周' + wk + '）</b><div class="tb-sub">' + near + '</div>';
        out.setAttribute('data-date', str);
      }
      tb$('#dcBase').addEventListener('change', calcOff);
      tb$('#dcOff').addEventListener('input', calcOff);
      calcOff();
      tb$('#dcToCount').addEventListener('click', function(){
        var d = tb$('#dcOut').getAttribute('data-date');
        if (!d) return;
        tab = 0;
        tb$$('.tb-seg [data-dct]', body).forEach(function(x){ x.classList.toggle('on', x.getAttribute('data-dct') === '0'); });
        paint();
        tb$('#dcDate').value = d;
        tb$('#dcDate').dispatchEvent(new Event('change'));
        tbToast('已把日期带到倒计时，填个名称保存吧');
      });
    }
  }
  tbBindSeg(body, 'dct', function(i){ tab = i; paint(); });
  paint();
}

/* ============================================================
   20. 单位换算 unitCalc
   ============================================================ */
var UC_CATS = [
  { key:'length', name:'长度', units:[ {k:'mm',n:'毫米 mm',f:0.001},{k:'cm',n:'厘米 cm',f:0.01},{k:'m',n:'米 m',f:1},{k:'km',n:'千米 km',f:1000},{k:'inch',n:'英寸 inch',f:0.0254},{k:'foot',n:'英尺 foot',f:0.3048},{k:'li',n:'里',f:500} ] },
  { key:'weight', name:'重量', units:[ {k:'mg',n:'毫克 mg',f:1e-6},{k:'g',n:'克 g',f:0.001},{k:'kg',n:'千克 kg',f:1},{k:'t',n:'吨 t',f:1000},{k:'jin',n:'斤',f:0.5},{k:'liang',n:'两',f:0.05},{k:'lb',n:'磅 lb',f:0.45359237} ] },
  { key:'area', name:'面积', units:[ {k:'m2',n:'平方米 m²',f:1},{k:'cm2',n:'平方厘米 cm²',f:0.0001},{k:'km2',n:'平方千米 km²',f:1e6},{k:'mu',n:'亩',f:666.6667},{k:'ha',n:'公顷 ha',f:10000},{k:'ft2',n:'平方英尺 ft²',f:0.09290304} ] },
  { key:'volume', name:'体积', units:[ {k:'ml',n:'毫升 mL',f:0.001},{k:'l',n:'升 L',f:1},{k:'m3',n:'立方米 m³',f:1000},{k:'gal',n:'加仑（美）',f:3.785411784} ] },
  { key:'temp', name:'温度', units:[ {k:'c',n:'摄氏度 ℃'},{k:'f',n:'华氏度 ℉'},{k:'k',n:'开尔文 K'} ] },
  { key:'data', name:'存储', units:[ {k:'b',n:'字节 B',f:1},{k:'kb',n:'KB',f:1024},{k:'mb',n:'MB',f:1048576},{k:'gb',n:'GB',f:1073741824},{k:'tb',n:'TB',f:1099511627776} ] },
  { key:'time', name:'时间', units:[ {k:'s',n:'秒 s',f:1},{k:'min',n:'分钟 min',f:60},{k:'h',n:'小时 h',f:3600},{k:'d',n:'天 d',f:86400},{k:'wk',n:'周',f:604800},{k:'mo',n:'月（30天）',f:2592000},{k:'yr',n:'年（365天）',f:31536000} ] }
];
function ucConvertTemp(v, from, to){
  var c;
  if (from === 'c') c = v; else if (from === 'f') c = (v - 32) * 5 / 9; else c = v - 273.15;
  if (to === 'c') return c; if (to === 'f') return c * 9 / 5 + 32; return c + 273.15;
}
function ucFmt(n){
  if (!isFinite(n)) return '—';
  var a = Math.abs(n);
  if (a >= 1e15 || (a > 0 && a < 1e-9)) return n.toExponential(4);
  var s = n.toFixed(6);
  if (s.indexOf('.') > -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}
function tbImplUnitCalc(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">单位换算</b>' +
    '<div class="tb-scales" id="ucCats"></div>' +
    '<div class="tb-row">' +
      tbField('数值', '<input class="tool-input" type="number" step="any" id="ucVal" value="1">') +
      '<button type="button" class="ghost tb-swap" id="ucSwap">⇄ 交换</button>' +
    '</div>' +
    '<div class="tb-row">' +
      tbField('从', '<select class="tool-input" id="ucFrom"></select>') +
      tbField('到', '<select class="tool-input" id="ucTo"></select>') +
    '</div>' +
    '<div class="tb-result" id="ucR" hidden></div>' +
    '<div id="ucQuick"></div>' +
    '</div>' +
    '<div class="tool-acts"><button type="button" class="ghost" id="ucCopy">复制结果</button></div>' +
    tbNote('换算在本机完成，不上传任何服务器。');
  var catIdx = 0, catsEl = tb$('#ucCats', body);
  catsEl.innerHTML = UC_CATS.map(function(c, i){ return '<button type="button" class="chip' + (i===0?' on':'') + '" data-uc="' + i + '">' + c.name + '</button>'; }).join('');
  var fromEl = tb$('#ucFrom', body), toEl = tb$('#ucTo', body), valEl = tb$('#ucVal', body), res = tb$('#ucR', body), quick = tb$('#ucQuick', body);
  var last = '';
  function fillSelects(){
    var u = UC_CATS[catIdx].units;
    fromEl.innerHTML = u.map(function(x){ return '<option value="' + x.k + '">' + x.n + '</option>'; }).join('');
    toEl.innerHTML = fromEl.innerHTML;
    fromEl.value = u[0].k;
    toEl.value = u[Math.min(1, u.length - 1)].k;
  }
  function convert(){
    var cat = UC_CATS[catIdx], v = parseFloat(valEl.value);
    var from = cat.units.filter(function(x){ return x.k === fromEl.value; })[0];
    var to = cat.units.filter(function(x){ return x.k === toEl.value; })[0];
    if (!from || !to || !isFinite(v)) { res.hidden = true; last = ''; quick.innerHTML = ''; return; }
    var out = cat.key === 'temp' ? ucConvertTemp(v, from.k, to.k) : v * from.f / to.f;
    var unitFactor = cat.key === 'temp' ? ucConvertTemp(1, from.k, to.k) : from.f / to.f;
    last = ucFmt(out) + ' ' + to.n;
    res.hidden = false;
    res.innerHTML = '<b style="font-size:20px">' + ucFmt(out) + ' ' + to.n + '</b><div class="tb-sub">1 ' + from.n + ' = ' + ucFmt(unitFactor) + ' ' + to.n + '</div>';
    quick.innerHTML = '<div class="tb-sub" style="margin-top:8px">同时换算为</div><div class="tb-quick">' +
      cat.units.filter(function(x){ return x.k !== to.k && x.k !== from.k; }).map(function(x){
        var o = cat.key === 'temp' ? ucConvertTemp(v, from.k, x.k) : v * from.f / x.f;
        return '<div class="tb-quick-cell">' + x.n + '<b>' + ucFmt(o) + '</b></div>';
      }).join('') + '</div>';
  }
  catsEl.addEventListener('click', function(e){
    var b = e.target.closest('[data-uc]'); if (!b) return;
    catIdx = Number(b.getAttribute('data-uc'));
    tb$$('[data-uc]', catsEl).forEach(function(x){ x.classList.toggle('on', x === b); });
    fillSelects(); convert();
  });
  [fromEl, toEl, valEl].forEach(function(el){ el.addEventListener('input', convert); el.addEventListener('change', convert); });
  tb$('#ucSwap', body).addEventListener('click', function(){
    var a = fromEl.value; fromEl.value = toEl.value; toEl.value = a; convert();
  });
  tb$('#ucCopy', body).addEventListener('click', function(){ if (last) tbCopy(last); else tbToast('先输入数值'); });
  fillSelects(); convert();
}

/* ============================================================
   21. 密码生成 password
   ============================================================ */
var PW_SETS = {
  lower: 'abcdefghijkmnpqrstuvwxyz', upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ', digit: '23456789', symbol: '!@#$%^&*-_=+'
};
var PW_SETS_RAW = {
  lower: 'abcdefghijklmnopqrstuvwxyz', upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', digit: '0123456789', symbol: '!@#$%^&*-_=+'
};
function pwRandInt(n){
  if (window.crypto && crypto.getRandomValues) {
    var a = new Uint32Array(1); crypto.getRandomValues(a);
    return a[0] % n;
  }
  return Math.floor(Math.random() * n);
}
function pwShuffle(arr){
  for (var i = arr.length - 1; i > 0; i--) { var j = pwRandInt(i + 1); var t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
  return arr;
}
function tbImplPassword(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">密码生成</b>' +
    tbField('长度 (6~32)', '<input class="tool-input" type="range" id="pwLen" min="6" max="32" value="16"> <span id="pwLenVal">16</span>') +
    '<div class="tb-checks">' +
      '<label class="tb-check"><input type="checkbox" id="pwLower" checked><span>小写字母</span></label>' +
      '<label class="tb-check"><input type="checkbox" id="pwUpper" checked><span>大写字母</span></label>' +
      '<label class="tb-check"><input type="checkbox" id="pwDigit" checked><span>数字</span></label>' +
      '<label class="tb-check"><input type="checkbox" id="pwSymbol"><span>符号</span></label>' +
      '<label class="tb-check"><input type="checkbox" id="pwAvoid" checked><span>避免易混淆字符（0/O、1/l）</span></label>' +
    '</div>' +
    '<div class="tb-result" id="pwR"></div>' +
    '<div class="tb-sub" id="pwMeta"></div>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="pwGen">重新生成</button><button type="button" class="ghost" id="pwCopy">复制密码</button></div>' +
    '</div>' +
    tbNote('密码在本机随机生成，不联网、不上传、不记录。请勿将重要账号密码保存在任何联网应用中。');
  var lenEl = tb$('#pwLen', body);
  lenEl.addEventListener('input', function(){ tb$('#pwLenVal').textContent = this.value; });
  var last = '';
  function gen(){
    var len = Number(lenEl.value) || 16;
    var avoid = tb$('#pwAvoid').checked;
    var sets = avoid ? PW_SETS : PW_SETS_RAW;
    var pool = '', required = [];
    ['lower','upper','digit','symbol'].forEach(function(k){
      if (tb$('#pw' + k[0].toUpperCase() + k.slice(1)).checked) { pool += sets[k]; required.push(sets[k]); }
    });
    if (!pool) { tbToast('至少保留一类字符'); return; }
    var arr = [];
    required.forEach(function(s){ arr.push(s[pwRandInt(s.length)]); });
    while (arr.length < len) arr.push(pool[pwRandInt(pool.length)]);
    arr = pwShuffle(arr).slice(0, len);
    last = arr.join('');
    var entropy = len * Math.log2(pool.length);
    var st = entropy >= 100 ? 4 : entropy >= 75 ? 3 : entropy >= 50 ? 2 : 1;
    var txt = ['','较弱','一般','较强','很强'][st];
    var col = ['', 'var(--err-tx)', 'var(--warn-tx)', '#2563eb', 'var(--ok)'][st];
    tb$('#pwR', body).innerHTML = '<b style="font-size:19px;font-family:ui-monospace,Menlo,Consolas,monospace;word-break:break-all">' + tbEsc(last) + '</b>';
    tb$('#pwMeta', body).innerHTML = '强度：<b style="color:' + col + '">' + txt + '</b> · 信息熵 ' + entropy.toFixed(1) + ' bit。熵值越高越难被猜到。重要账号建议 12 位以上，并包含大小写与数字。';
  }
  tb$('#pwGen', body).addEventListener('click', gen);
  tb$('#pwCopy', body).addEventListener('click', function(){ if (last) tbCopy(last); });
  ['pwLower','pwUpper','pwDigit','pwSymbol','pwAvoid'].forEach(function(id){
    tb$('#' + id, body).addEventListener('change', gen);
  });
  lenEl.addEventListener('change', gen);
  gen();
}

/* ============================================================
   22. 图片尺寸换算 imgSize
   ============================================================ */
var ISZ_PRESETS = [
  { name:'一寸', mm:'25×35', px300:'295×413' }, { name:'小一寸', mm:'22×32', px300:'260×378' },
  { name:'二寸', mm:'35×49', px300:'413×579' }, { name:'小二寸', mm:'35×45', px300:'413×531' },
  { name:'大一寸', mm:'33×48', px300:'390×567' }, { name:'港澳通行证', mm:'33×48', px300:'390×567' },
  { name:'身份证', mm:'26×32', px300:'358×441' }, { name:'驾驶证', mm:'22×32', px300:'260×378' },
  { name:'社保卡', mm:'26×32', px300:'358×441' }, { name:'报名照', mm:'25×35', px300:'295×413' },
  { name:'护照', mm:'33×48', px300:'390×567' }, { name:'学生证', mm:'33×48', px300:'390×567' }
];
function tbImplImgSize(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">图片尺寸换算</b>' +
    '<div class="tb-scales" id="iszPresets"></div>' +
    tbField('分辨率 DPI', tbSelect('iszDpi', [72, 96, 150, 300, 350], 3)) +
    tbRow(tbField('像素宽 px', tbNum('iszPxW', '', 295)) + tbField('像素高 px', tbNum('iszPxH', '', 413))) +
    tbRow(tbField('毫米宽 mm', tbNum('iszMmW', '', 25)) + tbField('毫米高 mm', tbNum('iszMmH', '', 35))) +
    '<div class="tb-result" id="iszR"></div>' +
    '</div>' +
    '<div class="tool-acts"><a class="ghost" href="#/tool/idPhoto">去做证件照换底 ›</a></div>' +
    tbNote('计算结果为本机纯数学换算，仅供参考。各家报名系统像素要求略有差异，请以官方说明为准。');
  var pxW = tb$('#iszPxW', body), pxH = tb$('#iszPxH', body), mmW = tb$('#iszMmW', body), mmH = tb$('#iszMmH', body), dpiEl = tb$('#iszDpi', body), res = tb$('#iszR', body);
  tb$('#iszPresets', body).innerHTML = ISZ_PRESETS.map(function(p, i){ return '<button type="button" class="chip" data-isz="' + i + '">' + p.name + '</button>'; }).join('');
  tb$('#iszPresets', body).addEventListener('click', function(e){
    var b = e.target.closest('[data-isz]'); if (!b) return;
    var p = ISZ_PRESETS[Number(b.getAttribute('data-isz'))];
    var mm = p.mm.split('×'), px = p.px300.split('×');
    mmW.value = mm[0]; mmH.value = mm[1]; pxW.value = px[0]; pxH.value = px[1];
    dpiEl.value = '300'; calc();
  });
  function calc(){
    var dpi = Number(dpiEl.value) || 300;
    var pw = parseFloat(pxW.value), ph = parseFloat(pxH.value), mw = parseFloat(mmW.value), mh = parseFloat(mmH.value);
    var outMmW = pw / dpi * 25.4, outMmH = ph / dpi * 25.4;
    var outPxW = Math.round(mw / 25.4 * dpi), outPxH = Math.round(mh / 25.4 * dpi);
    res.innerHTML = '<b>' + (isFinite(pw) && isFinite(ph) && dpi ? (pw + '×' + ph + ' px = ' + outMmW.toFixed(1) + '×' + outMmH.toFixed(1) + ' mm = ' + (outMmW/10).toFixed(2) + '×' + (outMmH/10).toFixed(2) + ' cm = ' + (outMmW/25.4).toFixed(2) + '×' + (outMmH/25.4).toFixed(2) + ' inch') : '—') + '</b>' +
      (isFinite(mw) && isFinite(mh) && dpi ? '<div class="tb-sub">' + mw + '×' + mh + ' mm（' + dpi + ' dpi）≈ ' + outPxW + '×' + outPxH + ' px</div>' : '');
  }
  [pxW, pxH, mmW, mmH].forEach(function(el){ el.addEventListener('input', calc); });
  dpiEl.addEventListener('change', calc);
  calc();
}

/* ============================================================
   23. 逢考必过头像框 avatarFrame
   ============================================================ */
var AF_FRAMES = [
  { key:'gold', name:'金榜题名', color1:'#F7C948', color2:'#E8A33D', text:'金榜题名' },
  { key:'red', name:'逢考必过', color1:'#FF5A5F', color2:'#D62B32', text:'逢考必过' },
  { key:'blue', name:'一举上岸', color1:'#4A90E2', color2:'#2B6CF0', text:'一举上岸' },
  { key:'green', name:'旗开得胜', color1:'#5BD48C', color2:'#2FA867', text:'旗开得胜' },
  { key:'purple', name:'未来可期', color1:'#B06BE8', color2:'#8B3FD1', text:'未来可期' }
];
var AF_WISHES = ['愿你所求皆如愿','稳住，我们能赢','所有努力都有回响','这一次，一定过','把焦虑交给时间','上岸就差这一步'];
function afRoundRect(ctx, x, y, w, h, r){
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function tbImplAvatarFrame(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">逢考必过头像框</b>' +
    tbField('选择头像', '<input class="tool-input" type="file" accept="image/*" id="afFile">') +
    tbField('边框', tbSelect('afFrame', AF_FRAMES.map(function(f, i){ return { v:i, t:f.name }; }), 0)) +
    '<label class="tb-check"><input type="checkbox" id="afWish" checked><span>带祝福语</span></label>' +
    tbField('祝福语', tbSelect('afWishSel', AF_WISHES, 0)) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="ghost" id="afShuffle">换一句</button><button type="button" class="primary" id="afGo" disabled>生成头像框</button></div>' +
    '<div class="tb-result" id="afR" hidden></div>' +
    '</div>' +
    tbNote('头像在本机合成，不上传任何服务器。娱乐用途，考试结果以实际成绩为准。');
  var file = null;
  var fileEl = tb$('#afFile', body), goBtn = tb$('#afGo', body), res = tb$('#afR', body), afImgUrl = '';
  fileEl.addEventListener('change', function(){ file = fileEl.files && fileEl.files[0]; goBtn.disabled = !file; res.hidden = true; });
  tb$('#afShuffle', body).addEventListener('click', function(){
    var sel = tb$('#afWishSel', body), cur = Number(sel.value);
    var n = cur; for (var i = 0; i < 10 && n === cur; i++) n = pwRandInt(AF_WISHES.length);
    sel.value = String(n);
  });
  goBtn.addEventListener('click', function(){
    if (!file) { tbToast('请先选择头像'); return; }
    var frame = AF_FRAMES[Number(tb$('#afFrame').value) || 0];
    var showWish = tb$('#afWish').checked;
    var wish = AF_WISHES[Number(tb$('#afWishSel').value) || 0];
    goBtn.disabled = true; goBtn.textContent = '生成中…';
    tbFileToImage(file).then(function(x){
      afImgUrl = x.url;
      var img = x.img, S = 800, wishH = showWish ? 130 : 0;
      var cv = tbCanvas(S, S + wishH), cx = cv.getContext('2d');
      var bg = cx.createLinearGradient(0, 0, S, S + wishH);
      bg.addColorStop(0, '#2B3A55'); bg.addColorStop(1, '#1C2536');
      cx.fillStyle = bg; cx.fillRect(0, 0, S, S + wishH);
      var pad = 70, cxx = S / 2, cyy = S / 2, R = S / 2 - pad;
      cx.save(); cx.beginPath(); cx.arc(cxx, cyy, R, 0, Math.PI * 2); cx.clip();
      var d = 2 * R, sc = Math.max(d / img.width, d / img.height);
      var dw = img.width * sc, dh = img.height * sc;
      cx.drawImage(img, cxx - dw / 2, cyy - dh / 2, dw, dh);
      cx.restore();
      var bw = 22;
      var rg = cx.createLinearGradient(cxx - R, cyy - R, cxx + R, cyy + R);
      rg.addColorStop(0, frame.color1); rg.addColorStop(1, frame.color2);
      cx.beginPath(); cx.arc(cxx, cyy, R + bw / 2, 0, Math.PI * 2);
      cx.lineWidth = bw; cx.strokeStyle = rg; cx.stroke();
      cx.beginPath(); cx.arc(cxx, cyy, R + bw + 5, 0, Math.PI * 2);
      cx.lineWidth = 3; cx.strokeStyle = 'rgba(255,255,255,0.35)'; cx.stroke();
      if (showWish) {
        var wg = cx.createLinearGradient(60, 0, S - 60, 0);
        wg.addColorStop(0, frame.color1); wg.addColorStop(1, frame.color2);
        cx.fillStyle = wg;
        afRoundRect(cx, 60, S + 18, S - 120, wishH - 36, (wishH - 36) / 2);
        cx.fill();
        cx.textAlign = 'center'; cx.textBaseline = 'middle';
        cx.fillStyle = '#fff'; cx.font = 'bold 54px sans-serif';
        cx.fillText(frame.text, S / 2, S + wishH / 2 - 6 - 12);
        cx.font = '30px sans-serif'; cx.fillStyle = 'rgba(255,255,255,0.92)';
        cx.fillText(wish, S / 2, S + wishH / 2 - 6 + 38);
      }
      return tbCanvasBlob(cv, 'image/jpeg', 0.95);
    }).then(function(blob){
      if (afImgUrl) { URL.revokeObjectURL(afImgUrl); afImgUrl = ''; }
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<img src="' + url + '" alt="头像框" style="display:block;max-width:240px;border-radius:10px;margin-bottom:8px">' +
        '<button type="button" class="primary" id="afDown">保存到本地</button>';
      tb$('#afDown').addEventListener('click', function(){ tbDownloadBlob(blob, '逢考必过头像框.jpg'); });
      tbToast('已生成');
    }).catch(function(){ tbToast('生成失败，请换张头像重试'); }).then(function(){
      goBtn.disabled = false; goBtn.textContent = '重新生成';
    });
  });
}
/* __AF_END__ */

/* ============================================================
   24. 抽签决定 drawLots
   ============================================================ */
var DL_PRESETS = [
  { key:'subject', name:'今天先学哪科', items:['专业课','英语','政治','数学','真题复盘','背单词','错题整理'] },
  { key:'task', name:'现在做什么', items:['背知识点','做套卷','看网课','整理错题','默写框架','读资料/文献','休息 10 分钟'] },
  { key:'eat', name:'今天吃什么', items:['食堂一楼','食堂二楼','麻辣烫','盖浇饭','面条','黄焖鸡','随便吃点','点外卖'] },
  { key:'rest', name:'要不要休息', items:['再学 30 分钟','立刻休息','出去走走','喝口水接着干','睡 20 分钟'] }
];
function tbImplDrawLots(body){
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">抽签决定</b>' +
    tbSegHtml('dls', DL_PRESETS.map(function(p){ return p.name; }), 0) +
    '<label class="tb-check"><input type="checkbox" id="dlCustom"><span>使用自定义候选项</span></label>' +
    '<div id="dlCustomBox" hidden>' + tbArea('dlItems', '每行一个，也可以用逗号或顿号分隔', '', 4, 1000) + '</div>' +
    '<div class="tb-tags" id="dlTags"></div>' +
    '<div class="tb-result" id="dlR" style="text-align:center"><b id="dlBig" style="font-size:24px">准备好了就抽一个</b></div>' +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="primary" id="dlGo">抽 一 个</button><button type="button" class="ghost" id="dlCopy">复制结果</button></div>' +
    '</div>' +
    '<div class="tb-card"><b class="tb-card-t">刚才抽到（仅本机暂存）</b><div id="dlHist"><div class="tb-sub">还没有记录</div></div>' +
    '<button type="button" class="ghost tb-btn" id="dlClear" style="margin-top:6px">清空记录</button></div>' +
    tbNote('随机在本机产生，不联网、不上传、不记录。纯娱乐用途，重要决定请自行判断。');
  var presetIdx = 0, history = [], rolling = false, last = '';
  var big = tb$('#dlBig', body);
  function items(){
    if (tb$('#dlCustom', body).checked) {
      return String(tb$('#dlItems', body).value || '').split(/[\n,，、]+/).map(function(s){ return s.trim(); }).filter(Boolean);
    }
    return DL_PRESETS[presetIdx].items;
  }
  function paintTags(){
    var list = items();
    tb$('#dlTags', body).innerHTML = list.map(function(t){ return '<span class="tb-tag2">' + tbEsc(t) + '</span>'; }).join('');
  }
  function paintHist(){
    tb$('#dlHist', body).innerHTML = history.length ? history.map(function(h){
      return '<div class="tb-mini-item"><span class="tb-mini-name">' + tbEsc(h.text) + '</span><span class="tb-sub">' + tbEsc(h.time) + '</span></div>';
    }).join('') : '<div class="tb-sub">还没有记录</div>';
  }
  tbBindSeg(body, 'dls', function(i){ presetIdx = i; paintTags(); });
  tb$('#dlCustom', body).addEventListener('change', function(){
    tb$('#dlCustomBox', body).hidden = !this.checked;
    paintTags();
  });
  tb$('#dlItems', body).addEventListener('input', paintTags);
  tb$('#dlGo', body).addEventListener('click', function(){
    if (rolling) return;
    var list = items();
    if (!list.length) { tbToast('请先添加候选项'); return; }
    rolling = true;
    var total = 18, n = 0;
    var timer = setInterval(function(){
      big.textContent = list[pwRandInt(list.length)];
      n++;
      if (n >= total) {
        clearInterval(timer);
        var final = list[pwRandInt(list.length)];
        big.textContent = final;
        last = final;
        var d = new Date();
        history.unshift({ text: final, time: (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes() });
        history = history.slice(0, 6);
        paintHist();
        rolling = false;
        if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) {} }
      }
    }, 70);
    tbOnCleanup(function(){ clearInterval(timer); });
  });
  tb$('#dlCopy', body).addEventListener('click', function(){ if (last) tbCopy(last); else tbToast('先抽一个'); });
  tb$('#dlClear', body).addEventListener('click', function(){ history = []; paintHist(); });
  paintTags(); paintHist();
}

/* ============================================================
   25. 逢考必过符 luckCard
   ============================================================ */
var LC_THEMES = [
  { key:'gold', name:'金榜题名', bg1:'#8B1E2D', bg2:'#C0392B', fg:'#F5D9A0', sub:'#E8B863' },
  { key:'blue', name:'逢考必过', bg1:'#1B3A6B', bg2:'#2B6CF0', fg:'#EAF1FF', sub:'#9DBDF5' },
  { key:'green', name:'稳过上岸', bg1:'#14532D', bg2:'#1F8A4C', fg:'#E8F8EE', sub:'#9AD8B0' },
  { key:'purple', name:'一举夺魁', bg1:'#3B1E63', bg2:'#7C3AED', fg:'#F3EAFE', sub:'#C4A5F0' }
];
var LC_WORDS = ['笔之所至，皆为坦途','愿你合上笔盖的瞬间，有侠客收剑入鞘的骄傲','所有运气，都是努力的副产品','上岸的路上，每一步都算数','会做的全对，蒙的全中','关关难过关关过，前路漫漫亦灿灿','沉住气，稳住心，你能赢','今天多背一页，明天少求一人'];
function tbImplLuckCard(body){
  var d = new Date();
  var defaultDate = d.getFullYear() + '.' + (d.getMonth() + 1) + '.' + d.getDate();
  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">逢考必过符</b>' +
    tbField('主题', tbSelect('lcTheme', LC_THEMES.map(function(t, i){ return { v:i, t:t.name }; }), 0)) +
    tbField('科目 / 备注（最多 14 字）', tbText('lcSubject', '如：中药学 120 分', '', 14)) +
    tbField('日期', tbText('lcDate', '', defaultDate, 12)) +
    tbField('祝福语', tbSelect('lcWish', LC_WORDS, 0)) +
    '<div class="tool-acts" style="margin-top:8px"><button type="button" class="ghost" id="lcShuffle">换一句祝福</button><button type="button" class="primary" id="lcGo">生成上岸符</button></div>' +
    '<div class="tb-result" id="lcR" hidden></div>' +
    '</div>' +
    tbNote('本功能为娱乐性质的自我激励，不构成任何结果承诺。上岸靠的是扎实复习，加油。');
  var res = tb$('#lcR', body);
  tb$('#lcShuffle', body).addEventListener('click', function(){
    var sel = tb$('#lcWish', body), cur = Number(sel.value), n = cur;
    for (var i = 0; i < 10 && n === cur; i++) n = pwRandInt(LC_WORDS.length);
    sel.value = String(n);
  });
  tb$('#lcGo', body).addEventListener('click', function(){
    var th = LC_THEMES[Number(tb$('#lcTheme', body).value) || 0];
    var subject = String(tb$('#lcSubject', body).value || '').trim() || '上岸';
    var dateText = String(tb$('#lcDate', body).value || '').trim() || defaultDate;
    var wish = LC_WORDS[Number(tb$('#lcWish', body).value) || 0];
    var W = 600, H = 900;
    var cv = tbCanvas(W, H), cx = cv.getContext('2d');
    var bg = cx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, th.bg1); bg.addColorStop(1, th.bg2);
    cx.fillStyle = bg; cx.fillRect(0, 0, W, H);
    cx.strokeStyle = th.sub; cx.lineWidth = 6; cx.strokeRect(28, 28, W - 56, H - 56);
    cx.lineWidth = 2; cx.strokeRect(44, 44, W - 88, H - 88);
    cx.fillStyle = th.fg;
    [[60,60],[540,60],[60,840],[540,840]].forEach(function(p){ cx.beginPath(); cx.arc(p[0], p[1], 6, 0, Math.PI * 2); cx.fill(); });
    cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.font = '32px sans-serif'; cx.fillStyle = th.sub;
    cx.fillText('· 上 岸 符 ·', W / 2, 130);
    cx.font = 'bold 108px sans-serif'; cx.fillStyle = th.fg;
    var chars = th.name.split('');
    chars.forEach(function(c, i){ cx.fillText(c, W / 2, 250 + i * 128); });
    cx.font = '30px sans-serif'; cx.fillStyle = th.sub;
    cx.fillText(subject.slice(0, 14), W / 2, 760);
    cx.font = '26px sans-serif'; cx.fillStyle = th.fg;
    var lineW = W - 160, lines = [], curLine = '';
    for (var i = 0; i < wish.length; i++) {
      var test = curLine + wish[i];
      if (cx.measureText(test).width > lineW && curLine) { lines.push(curLine); curLine = wish[i]; }
      else curLine = test;
    }
    if (curLine) lines.push(curLine);
    lines.slice(0, 2).forEach(function(ln, i){ cx.fillText(ln, W / 2, 806 + i * 38); });
    cx.font = '24px sans-serif'; cx.fillStyle = th.sub;
    cx.fillText(dateText + ' 祈', W / 2, H - 74);
    tbCanvasBlob(cv, 'image/png', 1).then(function(blob){
      var url = URL.createObjectURL(blob);
      res.hidden = false;
      res.innerHTML = '<img src="' + url + '" alt="上岸符" style="display:block;max-width:260px;border-radius:10px;margin-bottom:8px">' +
        '<button type="button" class="primary" id="lcDown">保存到本地</button>';
      tb$('#lcDown').addEventListener('click', function(){ tbDownloadBlob(blob, '上岸符.png'); });
      tbToast('符已生成');
    }).catch(function(){ tbToast('生成失败，请重试'); });
  });
}

/* ============================================================
   26. AI 改写 · 降重（付费：兑换码换次数）
   ============================================================ */
function tbImplAiRewrite(body){
  var mode = 'dup';
  var quota = 0;
  var last = '';
  var R = window.RedeemCore;
  var apiBase = ((window.SITE_CONFIG && window.SITE_CONFIG.BASE) || location.origin) + '/ai';

  body.innerHTML =
    '<div class="tb-card"><b class="tb-card-t">AI 改写 · 降重</b>' +
      tbField('要改写的文本（一次额度最多 6000 字）', tbArea('aiText', '把论文段落或长文粘贴进来', '', 8, 6000)) +
      tbSegHtml('aiMode', ['降重', '降 AI 率', '双降'], 0) +
      '<div class="tb-sub" id="aiQuota">剩余次数：读取中…</div>' +
      '<div class="tool-acts" style="margin-top:8px">' +
        '<button type="button" class="ghost" id="aiFree">免费试改 300 字</button>' +
        '<button type="button" class="primary" id="aiPay">用次数改写全文</button>' +
      '</div>' +
      '<div class="tb-field" style="margin-top:10px"><span class="tb-field-l">兑换码</span>' +
        '<span style="display:flex;gap:8px"><input class="tool-input" id="aiCode" maxlength="20" placeholder="ABCD-2345">' +
        '<button type="button" class="ghost" id="aiRedeem">兑换</button></span></div>' +
      tbResultBox('aiOut') +
      '<div class="tb-sub" id="aiMsg"></div>' +
    '</div>';
  tbNote('这一步会把文本发到站点的 AI 服务，只改表达、不改内容；结果由 AI 生成，请自行核对。降重与降 AI 率都不承诺具体比例。');

  var textEl = tb$('#aiText', body);
  var msgEl = tb$('#aiMsg', body);
  var outEl = tb$('#aiOut', body);
  var quotaEl = tb$('#aiQuota', body);

  function say(t){ msgEl.textContent = t || ''; }
  function myToken(){
    try { return (typeof TOKEN !== 'undefined' && TOKEN) ? TOKEN : String(localStorage.getItem('xz_token') || ''); }
    catch (e) { return ''; }
  }
  function refreshQuota(){
    if (!window.__redeem) { quotaEl.textContent = '剩余次数：读取失败'; return; }
    window.__redeem.getQuota().then(function(r){
      quota = (r && r.ok) ? Number(r.quota || 0) : 0;
      quotaEl.textContent = '剩余次数：' + quota + ' 次 · 免费试改今天还剩 ' + ((r && r.freeLeft) ? 1 : 0) + ' 次';
    }).catch(function(){
      quotaEl.textContent = '剩余次数：读取失败（数据库还没上新函数？）';
    });
  }
  function call(text, preview){
    return fetch(apiBase + '/rewrite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, mode: mode, token: myToken(), preview: !!preview })
    }).then(function(res){
      return res.text().then(function(t){
        var j = null; try { j = JSON.parse(t); } catch (e) {}
        return { ok: res.ok, data: j || { msg: '服务没返回内容' } };
      });
    }).catch(function(){
      return { ok: false, data: { msg: '网络错误，连不上服务' } };
    });
  }
  function show(text){
    last = text;
    tbShowResult(outEl,
      '<div style="white-space:pre-wrap;line-height:1.7">' + tbEsc(text) + '</div>' +
      '<div class="tool-acts" style="margin-top:8px">' +
        '<button type="button" class="ghost" data-ai-copy="1">复制结果</button>' +
        '<button type="button" class="ghost" data-ai-dl="1">下载 txt</button>' +
      '</div>');
    var c = tb$('[data-ai-copy]', outEl), d = tb$('[data-ai-dl]', outEl);
    if (c) c.addEventListener('click', function(){ tbCopy(last); });
    if (d) d.addEventListener('click', function(){
      tbDownloadBlob(new Blob([last], { type: 'text/plain;charset=utf-8' }), '改写结果.txt');
    });
  }

  tbBindSeg(body, 'aiMode', function(i){ mode = ['dup', 'ai', 'both'][i] || 'dup'; });

  tb$('#aiFree', body).addEventListener('click', function(){
    var t = textEl.value || '';
    if (!t.trim()) { say('先粘贴要改写的文本'); return; }
    say('改写中…');
    call(R.previewText(t), true).then(function(res){
      if (!res.ok) { say((res.data && res.data.msg) || '免费试改失败'); return; }
      show(res.data.text);
      say('免费试改完成（只改了前 300 字）');
      refreshQuota();
    });
  });

  tb$('#aiPay', body).addEventListener('click', function(){
    var t = textEl.value || '';
    if (!t.trim()) { say('先粘贴要改写的文本'); return; }
    var need = R.quotaNeeded(t);
    if (quota < need) { say('次数不够（这次需要 ' + need + ' 次），在下面输入兑换码充值'); return; }
    say('改写中…');
    call(t, false).then(function(res){
      if (!res.ok) { say((res.data && res.data.msg) || '改写失败'); refreshQuota(); return; }
      show(res.data.text);
      say('改写完成');
      refreshQuota();
    });
  });

  tb$('#aiRedeem', body).addEventListener('click', function(){
    var code = tb$('#aiCode', body).value || '';
    if (!window.__redeem) { say('兑换功能没加载'); return; }
    if (!R.isCodeFormat(code)) { say('兑换码格式不对（8 位字母数字，如 ABCD-2345）'); return; }
    window.__redeem.applyCode(code).then(function(r){
      if (!r || !r.ok) { say((r && r.msg) || '兑换失败'); return; }
      say('兑换成功，本次到账 ' + r.added + ' 次');
      tb$('#aiCode', body).value = '';
      refreshQuota();
    }).catch(function(){ say('兑换失败：网络错误'); });
  });

  refreshQuota();
}

/* ============================================================
   工具实现表 & 对外钩子
   ============================================================ */
var TB_IMPL = {
  solCalc: tbImplSolCalc, centrifuge: tbImplCentrifuge, clinScale: tbImplClinScale, clinFormula: tbImplClinFormula,
  sciStat: tbImplSciStat, randGroup: tbImplRandGroup,
  idPhoto: tbImplIdPhoto, imgCompress: tbImplImgCompress, imgConvert: tbImplImgConvert, imgEdit: tbImplImgEdit,
  imgStitch: tbImplImgStitch, imgSplit: tbImplImgSplit, paperRestore: tbImplPaperRestore,
  img2pdf: tbImplImg2Pdf, pdfTool: tbImplPdfTool, pdfPageNum: tbImplPdfPageNum,
  qrcode: tbImplQrcode, qrDecode: tbImplQrDecode, dateCalc: tbImplDateCalc, unitCalc: tbImplUnitCalc,
  password: tbImplPassword, imgSize: tbImplImgSize,
  avatarFrame: tbImplAvatarFrame, drawLots: tbImplDrawLots, luckCard: tbImplLuckCard,
  aiRewrite: tbImplAiRewrite
};
window.__tbHome = tbRenderHome;
window.__tbMount = tbMountTool;
window.__tbCleanup = tbRunCleanup;
window.__tbInfo = TB_INFO;

/* toolbox.js 在主脚本之后才加载；如果打开页面时 hash 已经是 #/toolbox 或 #/tool/<id>，
   主脚本执行时函数还不存在，这里补画一次。 */
try {
  if (location.hash.indexOf('#/tool') === 0 && typeof window.__tbRedraw === 'function') window.__tbRedraw();
} catch (e) {}
})();
