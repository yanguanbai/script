// 存储摘要文案：容量只代表热层，条数必须把热层与冷库分开报。
//
// 02-tools-logger.js 里 ByteTool 只做定义、没有顶层副作用，可以单独求值注入假 GM 与假冷库目录，
// 用真实键表复现“热层 9685 条、冷库另有一批”的情形，验证文案不会再把它写成总条数。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const loggerSource = fs.readFileSync(path.join(modulesDir, '02-tools-logger.js'), 'utf8');

// 只取 ByteTool 与 ErrorLog 所需要的定义：脚本里这些常量来自 01-base-gm-config.js。
function loadByteTool({ keys = [], coldList = [], maxByte = 5 * 1024 * 1024 } = {}) {
    const store = new Map(keys);
    const factory = new Function(
        'CONFIG', 'GM_listValues', 'GM_getValue', 'GM_setValue', 'Blob', 'ColdArchiveStore', 'RecordKey',
        'ERROR_LOG_KEY', 'BACKUP_CONFIRM_KEY', 'DEV_MODE_KEY', 'DEV_EDIT_BACKUP_KEY',
        'HISTORY_VIEW_INDEX_KEY', 'STORAGE_INDEX_BYTES_KEY',
        `${loggerSource}\nreturn { ByteTool };`
    );
    const RecordKey = {
        isRecordKey: key => typeof key === 'string' && key.trim() !== '' && !/^bvh_/i.test(key)
    };
    return factory(
        { STORAGE_MAX_BYTE: maxByte, STORAGE_WARN_THRESHOLD: maxByte * 0.9 },
        () => [...store.keys()],
        (key, fallback = null) => (store.has(key) ? store.get(key) : fallback),
        (key, value) => { store.set(key, value); },
        class FakeBlob { constructor(parts) { this.size = Buffer.byteLength(parts.join(''), 'utf8'); } },
        coldList === null ? { list: () => { throw new Error('冷库目录不可用'); } } : { list: () => coldList },
        RecordKey,
        'bvh_error_log_v1', 'bvh_backup_confirm_v1', 'bvh_dev_mode_v1', 'bvh_dev_edit_backup_v1',
        'bvh_history_view_index_v1', 'bvh_storage_index_bytes_v1'
    ).ByteTool;
}

test('热层键数与冷库条数分开报，容量口径只标为热层', () => {
    const byteTool = loadByteTool({
        keys: [
            ['BV1xx411c7mD', { title: '甲', snapshots: [] }],
            ['BV1yy411c7mE', { title: '乙', snapshots: [] }],
            ['bvh_expire_settings_v1', { day: 60 }]
        ],
        coldList: [{ id: 'c1', count: 40 }, { id: 'c2', count: 60 }]
    });
    const info = byteTool.getStorageInfo();
    assert.equal(info.recordCount, 2, '热层条数只数记录键，不含 bvh_ 设置键');

    const text = byteTool.storageSummary(info);
    assert.match(text, /热层 2 条/, `文案要标出热层条数：${text}`);
    assert.match(text, /冷库 100 条/, `文案要标出冷库条数：${text}`);
    assert.doesNotMatch(text, /总条数/, `不能再写成总条数，热层并不等于总数：${text}`);
});

test('冷库目录不可用时降级为 0 条，不抛错', () => {
    const byteTool = loadByteTool({ keys: [['BV1xx411c7mD', { title: '甲' }]], coldList: null });
    const text = byteTool.storageSummary();
    assert.match(text, /热层 1 条/);
    assert.match(text, /冷库 0 条/);
});

test('冷库分库计数之和可以超过热层，文案照实呈现不合并', () => {
    const byteTool = loadByteTool({
        keys: [['BV1xx411c7mD', { title: '甲' }]],
        coldList: [{ id: 'c1', count: 5000 }, { id: 'c2', count: 5000 }]
    });
    const text = byteTool.storageSummary();
    assert.match(text, /热层 1 条/);
    assert.match(text, /冷库 10000 条/, '同一记录归档到多个库时允许重复计数，文案不擅自去重或合并');
});
