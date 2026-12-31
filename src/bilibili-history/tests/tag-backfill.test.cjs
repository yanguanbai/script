// 标签来源的两条接线：播放页顺带读、同步后补缺。
//
// 26-platform-service.js 只做定义、没有顶层副作用，可以单独求值后注入假依赖；
// 播放页与同步收尾的接线用源码断言覆盖，防止读到的标签没有被写进记录。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const platformSource = fs.readFileSync(path.join(modulesDir, '26-platform-service.js'), 'utf8');
const cardDomSource = fs.readFileSync(path.join(modulesDir, '14-card-dom.js'), 'utf8');
const playbackSource = fs.readFileSync(path.join(modulesDir, '17-playback-recorder.js'), 'utf8');
const syncSource = fs.readFileSync(path.join(modulesDir, '15-official-history-sync.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');

// 按记录表 load({ BV: 记录 }) 求值平台服务模块；CONFIG 只取补缺用到的几项。
function loadPlatform(records = {}, { limit = 30, misses = [] } = {}) {
    const CONFIG = {
        SYNC_TAG_BACKFILL_LIMIT: limit,
        TAG_MISS_TTL_DAYS: 90,
        TAG_MISS_MAX: 8000,
        TAG_BATCH_CONCURRENCY: 6,
        TAG_BATCH_INTERVAL: 0,
        TAG_BATCH_MAX_FAIL: 5,
        TAG_BATCH_CHUNK: 0,
        TAG_BATCH_REST: 0,
        TAG_BATCH_COOL: 0,
        TAG_BATCH_MAX_COOL: 0,
        TAG_FILL_PAGE: 120
    };
    const CoverService = {
        storageKeysOf: key => [key],
        hasRecord: key => !!records[key]
    };
    const StorageRouter = {
        getValue: (key, fallback) => (records[key] === undefined ? fallback : records[key])
    };
    const RecordNormalizer = {
        normalize: raw => (raw && typeof raw === 'object' ? raw : null)
    };
    const factory = new Function(
        'CONFIG', 'TAG', 'CoverService', 'StorageRouter', 'RecordNormalizer',
        'GM_getValue', 'GM_setValue', 'fetch', 'devModeCached',
        `${platformSource}\nreturn { SyncTagBackfill, TagService };`
    );
    const api = factory(
        CONFIG, '测试', CoverService, StorageRouter, RecordNormalizer,
        () => null, () => {}, async () => ({}), () => false
    );
    for (const key of misses) api.TagService.forgetMiss(key), api.TagService.isKnownMiss(key);
    return api;
}

test('候选过滤：已有标签、已判定失效、非 BV 键都不进入请求队列', () => {
    const api = loadPlatform({
        BV1: { mediaTags: ['汽车'] },
        BV2: { mediaTags: [] },
        BV3: { mediaTags: [] }
    }, { misses: [] });
    api.TagService.isKnownMiss = key => key === 'BV3';
    const list = api.SyncTagBackfill.candidatesOf(['BV1', 'BV2', 'BV3', 'ep123', 'BV2', 'BV2']);
    assert.deepEqual(list, ['BV2'], '只留无标签、不在负缓存、能构造接口地址的条目，且去重');
});

test('同步后补缺只取新增条目，并按上限截断', () => {
    const records = {};
    for (let index = 1; index <= 5; index += 1) records[`BV${index}`] = { mediaTags: [] };
    const api = loadPlatform(records, { limit: 3 });
    const asked = [];
    api.TagService.fillMany = async keys => {
        asked.push(...keys);
        return { total: keys.length, filled: keys.length };
    };
    return api.SyncTagBackfill.afterSync([
        { key: 'BV1', kind: '新增' },
        { key: 'BV2', kind: '更新' },
        { key: 'BV3', kind: '新增' },
        { key: 'BV4', kind: '新增' },
        { key: 'BV5', kind: '新增' }
    ]).then(result => {
        assert.deepEqual(asked, ['BV1', 'BV3', 'BV4'], '更新条目不算，且只补上限内的前三条');
        assert.equal(result.filled, 3);
    });
});

test('上限为 0 时不发起任何请求', () => {
    const api = loadPlatform({ BV1: { mediaTags: [] } }, { limit: 0 });
    let called = false;
    api.TagService.fillMany = async () => { called = true; return {}; };
    return api.SyncTagBackfill.afterSync([{ key: 'BV1', kind: '新增' }]).then(result => {
        assert.equal(result.skipped, true);
        assert.equal(called, false);
    });
});

test('播放页标签写进记录的接线存在，且只在当前路由读取', () => {
    assert.match(cardDomSource, /readPageTags\(\)/, '14 应提供 readPageTags');
    assert.match(cardDomSource, /\.ordinary-tag a/, '要取当前版本的真实标签节点');
    assert.match(cardDomSource, /closest\('\.bgm-tag, \.topic-tag'\)/, '要排除背景音乐引用与活动话题');
    assert.match(cardDomSource, /#v_tag/, '容器要覆盖当前版本的标签区');
    assert.match(cardDomSource, /ul\.tag-list a/, '要覆盖旧版标签容器');
    assert.match(playbackSource, /CardDom\.readPageTags\(\)/, '17 的落盘流程要调用它');
    assert.match(playbackSource, /if \(isSameRoute && !context\.isBangumi\)/, '切换分集时不能把新页面标签贴到上一集');
    assert.match(playbackSource, /record\.mediaTags = merged;/, '读到的标签要并进记录');
});

test('同步收尾触发补缺，且不阻塞同步返回', () => {
    assert.match(syncSource, /SyncTagBackfill\.afterSync\(syncChanges\)/, '同步结束要带上本次明细');
    assert.match(syncSource, /\.catch\(/, '补缺失败不能影响同步结果');
    assert.match(baseSource, /SYNC_TAG_BACKFILL_LIMIT/, '上限必须是可配置的常量');
});
