// 平台元数据索引：标签/分区条件要先由索引收敛候选，再交给逐条判定复核。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const indexSource = fs.readFileSync(path.join(modulesDir, '06-history-view-index.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(modulesDir, '13-history-list-renderer.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(modulesDir, '12-search.js'), 'utf8');

const TimeTool = { now: () => Date.now(), formatTimestamp: () => '' };
const CONFIG = new Proxy({ RECENT_SNAPSHOT_COUNT: 5 }, { get: (t, k) => (k in t ? t[k] : 0) });
const RecordKey = { isRecordKey: () => true, isSeasonKey: () => false, parse: () => null };
const noop = () => {};
const store = new Map();
const HistoryViewIndex = new Function(
    'CONFIG', 'TimeTool', 'RecordKey', 'window', 'document', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues',
    `${indexSource}\nreturn HistoryViewIndex;`
)(CONFIG, TimeTool, RecordKey, { dispatchEvent: noop, addEventListener: noop }, { addEventListener: noop }, k => store.get(k), (k, v) => store.set(k, v), k => store.delete(k), () => [...store.keys()]);

const SearchQuery = new Function('TimeTool', `${searchSource}\nreturn SearchQuery;`)(TimeTool);

function seed(items) {
    HistoryViewIndex._index = {
        itemsByKey: Object.fromEntries(items.map(it => [it.key, it])),
        sortedKeys: items.map(it => it.key),
        latestSnapshots: [],
        hotSnapshots: { player: [], official: [] }
    };
    HistoryViewIndex._version = (HistoryViewIndex._version || 0) + 1;
}

const items = [
    { key: 'BV1', mediaTags: ['汽车', '自动挡'], mediaTid: 183 },
    { key: 'BV2', mediaTags: ['汽车生活', '旅行'], mediaTid: 183 },
    { key: 'BV3', mediaTags: ['钢琴', '音乐'], mediaTid: 243 },
    { key: 'BV4', mediaTags: [], mediaTid: 0 }
];

test('索引按标签与分区建立反查表，统计数与记录一致', () => {
    seed(items);
    const index = HistoryViewIndex.metaIndex();
    assert.equal(index.tagCount, 6);
    assert.equal(index.regionCount, 2);
    assert.equal(index.taggedCount, 3);
    assert.equal(index.locatedCount, 3);
    assert.deepEqual(index.byTid.get(183).sort(), ['BV1', 'BV2']);
    assert.deepEqual(index.byTag.get('汽车'), ['BV1']);
});

test('标签候选按包含匹配收敛，分区候选按编号精确匹配', () => {
    seed(items);
    const tag = HistoryViewIndex.metaCandidates(SearchQuery.parse('标签 汽车'));
    assert.deepEqual([...tag].sort(), ['BV1', 'BV2']); // 包含匹配同时命中“汽车生活”

    const region = HistoryViewIndex.metaCandidates(SearchQuery.parse('分区 243'));
    assert.deepEqual([...region], ['BV3']);

    const both = HistoryViewIndex.metaCandidates(SearchQuery.parse('标签 汽车 分区 183'));
    assert.deepEqual([...both].sort(), ['BV1', 'BV2']);

    const none = HistoryViewIndex.metaCandidates(SearchQuery.parse('标签 不存在'));
    assert.equal(none.size, 0);
});

test('没有标签与分区条件时返回 null，不做任何索引构建', () => {
    seed(items);
    HistoryViewIndex._metaIndex = null;
    HistoryViewIndex._metaIndexVersion = -1;
    assert.equal(HistoryViewIndex.metaCandidates(SearchQuery.parse('原神 次数 3')), null);
    assert.equal(HistoryViewIndex._metaIndex, null);
});

test('索引在数据版本变化后重建', () => {
    seed(items);
    const first = HistoryViewIndex.metaIndex();
    const cached = HistoryViewIndex.metaIndex();
    assert.equal(first, cached);
    seed([{ key: 'BV9', mediaTags: ['新标签'], mediaTid: 36 }]);
    const rebuilt = HistoryViewIndex.metaIndex();
    assert.notEqual(rebuilt, first);
    assert.equal(rebuilt.tagCount, 1);
    assert.equal(rebuilt.recordCount, 1);
});

test('渲染层先用索引收敛候选键，再逐条复核', () => {
    assert.match(rendererSource, /index\.metaCandidates\(query\)/);
    assert.equal((rendererSource.match(/if \(allowed && !allowed\.has\(/g) || []).length, 2);
});
