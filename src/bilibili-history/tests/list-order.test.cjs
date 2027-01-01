// 列表顺序：两种模式并存。count 按观看次数（索引默认顺序），time 按最近一次观看时间。
// 最近时间取快照最大时间戳，没有快照才退回 lastTs。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const indexSource = fs.readFileSync(path.join(modulesDir, '06-history-view-index.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');
const INDEX_KEY = 'bvh_history_view_index_v1';
const VERSION = Number((baseSource.match(/HISTORY_VIEW_INDEX_VERSION = (\d+)/) || [])[1]);
const at = dayStr => Date.parse(dayStr + 'T20:00:00+08:00');

function makeIndex() {
    const store = new Map();
    const env = {
        CONFIG: { RECENT_SNAPSHOT_COUNT: 5 },
        TimeTool: { now: () => Date.now(), formatTimestamp: () => '' },
        RecordKey: { isRecordKey: () => true, isSeasonKey: () => false, parse: () => null },
        RecordNormalizer: { expandToIndexItems: () => [] },
        RecordStore: { readSyncRecord: () => null },
        window: { dispatchEvent: () => {}, addEventListener: () => {}, requestIdleCallback: null },
        document: { addEventListener: () => {} },
        runWhenIdle: () => {},
        refreshOpenHistoryLists: () => {},
        reportError: () => '',
        HISTORY_VIEW_INDEX_KEY: INDEX_KEY,
        HISTORY_VIEW_INDEX_VERSION: VERSION,
        RECENT_SNAPSHOT_CACHE_KEY: 'bvh_recent_snapshot_cache_v1',
        GM_getValue: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
        GM_setValue: (key, value) => { store.set(key, value); },
        GM_deleteValue: key => { store.delete(key); },
        GM_listValues: () => [...store.keys()],
        ByteTool: { setIndexBytes: () => {}, indexBytes: () => 0 }
    };
    return new Function(...Object.keys(env), `${indexSource}\nreturn HistoryViewIndex;`)(...Object.values(env));
}

// 三条记录：12-31 看一次、12-10 看三次、11-23 看五次。
const fixture = () => ({
    N: { key: 'N', title: '新', watchCount: 1, lastTs: at('2026-12-31'), snapshots: [{ ts: at('2026-12-31'), pos: 1, progress: '1%' }] },
    M: { key: 'M', title: '中', watchCount: 3, lastTs: at('2026-12-10'), snapshots: [{ ts: at('2026-12-10'), pos: 3, progress: '3%' }] },
    O: { key: 'O', title: '老', watchCount: 5, lastTs: at('2026-11-23'), snapshots: [{ ts: at('2026-11-23'), pos: 2, progress: '2%' }] }
});

test('默认顺序按观看次数降序，保留原有设计', () => {
    const api = makeIndex();
    api._rebuild(fixture(), false);
    assert.deepEqual(api.keysByOrder('count'), ['O', 'M', 'N']);
    assert.deepEqual(api.keysByOrder(), ['O', 'M', 'N'], '不传模式即按次数');
});

test('切换为时间模式后按最近一次观看时间降序', () => {
    const api = makeIndex();
    api._rebuild(fixture(), false);
    assert.deepEqual(api.keysByOrder('time'), ['N', 'M', 'O']);
});

test('时间模式取快照最大时间戳，lastTs 为 0 的记录不被当成最旧', () => {
    const api = makeIndex();
    api._rebuild({
        A: { key: 'A', title: '无 lastTs 但 12-31 看过', watchCount: 1, lastTs: 0, snapshots: [{ ts: at('2026-12-31'), pos: 0, progress: '0%' }] },
        B: { key: 'B', title: 'lastTs 12-10', watchCount: 1, lastTs: at('2026-12-10'), snapshots: [] }
    }, false);
    assert.deepEqual(api.keysByOrder('time'), ['A', 'B']);
});

test('快照时间晚于 lastTs 时以快照为准', () => {
    const api = makeIndex();
    api._rebuild({
        A: { key: 'A', title: '甲', watchCount: 1, lastTs: at('2026-11-01'), snapshots: [{ ts: at('2026-12-28'), pos: 0, progress: '0%' }] },
        B: { key: 'B', title: '乙', watchCount: 1, lastTs: at('2026-12-10'), snapshots: [{ ts: at('2026-12-10'), pos: 0, progress: '0%' }] }
    }, false);
    assert.deepEqual(api.keysByOrder('time'), ['A', 'B']);
});

test('时间顺序不写入索引，持久化的仍按次数保存', () => {
    const api = makeIndex();
    api._rebuild(fixture(), false);
    assert.deepEqual(api._index.sortedKeys, ['O', 'M', 'N']);
});

test('索引版本升级，旧顺序的持久化索引会重建', () => {
    assert.ok(VERSION >= 16, '索引保存口径变化必须升版本号，否则旧索引会被直接复用');
});
