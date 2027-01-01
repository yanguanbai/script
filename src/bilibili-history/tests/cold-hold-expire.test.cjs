// 台账到期语义：到期时刻在归档当时定死，之后调整保留天数不回改已排队记录。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const coldSource = fs.readFileSync(path.join(modulesDir, '08-cold-archive-store.js'), 'utf8');

const DAY = 86400000;

function loadColdStore({ holds = {}, records = {} } = {}) {
    const writes = [];
    const deleted = [];
    const holdWrites = [];
    const CONFIG = { COLD_HOT_RETAIN_DAY: 45, COLD_ARCHIVE_AGE_DAY: 30, COLD_ARCHIVE_TARGET_ID: 'c1' };
    const stubDist = () => null;
    const factory = new Function(
        'TAG', 'CONFIG', 'StorageRouter', 'RecordNormalizer', 'RecordStore', 'HistoryViewIndex',
        'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_addValueChangeListener',
        'reportError', 'ColdArchiveApi', 'applyContainerTitle', 'repairCollectionPartTitles',
        'CONTAINER_TITLE_RANK', 'CONTAINER_TITLE_SOURCES', 'indexedDB', 'navigator', 'IDBKeyRange',
        'location', 'window', 'COLD_ARCHIVE_RUN_KEY', 'COLD_HOLD_KEY', 'RecordKey',
        `${coldSource}\nreturn ColdArchiveStore;`
    );
    const store = factory(
        '[test]', CONFIG,
        { isPrimaryMode: () => false, _mergeRecords: (k, a, b) => ({ ...a, ...b }), _pendingWrites: new Map() },
        { normalize: raw => (raw && typeof raw === 'object' ? raw : null) },
        { deleteRaw: key => { deleted.push(key); return true; } },
        { updateKey: stubDist },
        (key, fallback = null) => (key in records ? records[key] : fallback),
        stubDist, stubDist, () => Object.keys(records), stubDist,
        () => '', { ensureDefault: async () => ({ id: 'c1' }) },
        stubDist, stubDist, [], [],
        undefined, undefined, undefined, undefined, undefined,
        'bvh_cold_archive_run_v1', 'bvh_cold_hold_v1',
        { isRecordKey: key => typeof key === 'string' && key !== '' && !/^bvh_/i.test(key) }
    );
    store.getMeta = id => ({ id, name: `db-${id}`, count: 0 });
    store._directory = () => [{ id: 'c1' }];
    store.readHold = () => JSON.parse(JSON.stringify(holds));
    store.writeHold = hold => {
        holdWrites.push(JSON.parse(JSON.stringify(hold)));
        // 写回要真的落到桩台账上：归档登记后紧接一轮释放，读到的是刚写进去的那份。
        Object.keys(holds).forEach(key => { delete holds[key]; });
        Object.assign(holds, JSON.parse(JSON.stringify(hold)));
    };
    store._putRecords = async (id, items) => {
        writes.push({ id, keys: items.map(item => item.key) });
        return { writtenRecords: new Map(items.map(item => [item.key, { key: item.key, data: item.data }])), insertedKeys: [], existingKeys: [] };
    };
    store._readMany = async (id, keys) => keys.map(key => ({ key, data: records[key] }));
    return { store, writes, deleted, holdWrites };
}

test('到期时刻已定死的台账，把保留天数改小也不会提前删热层', async () => {
    const records = { BV1: { title: '甲', lastTs: Date.now() - 100 * DAY } };
    // 归档时按 45 天定的到期，现在把保留天数传成 0：仍不该释放。
    // 只有带版本标记（v: 2）的条目才算“到期时刻已定死”；无标记的旧台账会按观看时间重算一次。
    const holds = { BV1: { at: Date.now() - 1 * DAY, expireAt: Date.now() + 44 * DAY, v: 2, coldId: 'c1' } };
    const { store, writes, deleted } = loadColdStore({ holds, records });
    const result = await store.releaseHeldRecords({ retainDays: 0, targetId: 'c1' });
    assert.equal(result.released, 0);
    assert.equal(writes.length, 0, '未到台账到期时刻，不应写冷库');
    assert.deepEqual(deleted, [], '不得删除热层副本');
});

test('到期时刻已过的台账，即使保留天数传大也照常释放', async () => {
    const records = { BV1: { title: '甲', lastTs: Date.now() - 100 * DAY } };
    const holds = { BV1: { at: Date.now() - 60 * DAY, expireAt: Date.now() - 1 * DAY, coldId: 'c1' } };
    const { store, deleted } = loadColdStore({ holds, records });
    const result = await store.releaseHeldRecords({ retainDays: 90, targetId: 'c1' });
    assert.equal(result.released, 1);
    assert.deepEqual(deleted, ['BV1']);
});

test('旧台账缺到期时刻时按归档时长折算一次并回写', async () => {
    const records = { BV1: { title: '甲', lastTs: Date.now() - 100 * DAY } };
    const holds = { BV1: { at: Date.now() - 10 * DAY, coldId: 'c1' } }; // 无 expireAt 的旧台账
    const { store, deleted, holdWrites } = loadColdStore({ holds, records });
    const result = await store.releaseHeldRecords({ retainDays: 7, targetId: 'c1' });
    assert.equal(result.released, 1, '归档 10 天、保留 7 天，应已到期');
    assert.deepEqual(deleted, ['BV1']);
    assert.ok(holdWrites.length > 0, '折算后的到期时刻要回写台账');
    assert.ok(holdWrites[0].BV1.expireAt > 0, '回写条目应带上 expireAt');
});

test('旧台账缺起点时按热层记录的观看时间重算，早已过保留期的立即释放', async () => {
    const now = Date.now();
    // 台账是昨天归的档（旧格式，没有到期时刻也没有起点），记录本身是 100 天前看的。
    const records = { BV1: { title: '甲', lastTs: now - 100 * DAY } };
    const holds = { BV1: { at: now - 1 * DAY, coldId: 'c1' } };
    const { store, deleted, holdWrites } = loadColdStore({ holds, records });
    const result = await store.releaseHeldRecords({ retainDays: 45, targetId: 'c1' });
    assert.equal(result.released, 1, '按归档时刻折算要再等 44 天，按观看时间算早该释放');
    assert.deepEqual(deleted, ['BV1']);
    assert.equal(holdWrites[0].BV1.refTs, records.BV1.lastTs, '重算出的起点要写回台账');
});

test('没有时间戳的记录也能归档，并按最旧处理当场删除热层副本', async () => {
    // 历史同步或导入带来的记录没有 lastTs 与快照，按年龄无法判断；若排除，
    // 这类记录会永久占住热层。
    const records = { BV1: { title: '无时间戳记录', lastTs: 0, snapshots: [], watchCount: 1 } };
    const { store, deleted } = loadColdStore({ records });
    const result = await store._archiveOldRecords({ ageDays: 30, targetId: 'c1', keys: ['BV1'], retainDays: 45 });
    assert.equal(result.archived, 1, '无时间戳记录应进入归档候选');
    assert.deepEqual(deleted, ['BV1'], '归档后热层副本应删除');
});

test('热层年龄分布按快照最大时间分档，无时间戳单独计数', () => {
    const now = Date.now();
    const records = {
        A: { title: '甲', lastTs: now - 2 * DAY },
        B: { title: '乙', lastTs: 0, snapshots: [{ ts: now - 20 * DAY }] },
        C: { title: '丙', lastTs: 0, snapshots: [] },
        D: { title: '丁', lastTs: now - 100 * DAY }
    };
    const { store } = loadColdStore({ records });
    const hist = store.hotAgeHistogram([7, 30]);
    assert.equal(hist.total, 4);
    assert.equal(hist.unknown, 1, '没有观看时间的记录单独计数，不计入分档');
    assert.equal(hist.buckets[0].day, 7);
    assert.equal(hist.buckets[0].count, 1, '2 天前看的落在 ≤7 天档');
    assert.equal(hist.buckets[1].count, 1, '20 天前看的落在 ≤30 天档');
    assert.equal(hist.over, 1, '100 天前看的落在最大档之外');
    assert.equal(hist.oldestDays, 100);
    const text = store.describeHotAge(hist);
    assert.match(text, /热层共 4 条/);
    assert.match(text, /7 天内 1 条/, '分档要写成互斥区间，不能写成累计值');
    assert.match(text, /7~30 天 1 条/);
    assert.match(text, /30 天内合计 2 条/, '要直接给出最大档的累计条数');
    assert.match(text, /更早 1 条/);
});

test('归档登记的到期时刻由最后一次观看时间起算，不从归档时刻起算', async () => {
    const now = Date.now();
    const lastTs = now - 3 * DAY;
    const records = { BV1: { title: '甲', lastTs } };
    const { store, holdWrites } = loadColdStore({ records });
    const result = await store._archiveOldRecords({ ageDays: 1, targetId: 'c1', keys: ['BV1'], retainDays: 7 });
    assert.equal(result.held, 1);
    const entry = holdWrites.at(-1).BV1;
    assert.ok(entry, '归档后应登记台账');
    assert.equal(entry.refTs, lastTs);
    assert.equal(entry.expireAt, lastTs + 7 * DAY, '保留期从最后观看时间往回推，不从归档时刻往后推');
});

test('记录已不在热层的台账条目会被清掉，不再算作未到期', async () => {
    const now = Date.now();
    const records = { BValive: { title: '还在热层', lastTs: now - 3 * DAY } };
    const holds = {
        BValive: { at: now - 3 * DAY, refTs: now - 3 * DAY, expireAt: now + 22 * DAY, v: 2, coldId: 'c1' },
        // 这条的热层副本早就不在了，只剩记账；它不会进到期集合，若不清就会一直算“未到期”。
        BVghost: { at: now - 3 * DAY, refTs: now - 3 * DAY, expireAt: now + 22 * DAY, v: 2, coldId: 'c1' }
    };
    const { store } = loadColdStore({ holds, records });

    const result = await store.releaseHeldRecords({ retainDays: 25, targetId: 'c1' });

    assert.equal(result.purged, 1, '热层已经没有的条目应被清理');
    assert.deepEqual(Object.keys(holds), ['BValive'], '台账只保留热层仍有记录的条目');
    const stats = store.holdStats();
    assert.equal(stats.total, 1);
    assert.equal(stats.alive, 1);
    assert.equal(stats.ghost, 0);
});

test('台账统计把“记录仍在热层”与“记录已不在热层”分开计数', () => {
    const now = Date.now();
    const records = { BV1: { title: '在热层', lastTs: now - 40 * DAY } };
    const holds = {
        BV1: { at: now, refTs: now - 40 * DAY, expireAt: now - 15 * DAY, v: 2, coldId: 'c1' },
        BV2: { at: now, refTs: now - 40 * DAY, expireAt: now - 15 * DAY, v: 2, coldId: 'c1' }
    };
    const { store } = loadColdStore({ holds, records });
    const stats = store.holdStats();
    assert.equal(stats.total, 2);
    assert.equal(stats.alive, 1, '只有记录还在热层的才计入在等释放');
    assert.equal(stats.ghost, 1, '记录已不在热层的单列，避免全部算成未到期');
    assert.equal(stats.due, 1);
    assert.equal(stats.pending, 0);
});

test('旧台账带着按归档时刻算的到期时刻，也要按观看时间重算并释放', async () => {
    const now = Date.now();
    const lastTs = now - 60 * DAY;
    const records = { BV1: { title: '甲', lastTs } };
    const { store, deleted } = loadColdStore({ records });
    // 旧语义条目：到期时刻 = 归档时刻 + 45 天，落在未来；可记录已经 60 天没看了。
    let hold = {
        BV1: { at: now - DAY, refTs: lastTs, expireAt: now + 44 * DAY, rawSnapshot: JSON.stringify(records.BV1), coldId: 'c1' }
    };
    store.readHold = () => ({ ...hold });
    store.writeHold = next => { hold = { ...next }; };

    const result = await store.releaseHeldRecords({ retainDays: 45, targetId: 'c1' });

    assert.equal(result.released, 1, '旧语义的到期时刻必须被重算，否则永远不释放');
    assert.deepEqual(deleted, ['BV1']);
    assert.equal(hold.BV1, undefined, '释放后台账条目应清掉');
});

test('已打版本标记的台账只比绝对值，不再重算', async () => {
    const now = Date.now();
    const lastTs = now - 60 * DAY;
    const records = { BV1: { title: '甲', lastTs } };
    const { store, deleted } = loadColdStore({ records });
    store.readHold = () => ({
        BV1: { at: now, refTs: lastTs, expireAt: now + 44 * DAY, v: 2, rawSnapshot: JSON.stringify(records.BV1), coldId: 'c1' }
    });
    store.writeHold = () => {};

    const result = await store.releaseHeldRecords({ retainDays: 45, targetId: 'c1' });

    assert.equal(result.released, 0, '已登记的绝对到期时刻不再跟着设置漂移');
    assert.deepEqual(deleted, []);
});

test('台账记了快照但冷库实际没有这条时，不得删除热层副本', async () => {
    const now = Date.now();
    const lastTs = now - 60 * DAY;
    const records = { BV1: { title: '甲', lastTs } };
    const { store, deleted } = loadColdStore({ records });
    // 冷库读不到这条：说明当初的写入并没有真正落库，此时删热层就是丢数据。
    store._readMany = async () => [null];
    store.readHold = () => ({
        BV1: { at: now, refTs: lastTs, expireAt: lastTs + 45 * DAY, rawSnapshot: JSON.stringify(records.BV1), coldId: 'c1' }
    });
    store.writeHold = () => {};

    const result = await store.releaseHeldRecords({ retainDays: 45, targetId: 'c1' });

    assert.equal(result.released, 0, '冷库没有副本时不能删');
    assert.equal(result.kept, 1);
    assert.deepEqual(deleted, []);
});

test('超过保留期的记录归档后当场删除热层副本，不等下一轮', async () => {
    const now = Date.now();
    const records = { BV1: { title: '甲', lastTs: now - 60 * DAY } };
    const { store, deleted, writes } = loadColdStore({ records });
    const result = await store._archiveOldRecords({ ageDays: 1, targetId: 'c1', keys: ['BV1'], retainDays: 45 });
    assert.equal(result.released.released, 1, '归档即已过期，应立即释放');
    assert.deepEqual(deleted, ['BV1'], '应删除热层副本');
    assert.equal(writes.length, 1, '归档写了一次，释放不得把同一份数据再写一遍');
});

test('归档后热层被改写过的记录不走直删，仍保留待核验', async () => {
    const now = Date.now();
    const lastTs = now - 60 * DAY;
    const records = { BV1: { title: '甲', lastTs } };
    const { store, deleted, calls } = loadColdStore({ records });
    // 台账里记的归档快照与热层当前值不同，说明热层在归档之后又被改过。
    store.readHold = () => ({ BV1: { at: now - 1 * DAY, refTs: lastTs, expireAt: lastTs + 45 * DAY, rawSnapshot: '{"old":1}', coldId: 'c1' } });
    store.writeHold = () => {};
    const result = await store.releaseHeldRecords({ retainDays: 45, targetId: 'c1' });
    assert.equal(result.released, 1, '应走回写校验链路后删除');
    assert.deepEqual(deleted, ['BV1']);
});
