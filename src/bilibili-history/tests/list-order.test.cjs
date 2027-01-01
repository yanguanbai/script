// 列表顺序：按最近一次观看时间降序，最近时间取快照最大时间戳，观看次数不作主排序。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const indexSource = fs.readFileSync(path.join(modulesDir, '06-history-view-index.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');
const INDEX_KEY = 'bvh_history_view_index_v1';
const VERSION = Number((baseSource.match(/HISTORY_VIEW_INDEX_VERSION = (\d+)/) || [])[1]);
const DAY = 86400000;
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

test('按最近观看时间降序，观看次数不再决定顺序', () => {
    const api = makeIndex();
    const itemsByKey = {
        // 12-31 看的新记录，只看过一次
        N: { key: 'N', title: '新', watchCount: 1, lastTs: at('2026-12-31'), snapshots: [{ ts: at('2026-12-31'), pos: 1, progress: '1%' }] },
        // 11-23 看的老记录，看过 5 次：不能因为次数多就排在前面
        O: { key: 'O', title: '老', watchCount: 5, lastTs: at('2026-11-23'), snapshots: [{ ts: at('2026-11-23'), pos: 2, progress: '2%' }] },
        // 12-10 看过 3 次
        M: { key: 'M', title: '中', watchCount: 3, lastTs: at('2026-12-10'), snapshots: [{ ts: at('2026-12-10'), pos: 3, progress: '3%' }] }
    };
    api._rebuild(itemsByKey, false);
    assert.deepEqual(api._index.sortedKeys, ['N', 'M', 'O']);
});

test('lastTs 为 0 但快照有时间时，按快照最新时间排位', () => {
    const api = makeIndex();
    const itemsByKey = {
        A: { key: 'A', title: '无 lastTs，12-31 看过', watchCount: 1, lastTs: 0, snapshots: [{ ts: at('2026-12-31'), pos: 0, progress: '0%' }] },
        B: { key: 'B', title: 'lastTs 12-10', watchCount: 1, lastTs: at('2026-12-10'), snapshots: [] }
    };
    api._rebuild(itemsByKey, false);
    assert.deepEqual(api._index.sortedKeys, ['A', 'B'], '没有 lastTs 时不能把它当成最旧');
    assert.equal(itemsByKey.A.lastTs, at('2026-12-31'), '排序用的时间要回填到条目，显示与排序一致');
});

test('快照时间晚于 lastTs 时以快照为准', () => {
    const api = makeIndex();
    const itemsByKey = {
        A: { key: 'A', title: '甲', watchCount: 1, lastTs: at('2026-11-01'), snapshots: [{ ts: at('2026-12-28'), pos: 0, progress: '0%' }] },
        B: { key: 'B', title: '乙', watchCount: 1, lastTs: at('2026-12-10'), snapshots: [{ ts: at('2026-12-10'), pos: 0, progress: '0%' }] }
    };
    api._rebuild(itemsByKey, false);
    assert.deepEqual(api._index.sortedKeys, ['A', 'B'], '快照更新时间后应排到前面');
});

test('索引版本升级，旧顺序的持久化索引会重建', () => {
    assert.ok(VERSION >= 15, '排序规则变化必须升版本号，否则旧索引顺序会被直接复用');
});
