// 设置窗口的两级目录：一级分组 → 组内小节，以及两级高亮的接线。
//
// 模板按 group 切段后数小节数量，能直接发现“标题加了但目录不出来”或“小节被重复加”
// 这类只在界面上才看得出的问题；点击与滚动联动的接线用源码断言覆盖。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const settingsSource = fs.readFileSync(path.join(modulesDir, '24-settings-window.js'), 'utf8');
const styleSource = fs.readFileSync(path.join(modulesDir, '20-inject-style.js'), 'utf8');

// 按分组把模板切成段，返回 { groupId: 该段源码 }。
function splitGroups(source) {
    const marks = [...source.matchAll(/<div class="bvh-setting-group[^"]*" id="(bvh-group-[a-z-]+)">/g)];
    const segments = {};
    for (let index = 0; index < marks.length; index += 1) {
        const start = marks[index].index;
        const end = index + 1 < marks.length ? marks[index + 1].index : source.indexOf('</div>\n                        </div>', start);
        segments[marks[index][1]] = source.slice(start, end > start ? end : source.length);
    }
    return segments;
}

const groups = splitGroups(settingsSource);
const subCount = segment => (segment.match(/<h5 class="bvh-sub" id="[^"]+">/g) || []).length;

test('每个分组都有对应的小节划分，且长分组不少于两节', () => {
    const expected = {
        'bvh-group-theme': 2,
        'bvh-group-retain': 3,
        'bvh-group-cold': 2,
        'bvh-group-transfer': 3,
        'bvh-group-maint': 2
    };
    for (const [id, count] of Object.entries(expected)) {
        assert.ok(groups[id], `${id} 应存在`);
        assert.equal(subCount(groups[id]), count, `${id} 应有 ${count} 个小节`);
    }
});

test('短分组不硬凑小节：单节组不显示二级目录', () => {
    for (const id of ['bvh-group-panel-size', 'bvh-group-dedup', 'bvh-group-log']) {
        assert.equal(subCount(groups[id]), 0, `${id} 内容少于一屏，不该切成小节`);
    }
    assert.match(settingsSource, /subnavDom\.hidden = subs\.length < 2;/, '小节不足两个时不显示二级条');
});

test('小节 id 唯一，且组内顺序与阅读顺序一致', () => {
    const ids = [...settingsSource.matchAll(/<h5 class="bvh-sub" id="([^"]+)">/g)].map(match => match[1]);
    assert.ok(ids.length >= 12, `小节总数应不少于 12，实际 ${ids.length}`);
    assert.equal(new Set(ids).size, ids.length, '小节 id 不能重复');
    const retainOrder = [...groups['bvh-group-retain'].matchAll(/id="(bvh-sub-retain-[a-z]+)"/g)].map(match => match[1]);
    assert.deepEqual(retainOrder, ['bvh-sub-retain-expire', 'bvh-sub-retain-sync', 'bvh-sub-retain-snapshot'], '记录与保留的小节顺序应是过期、同步、快照');
});

test('二级目录由组内小节自动生成，不另维护一份清单', () => {
    assert.match(settingsSource, /data-subnav hidden/, '模板要留二级目录容器');
    assert.match(settingsSource, /const subsOf = group => \[\.\.\.group\.querySelectorAll\('h5\.bvh-sub'\)\];/, '小节来源必须是组内标题');
    assert.match(settingsSource, /item\.dataset\.sub = sub\.id;/, '二级按钮要绑定小节 id');
    assert.match(settingsSource, /sub\.scrollIntoView\(\{ block: 'start', behavior: 'smooth' \}\)/, '点二级项要滚到小节');
});

test('点击一级分组时同步切换高亮与二级目录；滚动时两级都跟着走', () => {
    assert.match(settingsSource, /overlay\._bvhSetNavGroup\(target\);/, '点击分组要先切高亮再滚');
    assert.match(settingsSource, /overlay\._bvhNavGroup = null;/, '每次打开按当前位置重置，避免沿用上次高亮');
    assert.match(settingsSource, /overlay\._bvhSyncNav\(\);/, '滚动与打开都要走同一套判定');
    assert.match(settingsSource, /body\?\.addEventListener\('scroll'/, '滚动容器要监听');
    assert.match(settingsSource, /requestAnimationFrame/, '滚动联动要节流到一帧一次');
    assert.match(settingsSource, /currentSub = sub;/, '二级高亮要按小节位置反推');
});

test('两级目录的样式齐全，且跟主题变量走', () => {
    assert.match(styleSource, /\.bvh-settings-subnav\s*\{/, '二级导航条要有样式');
    assert.match(styleSource, /\.bvh-settings-subnav button\.is-active/, '二级当前项要有高亮');
    assert.match(styleSource, /\.bvh-settings-nav button\.is-active/, '一级当前项要有高亮');
    assert.match(styleSource, /\.bvh-setting-group h5\.bvh-sub\s*\{/, '小节标题要有分隔线');
    assert.match(styleSource, /h5\.bvh-sub:before/, '小节标题要有标记点，与一级分组标题区分');
});
