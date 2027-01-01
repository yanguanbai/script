// 台账释放的真实行为：把冷库模块求值出来，用桩替换存储层，数事务次数与校验取舍。
//
// 08-cold-archive-store.js 的 IndexedDB 细节在这里不参与：被测的是"同一库合并一次写、
// 一次回读"这条执行路径本身。桩记录调用次数，因此能直接看出 5 条台账走 1 次还是 5 次事务。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const coldSource = fs.readFileSync(path.join(modulesDir, '08-cold-archive-store.js'), 'utf8');

function loadColdStore({ holds = {}, records = {}, retainedDays = 0 } = {}) {
    const writes = [];
    const reads = [];
    const deleted = [];
    const errors = [];
    const CONFIG = {
        COLD_HOT_RETAIN_DAY: retainedDays,
        COLD_ARCHIVE_AGE_DAY: 30,
        COLD_ARCHIVE_TARGET_ID: 'c1'
    };
    const stubDist = () => null;
    const factory = new Function(
        'TAG', 'CONFIG', 'StorageRouter', 'RecordNormalizer', 'RecordStore', 'HistoryViewIndex',
        'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_addValueChangeListener',
        'reportError', 'ColdArchiveApi', 'applyContainerTitle', 'repairCollectionPartTitles',
        'CONTAINER_TITLE_RANK', 'CONTAINER_TITLE_SOURCES', 'indexedDB', 'navigator', 'IDBKeyRange',
        'location', 'window', 'COLD_ARCHIVE_RUN_KEY',
        `${coldSource}\nreturn ColdArchiveStore;`
    );
    const store = factory(
        '[test]',
        CONFIG,
        { isPrimaryMode: () => false, _mergeRecords: (key, a, b) => ({ ...a, ...b }), _pendingWrites: new Map() },
        { normalize: raw => (raw && typeof raw === 'object' ? raw : null) },
        { deleteRaw: (key, snapshot, opts) => { deleted.push({ key, snapshot, opts }); return key !== 'BVmiss'; } },
        { updateKey: stubDist },
        (key, fallback = null) => (key in records ? records[key] : fallback),
        stubDist, stubDist, () => Object.keys(records), stubDist,
        (code, detail, extra) => { errors.push({ code, detail, extra }); return ''; },
        { ensureDefault: async () => ({ id: 'c1' }) },
        stubDist, stubDist, [], [],
        undefined, undefined, undefined, undefined, undefined,
        'bvh_cold_archive_run_v1'
    );
    // 桩掉 IndexedDB 相关的成员，只留被测的执行路径。
    store.getMeta = id => ({ id, name: `db-${id}`, count: 0 });
    store.readHold = () => ({ ...holds });
    store.writeHold = () => {};
    store._putRecords = async (id, items) => {
        writes.push({ id, count: items.length, keys: items.map(item => item.key) });
        const writtenRecords = new Map(items.map(item => [item.key, { key: item.key, data: item.data }]));
        return { writtenRecords, insertedKeys: [], existingKeys: [] };
    };
    store._readMany = async (id, keys) => {
        reads.push({ id, count: keys.length });
        // 除 BVbad 外都返回与写入一致的内容；BVbad 用不同数据模拟回读校验失败。
        return keys.map(key => ({ key, data: key === 'BVbad' ? { title: '被改动过' } : records[key] }));
    };
    return { store, writes, reads, deleted, errors };
}

test('冷库已有副本的记录照常登记待释放，不会永久卡在热层', async () => {
    const DAY = 86400000;
    const now = Date.now();
    const records = {
        BVcold: { title: '冷库已有', lastTs: now - 40 * DAY },
        BVnew: { title: '首次归档', lastTs: now - 40 * DAY },
        BVkeep: { title: '保留期内', lastTs: now - 10 * DAY }
    };
    const hold = {};
    const { store, writes, deleted } = loadColdStore({ holds: hold, records });
    // 台账要真的落到同一个对象上，才能观察“登记 → 到期释放”这条链。
    store.readHold = () => ({ ...hold });
    store.writeHold = next => {
        Object.keys(hold).forEach(key => delete hold[key]);
        Object.assign(hold, next);
    };
    store._directory = () => [{ id: 'c2', name: 'db-c2' }];
    // 另一个冷库里已经有 BVcold 的副本。
    store.scanKeys = async () => ({ keys: ['BVcold'], stopped: null });

    const result = await store._archiveOldRecords({
        ageDays: 2, targetId: 'c1', keys: ['BVcold', 'BVnew', 'BVkeep'], retainDays: 25
    });

    assert.equal(result.archived, 3, '超过归档年龄的三条都应进入归档');
    assert.equal(result.merged, 1, '冷库已有副本的要单独计数');
    assert.deepEqual(writes[0].keys.sort(), ['BVcold', 'BVkeep', 'BVnew'], '冷库已有副本的也要走合并写入');
    assert.deepEqual(deleted.map(item => item.key).sort(), ['BVcold', 'BVnew'], '超过保留期的热层副本应被删除');
    assert.ok(hold.BVkeep, '保留期内的仍留在台账等待到期');
    assert.ok(hold.BVkeep.expireAt > now, '保留期内的到期时刻应仍在未来');
    assert.equal(result.released.released, 2, '释放计数应报出真实删除条数');
});

test('5 条台账同一库：只开 1 次批量写、1 次批量回读', async () => {
    const keys = ['BV1', 'BV2', 'BV3', 'BV4', 'BV5'];
    const records = Object.fromEntries(keys.map((key, index) => [key, { title: `标题${index}`, lastTs: 1 }]));
    const holds = Object.fromEntries(keys.map(key => [key, { at: Date.now() - 86400000, coldId: 'c1' }]));
    const { store, writes, reads } = loadColdStore({ holds, records });

    const result = await store.releaseHeldRecords({ retainDays: 0, targetId: 'c1' });
    assert.equal(writes.length, 1, `同库应合并成一次事务，实际 ${writes.length} 次`);
    assert.equal(writes[0].count, 5, '一次写要带上全部 5 条');
    assert.equal(reads.length, 1, `回读也应合并成一次，实际 ${reads.length} 次`);
    assert.equal(result.released, 5, '校验通过的五条都应释放');
    assert.equal(result.kept, 0);
});

test('分属两个冷库的台账：每个库各一次事务，不是每条一次', async () => {
    const records = { BV1: { title: '甲', lastTs: 1 }, BV2: { title: '乙', lastTs: 1 }, BV3: { title: '丙', lastTs: 1 } };
    const holds = {
        BV1: { at: Date.now() - 86400000, coldId: 'c1' },
        BV2: { at: Date.now() - 86400000, coldId: 'c1' },
        BV3: { at: Date.now() - 86400000, coldId: 'c2' }
    };
    const { store, writes } = loadColdStore({ holds, records });
    await store.releaseHeldRecords({ retainDays: 0, targetId: 'c1' });
    assert.equal(writes.length, 2, '两个库应各写一次');
    assert.deepEqual(writes.map(write => write.count).sort(), [1, 2], '按库分组后的条数应为 2 与 1');
});

test('回读校验不一致的那条保留热层，其余照常释放', async () => {
    const records = { BVok: { title: '正常', lastTs: 1 }, BVbad: { title: '回读不符', lastTs: 1 } };
    const holds = {
        BVok: { at: Date.now() - 86400000, coldId: 'c1' },
        BVbad: { at: Date.now() - 86400000, coldId: 'c1' }
    };
    const { store, deleted, errors } = loadColdStore({ holds, records });
    const result = await store.releaseHeldRecords({ retainDays: 0, targetId: 'c1' });
    assert.equal(result.released, 1, '只有校验通过的才释放');
    assert.equal(result.kept, 1, '校验失败的计入保留');
    assert.deepEqual(deleted.map(item => item.key), ['BVok'], '不得删除校验失败记录的热层副本');
    assert.ok(errors.some(item => /回读校验失败/.test(item.detail)), '校验失败要留一条错误日志');
});

test('未到保留期、或热层已被删掉的台账不动', async () => {
    const recent = Date.now() - 86400000;
    const records = { BV1: { title: '甲', lastTs: recent } };
    const holds = {
        // 昨天看过的记录，45 天保留期还剩 44 天，到期时刻已在台账里定死。
        BV1: { at: recent, refTs: recent, expireAt: recent + 45 * 86400000, coldId: 'c1' },
        BV2: { at: recent, refTs: recent, expireAt: recent + 45 * 86400000, coldId: 'c1' }
    };
    const { store, writes } = loadColdStore({ holds, records, retainedDays: 45 });
    const result = await store.releaseHeldRecords({ retainDays: 45, targetId: 'c1' });
    assert.equal(writes.length, 0, '未到保留期的不应写冷库');
    assert.equal(result.released, 0);
    assert.equal(result.kept, 0);
    assert.ok(store.readHold(), '台账读取应仍可用');
});
