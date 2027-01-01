// 索引持久化的边界行为：半成品不落盘、落盘失败可观测、半成品缓存不被误采纳。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const indexSource = fs.readFileSync(path.join(modulesDir, '06-history-view-index.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');
const INDEX_KEY = 'bvh_history_view_index_v1';
const VERSION = Number((baseSource.match(/HISTORY_VIEW_INDEX_VERSION = (\d+)/) || [])[1]);

// 桩：GM 存储、空闲调度、归一化与渲染入口。runWhenIdle 不执行回调，
// 让 ensure() 的分支判定与保存链路可以单独验证，不牵动分批构建。
function makeHarness({ setValue, getValue } = {}) {
    const store = new Map();
    const calls = { set: 0, errors: [] };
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
        reportError: (code, detail, options) => { calls.errors.push({ code, detail, options }); return ''; },
        HISTORY_VIEW_INDEX_KEY: INDEX_KEY,
        HISTORY_VIEW_INDEX_VERSION: VERSION,
        RECENT_SNAPSHOT_CACHE_KEY: 'bvh_recent_snapshot_cache_v1',
        GM_getValue: (key, fallback) => {
            if (getValue) return getValue(key, fallback, store);
            return store.has(key) ? store.get(key) : fallback;
        },
        GM_setValue: (key, value) => {
            // 只统计索引键的写入次数；最近快照缓存也走同一入口，不能混算。
            if (key === INDEX_KEY) calls.set += 1;
            if (setValue) return setValue(key, value, store);
            store.set(key, value);
        },
        GM_deleteValue: key => { store.delete(key); },
        GM_listValues: () => [...store.keys()],
        ByteTool: { setIndexBytes: bytes => { calls.indexBytes = bytes; }, indexBytes: () => 0 }
    };
    const api = new Function(...Object.keys(env), `${indexSource}\nreturn HistoryViewIndex;`)(...Object.values(env));
    return { api, store, calls };
}

const validCache = (overrides = {}) => ({
    version: VERSION,
    itemsByKey: { BV1: { key: 'BV1', title: 'a', watchCount: 1, lastTs: 1, snapshots: [] } },
    sortedKeys: ['BV1'],
    latestSnapshots: [],
    hotSnapshots: { player: [], official: [] },
    building: false,
    ...overrides
});

test('合法持久化缓存直接被采纳，不重建', () => {
    const { api, store } = makeHarness();
    store.set(INDEX_KEY, validCache());
    const index = api.ensure();
    assert.equal(api._ready, true);
    assert.equal(index.building, false);
    assert.deepEqual(Object.keys(index.itemsByKey), ['BV1']);
});

test('上次构建中途落盘的半成品不被采纳，掉回重建', () => {
    const { api, store } = makeHarness();
    // 结构完整但 building=true：只有部分记录，绝不能当全集复用
    store.set(INDEX_KEY, validCache({ building: true }));
    const index = api.ensure();
    assert.equal(api._ready, false);
    assert.equal(index.building, true);
    assert.deepEqual(Object.keys(index.itemsByKey), []);
});

test('版本不符的缓存同样掉回重建', () => {
    const { api, store } = makeHarness();
    store.set(INDEX_KEY, validCache({ version: VERSION - 1 }));
    api.ensure();
    assert.equal(api._ready, false);
});

test('读取缓存抛错时按无缓存处理，不向外抛', () => {
    const { api } = makeHarness({
        getValue: () => { throw new Error('storage read failed'); }
    });
    let index;
    assert.doesNotThrow(() => { index = api.ensure(); });
    assert.equal(api._ready, false);
    assert.equal(index.building, true);
});

test('构建中的保存请求只登记待保存，不立即写盘', () => {
    const { api, calls } = makeHarness();
    api._index = validCache({ building: true });
    api._scheduleSave();
    assert.equal(api._savePending, true);
    assert.equal(calls.set, 0);
});

test('落盘失败重试一次，两次都失败才上报 E3005', async () => {
    const { api, calls } = makeHarness({
        setValue: (key) => {
            if (key !== INDEX_KEY) return;
            throw new Error('quota exceeded');
        }
    });
    api._index = validCache();
    // 落盘改为 3 秒合并，测试里把合并窗口压到 0，只验行为不验时长。
    api._saveDelayMs = 0;
    api._scheduleSave();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(calls.set, 2, '应写入两次（一次重试）');
    assert.equal(calls.errors.length, 1);
    assert.equal(calls.errors[0].code, 'E3005');
    assert.match(calls.errors[0].detail, /quota exceeded/);
    assert.equal(calls.errors[0].options.where, 'historyViewIndex.save');
    assert.equal(calls.errors[0].options.silent, true);
});

test('首次失败、重试成功后不写错误日志', async () => {
    let attempt = 0;
    const { api, store, calls } = makeHarness({
        setValue: (key, value, map) => {
            if (key !== INDEX_KEY) { map.set(key, value); return; }
            attempt += 1;
            if (attempt === 1) throw new Error('transient');
            map.set(key, value);
        }
    });
    api._index = validCache();
    api._saveDelayMs = 0;
    api._scheduleSave();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(calls.set, 2);
    assert.equal(calls.errors.length, 0);
    assert.equal(store.get(INDEX_KEY).version, VERSION);
});

test('构建完成后的正常保存会清掉待保存标记', async () => {
    const { api, store } = makeHarness();
    api._savePending = true;
    api._index = validCache();
    api._saveDelayMs = 0;
    api._scheduleSave();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(api._savePending, false);
    assert.equal(store.has(INDEX_KEY), true);
});

test('flushSave 跳过合并窗口，立即落盘', () => {
    const { api, store } = makeHarness();
    api._index = validCache();
    api._scheduleSave();
    assert.equal(api._saveTimer !== null, true, '应已排定一次延迟写入');
    api.flushSave();
    assert.equal(api._saveTimer, null, '合并窗口应被取消');
    assert.equal(store.has(INDEX_KEY), true);
});

test('落盘时实测索引体积并登记，供统计端免于反序列化巨键', () => {
    const { api, calls } = makeHarness();
    api._index = validCache();
    api.flushSave();
    assert.equal(typeof calls.indexBytes, 'number');
    assert.equal(calls.indexBytes > 0, true);
});

test('reset 清掉待保存标记并删除持久化键', () => {
    const { api, store } = makeHarness();
    api._savePending = true;
    store.set(INDEX_KEY, validCache());
    api.reset();
    assert.equal(api._savePending, false);
    assert.equal(store.has(INDEX_KEY), false);
});
