// 无头几何自证：设置窗口吸顶栏与滚动容器顶边是否严丝合缝。
//
// 直接取脚本真实注入的两段样式（settingsBase / settingsLayoutOverrides），
// 拼一个同构的最小页面，用 Chrome headless 渲染后量 dock 顶边与滚动容器顶边的差值。
// 差值不为 0 就是用户看到的那条缝；同时把吸顶栏高度与落点偏移一起报出来。
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const stylePath = join(here, '..', 'src', 'bilibili-history', 'modules', '20-inject-style.js');
const source = readFileSync(stylePath, 'utf8');

function cutBlock(key) {
    const start = source.indexOf(`${key}: \``);
    if (start < 0) throw new Error(`样式块缺失：${key}`);
    const from = start + `${key}: \``.length;
    const end = source.indexOf('`,', from);
    if (end < 0) throw new Error(`样式块未闭合：${key}`);
    return source.slice(from, end);
}

const css = [cutBlock('settingsBase'), cutBlock('settingsLayoutOverrides')].join('\n');

const groups = Array.from({ length: 9 }, (_, index) => `
      <div class="bvh-setting-group" id="bvh-group-g${index}">
        <h4>分组 ${index + 1}</h4>
        <h5 class="bvh-sub" id="bvh-sub-${index}">小节一</h5>
        ${'<div class="bvh-setting-row"><span>设置项</span><div class="bvh-setting-control"><input type="range" class="bvh-liquid-slider"><input type="number" class="bvh-setting-number"></div></div>'.repeat(6)}
        <h5 class="bvh-sub" id="bvh-sub-${index}-b">小节二</h5>
        ${'<div class="bvh-setting-row"><span>设置项</span><div class="bvh-setting-control"><input type="range" class="bvh-liquid-slider"><input type="number" class="bvh-setting-number"></div></div>'.repeat(4)}
      </div>`).join('');

const html = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><style>
${css}
html,body{margin:0;height:100%}
#bvh-settings-overlay{display:flex}
</style></head>
<body>
  <div id="bvh-settings-overlay">
    <div class="bvh-settings-dialog">
      <div class="bvh-settings-header"><strong>设置</strong></div>
      <div class="bvh-settings-body">
        <div class="bvh-settings-dock">
          <nav class="bvh-settings-nav"><button class="is-active">外观与字号</button><button>记录与保留</button></nav>
          <div class="bvh-settings-subnav"><button class="is-active">保留与过期</button><button>官方历史同步</button></div>
        </div>
        <div class="bvh-settings-intro"><strong>说明</strong></div>
        ${groups}
      </div>
      <div class="bvh-settings-footer"><button data-save>保存</button></div>
    </div>
  </div>
<script>
  const body = document.querySelector('.bvh-settings-body');
  const dock = document.querySelector('.bvh-settings-dock');
  const sub = document.querySelector('.bvh-settings-subnav');
  const h4 = document.querySelector('.bvh-setting-group h4');
  const out = {};
  // 变高：二级目录展开前后各量一次，覆盖吸顶栏高度变化
  body.scrollTop = 1400;
  out.dockH = dock.offsetHeight;
  body.style.setProperty('--bvh-dock-h', dock.offsetHeight + 'px');
  out.gapScrolled = Math.round((dock.getBoundingClientRect().top - body.getBoundingClientRect().top) * 100) / 100;
  sub.hidden = true;
  body.scrollTop = 1400;
  out.gapAfterHide = Math.round((dock.getBoundingClientRect().top - body.getBoundingClientRect().top) * 100) / 100;
  sub.hidden = false;
  body.scrollTop = 1400;
  // 落点：把第一个分组标题滚到视口，量它是否被吸顶栏压住
  h4.scrollIntoView({ block: 'start' });
  out.landGap = Math.round((h4.getBoundingClientRect().top - dock.getBoundingClientRect().bottom) * 100) / 100;
  out.bodyPadTop = getComputedStyle(body).paddingTop;
  out.dockPadTop = getComputedStyle(dock).paddingTop;
  // 对照组：把滚动容器顶部内边距还原成修复前的 18px，验证缝确实由这条内边距产生
  body.style.paddingTop = '18px';
  body.scrollTop = 1400;
  out.gapBeforeFix = Math.round((dock.getBoundingClientRect().top - body.getBoundingClientRect().top) * 100) / 100;
  body.style.paddingTop = '';
  body.scrollTop = 1400;
  out.verdict = Math.abs(out.gapScrolled) <= 0.5 && Math.abs(out.gapAfterHide) <= 0.5 && out.landGap >= 0 ? 'PASS' : 'FAIL';
  document.title = JSON.stringify(out);
</script>
</body></html>`;

const target = join(tmpdir(), 'bvh-probe-settings-dock.html');
writeFileSync(target, html, 'utf8');

const chrome = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].find(Boolean);

const dom = execFileSync(chrome, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1100,760',
    '--virtual-time-budget=3000', '--dump-dom', target
], { encoding: 'utf8', timeout: 120000 });

const title = (dom.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
let result;
try { result = JSON.parse(title.replace(/&quot;/g, '"')); } catch { result = { verdict: 'NO_RESULT', raw: title.slice(0, 200) }; }
console.log(JSON.stringify(result, null, 2));
if (result.verdict !== 'PASS') process.exitCode = 1;
