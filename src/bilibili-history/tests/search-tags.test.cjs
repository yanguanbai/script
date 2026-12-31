// 平台标签与分区的查询接线：结构化条件要能被解析、被两条匹配路径真正用上。
// 12-search.js 是纯查询层，可单独求值；渲染层的接线用源码断言覆盖，避免条件被解析后静默丢弃。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const searchSource = fs.readFileSync(path.join(modulesDir, '12-search.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(modulesDir, '13-history-list-renderer.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(modulesDir, '24-settings-window.js'), 'utf8');
const storageSource = fs.readFileSync(path.join(modulesDir, '11-storage-api.js'), 'utf8');

const TimeTool = {
    formatTimestamp(ts) {
        const d = new Date(Number(ts) || 0);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
};
const SearchQuery = new Function('TimeTool', `${searchSource}\nreturn SearchQuery;`)(TimeTool);

test('标签条件按包含比较命中，多个 needle 之间是或关系', () => {
    const query = SearchQuery.parse('标签:汽车');
    assert.equal(query.keywords.length, 0);
    assert.equal(query.conditions.length, 1);
    assert.equal(query.conditions[0].type, 'tag');
    assert.equal(SearchQuery.matchTags(query, ['汽车', '自动挡', 'AT']), true);
    assert.equal(SearchQuery.matchTags(query, ['汽车生活']), true);
    assert.equal(SearchQuery.matchTags(query, ['自行车']), false);
    assert.equal(SearchQuery.matchTags(query, []), false);
    assert.equal(SearchQuery.matchTags(query, undefined), false);

    const multi = SearchQuery.parse('标签:汽车/自行车');
    assert.equal(SearchQuery.matchTags(multi, ['自行车']), true);
    assert.equal(SearchQuery.matchTags(multi, ['跑步']), false);
});

test('空格写法：标签、分区不必写冒号', () => {
    const tag = SearchQuery.parse('标签 汽车');
    assert.deepEqual(tag.keywords, []);
    assert.equal(tag.conditions.length, 1);
    assert.deepEqual(tag.conditions[0].needles, ['汽车']);
    assert.equal(SearchQuery.matchTags(tag, ['汽车', '自动挡']), true);
    assert.equal(SearchQuery.matchTags(tag, ['自行车']), false);

    const multi = SearchQuery.parse('标签 汽车 自行车');
    assert.deepEqual(multi.conditions[0].needles, ['汽车', '自行车']);
    assert.equal(SearchQuery.matchTags(multi, ['自行车']), true);

    const region = SearchQuery.parse('分区 183');
    assert.equal(region.conditions[0].type, 'region');
    assert.equal(SearchQuery.matchRegion(region, 183), true);
    assert.equal(SearchQuery.matchRegion(region, 182), false);
});

test('空格写法：次数、进度、时间、快照都不必写符号', () => {
    const equal = SearchQuery.parse('次数 3');
    assert.equal(equal.conditions[0].type, 'count');
    assert.equal(equal.conditions[0].op, '=');
    assert.equal(equal.conditions[0].value, 3);
    assert.equal(SearchQuery.matchCount(equal, 3), true);
    assert.equal(SearchQuery.matchCount(equal, 4), false);

    const greater = SearchQuery.parse('次数 大于 3');
    assert.equal(greater.conditions[0].op, '>');
    assert.equal(SearchQuery.matchCount(greater, 5), true);

    const least = SearchQuery.parse('总观看 至少 10');
    assert.equal(least.conditions[0].type, 'totalcount');
    assert.equal(least.conditions[0].op, '>=');

    const progress = SearchQuery.parse('进度 大于 50');
    assert.equal(progress.conditions[0].type, 'progress');
    assert.equal(SearchQuery.matchProgress(progress, '64%'), true);
    assert.equal(SearchQuery.matchProgress(progress, '20%'), false);

    const dates = SearchQuery.parse('时间 2024 2025-01');
    assert.equal(dates.conditions.length, 2);
    assert.equal(dates.conditions.every(c => c.type === 'time'), true);

    const snap = SearchQuery.parse('快照 已看完');
    assert.equal(snap.conditions[0].type, 'snapshot');
    assert.equal(snap.conditions[0].needle, '已看完');
});

test('参数名收不出合法值时退回普通关键词，不吞搜索词', () => {
    const text = SearchQuery.parse('时间 简史');
    assert.deepEqual(text.keywords, ['时间', '简史']);
    assert.equal(text.conditions.length, 0);

    const badRegion = SearchQuery.parse('分区 汽车');
    assert.deepEqual(badRegion.keywords, ['分区', '汽车']);

    const lone = SearchQuery.parse('标签');
    assert.deepEqual(lone.keywords, ['标签']);
});

test('空格写法与旧符号写法可以混用', () => {
    const mixed = SearchQuery.parse('次数>=3 标签 汽车 进度 大于 50');
    assert.deepEqual(mixed.keywords, []);
    const types = mixed.conditions.map(c => c.type);
    assert.deepEqual(types, ['count', 'tag', 'progress']);
});

test('没有标签条件时不拦截任何记录，旧查询行为不变', () => {
    const plain = SearchQuery.parse('原神');
    assert.equal(plain.conditions.length, 0);
    assert.equal(SearchQuery.matchTags(plain, []), true);
    assert.equal(SearchQuery.matchRegion(plain, 0), true);
});

test('分区条件按编号精确相等，缺 mediaTid 不命中', () => {
    const query = SearchQuery.parse('分区:183');
    assert.equal(query.conditions[0].type, 'region');
    assert.equal(query.conditions[0].value, 183);
    assert.equal(SearchQuery.matchRegion(query, 183), true);
    assert.equal(SearchQuery.matchRegion(query, '183'), true);
    assert.equal(SearchQuery.matchRegion(query, 182), false);
    assert.equal(SearchQuery.matchRegion(query, 0), false);
    const alias = SearchQuery.parse('tid:183');
    assert.equal(SearchQuery.matchRegion(alias, 183), true);
});

test('标签与分区条件能和普通关键词、次数条件共存', () => {
    const query = SearchQuery.parse('汽车 标签:变速箱 次数>=2');
    assert.deepEqual(query.keywords, ['汽车']);
    const types = query.conditions.map(c => c.type).sort();
    assert.deepEqual(types, ['count', 'tag']);
    assert.equal(SearchQuery.matchTags(query, ['变速箱', '汽车']), true);
    assert.equal(SearchQuery.matchCount(query, 3), true);
    assert.equal(SearchQuery.matchCount(query, 1), false);
});

test('渲染层把标签与分区条件接进两条匹配路径', () => {
    assert.match(rendererSource, /const parts = \{ count: \[\], totalcount: \[\], progress: \[\], time: \[\], snapshot: \[\], tag: \[\], region: \[\] \};/);
    assert.equal((rendererSource.match(/SearchQuery\.matchTags\(/g) || []).length, 2);
    assert.equal((rendererSource.match(/SearchQuery\.matchRegion\(/g) || []).length, 2);
    // 普通关键词也要能搜到标签与分区号
    assert.match(rendererSource, /entity\.lastProgress, entity\.collectionKey,\s*entity\.mediaTid/);
});

test('CSV 导出带上平台分区号，导入合并保留字段', () => {
    assert.match(baseSource, /\['media_tid', '平台分区号'\]/);
    assert.match(storageSource, /media_tid: Number\(normalized\.mediaTid\) > 0 \? Number\(normalized\.mediaTid\) : ''/);
});

test('导入平台元数据的入口在数据导入导出组，与记录导入并列', () => {
    const transferStart = settingsSource.indexOf('id="bvh-group-transfer"');
    const transferEnd = settingsSource.indexOf('bvh-group-cold-archive', transferStart);
    assert.ok(transferStart > 0, '找不到数据导入导出组');
    const transferBlock = settingsSource.slice(transferStart, transferEnd > transferStart ? transferEnd : transferStart + 4000);
    assert.match(transferBlock, /data-meta-import/);
    assert.match(transferBlock, /data-backup-import/);
    assert.match(transferBlock, /导入平台元数据/);
});
