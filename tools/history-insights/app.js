const worker = new Worker('./worker.js', { type: 'module' });

// 分析线程加载失败时页面不会自己报错，只会停在"正在读取"，看不出原因。
// 这里把 worker 的加载错误直接显示出来，缺模块、脚本报错都能立刻看到。
worker.onerror = event => {
  const reason = (event && event.message) || '脚本加载失败';
  showStatus(`分析线程未能启动：${reason}。请确认本地服务是最新版本，或重新启动后再试。`, true);
};

// 平台元数据（BV → 平台标签 / 分区号）：判定链以标签为第一级证据，其次具体分区，最后才是标题。
// 本地服务模式下由 /tag-cache、/region-cache 提供，两处都合并了脚本缓存与脚本导出的 platform-meta 表。
// 单文件版（file://）没有服务端，fetch 必然失败，改读打包时内嵌的 __BVH_META__，离线打开同样有标签。
function applyRegions(map) {
  if (!map || typeof map !== 'object') return;
  const regions = {};
  for (const [key, value] of Object.entries(map)) {
    const tid = Number(value && typeof value === 'object' ? value.tid : value) || 0;
    if (key && tid) regions[key] = tid;
  }
  if (Object.keys(regions).length) worker.postMessage({ type: 'regions', regions });
}

function applyTags(map) {
  if (!map || typeof map !== 'object') return;
  const tags = {};
  for (const [key, value] of Object.entries(map)) {
    const list = Array.isArray(value) ? value : (Array.isArray(value?.tags) ? value.tags : null);
    if (key && list && list.length) tags[key] = list;
  }
  if (Object.keys(tags).length) worker.postMessage({ type: 'tags', tags });
}

const embeddedMeta = (typeof window !== 'undefined' && window.__BVH_META__) || null;
if (embeddedMeta) {
  applyRegions(embeddedMeta.regions);
  applyTags(embeddedMeta.tags);
} else {
  fetch('/region-cache', { cache: 'no-store' })
    .then(response => (response.ok ? response.json() : null))
    .then(applyRegions)
    .catch(() => { /* 无服务端或缓存缺失时静默跳过 */ });
  fetch('/tag-cache', { cache: 'no-store' })
    .then(response => (response.ok ? response.json() : null))
    .then(applyTags)
    .catch(() => { /* 无服务端或缓存缺失时静默跳过 */ });
}
const $ = selector => document.querySelector(selector);
const numberFormat = new Intl.NumberFormat('zh-CN');
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const ui = {
  file: $('#history-file'), pick: $('#pick-file'), drop: $('#drop-zone'),
  fileLabel: $('#file-label'), fileBadge: $('#file-badge'), fileMeta: $('#file-meta'), loadLatest: $('#load-latest'), pickDir: $('#pick-dir'),
  listBackups: $('#list-backups'), listCount: $('#list-count'), localList: $('#local-list'), localRows: $('#local-rows'),
  localTitle: $('#local-title'), localScanned: $('#local-scanned'), localTest: $('#local-test-toggle'),
  seriesGrid: $('#series-grid'), seriesCount: $('#series-count'), clearSeries: $('#clear-series'),
  localAll: $('#local-all'), localNone: $('#local-none'), localLoad: $('#local-load'),
  status: $('#status'), progress: $('#load-progress'),
  range: $('#range-control'), start: $('#date-start'), end: $('#date-end'), analyze: $('#analyze'),
  dashboard: $('#dashboard'), activeRange: $('#active-range'),
  personaTag: $('#persona-tag'), personaSummary: $('#persona-summary'),
  search: $('#record-search'), keywordStatus: $('#keyword-status'), clearKeyword: $('#clear-keyword'),
  updateBar: $('#update-bar'), updateTitle: $('#update-title'), updateDesc: $('#update-desc'),
  updateDownload: $('#update-download'), updateNotesToggle: $('#update-notes-toggle'),
  updateNotes: $('#update-notes'), updateLater: $('#update-later'), checkUpdate: $('#check-update'),
  metrics: { videos: $('#metric-videos'), watches: $('#metric-watches'), snapshots: $('#metric-snapshots'), creators: $('#metric-creators') }
};

const chartIds = ['trend-chart', 'heatmap-chart', 'radar-chart', 'type-chart', 'spark-videos', 'spark-watches', 'spark-snapshots', 'spark-creators'];
const charts = new Map();
let hasData = false;
let dateBounds = { min: 0, max: 0 };
let latestResult = null;
let requestId = 0;
let trendMode = 'days';
let activeKeyword = '';
let searchQuery = '';
// 从「常看 UP 主」点进去的筛选记在这里，用来做「再点一次退出」和按下态
let activeCreator = '';
// 番剧 / 电视剧按整部筛选，和 UP 主一样点一下进、再点一下出
let activeSeries = '';
let sessionFiles = [];
let printing = false;
// 服务端导出 PDF 时以 ?print=1 打开本页，首轮分析完成后要按纸张宽度重画一次图表。
let printLayoutPending = new URLSearchParams(location.search).get('print') === '1';

/* ---------------------------------------------------------------- 工具函数 */
function dayInput(ts) {
  if (!ts) return '';
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function localDayBounds(value, isEnd) {
  if (!value) return isEnd ? Infinity : 0;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, isEnd ? 23 : 0, isEnd ? 59 : 0, isEnd ? 59 : 0, isEnd ? 999 : 0).getTime();
}
function selectedRange() { return { start: localDayBounds(ui.start.value, false), end: localDayBounds(ui.end.value, true) }; }
function showStatus(message, error = false) { ui.status.textContent = message; ui.status.classList.toggle('error', error); }
function normalizedTimestamp(value) { const ts = Number(value) || 0; return ts > 0 && ts < 1e11 ? ts * 1000 : ts; }
function tone(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function chartTheme() {
  return {
    text: tone('--muted'), faint: tone('--faint'), line: tone('--line'), panel: tone('--panel-solid'),
    accent: tone('--accent'), accentBright: tone('--accent-bright'), cyan: tone('--cyan'),
    violet: tone('--violet'), amber: tone('--amber'), textStrong: tone('--text-strong'), raised: tone('--raised'),
    slate: tone('--slate')
  };
}

function isPaperPalette() {
  return document.documentElement.dataset.palette === 'paper';
}

// 纸本主题下把荧光色往纸色里调一点，避免深色霓虹色直接印在米白纸上显得刺眼。
function softColor(color) {
  if (!isPaperPalette() || !/^#[0-9a-f]{6}$/i.test(color)) return color;
  const paper = [255, 254, 250];
  const rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16));
  return `rgb(${rgb.map((value, index) => Math.round(value * .66 + paper[index] * .34)).join(',')})`;
}

function setMetric(element, value) {
  const target = Number(value) || 0;
  const current = Number(element.textContent.replace(/[^\d]/g, '')) || 0;
  if (current === target || reduceMotion() || printing) { element.textContent = numberFormat.format(target); return; }
  const started = performance.now();
  const duration = 520;
  const frame = now => {
    const progress = Math.min((now - started) / duration, 1);
    const eased = 1 - (1 - progress) ** 3;
    element.textContent = numberFormat.format(Math.round(current + (target - current) * eased));
    if (progress < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function toast(message) {
  const target = $('#toast');
  target.textContent = message;
  target.classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => target.classList.remove('visible'), 2200);
}

function videoUrl(key) {
  const value = String(key || '');
  const match = value.match(/^(BV[a-zA-Z0-9]+)(\?p=\d+)?/i);
  if (match) return `https://www.bilibili.com/video/${match[1]}${match[2] || ''}`;
  if (/^(ep|ss)\d+$/i.test(value)) return `https://www.bilibili.com/bangumi/play/${value}`;
  return 'https://www.bilibili.com';
}

/* ---------------------------------------------------------------- 图表基础 */
// 图表在第一次真正渲染时才初始化，避免在 hidden 面板里以 0×0 尺寸建实例。
function chartFor(id) {
  let chart = charts.get(id);
  if (chart) return chart;
  const container = document.getElementById(id);
  if (!container || !window.echarts) return null;
  chart = window.echarts.init(container, null, { renderer: 'canvas' });
  charts.set(id, chart);
  return chart;
}

function initCharts() {
  if (!window.echarts) { showStatus('图表库未加载。请确认 vendor/echarts.min.js 存在，并重新启动本地页面。', true); return; }
  const resizeAll = () => charts.forEach(chart => chart.resize());
  window.addEventListener('resize', resizeAll);
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) {
      const chart = charts.get(entry.target.id);
      if (chart && entry.contentRect.width > 0 && entry.contentRect.height > 0) chart.resize();
    }
  });
  for (const id of chartIds) { const element = document.getElementById(id); if (element) observer.observe(element); }
}

function setChart(id, option) {
  const chart = chartFor(id);
  if (chart) chart.setOption({ ...option, animation: !reduceMotion() && !printing }, true);
}

function emptyChart(id, message) {
  setChart(id, {
    animation: false, xAxis: { show: false }, yAxis: { show: false }, series: [],
    graphic: [{ type: 'text', left: 'center', top: 'middle', style: { text: message, fill: tone('--faint'), fontSize: 12, fontFamily: 'inherit' } }]
  });
}

function tooltipBase(theme, border) {
  return {
    backgroundColor: theme.panel, borderColor: border, borderWidth: 1,
    textStyle: { color: tone('--text'), fontSize: 12 }, padding: [8, 11],
    extraCssText: 'backdrop-filter: blur(8px); border-radius: 9px; box-shadow: 0 8px 22px rgba(0,0,0,.35);'
  };
}

/* ---------------------------------------------------------------- 趋势 */
function renderTrend(items) {
  const theme = chartTheme();
  const isMonthly = trendMode === 'months';
  $('#trend-unit').textContent = `${isMonthly ? '按月' : '按日'} · 快照条数 · 共 ${numberFormat.format(items.length)} 个时间单位`;
  if (!items.length) { emptyChart('trend-chart', '此范围内没有可识别的观看快照'); return; }
  const visible = items.slice(isMonthly ? -24 : -45);
  const labels = visible.map(item => isMonthly ? item.name : item.name.slice(5));
  const values = visible.map(item => item.count);
  setChart('trend-chart', {
    animationDuration: 700,
    grid: { left: 44, right: 18, top: 22, bottom: 30 },
    tooltip: { ...tooltipBase(theme, theme.accent), trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: theme.accent, opacity: .4 } }, formatter: params => { const item = params[0]; return `<div style="font-family:monospace;font-size:11px;color:${theme.text}">${item.axisValue}</div><div style="font-weight:700;color:${theme.accentBright}">${numberFormat.format(item.value)} 条快照</div>`; } },
    xAxis: { type: 'category', boundaryGap: isMonthly, data: labels, axisLine: { lineStyle: { color: theme.line } }, axisTick: { show: false }, axisLabel: { color: theme.text, fontSize: 11, hideOverlap: true, fontFamily: 'monospace' } },
    yAxis: { type: 'value', minInterval: 1, splitNumber: 4, axisLabel: { color: theme.faint, fontSize: 11, fontFamily: 'monospace' }, splitLine: { lineStyle: { color: theme.line, type: 'dashed' } } },
    series: [isMonthly ? {
      type: 'bar', data: values, barMaxWidth: 34,
      label: { show: true, position: 'top', color: theme.accentBright, fontFamily: 'monospace', fontSize: 10 },
      itemStyle: { borderRadius: [7, 7, 0, 0], color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: theme.accentBright }, { offset: 1, color: theme.accent }]) },
      emphasis: { itemStyle: { shadowBlur: isPaperPalette() ? 0 : 14, shadowColor: theme.accent } }
    } : {
      type: 'line', data: values, smooth: .42, showSymbol: values.length < 20, symbolSize: 6,
      itemStyle: { color: theme.accentBright },
      lineStyle: { width: 2.2, color: new window.echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: theme.accent }, { offset: .5, color: theme.cyan }, { offset: 1, color: theme.violet }]), shadowColor: theme.accent, shadowBlur: isPaperPalette() ? 0 : 10 },
      areaStyle: { color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: theme.accent }, { offset: .85, color: 'transparent' }]), opacity: isPaperPalette() ? .1 : .22 },
      emphasis: { focus: 'series' }
    }]
  });
}

/* ---------------------------------------------------------------- 热力 */
function renderHeatmap(rows) {
  const theme = chartTheme();
  const heat = tone('--heat').split(',').map(item => item.trim()).filter(Boolean);
  const values = [];
  rows.forEach((row, day) => row.hours.forEach((count, hour) => values.push([hour, day, count])));
  if (!values.some(item => item[2])) { emptyChart('heatmap-chart', '此范围内没有带时间的快照'); $('#heatmap-peak').textContent = '无峰值'; return; }
  const max = Math.max(...values.map(item => item[2]), 1);
  // 快照时间高度集中（多数格子是 0，少数格子几百），线性色阶会把有效格子全压成一个颜色。
  // 改成按分位数分级，让「1 条 / 5 条 / 40 条 / 300 条」都读得出来。
  const nonzero = values.map(item => item[2]).filter(item => item > 0).sort((a, b) => a - b);
  const quantile = ratio => (nonzero.length ? nonzero[Math.min(nonzero.length - 1, Math.floor(ratio * nonzero.length))] : 1);
  const breaks = [1, Math.max(2, quantile(.55)), Math.max(3, quantile(.85)), Math.max(5, quantile(.95))]
    .map((value, index, list) => Math.max(value, index ? list[index - 1] + 1 : 1));
  const ramp = heat.length >= 5 ? heat : ['#0b1116', '#064e3b', '#0d9488', '#10b981', '#a7f3d0'];
  let peak = { hour: 0, day: 0, count: 0 };
  values.forEach(([hour, day, count]) => { if (count > peak.count) peak = { hour, day, count }; });
  $('#heatmap-peak').textContent = `峰值：周${rows[peak.day].day} ${String(peak.hour).padStart(2, '0')}:00`;
  setChart('heatmap-chart', {
    animationDuration: 560,
    grid: { left: 40, right: 10, top: 10, bottom: 34 },
    tooltip: { ...tooltipBase(theme, theme.cyan), position: 'top', formatter: p => `<div style="font-family:monospace;font-size:11px;color:${theme.text}">周${rows[p.data[1]].day} ${String(p.data[0]).padStart(2, '0')}:00 - ${String(p.data[0]).padStart(2, '0')}:59</div><div style="font-weight:700;color:${theme.cyan}">${numberFormat.format(p.data[2])} 条快照</div>` },
    xAxis: { type: 'category', data: Array.from({ length: 24 }, (_, i) => i), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: theme.faint, fontSize: 10, fontFamily: 'monospace', hideOverlap: true, formatter: v => String(v).padStart(2, '0') } },
    yAxis: { type: 'category', data: rows.map(row => `周${row.day}`), inverse: true, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: theme.text, fontSize: 11 } },
    visualMap: {
      type: 'piecewise',
      show: false,
      pieces: [
        { min: 0, max: 0.5, color: ramp[0] },
        { min: 0.5, max: breaks[0], color: ramp[1] },
        { min: breaks[0], max: breaks[1], color: ramp[2] },
        { min: breaks[1], max: breaks[2], color: ramp[3] },
        { min: breaks[2], color: ramp[4] },
      ],
      max,
    },
    series: [{ type: 'heatmap', data: values, itemStyle: { borderColor: theme.panel, borderWidth: 2, borderRadius: 3 }, emphasis: { itemStyle: { borderColor: theme.textStrong, borderWidth: 1 } } }]
  });
}

/* ---------------------------------------------------------------- 雷达 */
// 判定依据的可读说明：覆盖率数字本身看不出结论有多硬，
// 悬停能看到其中各来源的条数：平台标签与分区是发布侧事实，关键词与作者名属于推断。
const SOURCE_LABELS = { tag: '平台标签', region: '平台分区', keyword: '标题关键词', mediaType: '媒体类型', author: '作者名', authorProfile: '作者画像', ngram: '相似标题' };
function coverageDetail(coverage) {
  const sources = coverage.sources || {};
  return Object.entries(sources)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => `${SOURCE_LABELS[key] || key} ${numberFormat.format(count)}`)
    .join(' · ');
}
function coverageLabel(coverage) {
  return coverage.unclassified
    ? `已归类 ${coverage.ratio}% · 未归类 ${numberFormat.format(coverage.unclassified)}`
    : `已归类 ${coverage.ratio}%`;
}

function renderRadar(domains, coverage) {
  const theme = chartTheme();
  const axes = domains.slice();
  const maximum = Math.max(...axes.map(item => item.watches), 1) * 1.05;
  const badge = $('#radar-coverage');
  if (badge) {
    badge.textContent = coverageLabel(coverage);
    badge.title = coverageDetail(coverage);
    badge.className = coverage.ratio >= 80 ? 'badge badge-green' : coverage.ratio >= 50 ? 'badge badge-amber' : 'badge badge-violet';
  }
  setChart('radar-chart', {
    animationDuration: 700,
    tooltip: { ...tooltipBase(theme, theme.violet), trigger: 'item', formatter: () => axes.map(item => `<div style="display:flex;justify-content:space-between;gap:14px;font-size:11.5px"><span style="color:${theme.text}">${item.name}</span><strong style="color:${item.color}">${numberFormat.format(item.watches)} 次 / ${numberFormat.format(item.videos)} 条</strong></div>`).join('') },
    radar: {
      center: ['50%', '52%'], radius: '64%', splitNumber: 4,
      indicator: axes.map(item => ({ name: item.name, max: maximum })),
      axisName: { color: theme.text, fontSize: 11.5 },
      axisLine: { lineStyle: { color: theme.line } },
      splitLine: { lineStyle: { color: theme.line } },
      splitArea: { areaStyle: { color: isPaperPalette() ? ['rgba(58,52,36,0.02)', 'rgba(58,52,36,0.045)'] : ['rgba(139,92,246,0.03)', 'rgba(16,185,129,0.035)'] } }
    },
    series: [{
      type: 'radar',
      data: [{ value: axes.map(item => item.watches), name: '累计观看次数', symbol: 'circle', symbolSize: 6, itemStyle: { color: theme.violet }, lineStyle: { color: theme.violet, width: 2 }, areaStyle: { color: theme.violet, opacity: .26 } }],
      tooltip: { show: true }
    }]
  });
}

/* ---------------------------------------------------------------- 环形 */
function renderDonut(domains, coverage) {
  const theme = chartTheme();
  const data = domains.filter(item => item.videos > 0).map(item => ({ name: item.name, value: item.videos, itemStyle: { color: softColor(item.color) } }));
  const total = data.reduce((sum, item) => sum + item.value, 0);
  $('#type-total').textContent = numberFormat.format(total);
  const coverageBadge = $('#type-coverage');
  if (coverageBadge) {
    coverageBadge.textContent = coverageLabel(coverage);
    coverageBadge.title = coverageDetail(coverage);
    coverageBadge.className = coverage.ratio >= 80 ? 'badge badge-green' : coverage.ratio >= 50 ? 'badge badge-amber' : 'badge badge-violet';
  }
  if (!total) { emptyChart('type-chart', '没有命中内容域词表的视频'); return; }
  setChart('type-chart', {
    animationDuration: 700,
    tooltip: {
      ...tooltipBase(theme, theme.accent),
      trigger: 'item',
      confine: true,
      // 固定在图表右上角，永远不遮挡圆心与圆环主体。
      position: (point, params, dom, rect, size) => {
        const width = size?.viewSize?.[0] || 260;
        const content = size?.contentSize?.[0] || 120;
        return [Math.max(8, width - content - 8), 10];
      },
      formatter: p => `<div style="font-family:monospace;font-size:11px;color:${theme.text}">${p.name}</div><div style="font-weight:700;color:${theme.textStrong}">${numberFormat.format(p.value)} 条 · ${p.percent}%</div>`
    },
    legend: { type: 'plain', orient: 'horizontal', left: 'center', bottom: 0, width: '100%', itemWidth: 7, itemHeight: 7, itemGap: 8, textStyle: { color: theme.text, fontSize: 10.5 }, formatter: name => (name.length > 2 ? name.slice(0, 2) : name) },
    series: [{
      name: '内容域', type: 'pie', radius: ['46%', '70%'], center: ['50%', '43%'],
      avoidLabelOverlap: true, label: { show: false }, labelLine: { show: false },
      itemStyle: { borderRadius: 6, borderColor: theme.panel, borderWidth: 2 },
      emphasis: { scale: true, scaleSize: isPaperPalette() ? 0 : 5, itemStyle: { shadowBlur: isPaperPalette() ? 0 : 16, shadowColor: isPaperPalette() ? 'transparent' : 'rgba(16,185,129,.4)' } },
      data
    }]
  });
}

/* ---------------------------------------------------------------- 关键词 */
function renderNebula(terms) {
  const target = $('#keyword-cloud');
  target.replaceChildren();
  const words = terms.slice(0, 10);
  if (!words.length) {
    const empty = document.createElement('p');
    empty.className = 'nebula-empty';
    empty.textContent = '这个时间范围内没有提取到关键词';
    target.append(empty);
    return;
  }
  const max = Math.max(...words.map(item => item.watches), 1);
  words.forEach((item, index) => {
    const ratio = item.watches / max;
    const tier = ratio >= .62 ? 'tier-1' : ratio >= .3 ? 'tier-2' : 'tier-3';
    // 字号在 13px–23px 之间连续取值，避免最高频词扎堆成同一档而看起来「气泡一样大」。
    const size = 13 + Math.round(ratio * 10);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `nebula-word ${tier} tone-${index % 4}`;
    button.style.fontSize = `${size}px`;
    button.style.animationDelay = `${index * 0.05}s`;
    button.setAttribute('aria-pressed', String(activeKeyword === item.name));
    button.title = `累计观看 ${numberFormat.format(item.watches)} 次 · ${numberFormat.format(item.videos)} 个视频`;
    const label = document.createElement('span');
    label.textContent = `#${item.name}`;
    const count = document.createElement('b');
    count.textContent = numberFormat.format(item.videos);
    button.append(label, count);
    button.addEventListener('click', () => toggleKeyword(item.name));
    target.append(button);
  });
}

function setKeywordStatus() {
  const parts = [];
  if (activeSeries) parts.push(`整部「${activeSeries}」`);
  if (activeCreator) parts.push(`UP 主「${activeCreator}」`);
  if (activeKeyword) parts.push(`关键词 #${activeKeyword}`);
  ui.keywordStatus.textContent = parts.length ? `已锁定 ${parts.join(' + ')}` : '当前：全部关键词';
  ui.clearKeyword.hidden = !activeKeyword && !activeCreator && !activeSeries;
}
function toggleKeyword(word) {
  activeKeyword = activeKeyword === word ? '' : word;
  setKeywordStatus();
  if (latestResult) { renderNebula(latestResult.terms); renderRecords(latestResult.records); }
  if (activeKeyword) toast(`已按关键词 #${activeKeyword} 过滤视频`);
}

/* ---------------------------------------------------------------- UP 主 */
function renderCreators(result) {
  const items = result.creators;
  const withAuthor = result.records.filter(item => item.author).length;
  const repeated = result.records.filter(item => item.author && item.count > 1).length;
  const pct = withAuthor ? Math.round((repeated / withAuthor) * 100) : 0;
  $('#creator-badge').textContent = `长情回看 ${pct}%`;

  const summary = $('#creator-summary');
  summary.replaceChildren();
  const head = document.createElement('div');
  head.className = 'loyalty-head';
  const left = document.createElement('span');
  left.textContent = '累计次数 ≥ 2 的条目';
  const value = document.createElement('strong');
  value.textContent = `${pct}%`;
  head.append(left, value);
  const bar = document.createElement('div');
  bar.className = 'loyalty-bar';
  const loyal = document.createElement('i');
  loyal.style.width = `${pct}%`;
  const once = document.createElement('u');
  once.style.width = `${100 - pct}%`;
  bar.append(loyal, once);
  summary.append(head, bar);

  const list = $('#creator-list');
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = '这个时间范围内没有可统计的 UP 主';
    list.append(empty);
    return;
  }
  const max = items[0].watches || 1;
  items.slice(0, 7).forEach(item => {
    const li = document.createElement('li');
    li.className = 'creator-row';
    li.setAttribute('role', 'button');
    li.tabIndex = 0;
    li.title = `筛选「${item.name}」的视频`;
    const avatar = document.createElement('span');
    avatar.className = 'creator-avatar';
    avatar.textContent = (item.name || '?').slice(0, 1).toUpperCase();
    const main = document.createElement('div');
    main.className = 'creator-main';
    const nameLine = document.createElement('div');
    nameLine.className = 'creator-name';
    const name = document.createElement('strong');
    name.textContent = item.name;
    const tag = document.createElement('span');
    tag.className = 'creator-tag';
    tag.textContent = item.watches >= 10 ? '常驻频道' : item.watches >= 3 ? '高频常看' : '偶尔路过';
    nameLine.append(name, tag);
    const meter = document.createElement('div');
    meter.className = 'creator-meter';
    const fill = document.createElement('i');
    fill.style.width = `${Math.max(6, Math.round(item.watches / max * 100))}%`;
    meter.append(fill);
    main.append(nameLine, meter);
    const val = document.createElement('span');
    val.className = 'creator-value';
    val.textContent = `${numberFormat.format(item.videos)} 条`;
    li.append(avatar, main, val);
    li.dataset.creator = item.name;
    markCreatorPressed(li, activeCreator === item.name);
    const activate = () => toggleCreator(item.name);
    li.addEventListener('click', activate);
    li.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
    });
    list.append(li);
  });
}

// 和关键词气泡同一套手感：点一下选进筛选，再点一下退出。
function markCreatorPressed(li, pressed) {
  li.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  li.title = pressed ? `取消对「${li.dataset.creator}」的筛选` : `只看「${li.dataset.creator}」的视频`;
}

function toggleCreator(name) {
  const next = activeCreator === name ? '' : name;
  activeCreator = next;
  ui.search.value = next;
  searchQuery = next;
  document.querySelectorAll('#creator-list .creator-row').forEach(li => markCreatorPressed(li, li.dataset.creator === next));
  setKeywordStatus();
  if (latestResult) renderRecords(latestResult.records);
  toast(next ? `已只看「${next}」，再点一次退出` : '已退出 UP 主筛选');
}

/* ---------------------------------------------------------------- 番剧 / 电视剧 */
/* ---------------------------------------------------------------- 封面缩略图 */

// 封面缩略图（5.16.0）。脚本只存链接，报告端按需换成小图，不把原图整张拉下来。
// 只认 hdslb.com：别的主机名一律不画，避免混进奇怪的远程地址。
// 图挂了就摘掉节点、去掉 has-cover，排版完全回到原来的样子，不留空框。
function coverThumb(url, width = 480) {
  const text = String(url || '').trim();
  if (!/^https?:\/\/(?:[a-z0-9-]+\.)*hdslb\.com\//i.test(text)) return null;
  const base = text.split('@')[0];
  const height = Math.max(1, Math.round(width * 9 / 16));
  const img = document.createElement('img');
  img.className = 'cover-thumb';
  img.alt = '';
  img.decoding = 'async';
  // B 站图床有防盗链：Referer 是 127.0.0.1 / 其他站点时直接 403，只有空 Referer
  // 或 bilibili.com 才放行。报告页跑在本地 http 服务上，浏览器默认会带上本地 Referer，
  // 所以这里必须声明不发 Referer，否则图一张都出不来（表现就是"报告里没有封面"）。
  img.referrerPolicy = 'no-referrer';
  img.src = `${base}@${width}w_${height}h_1c.webp`;
  img.addEventListener('error', () => {
    const host = img.parentElement;
    img.remove();
    host?.classList.remove('has-cover');
  });
  return img;
}

function renderSeries(result) {
  const items = Array.isArray(result.series) ? result.series : [];
  ui.seriesGrid.replaceChildren();
  const dramas = items.filter(item => item.kind === 'series').length;
  const collections = items.length - dramas;
  ui.seriesCount.textContent = items.length
    ? [dramas ? `剧 ${dramas}` : '', collections ? `合集 ${collections}` : ''].filter(Boolean).join(' · ')
    : '';
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = '这个时间范围内没有番剧、电视剧或合集记录';
    ui.seriesGrid.append(empty);
    return;
  }
  const max = Math.max(...items.map(item => item.watches), 1);
  items.forEach(item => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'series-card';
    card.dataset.series = item.name;
    card.setAttribute('aria-pressed', activeSeries === item.name ? 'true' : 'false');
    card.title = activeSeries === item.name ? `取消对「${item.name}」的筛选` : `只看「${item.name}」的每一集`;

    const head = document.createElement('div');
    head.className = 'series-head';
    const name = document.createElement('strong');
    name.className = 'series-name';
    name.textContent = item.name;
    const type = document.createElement('span');
    type.className = 'series-type';
    type.textContent = item.kind === 'collection' ? '合集' : (item.type || '剧集');
    head.append(name, type);

    const meta = document.createElement('div');
    meta.className = 'series-meta';
    const progressText = item.kind === 'collection'
      ? `合集里看了 ${item.parts} 条`
      : item.type === '电影' ? '' : item.partTotal > item.parts ? `看了 ${item.parts} / ${item.partTotal} 集` : `看了 ${item.parts} 集`;
    meta.textContent = [progressText, item.lastTs ? `最近 ${dayInput(item.lastTs)}` : ''].filter(Boolean).join(' · ');

    const bar = document.createElement('div');
    bar.className = 'series-meter';
    const fill = document.createElement('i');
    fill.style.width = `${Math.max(6, Math.round(item.watches / max * 100))}%`;
    bar.append(fill);

    const value = document.createElement('div');
    value.className = 'series-value';
    const total = document.createElement('strong');
    total.textContent = `${numberFormat.format(item.watches)} 次`;
    const label = document.createElement('small');
    label.textContent = '整部累计';
    value.append(total, label);

    card.append(head, meta, bar, value);
    const cover = coverThumb(item.pic, 320);
    if (cover) { card.classList.add('has-cover'); card.prepend(cover); }
    card.addEventListener('click', () => toggleSeries(item.name));
    ui.seriesGrid.append(card);
  });
}

function toggleSeries(name) {
  activeSeries = activeSeries === name ? '' : name;
  document.querySelectorAll('#series-grid .series-card').forEach(card => {
    const pressed = card.dataset.series === activeSeries;
    card.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    card.title = pressed ? `取消对「${card.dataset.series}」的筛选` : `只看「${card.dataset.series}」的每一集`;
  });
  ui.clearSeries.hidden = !activeSeries;
  setKeywordStatus();
  if (latestResult) renderRecords(latestResult.records);
  toast(activeSeries ? `已只看《${activeSeries}》，再点一次退出` : '已退出整部筛选');
}

/* ---------------------------------------------------------------- 视频明细 */
function recordMatches(item) {
  if (activeSeries && item.series !== activeSeries) return false;
  if (activeKeyword && !(item.keywords || []).includes(activeKeyword)) return false;
  if (!searchQuery) return true;
  const haystack = [item.title, item.author, item.domainName, item.mediaType, item.collectionTitle, item.subtitle, ...(item.keywords || []), ...(item.tags || [])].join(' ').toLocaleLowerCase();
  return haystack.includes(searchQuery.toLocaleLowerCase());
}

function renderRecords(items) {
  const target = $('#record-list');
  target.replaceChildren();
  setKeywordStatus();
  const matched = items.filter(recordMatches).sort((a, b) => b.count - a.count || b.lastTs - a.lastTs);
  const visible = matched.slice(0, 30);
  $('#record-count').textContent = `${numberFormat.format(visible.length)} / ${numberFormat.format(matched.length)}`;
  if (!matched.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = '当前筛选条件下没有匹配的视频';
    target.append(empty);
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const item of visible) {
    const row = document.createElement('div');
    row.className = 'record-row';

    const head = document.createElement('div');
    head.className = 'record-head';
    const title = document.createElement('a');
    title.className = 'record-title';
    title.textContent = item.title || '(无标题)';
    title.href = videoUrl(item.key);
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
    const side = document.createElement('div');
    side.className = 'record-side';
    const count = document.createElement('strong');
    count.className = 'record-count';
    count.textContent = `${numberFormat.format(item.count)} 次`;
    const date = document.createElement('span');
    date.className = 'record-date';
    date.textContent = item.lastTs ? dayInput(item.lastTs) : '时间未知';
    side.append(count, date);
    head.append(title, side);

    const meta = document.createElement('div');
    meta.className = 'record-meta';
    const chips = [];
    // 分集单独出现时，先说明它属于哪部剧，否则一列「第 3 话」看不出是谁
    if (item.series && item.series !== item.title) chips.push(['chip-series', `《${item.series}》`]);
    if (item.author) chips.push(['chip-author', item.author]);
    if (item.domainName) chips.push(['chip-domain', item.domainName]);
    for (const keyword of (item.keywords || []).slice(0, 2)) chips.push(['chip-keyword', `#${keyword}`]);
    if (item.lastProgress && item.lastProgress !== '0%') chips.push(['chip-progress', `进度 ${item.lastProgress}`]);
    if (`${item.key}`.length <= 16) chips.push(['chip-id', item.key]);
    for (const [className, text] of chips) {
      const chip = document.createElement('span');
      chip.className = `chip ${className}`;
      chip.textContent = text;
      meta.append(chip);
    }
    const snapCount = document.createElement('span');
    snapCount.textContent = `${numberFormat.format(item.snapshots.length)} 条快照`;
    meta.append(snapCount);

    row.append(head, meta);
    const cover = coverThumb(item.pic, 480);
    if (cover) { row.classList.add('has-cover'); row.prepend(cover); }

    if (item.snapshots.length) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'snapshot-toggle';
      const list = document.createElement('ol');
      list.className = 'snapshot-list';
      list.hidden = true;
      const sorted = item.snapshots.slice().sort((a, b) => normalizedTimestamp(b.ts) - normalizedTimestamp(a.ts)).slice(0, 20);
      for (const snap of sorted) {
        const li = document.createElement('li');
        const when = document.createElement('span');
        when.textContent = normalizedTimestamp(snap.ts) ? new Date(normalizedTimestamp(snap.ts)).toLocaleString('zh-CN', { hour12: false }) : '时间未知';
        const info = document.createElement('span');
        const position = snap.watchTimeStr || (snap.pos > 0 ? `${Math.floor(snap.pos / 60)}:${String(Math.floor(snap.pos % 60)).padStart(2, '0')}` : '位置未记录');
        info.textContent = [snap.progress || '', position, snap.completed ? '已看完' : '', snap.source === 'official' ? '官方历史' : snap.source === 'player' ? '播放器记录' : ''].filter(Boolean).join(' · ');
        li.append(when, info);
        list.append(li);
      }
      toggle.textContent = `展开 ${numberFormat.format(item.snapshots.length)} 条观看快照`;
      toggle.addEventListener('click', () => {
        list.hidden = !list.hidden;
        toggle.textContent = `${list.hidden ? '展开' : '收起'} ${numberFormat.format(item.snapshots.length)} 条观看快照`;
      });
      row.append(toggle, list);
    }
    fragment.append(row);
  }
  target.append(fragment);
}

/* ---------------------------------------------------------------- 里程碑 */
function renderMilestones(result) {
  const data = result.milestones;
  $('#peak-day').textContent = data.peakDay ? `${data.peakDay.name} · ${numberFormat.format(data.peakDay.snapshots)} 条` : '无可识别快照';
  $('#peak-day-sub').textContent = '按快照时间统计，不代表观看时长';
  $('#top-replay').textContent = data.topReplay?.title || '无标题记录';
  $('#top-replay-sub').textContent = data.topReplay ? `累计 ${numberFormat.format(data.topReplay.watches)} 次 · ${data.topReplay.author || 'UP 主未填写'}` : '备份中没有可用累计次数';
  $('#earliest-snapshot').textContent = data.earliest?.title || '无可识别快照';
  $('#earliest-sub').textContent = data.earliest ? `${dayInput(data.earliest.ts)} · ${data.earliest.author || 'UP 主未填写'}` : '没有可识别的快照时间';
}

/* ---------------------------------------------------------------- 摘要条 */
function renderPersona(result) {
  const { summary, profile, coverage } = result;
  if (!summary.videos) {
    ui.personaTag.textContent = '✦ 静默观测期';
    ui.personaSummary.textContent = '当前所选时间窗口内没有观看记录，请调整起止日期。';
    return;
  }
  const tagRules = [
    [() => profile.nightRatio >= 30, '✦ 深夜夜航员'],
    [() => profile.topDomain?.name === '音乐', '✦ 单曲循环者'],
    [() => profile.topDomain?.name === '游戏', '✦ 游戏常客'],
    [() => profile.topDomain?.name === '科技数码', '✦ 技术极客'],
    [() => profile.topDomain?.name === '知识科普', '✦ 知识漫游者'],
    [() => profile.topDomain?.name === '影视动漫', '✦ 剧情追踪者'],
    [() => profile.topDomain?.name === '生活娱乐', '✦ 生活观察员']
  ];
  ui.personaTag.textContent = (tagRules.find(([test]) => test()) || [null, '✦ 多元探索者'])[1];
  ui.personaSummary.textContent = [
    `选定周期内涉及 ${numberFormat.format(summary.videos)} 部视频与 ${numberFormat.format(summary.creators)} 位 UP 主`,
    profile.topDomain ? `内容重心是「${profile.topDomain.name}」，累计 ${numberFormat.format(profile.topDomain.watches)} 次` : '没有足够的关键词判定内容重心',
    `22:00–04:00 的快照占 ${profile.nightRatio}%`,
    `内容域归类覆盖 ${coverage.ratio}%`
  ].join('；') + '。';
}

/* ---------------------------------------------------------------- 迷你趋势 */
function renderSparklines(result) {
  const theme = chartTheme();
  const snapshotDays = result.calendarDays;
  const videoDays = new Map(), creatorDays = new Map();
  for (const record of result.records) {
    for (const snap of record.snapshots) {
      const ts = normalizedTimestamp(snap.ts);
      if (!ts) continue;
      const date = dayInput(ts);
      if (!videoDays.has(date)) videoDays.set(date, new Set());
      videoDays.get(date).add(record.key);
      if (record.author) {
        if (!creatorDays.has(date)) creatorDays.set(date, new Set());
        creatorDays.get(date).add(record.author);
      }
    }
  }
  const ranked = result.records.filter(item => item.count > 0).slice().sort((a, b) => a.count - b.count).slice(-18).map(item => item.count);
  const series = [
    [...videoDays].sort(([a], [b]) => a.localeCompare(b)).slice(-26).map(([, set]) => set.size),
    ranked,
    snapshotDays.slice(-26).map(item => item.count),
    [...creatorDays].sort(([a], [b]) => a.localeCompare(b)).slice(-26).map(([, set]) => set.size)
  ];
  const palette = [theme.accent, theme.amber, theme.cyan, theme.violet];
  ['spark-videos', 'spark-watches', 'spark-snapshots', 'spark-creators'].forEach((id, index) => {
    if (!series[index].length) { emptyChart(id, ''); return; }
    setChart(id, {
      animation: false,
      grid: { left: 1, right: 1, top: 4, bottom: 1 },
      xAxis: { type: 'category', show: false, data: series[index].map((_, i) => i) },
      yAxis: { type: 'value', show: false },
      tooltip: { show: false },
      series: [{
        type: 'line', data: series[index], smooth: true, symbol: 'none',
        lineStyle: { color: palette[index], width: 1.6 },
        areaStyle: { color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: palette[index] }, { offset: 1, color: 'transparent' }]), opacity: isPaperPalette() ? .14 : .3 }
      }]
    });
  });
}

/* ---------------------------------------------------------------- 汇总渲染 */
function render(result) {
  latestResult = result;
  ui.dashboard.hidden = false;
  if (!ui.dashboard.classList.contains('dashboard-ready')) {
    void ui.dashboard.offsetWidth;
    ui.dashboard.classList.add('dashboard-ready');
  }

  for (const [name, value] of Object.entries(result.summary)) setMetric(ui.metrics[name], value);
  renderTrend(trendMode === 'months' ? result.months : result.calendarDays);
  renderHeatmap(result.hourGrid);
  renderRadar(result.domains, result.coverage);
  renderDonut(result.domains, result.coverage);
  renderNebula(result.terms);
  renderSparklines(result);
  renderCreators(result);
  renderSeries(result);
  renderRecords(result.records);
  renderMilestones(result);
  renderPersona(result);

  const { start, end } = selectedRange();
  const low = Math.max(start, dateBounds.min), high = Math.min(end, dateBounds.max);
  const rangeText = start === 0 && end === Infinity
    ? (dateBounds.min ? `${dayInput(dateBounds.min)} — ${dayInput(dateBounds.max)}` : '全部时间 · 无可识别日期')
    : low <= high ? `${dayInput(low)} — ${dayInput(high)}` : '所选范围内没有记录';
  ui.activeRange.textContent = rangeText;
  const printRange = document.getElementById('print-range');
  if (printRange) printRange.textContent = rangeText;
  showStatus(`分析完成：当前范围包含 ${numberFormat.format(result.summary.videos)} 个去重视频、${numberFormat.format(result.summary.snapshots)} 条快照。`);
  // 面板刚从 hidden 变为可见时布局刚建立，等两帧再做一次尺寸校准，避免图画在 0×0 上。
  // 打印流程会自己按纸张宽度重画，这里不能覆盖它。
  if (!printing) requestAnimationFrame(() => requestAnimationFrame(() => charts.forEach(chart => chart.resize())));
  ui.analyze.disabled = false;
  if (printLayoutPending) { printLayoutPending = false; preparePrintLayout(); }
}

/* ---------------------------------------------------------------- 数据流 */
function generate() {
  if (!hasData) return;
  const range = selectedRange();
  if (range.start > range.end) { showStatus('开始日期不能晚于结束日期。', true); return; }
  ui.analyze.disabled = true;
  showStatus('正在按所选时间范围整理数据…');
  worker.postMessage({ type: 'analyze', requestId: ++requestId, ...range });
}

// 一次可以读多个备份：不同日期导出的 JSON 会在这里合并，同一视频的快照取并集、次数取最大。
let rawTexts = [];
let rawNames = [];

function loadFiles(fileList, options = {}) {
  const incoming = [...(fileList || [])].filter(file => file && /\.(json|csv)$/i.test(file.name || ''));
  if (!incoming.length) { showStatus('请选择 JSON 或 CSV 文件。', true); return; }

  // 分批导入：后选的文件是追加而不是覆盖，同一份文件（同名同大小同时间）只算一次。
  if (options.replace) sessionFiles = [];
  const seen = new Set(sessionFiles.map(file => `${file.name}|${file.size}|${file.lastModified}`));
  const added = incoming.filter(file => {
    const key = `${file.name}|${file.size}|${file.lastModified}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!added.length) {
    showStatus('这几个文件已经在报告里了，没有新增内容。');
    toast('没有新增文件：选的都是已经导入过的那几份');
    return;
  }
  sessionFiles = [...sessionFiles, ...added];
  const files = sessionFiles;
  // 导入完顺手重扫一遍清单（新导出的备份可能刚落地），并把已经在报告里的那几份勾上
  refreshLocalBackups();

  hasData = false; latestResult = null;
  activeKeyword = ''; searchQuery = ''; activeCreator = ''; activeSeries = ''; ui.search.value = '';
  ui.clearKeyword.hidden = true;
  ui.clearSeries.hidden = true;
  ui.dashboard.classList.remove('dashboard-ready');
  ui.dashboard.hidden = true;
  ui.analyze.disabled = true;
  ui.range.hidden = true;

  const job = ++requestId;
  rawNames = files.map(file => file.name);
  const totalMb = files.reduce((sum, file) => sum + file.size, 0) / 1024 / 1024;
  ui.fileLabel.textContent = files.length === 1 ? files[0].name : `${files.length} 个备份合并`;
  ui.fileBadge.hidden = false;
  const isAppend = files.length > added.length;
  ui.fileMeta.textContent = files.length === 1
    ? `${totalMb.toFixed(2)} MB · 只在本机浏览器中解析`
    : `${isAppend ? `本次追加 ${added.length} 份 · ` : ''}共 ${files.length} 个文件 · ${totalMb.toFixed(2)} MB · 已合并去重`;
  ui.progress.hidden = false; ui.progress.value = 0;
  showStatus('正在本机读取文件…');

  Promise.all(files.map(file => file.text()))
    .then(texts => {
      if (job !== requestId) return;
      rawTexts = texts;
      worker.postMessage({ type: 'load', files: files.map((file, index) => ({ text: texts[index], name: file.name })), filename: files[0].name, requestId: job });
    })
    .catch(error => { if (job === requestId) showStatus(`读取失败：${error.message}`, true); });
}

function loadFile(file, options) { loadFiles([file], options); }

function syncPalette() {
  const theme = document.documentElement.dataset.theme || 'system';
  const paper = theme === 'light' || (theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  const next = paper ? 'paper' : 'space';
  // 两套色阶方向相反：纸本是「越深越多」，观测台是暗底上的「越亮越多」，说明文字得跟着换，不能写死。
  const legendNote = $('#heatmap-legend-note');
  if (legendNote) legendNote.textContent = next === 'paper' ? '格子颜色越深，代表这个时段看得越多。' : '格子颜色越亮，代表这个时段看得越多。';
  if (document.documentElement.dataset.palette === next) return false;
  document.documentElement.dataset.palette = next;
  return true;
}

/* ---------------------------------------------------------------- 事件 */
for (const button of document.querySelectorAll('[data-theme-choice]')) {
  button.addEventListener('click', () => {
    const theme = button.dataset.themeChoice;
    document.documentElement.dataset.theme = theme;
    syncPalette();
    try { localStorage.setItem('history-insights-theme', theme); } catch { /* 仅本次会话生效 */ }
    for (const option of document.querySelectorAll('[data-theme-choice]')) option.setAttribute('aria-pressed', String(option === button));
    if (latestResult) render(latestResult);
  });
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  if (syncPalette() && latestResult) render(latestResult);
});

ui.file.addEventListener('change', () => { loadFiles(ui.file.files); ui.file.value = ''; });
ui.pick.addEventListener('click', event => { if (event.target !== ui.file) ui.file.click(); });

// 读最新备份：让本地服务在「用户指定过的目录」和默认位置（下载 / 桌面 / 文档 / OneDrive）里找。
async function loadLatestBackup() {
  showStatus('正在查找最新的备份…');
  let info;
  try {
    const response = await fetch('/local/info', { cache: 'no-store' });
    info = await response.json();
  } catch {
    toast('这个入口只在本地服务里可用，双击「一键看报告.cmd」启动后再点', true);
    return;
  }
  if (!info?.found) {
    toast(info?.savedDir
      ? `指定过的目录里没找到备份：${info.savedDir}`
      : '没找到备份文件：先点「指定备份文件夹」选一个长期存放的目录，或把备份放进「下载」文件夹', true);
    showStatus('没找到备份文件，可以指定一个长期存放的文件夹，下次自动用。', true);
    return;
  }
  const latest = await fetch('/local/latest.json', { cache: 'no-store' });
  if (!latest.ok) { toast('读取最新备份失败，请手动选择文件', true); return; }
  const blob = await latest.blob();
  const name = decodeURIComponent(latest.headers.get('X-Backup-Name') || 'history.json');
  const dir = decodeURIComponent(latest.headers.get('X-Backup-Dir') || '');
  loadFiles([new File([blob], name, { type: 'application/json' })], { replace: true });
  toast(`已读入最新备份：${name}${dir ? `（来自 ${dir}）` : ''}`);
}

// 指定备份文件夹：服务端弹原生选择框，选完把路径记进用户配置，下次自动用这个目录。
async function pickBackupDir() {
  toast('请在弹出的小窗口里选择存放备份的文件夹…');
  let result;
  try {
    const response = await fetch('/local/pick', { method: 'POST' });
    result = await response.json();
  } catch {
    toast('这个入口只在本地服务里可用，双击「一键看报告.cmd」启动后再点', true);
    return;
  }
  if (result?.cancelled) { toast('没有选择文件夹'); return; }
  if (!result?.ok) { toast(`没能记住目录：${result?.error || '未知原因'}`, true); return; }
  toast(`已记住备份目录：${result.savedDir}`);
  // 换了目录就立刻重扫一遍清单，不用手动刷新页面
  const listed = await refreshLocalBackups({ expand: true });
  if (result.found) await loadLatestBackup();
  else if (!listed) toast('这个目录里还没有备份文件，导出后放进来再点「读最新备份」', true);
}

ui.loadLatest?.addEventListener('click', () => loadLatestBackup());
ui.pickDir?.addEventListener('click', () => pickBackupDir());

// ---- 本机备份勾选表：按目录分组，测试目录默认收起来，想合并就多勾几份 ----
let localBackups = [];
let renderedBackups = [];
let showTestFiles = false;
// 只按「目录名」判定测试目录，不按文件名——叫「测试」的人可能是认真的备份
const TEST_DIR = /(测试|test|temp|tmp|临时|sample|demo)/i;

function isTestItem(item) {
  return TEST_DIR.test(item.dir.split(/[\\/]/).pop() || '');
}

function visibleBackups() {
  return showTestFiles ? localBackups : localBackups.filter(item => !isTestItem(item));
}

function formatBackupMeta(item) {
  const date = new Date(item.mtimeMs);
  const stamp = Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const size = item.size >= 1024 * 1024 ? `${(item.size / 1024 / 1024).toFixed(1)} MB` : `${Math.round(item.size / 1024)} KB`;
  return [stamp, size].filter(Boolean).join(' · ');
}

function updateLocalCount() {
  const checked = [...ui.localRows.querySelectorAll('input[type="checkbox"]:checked')].length;
  ui.localLoad.disabled = checked === 0;
  ui.localLoad.textContent = checked ? `载入勾选的 ${checked} 份` : '载入勾选的';
}

function renderLocalRows() {
  ui.localRows.textContent = '';
  renderedBackups = visibleBackups();
  // 报告里已经有的那几份直接勾上；一份都没导入时才退回「只勾最新」
  const loadedNames = new Set(sessionFiles.map(file => file.name));
  const groups = new Map();
  renderedBackups.forEach(item => {
    if (!groups.has(item.dir)) groups.set(item.dir, []);
    groups.get(item.dir).push(item);
  });
  for (const [dir, items] of groups) {
    const head = document.createElement('div');
    head.className = 'local-group-head';
    head.title = dir;
    const label = document.createElement('span');
    label.className = 'local-group-dir';
    label.textContent = dir;
    const count = document.createElement('span');
    count.className = 'local-group-count';
    count.textContent = `${items.length} 份`;
    head.append(label, count);
    ui.localRows.appendChild(head);
    for (const item of items) {
      const index = renderedBackups.indexOf(item);
      const row = document.createElement('label');
      row.className = 'local-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = String(index);
      box.checked = loadedNames.size ? loadedNames.has(item.name) : index === 0;
      box.addEventListener('change', updateLocalCount);
      const name = document.createElement('span');
      name.className = 'local-name';
      name.textContent = item.name;
      const meta = document.createElement('span');
      meta.className = 'local-meta';
      meta.textContent = formatBackupMeta(item);
      row.append(box, name, meta);
      ui.localRows.appendChild(row);
    }
  }
  updateLocalCount();
}

function updateTestToggle() {
  const hidden = localBackups.filter(isTestItem).length;
  if (!hidden) { ui.localTest.hidden = true; return; }
  ui.localTest.hidden = false;
  ui.localTest.textContent = showTestFiles ? `隐藏测试目录（${hidden}）` : `显示测试目录（${hidden}）`;
}

async function refreshLocalBackups({ expand = false } = {}) {
  let data;
  try {
    data = await (await fetch('/local/list.json', { cache: 'no-store' })).json();
  } catch {
    return false;
  }
  localBackups = Array.isArray(data?.items) ? data.items : [];
  const scanned = Array.isArray(data?.searched) ? data.searched : [];
  if (scanned.length) {
    const shown = scanned.slice(0, 3).join('、') + (scanned.length > 3 ? ` 等 ${scanned.length} 处` : '');
    ui.localScanned.textContent = `扫描范围：${shown}`;
    ui.localScanned.title = scanned.join('\n');
    ui.localScanned.hidden = false;
  }
  if (!localBackups.length) {
    ui.listBackups.hidden = true;
    if (!expand) ui.localList.hidden = true;
    else { ui.localList.hidden = false; ui.localRows.textContent = '这些目录里还没有备份文件。'; }
    return false;
  }
  ui.listBackups.hidden = false;
  ui.listCount.textContent = String(localBackups.length);
  const visible = visibleBackups().length;
  ui.localTitle.textContent = visible === localBackups.length
    ? `本机找到 ${localBackups.length} 份备份`
    : `本机找到 ${localBackups.length} 份备份 · 当前显示 ${visible} 份`;
  updateTestToggle();
  renderLocalRows();
  if (expand) ui.localList.hidden = false;
  return true;
}

// 把勾中的几份取回来，走和「选文件」完全一样的导入与合并路径
async function loadCheckedBackups() {
  const picked = [...ui.localRows.querySelectorAll('input[type="checkbox"]:checked')]
    .map(box => renderedBackups[Number(box.value)])
    .filter(Boolean);
  if (!picked.length) { toast('先勾上至少一份备份再用这个按钮'); return; }
  ui.localLoad.disabled = true;
  showStatus(`正在读取 ${picked.length} 份本机备份…`);
  const files = [];
  for (const item of picked) {
    try {
      const response = await fetch(`/local/backup?path=${encodeURIComponent(item.file)}`, { cache: 'no-store' });
      if (!response.ok) continue;
      const blob = await response.blob();
      const name = decodeURIComponent(response.headers.get('X-Backup-Name') || item.name);
      files.push(new File([blob], name, { type: 'application/json', lastModified: Math.round(item.mtimeMs) }));
    } catch {
      /* 单份读失败就跳过，其余继续 */
    }
  }
  if (!files.length) { showStatus('这几份备份都读不出来，可以改用「选文件」手动挑', true); updateLocalCount(); return; }
  loadFiles(files, { replace: true });
  updateLocalCount();
  toast(files.length === 1 ? `已读入：${files[0].name}` : `已读入并合并 ${files.length} 份本机备份`);
}

ui.listBackups?.addEventListener('click', async () => {
  if (!localBackups.length) await refreshLocalBackups();
  if (!localBackups.length) { toast('还没扫到备份文件'); return; }
  ui.localList.hidden = !ui.localList.hidden;
});
ui.localAll?.addEventListener('click', () => {
  ui.localRows.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = true; });
  updateLocalCount();
});
ui.localNone?.addEventListener('click', () => {
  ui.localRows.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = false; });
  updateLocalCount();
});
ui.localLoad?.addEventListener('click', () => loadCheckedBackups());
ui.clearSeries?.addEventListener('click', () => {
  activeSeries = '';
  document.querySelectorAll('#series-grid .series-card').forEach(card => card.setAttribute('aria-pressed', 'false'));
  ui.clearSeries.hidden = true;
  setKeywordStatus();
  if (latestResult) renderRecords(latestResult.records);
  toast('已退出整部筛选');
});
ui.localTest?.addEventListener('click', () => {
  showTestFiles = !showTestFiles;
  updateTestToggle();
  const visible = visibleBackups().length;
  const total = localBackups.length;
  ui.localTitle.textContent = visible === total
    ? `本机找到 ${total} 份备份`
    : `本机找到 ${total} 份备份 · 当前显示 ${visible} 份`;
  renderLocalRows();
});
// 点已导入文件的徽标，也能展开这张表，看看本机还有哪几份没勾上
ui.fileBadge?.addEventListener('click', async () => {
  const has = localBackups.length ? true : await refreshLocalBackups();
  if (!has) { toast('这台机器上没扫到别的备份'); return; }
  ui.localList.hidden = false;
});

// 直接双击 html（file://）时，读备份 / 指定目录 / 导出都依赖本地服务，先把入口说清楚，别点了才报错。
const offlineMode = location.protocol === 'file:';
if (offlineMode) {
  const note = $('#offline-note');
  if (note) note.hidden = false;
  for (const id of ['load-latest', 'pick-dir', 'list-backups', 'export-poster', 'print-report', 'check-update']) {
    const el = $('#' + id);
    if (!el) continue;
    el.disabled = true;
    el.title = '离线打开：需要本地服务，请用桌面「观看报告」快捷方式';
  }
}
// 一进页面就把本机扫到的备份数标出来，多份的时候用户一眼能看到还能挑
if (!offlineMode) refreshLocalBackups();

/* ------------------------------------------------------------ 版本与更新检查 */
// 安装版由本地服务完成下载与覆盖安装；非安装版仅提供发布页链接。
// 检查失败一律静默，不影响本地分析；手动点「检查更新」时才输出失败原因。
const UPDATE_DISMISSED = 'hi-update-dismissed';
let updateState = null;

async function checkUpdate(manual = false) {
  if (offlineMode) {
    if (manual) toast('离线打开的单文件版不检查更新，装发行版后才有这一项');
    return;
  }
  // 手动检查一定要有反馈：按钮自己先说明「在查」，结果再用浮层说，不必让人滚回导入台看状态行
  if (manual) {
    ui.checkUpdate.disabled = true;
    ui.checkUpdate.textContent = '检查中…';
  }
  try {
    const response = await fetch(`/update/check${manual ? '?force=1' : ''}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`本地服务返回 ${response.status}`);
    updateState = await response.json();
    renderUpdate(manual);
  } catch (error) {
    if (manual) toast(`检查更新失败：${error.message}`);
  } finally {
    if (manual) {
      ui.checkUpdate.disabled = false;
      ui.checkUpdate.textContent = '检查更新';
    }
  }
}

function renderUpdate(manual) {
  const info = updateState;
  if (!info) return;
  // 无论查没查到新版，都让鼠标停在按钮上能看到自己是哪一版
  if (info.current) ui.checkUpdate.title = `检查更新（当前 ${info.current}）`;
  if (!info.ok) {
    ui.updateBar.hidden = true;
    if (manual) toast(`检查更新失败：${info.reason}，不影响本地分析`);
    return;
  }
  if (!info.hasUpdate) {
    ui.updateBar.hidden = true;
    if (manual) toast(info.newerThanRemote ? `本地 ${info.current} 比远端最新 ${info.latest} 还新，不用更新` : `已是最新版本 ${info.current}`);
    return;
  }
  // 点过「以后再说」的同一个版本不再自己冒出来，但手动检查仍然显示
  if (!manual && localStorage.getItem(UPDATE_DISMISSED) === info.latest) return;
  ui.updateTitle.textContent = `有新版本 ${info.latest}`;
  // 安装版由本地服务下载并覆盖安装；源码与便携版不具备该结构，回退为下载链接
  if (info.autoInstall) {
    ui.updateDesc.textContent = `当前 ${info.current}。点「立即更新」会自己下载并覆盖安装，装好后页面自动重新打开，备份目录和设置都不受影响。`;
    ui.updateDownload.textContent = '立即更新';
    ui.updateDownload.href = '#';
    ui.updateDownload.dataset.auto = '1';
    delete ui.updateDownload.dataset.busy;
    ui.updateDownload.removeAttribute('aria-disabled');
  } else {
    ui.updateDesc.textContent = `当前 ${info.current}。装新版会覆盖旧程序文件，你指定的备份目录不受影响。`;
    ui.updateDownload.href = info.setupUrl || info.url;
    ui.updateDownload.textContent = info.setupUrl ? '下载安装包' : '打开发布页';
    delete ui.updateDownload.dataset.auto;
  }
  const notes = String(info.notes || '').trim();
  ui.updateNotes.textContent = notes;
  ui.updateNotesToggle.hidden = !notes;
  ui.updateNotes.hidden = true;
  ui.updateNotesToggle.textContent = '更新说明';
  ui.updateNotesToggle.setAttribute('aria-expanded', 'false');
  ui.updateBar.hidden = false;
  if (manual) toast(`发现新版本 ${info.latest}，已显示在页面顶部`);
}

ui.checkUpdate?.addEventListener('click', () => checkUpdate(true));
// 「立即更新」：由本地服务下载并覆盖安装。安装过程会终止当前服务进程，
// 因此先更新界面状态，避免浏览器连接中断时呈现为失败。
ui.updateDownload?.addEventListener('click', async event => {
  if (ui.updateDownload.dataset.auto !== '1') return;
  event.preventDefault();
  if (ui.updateDownload.dataset.busy === '1') return;
  const info = updateState;
  if (!info?.latest) return;
  ui.updateDownload.dataset.busy = '1';
  ui.updateDownload.setAttribute('aria-disabled', 'true');
  ui.updateDownload.textContent = '正在下载…';
  ui.updateDesc.textContent = '正在下载新版程序…';
  // 下载可能持续数十秒至数分钟，轮询进度并显示已下载量；服务被安装器终止后轮询自然失效
  const poll = setInterval(async () => {
    try {
      const response = await fetch('/update/progress', { cache: 'no-store' });
      const progress = await response.json();
      if (progress.phase === 'download' && progress.total) {
        const percent = Math.min(100, Math.round((progress.got / progress.total) * 100));
        const got = (progress.got / 1048576).toFixed(1);
        const total = (progress.total / 1048576).toFixed(1);
        ui.updateDesc.textContent = `正在下载新版程序：${got} / ${total} MB（${percent}%）`;
      } else if (progress.phase === 'install') {
        ui.updateDownload.textContent = '正在安装…';
        ui.updateDesc.textContent = '下载完成，正在安装并重启服务，页面稍后会自动重新打开。';
      }
    } catch {
      // 安装过程会停止当前服务，轮询失败属于预期情况
    }
  }, 800);
  // 兜底：安装脚本正常启动时服务会在几秒内被终止、页面随之断开；若一分钟后页面还在、
  // 服务仍在回话，说明安装根本没开始（历史上 detached 启动导致脚本空转就是这种表现）。
  const stallTimer = setTimeout(async () => {
    if (ui.updateDownload.dataset.busy !== '1') return;
    let phase = '';
    let errMsg = '';
    try {
      const response = await fetch('/update/progress', { cache: 'no-store' });
      const state = await response.json();
      phase = state.phase || '';
      errMsg = state.error || '';
    } catch {
      return; // 服务已经断了，属于安装进行中
    }
    clearInterval(poll);
    ui.updateDownload.textContent = '立即更新';
    ui.updateDownload.removeAttribute('aria-disabled');
    delete ui.updateDownload.dataset.busy;
    ui.updateDesc.textContent = errMsg
      ? `自动更新失败：${errMsg}`
      : phase === 'install'
        ? '安装程序没有启动，服务仍在运行。可再点一次重试，或到发布页手动下载安装包。'
        : '服务已重启，刷新页面确认版本是否已经更新。';
  }, 60000);
  try {
    const response = await fetch('/update/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || `本地服务返回 ${response.status}`);
    ui.updateDownload.textContent = '正在安装…';
    ui.updateDesc.textContent = '安装程序已启动，页面即将断开；安装完成后会自动重新打开，无需手动查找文件。';
  } catch (error) {
    ui.updateDownload.textContent = '立即更新';
    ui.updateDownload.removeAttribute('aria-disabled');
    delete ui.updateDownload.dataset.busy;
    // 自动更新不可用时回退为普通下载链接
    ui.updateDownload.href = info.setupUrl || info.url;
    delete ui.updateDownload.dataset.auto;
    ui.updateDesc.textContent = `自动更新失败：${error.message}。再次点击将打开下载页，可手动安装。`;
    toast(`自动更新失败：${error.message}`);
  } finally {
    clearInterval(poll);
  }
});
ui.updateNotesToggle?.addEventListener('click', () => {
  const opening = ui.updateNotes.hidden;
  ui.updateNotes.hidden = !opening;
  ui.updateNotesToggle.textContent = opening ? '收起说明' : '更新说明';
  ui.updateNotesToggle.setAttribute('aria-expanded', String(opening));
});
ui.updateLater?.addEventListener('click', () => {
  if (updateState?.latest) localStorage.setItem(UPDATE_DISMISSED, updateState.latest);
  ui.updateBar.hidden = true;
  toast('这个版本先跳过；等发了更新的版本还会提示你');
});

// 首屏稳定后再查，别和备份扫描、首次分析抢时间
if (!offlineMode) setTimeout(() => checkUpdate(false), 1500);

ui.analyze.addEventListener('click', generate);
$('#export-poster').addEventListener('click', () => requestExport('png'));
$('#print-report').addEventListener('click', () => requestExport('pdf'));

ui.search.addEventListener('input', () => {
  searchQuery = ui.search.value.trim();
  // 手动改了搜索词，就不再算「按 UP 主筛选」，按下态跟着退掉
  if (activeCreator && searchQuery !== activeCreator) {
    activeCreator = '';
    document.querySelectorAll('#creator-list .creator-row').forEach(li => markCreatorPressed(li, false));
    setKeywordStatus();
  }
  if (latestResult) renderRecords(latestResult.records);
});
ui.clearKeyword.addEventListener('click', () => {  activeKeyword = '';
  activeCreator = '';
  activeSeries = '';
  ui.search.value = '';
  searchQuery = '';
  document.querySelectorAll('#creator-list .creator-row').forEach(li => markCreatorPressed(li, false));
  document.querySelectorAll('#series-grid .series-card').forEach(card => card.setAttribute('aria-pressed', 'false'));
  ui.clearSeries.hidden = true;
  setKeywordStatus();
  if (latestResult) { renderNebula(latestResult.terms); renderRecords(latestResult.records); }
  toast('已重置关键词筛选');
});

for (const button of document.querySelectorAll('[data-trend-choice]')) {
  button.addEventListener('click', () => {
    trendMode = button.dataset.trendChoice;
    for (const option of document.querySelectorAll('[data-trend-choice]')) option.setAttribute('aria-pressed', String(option === button));
    if (latestResult) renderTrend(trendMode === 'months' ? latestResult.months : latestResult.calendarDays);
  });
}

for (const button of document.querySelectorAll('[data-range]')) {
  button.addEventListener('click', () => {
    const range = button.dataset.range;
    const end = dateBounds.max;
    let start = '';
    if (range !== 'all') { const startDate = new Date(end); startDate.setDate(startDate.getDate() - Number(range) + 1); start = dayInput(Math.max(dateBounds.min, startDate.getTime())); }
    ui.start.value = start; ui.end.value = range === 'all' ? '' : dayInput(end);
    for (const option of document.querySelectorAll('[data-range]')) option.setAttribute('aria-pressed', String(option === button));
    if (hasData) { showStatus('已切换观测时间窗口'); generate(); }
  });
}
for (const input of [ui.start, ui.end]) input.addEventListener('change', () => { for (const button of document.querySelectorAll('[data-range]')) button.setAttribute('aria-pressed', 'false'); });

ui.drop.addEventListener('dragover', event => { event.preventDefault(); ui.drop.classList.add('dragging'); });
ui.drop.addEventListener('dragleave', event => { if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove('dragging'); });
ui.drop.addEventListener('drop', event => {
  event.preventDefault();
  ui.drop.classList.remove('dragging');
  const files = [...event.dataTransfer.files];
  if (files.some(item => /\.(json|csv)$/i.test(item.name))) loadFiles(files); else showStatus('请选择 JSON 或 CSV 文件。', true);
});

worker.addEventListener('message', event => {
  const message = event.data;
  if (message.requestId !== requestId) return;
  if (message.type === 'progress') { showStatus(message.message); if (!ui.progress.hidden) ui.progress.value = message.value; return; }
  if (message.type === 'error') { showStatus(message.message, true); ui.analyze.disabled = false; ui.progress.hidden = true; return; }
  if (message.type === 'loaded') {
    hasData = true;
    dateBounds = message.range;
    ui.range.hidden = false;
    ui.start.min = ui.end.min = dayInput(dateBounds.min);
    ui.start.max = ui.end.max = dayInput(dateBounds.max);
    ui.start.value = ui.end.value = '';
    ui.progress.hidden = true;
    ui.fileMeta.textContent = `${numberFormat.format(message.recordCount)} 个视频条目 · 可用时间 ${dayInput(dateBounds.min) || '无'} 至 ${dayInput(dateBounds.max) || '无'}${message.files > 1 ? ` · 已合并 ${message.files} 个备份，去重 ${numberFormat.format(message.duplicates || 0)} 条` : ''}`;
    ui.analyze.disabled = false;
    showStatus('数据已读入本机。正在生成全时间范围的分析…');
    if (message.files > 1) toast(`已合并 ${message.files} 个备份并去重 ${numberFormat.format(message.duplicates || 0)} 条重复记录`);
    generate();
  }
  if (message.type === 'analysis') render(message.result);
});

/* ---------------------------------------------------------------- 导出 */
// 导出不在当前页面上重排一遍：把原始数据发给本地服务，由它另开一个干净的浏览器去渲染。
// 好处是页面不抖、不带插件挂件，暗色也能原样导出。多个备份交给服务端合并后再渲染。

function exportTheme() {
  return document.documentElement.dataset.palette === 'space' ? 'dark' : 'light';
}

async function requestExport(kind) {
  if (!latestResult) { toast('先导入观看历史，再导出'); return; }
  if (!rawTexts.length) { toast('读不到原始文件内容，请重新导入一次'); return; }
  toast(kind === 'pdf' ? '正在生成 PDF…' : '正在生成长图…');
  let response;
  try {
    response = await fetch(`/export/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts: rawTexts, names: rawNames, filename: rawNames[0], theme: exportTheme(), width: 1440 })
    });
  } catch (error) {
    toast(`导出失败：${error.message}`, true);
    return;
  }
  if (!response.ok) {
    toast(`导出失败：${(await response.text()).slice(0, 140)}`, true);
    return;
  }
  const blob = await response.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `history-insights-${new Date().toISOString().slice(0, 10)}.${kind}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
  toast(kind === 'pdf' ? 'PDF 已生成并下载' : '长图已生成并下载');
}

/* ---------------------------------------------------------------- 打印排版 */
// 只有服务端渲染 PDF 时会以 ?print=1 打开这个页面，这里按 A4 内容宽（约 660px）重画图表。
// A4 纵向、12mm 页边距 → 内容宽 186mm ≈ 703px；面板左右内边距 5mm 后约 660px。
const PRINT_CHART_WIDTH = 660;
const PRINT_CHART_HEIGHTS = { 'trend-chart': 224, 'heatmap-chart': 211, 'radar-chart': 222, 'type-chart': 222 };

function preparePrintLayout() {
  printing = true;
  if (latestResult) render(latestResult);
  requestAnimationFrame(() => {
    for (const [id, height] of Object.entries(PRINT_CHART_HEIGHTS)) {
      charts.get(id)?.resize({ width: PRINT_CHART_WIDTH, height });
    }
  });
}

initCharts();
setKeywordStatus();
// 一开始就得对齐一次：主题可能来自 localStorage（head 里已经写好 data-theme），
// 这时不调 syncPalette 的话，热力图说明会停在默认的纸本说法。
syncPalette();

// 开发辅助：?autoload=/path/to/backup.json 可跳过手动选文件，便于自动化验证导出与打印。
// ?theme=light|dark 让导出用的浏览器进程按指定主题渲染。
const themeParam = new URLSearchParams(location.search).get('theme');
if (themeParam === 'light' || themeParam === 'dark') {
  document.documentElement.dataset.theme = themeParam;
  syncPalette();
}
const autoloadPath = new URLSearchParams(location.search).get('autoload');
const autoloadName = new URLSearchParams(location.search).get('name');
if (autoloadPath === '/local/latest.json') {
  loadLatestBackup();
} else if (autoloadPath) {
  fetch(autoloadPath)
    .then(response => (response.ok ? response.blob() : Promise.reject(new Error(`HTTP ${response.status}`))))
    .then(blob => loadFile(new File([blob], autoloadName || autoloadPath.split('/').pop() || 'history.json', { type: 'application/json' }), { replace: true }))
    .catch(error => showStatus(`自动载入失败：${error.message}`, true));
}
