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
        'location', 'window', 'COLD_ARCHIVE_RUN_KEY', 'COLD_HOLD_KEY',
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
        'bvh_cold_archive_run_v1', 'bvh_cold_hold_v1'
    );
    store.getMeta = id => ({ id, name: `db-${id}`, count: 0 });
    store._directory = () => [{ id: 'c1' }];
    store.readHold = () => JSON.parse(JSON.stringify(holds));
    store.writeHold = hold => { holdWrites.push(JSON.parse(JSON.stringify(hold))); };
    store._putRecords = async (id, items) => {
        writes.push({ id, keys: items.map(item => item.key) });
        return { writtenRecords: new Map(items.map(item => [item.key, { key: item.key, data: item.data }])), insertedKeys: [], existingKeys: [] };
    };
    store._readMany = async (id, keys) => keys.map(key => ({ key, data: records[key] }));
    return { store, writes, deleted, holdWrites };
}

test('到期时刻已定死的台账，把保留天数改小也不会提前删热层', async () => {
    const records = { BV1: { title: '甲', lastTs: Date.now() - 100 * DAY } };
    // 归档时按 45 天定的到期，现在把保留天数传成 0：仍不该释放
    const holds = { BV1: { at: Date.now() - 1 * DAY, expireAt: Date.now() + 44 * DAY, coldId: 'c1' } };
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

test('归档登记写出的到期时刻等于归档时刻加保留天数', async () => {
    const now = Date.now();
    const records = { BV1: { title: '甲', lastTs: now - 10 * DAY } };
    const { store, holdWrites } = loadColdStore({ records });
    const result = await store._archiveOldRecords({ ageDays: 1, targetId: 'c1', keys: ['BV1'], retainDays: 7 });
    assert.equal(result.held, 1);
    const entry = holdWrites.at(-1).BV1;
    assert.ok(entry, '归档后应登记台账');
    const expected = now + 7 * DAY;
    assert.ok(Math.abs(entry.expireAt - expected) < 60000, `到期时刻应约等于归档时刻加 7 天，实际差 ${(entry.expireAt - expected) / 1000} 秒`);
    assert.equal(entry.expireAt, entry.at + 7 * DAY, '到期时刻由归档时刻与保留天数直接算出');
});
