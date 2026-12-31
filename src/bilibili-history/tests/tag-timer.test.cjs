// 标签定时补齐：间隔档位、单轮上限、租约互斥、限流阶梯与页面可见性约束。
//
// 26-platform-service.js 只做定义、没有顶层副作用，可以单独求值后注入假依赖；
// GM 用内存表模拟多个标签页共享同一份存储，足以复现租约与冷却状态的跨页行为。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const platformSource = fs.readFileSync(path.join(modulesDir, '26-platform-service.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(modulesDir, '24-settings-window.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');
const pageDataSource = fs.readFileSync(path.join(modulesDir, '04-page-data.js'), 'utf8');
const playbackSource = fs.readFileSync(path.join(modulesDir, '17-playback-recorder.js'), 'utf8');
const syncSource = fs.readFileSync(path.join(modulesDir, '15-official-history-sync.js'), 'utf8');

// 一个共享的 GM 存储 + 可切换的可见性/location，模拟真实标签页。
function loadPlatform({ store = new Map(), href = 'https://www.bilibili.com/history', visibility = 'visible', intervalMin = 60 } = {}) {
    const gmGet = (key, fallback = null) => (store.has(key) ? store.get(key) : fallback);
    const gmSet = (key, value) => { store.set(key, value); };
    const CONFIG = {
        SYNC_TAG_BACKFILL_LIMIT: 30,
        TAG_MISS_TTL_DAYS: 90,
        TAG_MISS_MAX: 8000,
        TAG_BATCH_CONCURRENCY: 6,
        TAG_BATCH_INTERVAL: 0,
        TAG_BATCH_MAX_FAIL: 5,
        TAG_BATCH_CHUNK: 0,
        TAG_BATCH_REST: 0,
        TAG_BATCH_COOL: 0,
        TAG_BATCH_MAX_COOL: 0,
        TAG_FILL_PAGE: 120,
        TAG_TIMER_ENABLED: true,
        TAG_TIMER_INTERVAL_MIN: intervalMin,
        TAG_TIMER_GAP_MIN: 1800,
        TAG_TIMER_GAP_MAX: 3200,
        TAG_TIMER_CONCURRENCY: 1,
        TAG_TIMER_MAX_FAIL: 3,
        TAG_TIMER_FIRST_DELAY_MIN: 2,
        TAG_TIMER_FIRST_DELAY_MAX: 5,
        TAG_TIMER_COOL_LADDER: [900, 3600, 21600, 86400],
        TAG_TIMER_LEASE_KEY: 'bvh_tag_timer_lease_v1',
        TAG_TIMER_COOL_KEY: 'bvh_tag_timer_cool_v1'
    };
    const CoverService = { storageKeysOf: key => [key], hasRecord: () => true };
    const StorageRouter = { getValue: (key, fallback) => fallback, isPrimaryMode: () => false };
    const RecordNormalizer = { normalize: raw => (raw && typeof raw === 'object' ? raw : null) };
    const location = { href };
    const document = { visibilityState: visibility };
    const factory = new Function(
        'CONFIG', 'TAG', 'CoverService', 'StorageRouter', 'RecordNormalizer',
        'GM_getValue', 'GM_setValue', 'fetch', 'devModeCached', 'location', 'document',
        `${platformSource}\nreturn { SyncTagBackfill, TagService, TagTimer };`
    );
    const api = factory(
        CONFIG, '测试', CoverService, StorageRouter, RecordNormalizer,
        gmGet, gmSet, async () => ({}), () => false, location, document
    );
    api.store = store;
    api.CONFIG = CONFIG;
    return api;
}

test('单轮上限随间隔放大，且长间隔不会无上限提量', () => {
    const { TagTimer } = loadPlatform();
    assert.equal(TagTimer.limitFor(5), 10);
    assert.equal(TagTimer.limitFor(15), 20);
    assert.equal(TagTimer.limitFor(30), 40);
    assert.equal(TagTimer.limitFor(60), 80);
    assert.equal(TagTimer.limitFor(240), 100);
    assert.equal(TagTimer.limitFor(2880), 100, '2 天也封顶 100 条，不会随间隔无限放大');
});

test('间隔按分钟换算，越界值收敛到 5 分钟–2 天', () => {
    assert.equal(loadPlatform({ intervalMin: 60 }).TagTimer.intervalMs(), 3600000);
    assert.equal(loadPlatform({ intervalMin: 1 }).TagTimer.intervalMs(), 300000, '低于 5 分钟按 5 分钟');
    assert.equal(loadPlatform({ intervalMin: 99999 }).TagTimer.intervalMs(), 2880 * 60000, '超过 2 天按 2 天');
});

test('定时轮节奏固定为低强度：并发不超过 2、单片间隔落在 1.8–3.2 秒', () => {
    const { TagTimer, CONFIG } = loadPlatform();
    CONFIG.TAG_TIMER_CONCURRENCY = 6; // 即使配置写大了也不放行到 6，背景任务不跟手动补齐同强度
    for (let i = 0; i < 20; i += 1) {
        const rhythm = TagTimer.rhythm();
        assert.ok(rhythm.width >= 1 && rhythm.width <= 2, `并发应在 1–2，实际 ${rhythm.width}`);
        assert.ok(rhythm.gap >= 1800 && rhythm.gap <= 3200, `间隔应在 1800–3200ms，实际 ${rhythm.gap}`);
        assert.equal(rhythm.maxCool, 1, '定时轮撞限流只冷却一次，不在一轮里反复重试');
        assert.equal(rhythm.coolSeconds, 900, '首个冷却台阶是 15 分钟');
    }
});

test('多标签页租约互斥：一个实例持锁时另一个抢不到，过期后可接管', () => {
    const store = new Map();
    const first = loadPlatform({ store }).TagTimer;
    const second = loadPlatform({ store }).TagTimer;
    assert.equal(first._takeLease(), true, '先到的实例拿到租约');
    assert.equal(second._takeLease(), false, '后到的实例在租约有效期内拿不到');
    assert.equal(first._takeLease(), true, '同一实例重复抢锁幂等');

    store.set('bvh_tag_timer_lease_v1', { id: first._id, until: Date.now() - 1 });
    assert.equal(second._takeLease(), true, '租约过期后另一实例可以接管，不会留下永久占锁');
});

test('限流阶梯：撞 412 逐级升到 6 小时并持久化，跑通一轮才降一级', async () => {
    const store = new Map();
    const api = loadPlatform({ store });
    api.SyncTagBackfill.runScheduled = async () => ({ stopped: true, stopReason: 'throttled', filled: 0 });

    assert.equal(await api.TagTimer.tick(), 'throttled');
    let cool = store.get('bvh_tag_timer_cool_v1');
    assert.equal(cool.level, 1, '第一次被拒是第 1 级');
    assert.ok(cool.until - Date.now() > 14 * 60000, '第 1 级冷却应接近 15 分钟');

    // 冷却到期后再撞一次，升到第 2 级。
    store.set('bvh_tag_timer_cool_v1', { level: 1, until: Date.now() - 1 });
    store.delete('bvh_tag_timer_lease_v1');
    assert.equal(await api.TagTimer.tick(), 'throttled');
    cool = store.get('bvh_tag_timer_cool_v1');
    assert.equal(cool.level, 2, '第二次被拒升到第 2 级');
    assert.ok(cool.until - Date.now() > 59 * 60000, '第 2 级冷却应接近 1 小时');

    // 冷却未到期时直接跳过，不发请求。
    api.SyncTagBackfill.runScheduled = async () => { throw new Error('冷却期内不应发起请求'); };
    assert.equal(await api.TagTimer.tick(), 'cooling');

    // 冷却到期后跑通一轮，级别降回一级。
    store.set('bvh_tag_timer_cool_v1', { level: 2, until: Date.now() - 1 });
    api.SyncTagBackfill.runScheduled = async () => ({ filled: 12, stopReason: '' });
    assert.match(await api.TagTimer.tick(), /12/, '正常轮次的回执要带上补了多少条');
    assert.equal(store.get('bvh_tag_timer_cool_v1').level, 1, '跑通一轮只降一级');
});

test('页面不可见时不发起请求，也不补跑积压轮次', async () => {
    const api = loadPlatform({ visibility: 'hidden' });
    api.SyncTagBackfill.runScheduled = async () => { throw new Error('后台不应发起请求'); };
    assert.equal(await api.TagTimer.tick(), 'hidden');
});

test('定时器只在官方历史页启动，改动间隔后按新间隔重排', () => {
    const away = loadPlatform({ href: 'https://www.bilibili.com/video/BV1xx' }).TagTimer;
    assert.equal(away.start(), false, '播放页不启动定时补齐');
    assert.equal(away.status().running, false);

    const factory = loadPlatform();
    const timer = factory.TagTimer;
    assert.equal(timer.start(), true, '历史页启动');
    assert.equal(timer.status().running, true);
    timer.stop();
    assert.equal(timer.status().running, false, '停止后排期清空');

    assert.match(settingsSource, /TagTimer\.stop\(\); TagTimer\.start\(\);/, '保存设置后要按新间隔重排');
});

test('设置面板把间隔值换算成分钟/小时/天显示，档位覆盖 5 分钟到 2 天', () => {
    assert.match(settingsSource, /'bvh-setting-tag-interval': \[5, 15, 30, 60, 240, 720, 1440, 2880\]/, '提供 5 分钟–2 天的指数档位');
    assert.match(settingsSource, /id="bvh-setting-tag-interval" type="range" min="5" max="2880"/, '滑动条范围要对');
    assert.match(settingsSource, /约 \$\{Math\.round\(value \/ 1440 \* 10\) \/ 10\} 天/, '超过一天按天显示');
    assert.match(baseSource, /TAG_TIMER_INTERVAL_MIN: 60/, '默认 1 小时');
    assert.match(baseSource, /TAG_TIMER_COOL_LADDER: \[900, 3600, 21600, 86400\]/, '限流阶梯必须可配置');
});

test('定时轮候选来自全部缺标签记录，而不是只取本次新增', () => {
    const api = loadPlatform();
    api.SyncTagBackfill._hasTags = () => false;
    assert.match(platformSource, /scheduledCandidates\(limit\)/, '要提供存量候选收集');
    assert.match(platformSource, /if \(keys\.length >= limit\) break;/, '候选按上限截断，不能一次全量请求');
    assert.match(platformSource, /TagService\.isKnownMiss\(key\)/, '已判定取不到的条目不再进入队列');
});

test('媒体类型只在卡片给出类型时写入，播放页不再被覆盖成「视频」', () => {
    assert.doesNotMatch(syncSource, /localRecord\.mediaType = mediaType \|\| '视频'/, '不能再无条件覆盖类型');
    assert.match(syncSource, /const cardType = cardTags\[0\] \|\|/, '卡片没有类型时留空');
    assert.match(syncSource, /const typeChanged = !!cardType && cardType !== localType;/, '只有真实类型变化才算元数据变更');
    assert.match(syncSource, /else if \(!localType\) localRecord\.mediaType = '视频';/, '本地也没有类型时才兜底成视频');
});

test('播放页从页面数据里读分区号，只补空不覆盖', () => {
    assert.match(pageDataSource, /resolveRegionTid\(\)/, '04 要提供分区号读取');
    assert.match(pageDataSource, /state\?\.videoData\?\.tid/, '取普通稿件页 SSR 里的 tid');
    assert.match(playbackSource, /PageData\.resolveRegionTid\(\)/, '17 的落盘流程要调用它');
    assert.match(playbackSource, /!\(Number\(record\.mediaTid\) > 0\)/, '已有分区号时不覆盖');
});
