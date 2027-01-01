// 容量统计与索引落盘的热路径行为：统计不该每次全量扫描，索引不该每次变更都落盘。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const loggerSource = fs.readFileSync(path.join(modulesDir, '02-tools-logger.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(modulesDir, '06-history-view-index.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');
const INDEX_KEY = 'bvh_history_view_index_v1';
const VERSION = Number((baseSource.match(/HISTORY_VIEW_INDEX_VERSION = (\d+)/) || [])[1]);

// ByteTool 桩：记录 GM 读取次数，用来确认缓存命中后不再触碰存储。
function makeByteTool() {
    const store = new Map([
        ['BV1xx411c7mD', { title: '甲', snapshots: [] }],
        [INDEX_KEY, { itemsByKey: {}, sortedKeys: [] }]
    ]);
    const calls = { reads: 0 };
    const factory = new Function(
        'CONFIG', 'GM_listValues', 'GM_getValue', 'GM_setValue', 'Blob', 'ColdArchiveStore', 'RecordKey',
        'ERROR_LOG_KEY', 'BACKUP_CONFIRM_KEY', 'DEV_MODE_KEY', 'DEV_EDIT_BACKUP_KEY',
        'HISTORY_VIEW_INDEX_KEY', 'STORAGE_INDEX_BYTES_KEY',
        `${loggerSource}\nreturn { ByteTool };`
    );
    const byteTool = factory(
        { STORAGE_MAX_BYTE: 5 * 1024 * 1024, STORAGE_WARN_THRESHOLD: 4.5 * 1024 * 1024 },
        () => [...store.keys()],
        (key, fallback = null) => { calls.reads += 1; return store.has(key) ? store.get(key) : fallback; },
        (key, value) => { store.set(key, value); },
        class FakeBlob { constructor(parts) { this.size = Buffer.byteLength(parts.join(''), 'utf8'); } },
        { list: () => [] },
        { isRecordKey: key => typeof key === 'string' && key.trim() !== '' && !/^bvh_/i.test(key) },
        'bvh_error_log_v1', 'bvh_backup_confirm_v1', 'bvh_dev_mode_v1', 'bvh_dev_edit_backup_v1',
        INDEX_KEY, 'bvh_storage_index_bytes_v1'
    ).ByteTool;
    return { byteTool, store, calls };
}

test('容量统计首次计算后命中缓存，后续调用不再读取存储', () => {
    const { byteTool, calls } = makeByteTool();
    byteTool.calcStorageSize();
    const readsAfterFirst = calls.reads;
    assert.equal(readsAfterFirst > 0, true, '首次应实际遍历存储');
    byteTool.calcStorageSize();
    byteTool.calcStorageSize();
    assert.equal(calls.reads, readsAfterFirst, '缓存命中后不应再读存储');
});

test('强制校准才重新遍历存储', () => {
    const { byteTool, calls } = makeByteTool();
    byteTool.calcStorageSize();
    const before = calls.reads;
    byteTool.calcStorageSize(true);
    assert.equal(calls.reads > before, true, 'force=true 应重新统计');
});

// 索引桩：统计实际落盘次数。
function makeIndex(options = {}) {
    const { delayMs } = options;
    const store = new Map();
    const calls = { set: 0 };
    const env = {
        CONFIG: new Proxy({ RECENT_SNAPSHOT_COUNT: 5 }, { get: (t, k) => (k in t ? t[k] : 0) }),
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
        GM_setValue: (key, value) => { if (key === INDEX_KEY) calls.set += 1; store.set(key, value); },
        GM_deleteValue: key => { store.delete(key); },
        GM_listValues: () => [...store.keys()],
        ByteTool: { setIndexBytes: () => {}, indexBytes: () => 0 }
    };
    const api = new Function(...Object.keys(env), `${indexSource}\nreturn HistoryViewIndex;`)(...Object.values(env));
    api._index = {
        version: VERSION,
        itemsByKey: { BV1: { key: 'BV1', title: 'a', watchCount: 1, lastTs: 1, snapshots: [] } },
        sortedKeys: ['BV1'],
        latestSnapshots: [],
        hotSnapshots: { player: [], official: [] },
        building: false
    };
    if (delayMs !== undefined) api._saveDelayMs = delayMs;
    return { api, calls };
}

test('合并窗口内的多次变更只落盘一次', async () => {
    const { api, calls } = makeIndex({ delayMs: 80 });
    api._scheduleSave();
    api._scheduleSave();
    api._scheduleSave();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(calls.set, 1, '三次请求应合并成一次写入');
});

test('默认合并窗口为 3 秒，明显长于一次进度存档间隔', () => {
    const { api } = makeIndex();
    assert.equal(api._saveDelayMs, 3000);
});
