    const GMNative = {
        getValue: nativeGMGetValue,
        setValue: nativeGMSetValue,
        deleteValue: nativeGMDeleteValue,
        listValues: nativeGMListValues
    };
    const GM_getValue = (key, fallback) => StorageRouter.getValue(key, fallback);
    const GM_setValue = (key, value, options) => StorageRouter.setValue(key, value, options);
    const GM_deleteValue = key => StorageRouter.deleteValue(key);
    const GM_listValues = () => StorageRouter.listValues();

    const TAG = '[BVH]';

    // 功能总览（以下注释描述现有职责，不代表新增或改变功能）：
    // 1. 记录采集：普通视频/番剧播放页、直播页分别采集；官方历史同步作为另一数据来源。
    // 2. 记录身份：RecordKey 统一解析 BV、分P、合集、ss/ep 与 live 身份，减少读写入口不一致。
    // 3. 原始存储：RecordStore 负责原始记录的增删改、容器/分集归并和跨标签页变更通知。
    // 4. 派生索引：HistoryViewIndex 服务排序、搜索与最近快照首屏；缓存可重建，不替代原始记录。
    // 5. 兼容维护：LegacyMigration、RecordNormalizer、StorageApi 处理旧格式、导入导出、修复与清理。
    // 6. 查询展示：SearchQuery 解析筛选条件，HistoryListRenderer 统一渲染分组/分集/快照列表。
    // 7. 页面 UI：CardDom 识别卡片；PlaybackUI 显示播放页悬浮窗；HistoryPageUI 显示历史记录面板。
    // 8. 交互与设置：拖动/停靠模块处理悬浮窗位置；脚本内设置窗口统一保存用户可调参数。
    //
    // ============================================================================
    // 本地观看记录统一为"容器"结构：
    //   - 同 BV 多P：容器 key = BV 号（无 ?p），分集在 parts[] 里按 p 区分；
    //   - 跨 BV 合集：容器 key = 合集标题（规范化），parts[] 存各分集；
    //   - 单个视频（无合集）：仍按 BV 单独一条，不进容器；
    //   - 番剧/电视剧仅以 ss 作为整季容器，ep 只作为 parts[] 中的分集身份，禁止创建 ep-key 的合集容器；
    //   - 普通合集分集保留完整 BV 身份，同 BV 多P 使用 BV?p=N；直播 live 保持现状。
    // 旧版本扁平分P记录（BV?p=N）由"迁移"入口一次性归并进容器。
    // HistoryViewIndex 提供排序与搜索；最近快照使用独立小缓存优先显示。
    // ============================================================================

    // ============================================================================
    // 代码地图（按功能层编号；Ctrl+F 搜「模块 M」可直接跳到任意一段）
    //   M01–M03    常量层   内部键名 / 运行参数 / CSV 字段
    //   M04–M05    工具层   时间换算 / 存储用量统计
    //   M06, M08–M09 身份层 记录键识别 / 旧格式兼容 / 数据规范化
    //   M10–M11, M14 存储层 容器合并 / 容器查找 / 原始记录读写
    //   M12–M13    索引层   视图索引 / 已开列表刷新
    //   M15, M32–M36 运维层 清理导入导出 / 设置读取 / 启动修复
    //   M16, M18   渲染层   展示状态 / 列表 HTML
    //   M17        查询层   搜索语法与条件匹配
    //   M19–M22, M31 采集层 播放页 / 直播 / 官方历史 / 卡片标记
    //   M23–M25    交互层   拖动 / 尺寸记忆 / 停靠吸附
    //   M26        样式层   全部内嵌 CSS（14 个片段，按族 A–I 分块注释）
    //   M27–M30, M34 界面层 播放浮窗 / 历史面板 / 设置窗口
    //   M37        入口层   mainInit
    // 样式族：A 玻璃面板 / B 数值滑轨 / C 开关 / D 列表 / E 卡片角标 /
    //        F 菜单与对话框 / G 主题变量 / H 状态修饰 / I 字号
    // ============================================================================

    // 【模块 M01 · 常量层：记录变更通知与索引标识】
    // 页面内的列表、播放悬浮窗和存储层需要共享同一份记录状态。这里定义内部变更事件、
    // 跨脚本管理器标签页广播用的信号键，以及各类索引、设置和缓存的持久化键名。
    // 这些键名属于存储协议的一部分；修改它们会影响旧数据读取或跨页面同步，因此这里只作说明，不改键值。
    const RECORD_CHANGE_EVENT = 'bvh-record-storage-changed';
    const RECORD_CHANGE_SIGNAL_KEY = 'bvh_internal_record_change_signal_v1';

    const HISTORY_VIEW_INDEX_KEY = 'bvh_history_view_index_v1';
    // 列表顺序：count 按观看次数（默认），time 按最近一次观看时间。由面板上的按钮切换。
    const LIST_SORT_MODE_KEY = 'bvh_list_sort_mode_v1';
    // 索引实测体积：统计已用空间时直接取这个值，避免为了量索引去反序列化那个几 MB 的巨键。
    const STORAGE_INDEX_BYTES_KEY = 'bvh_storage_index_bytes_v1';
    // 容量提醒节流：同一提醒两天内只弹一次，避免播放中每次进度存档都弹窗。
    const STORAGE_WARN_AT_KEY = 'bvh_storage_warn_at_v1';
    // 一次性本地数据修复标记：清除旧版本遗留的空观看记录，避免每次启动重复迁移。
    const LOCAL_DATA_REPAIR_VERSION_KEY = 'bvh_local_data_repair_version_v1';
    // 独立保存少量最近快照，避免首次打开面板时为了显示顶部 N 条而先读取整个大索引。
    const RECENT_SNAPSHOT_CACHE_KEY = 'bvh_recent_snapshot_cache_v1';
    // 最近快照按来源配额选取：同一观看的跨来源快照按时间窗口去重，再按全局观看时间排序展示。
    // 取数分两轮：面板 N 个名额里 player 至少占 ceil(N * quota)；source 缺失或非法的快照按 official 处理。
    // 16：索引固定按观看次数保存，按时间排序改为渲染时计算，旧索引重建一次。
    const HISTORY_VIEW_INDEX_VERSION = 16;

    const EXPIRE_SETTINGS_KEY = 'bvh_expire_settings_v1';
    // 确认无封面的记录：键 → 首次确认时间戳。属于可丢弃的缓存，
    // 丢了只是会重新请求一遍，不影响记录本身。
    const COVER_MISS_KEY = 'bvh_cover_miss_v1';
    const EXPORTED_RECORDS_KEY = 'bvh_exported_record_keys_v1';
    const SHORT_WATCH_SETTINGS_KEY = 'bvh_short_watch_settings_v1';
    const HISTORY_SYNC_SETTINGS_KEY = 'bvh_history_sync_settings_v1';
    const RECENT_SNAPSHOT_SETTINGS_KEY = 'bvh_recent_snapshot_settings_v1';
    const RECENT_SNAPSHOT_QUOTA_SETTINGS_KEY = 'bvh_recent_snapshot_quota_settings_v1';
    const CONTINUOUS_GAP_SETTINGS_KEY = 'bvh_continuous_gap_settings_v1';
    const CONTINUOUS_PROGRESS_SETTINGS_KEY = 'bvh_continuous_progress_settings_v1';
    const CONTINUOUS_MODE_SETTINGS_KEY = 'bvh_continuous_mode_settings_v1';
    const UI_FONT_SIZE_SETTINGS_KEY = 'bvh_ui_font_size_settings_v1';
    const COLOR_THEME_SETTINGS_KEY = 'bvh_color_theme_settings_v1';
    // 主题配色的页面级镜像：油猴存储长时间闲置后扩展刚被唤醒时，首读可能拿到空值，
    // 主题就会先落在 CSS 里的默认粉。镜像用同步的 localStorage，不依赖扩展，保证首屏就是上次选的色。
    const COLOR_THEME_MIRROR_KEY = 'bvh_color_theme_mirror_v1';
    const COLD_DIRECTORY_KEY = 'bvh_cold_database_directory_v1';
    const COLD_ARCHIVE_SETTINGS_KEY = 'bvh_cold_archive_settings_v1';
    const COLD_ARCHIVE_RUN_KEY = 'bvh_cold_archive_last_run_v1';
    // 已归档但还没到“热层延迟删除”期限的记录：{ [key]: { at, coldId } }。到期后重新归档一次再删热层。
    const COLD_HOLD_KEY = 'bvh_cold_hold_v1';
    const COLD_PRIMARY_MODE_KEY = 'bvh_cold_primary_mode_v1';
    const COLD_PRIMARY_DB_KEY = 'bvh_cold_primary_database_v1';
    // 启用主存前记下原来的归档年龄 / 归档目标，供“退出主存模式”原样恢复。
    const COLD_PRIMARY_PREV_KEY = 'bvh_cold_primary_prev_v1';
    const COLD_WRITE_QUEUE_KEY = 'bvh_cold_cross_origin_write_queue_v1';
    // 最近一次"已确认保存"的备份信息（时间/文件名/条数/保存方式）；只用于界面呈现，不参与记录判定。
    const BACKUP_CONFIRM_KEY = 'bvh_backup_confirm_v1';
    // 运行日志：面向用户的失败按错误码记录，只保留最近若干条。
    const ERROR_LOG_KEY = 'bvh_error_log_v1';
    // 最近一次同步的“更新明细”：只写 sessionStorage，不落油猴存储——页面刷新即消失，
    // 用来回答“这次同步到底更新了哪几条、为什么算更新”，不参与任何记录判定。
    const SYNC_UPDATES_TEMP_KEY = 'bvh_sync_updates_tmp_v1';
    const SYNC_UPDATES_TEMP_LIMIT = 50;
    // 开发者模式开关：默认关闭。打开后右键记录会出现“写回原始数据”，属于直接改库的能力。
    const DEV_MODE_KEY = 'bvh_dev_mode_v1';
    // 写回前的原值留档（最近 10 次），只用于“撤销最近一次写回”。不进备份包，也不计入容量统计。
    const DEV_EDIT_BACKUP_KEY = 'bvh_dev_edit_backup_v1';
    const DEV_EDIT_BACKUP_LIMIT = 10;
    // 封面开关：记录 / 显示 两个独立开关，默认都关。存的是封面链接，不是图片本体。
    const COVER_SETTINGS_KEY = 'bvh_cover_settings_v1';
    // 历史页「本次同步明细」卡片：默认关（卡片只在同步后出现一次，多数人不看）。
    const SYNC_CARD_SETTINGS_KEY = 'bvh_sync_card_settings_v1';
    // 标签定时补齐的间隔（分钟）。与 CONFIG 默认值分开存，用户改过才以存储值为准。
    const TAG_TIMER_SETTINGS_KEY = 'bvh_tag_timer_settings_v1';
    // 封面图床连通性结论（5.16.18）：{ state: 'online' | 'offline', at: 毫秒时间戳 }。
    // 只有"明确断网"才值得记住——记住之后刷新列表不会再先按无图画一遍。
    const COVER_NET_KEY = 'bvh_cover_net_v1';

    // 【模块 M02 · 常量层：统一运行参数】
    // 集中管理记录过期、最近快照数量与来源配额、存储容量、采集间隔、搜索防抖、
    // 官方历史同步页数、短观看过滤和连续观看合并阈值。脚本内设置窗口按对应配置项读写参数。
    // 配额、缓存上限和时间阈值之间存在配套关系，调整时应同时检查相关注释及使用位置。
    const CONFIG = {
        EXPIRE_DAY: 60,
        EXPIRE_MS: 60 * 24 * 3600 * 1000,
        MAX_RECORD_COUNT: 5,
        RECENT_SNAPSHOT_COUNT: 5,
        // 最近快照热池的池容量 = N，不是写死的值。N 就是 RECENT_SNAPSHOT_COUNT，
        // 也就是面板"最近N次快照"的设置值：每个来源桶各留最近 N 条，两桶合计 2N 条候选，
        // 面板只归并显示其中最新的 N 条。RECENT_SNAPSHOT_MAX = 50 是 N 的上限，不是池容量。
        // 池容量 = 2N，与全量记录条数无关，因此排序/合并耗时是常数级，不会随历史增长而卡顿。
        RECENT_SNAPSHOT_MAX: 50,
        // 最近快照来源配额：面板显示的 N 条里，player（播放页/直播页自动获取）
        // 至少占 ceil(N * RECENT_SNAPSHOT_PLAYER_QUOTA) 个名额；剩余名额从两来源未选候选中按时间补齐。
        //   0.5 = player 至少占一半；0 = 不设 player 保底，但仍按时间混排；1 = player 先占满展示名额。
        // 引入原因：纯时间归并下，一次官方历史翻页（一页可达 20 条、时间戳跨 2 小时）
        // 就能把 official 桶整桶刷成同一片时间窗，面板 N 个名额被单一来源占满，
        // "2N 候选"买到的只是候选数翻倍、不是覆盖面翻倍。
        RECENT_SNAPSHOT_PLAYER_QUOTA: 0,
        RECENT_SNAPSHOT_QUOTA_MIN: 0,
        RECENT_SNAPSHOT_QUOTA_MAX: 1,
        // 同一次观看的时间容差：官方历史只给到分钟精度（ts 落在整分钟），播放页是秒级，
        // 同一次观看跨桶最大可能相差 59 秒，故按 60 秒窗口判同一观看。
        RECENT_SNAPSHOT_DEDUP_WINDOW_MS: 60 * 1000,
        STORAGE_MAX_BYTE: 5 * 1024 * 1024,
        STORAGE_WARN_THRESHOLD: 4.5 * 1024 * 1024,
        RECORD_INTERVAL: 5000,
        SEARCH_DEBOUNCE: 300,
        SHORT_WATCH_EXPIRE_DAY: 7,
        SHORT_WATCH_MAX_POS_SEC: 5,
        // 点击记录打开视频时续播的最小秒数：低于这段当作"刚开头"，续播没有意义。
        RESUME_MIN_POS_SEC: 5,
        // 最近进度达到这个百分比就视为已看完，不再带 t 参数，否则点进去立刻结束。
        RESUME_SKIP_PROGRESS: 95,
        // 往旧快照找精确秒数的回溯窗口：最新那条只有百分比时，只认这段时间内的其它快照，
        // 避免翻出很久以前的进度把用户拉到奇怪的位置。
        RESUME_LOOKBACK_MS: 30 * 24 * 3600 * 1000,
        AUTO_SYNC_DEBOUNCE: 1200,
        HISTORY_SYNC_PAGES: 30,
        // 连续观看判定：官方历史卡片在该间隔内持续更新、且进度向前推进时，
        // 视为"挂着持续播放的同一次观看"，不累加次数（详见 _isContinuousView）
        CONTINUOUS_GAP_MIN: 30,
        CONTINUOUS_PROGRESS_DELTA: 10,
        UI_FONT_SIZE: 16,
        COLD_ARCHIVE_AGE_DAY: 30,
        COLD_ARCHIVE_INTERVAL_DAY: 7,
        COLD_ARCHIVE_TARGET_ID: '',
        COLD_ARCHIVE_ENABLED: false,
        COLD_HOT_RETAIN_DAY: 45,
        COLD_SEARCH_AUTO: false,
        COLD_PRIMARY_MODE: false,
        CONTINUOUS_DEDUP_MODE: 'both', // time：只看时间；progress：只看进度差；both：两项同时满足
        // ── 封面（5.16.0）──
        // 只存封面链接，不存图片本体：GM 是文本存储，一张图几百 KB，一万条会撑爆配额。
        // 代价是断网时列表没有图，退回原来的纯文字排版。两个开关默认关。
        COVER_RECORD: false,
        COVER_SHOW: false,
        // ── 历史页展示（5.16.15）──
        // 同步完成后在历史页顶部插一张「本次同步明细」卡片（新增/更新逐条列出）。
        // 默认关：这条卡片只在同步后出现一次，且数据只活在 sessionStorage，多数时候是噪音。
        SYNC_CHANGES_CARD: false,
        // 缩略图尺寸后缀：B 站图片支持 @宽w_高h_裁剪 参数，加在 URL 末尾。
        // 用 webp + 1c（裁成 16:9）可以把单张压到几十 KB，列表里几十张图也不会拖慢滚动。
        COVER_THUMB_SUFFIX: '@320w_180h_1c.webp',
        // 只认这几个域名，避免把 data: / blob: / 第三方图床塞进存储。
        COVER_HOST_PATTERN: /^https?:\/\/(?:[a-z0-9-]+\.)*hdslb\.com\//i,
        COVER_MAX_URL_LENGTH: 400,
        // 批量补齐的节流参数。
        // 5.16.4 起默认并发 8、间隔 200ms。依据是 2026-12-31 的匿名实测（不带登录态）：
        // 并发 4 / 6 / 8 / 12 / 16 / 24 全部 0 次 412，24 并发能到 80.9 条/秒；
        // 失败的那几条都是业务码（62002 稿件不可见、62012 仅 UP 主可见、-404），不是风控。
        // 这里不取实测极限值：浏览器里请求带登录态、且每条还要写 IndexedDB，
        // 写入会很快成为真正的瓶颈，网络再快也会被写入拖住。
        COVER_BATCH_CONCURRENCY: 8,
        COVER_BATCH_INTERVAL: 200,
        // 连续失败到这个数就判定被限流，进入冷却而不是直接放弃整批。
        COVER_BATCH_MAX_FAIL: 5,
        // 分段休整：每补完这么多条主动歇 COVER_BATCH_REST 秒。
        // 用户实测补到约三千条开始被 412 拒绝，而同一 IP 匿名请求两百多条毫无问题，
        // 说明配额按账号（带 cookie）的累计量算，不是瞬时速率算 —— 一味提高并发到这里就没用了，
        // 得让整批在途中主动松手几次。
        COVER_BATCH_CHUNK: 1000,
        COVER_BATCH_REST: 90,
        // 撞墙后的冷却：第 n 次冷却 COVER_BATCH_COOL × 2^(n-1) 秒（默认 90、180、360），
        // 最多 COVER_BATCH_MAX_COOL 次；冷却期间可随时点停止，冷却完把被限流的条目放回队列重试。
        COVER_BATCH_COOL: 90,
        COVER_BATCH_MAX_COOL: 3,
        // 确认"这条没有封面"的持久记录：有效期天数与容量上限。
        // 记下来的条目以后不再请求接口，也只有它们能从候选里被"重扫"放出来。
        COVER_MISS_TTL_DAYS: 30,
        COVER_MISS_MAX: 8000,
        // 补齐按页推进：每页跑完让出主线程并刷新一次进度。
        // 一次几千条连着跑，界面会被 Promise 链和每条几次 DOM 更新拖住，看起来像卡死。
        COVER_FILL_PAGE: 120,
        // 分区补齐与封面补齐节奏一致，但更保守：接口对未登录请求更敏感，
        // 且分区一旦拿到就永久有效，慢一点不影响后续使用。
        REGION_BATCH_CONCURRENCY: 8,
        REGION_BATCH_INTERVAL: 200,
        REGION_BATCH_MAX_FAIL: 5,
        REGION_BATCH_CHUNK: 1000,
        REGION_BATCH_REST: 90,
        REGION_BATCH_COOL: 90,
        REGION_BATCH_MAX_COOL: 3,
        REGION_MISS_TTL_DAYS: 180,
        REGION_MISS_MAX: 8000,
        REGION_FILL_PAGE: 120,
        // 标签补齐：接口对并发更敏感（实测并发 12 时成功率降到 5%，并发 8 稳定在 99%），
        // 因此并发取得更小；标签取得后不需要再请求，慢一些没有后续代价。
        TAG_BATCH_CONCURRENCY: 6,
        TAG_BATCH_INTERVAL: 200,
        TAG_BATCH_MAX_FAIL: 5,
        TAG_BATCH_CHUNK: 1000,
        TAG_BATCH_REST: 120,
        TAG_BATCH_COOL: 90,
        TAG_BATCH_MAX_COOL: 3,
        TAG_MISS_TTL_DAYS: 90,
        TAG_MISS_MAX: 8000,
        TAG_FILL_PAGE: 120,
        // 官方历史同步后的标签补缺：只补本次新增、仍无标签的记录，每轮上限固定。
        // 历史页翻页会反复触发同步，不设上限等于每次翻页都把接口打一轮，因此宁可分多轮补齐。
        SYNC_TAG_BACKFILL_LIMIT: 30,
        // 定时补齐：按时间间隔补存量记录，不再依赖历史页同步触发。
        // 节奏比手动补齐低一档（并发 1、单片约 2 秒），因为它是长时间的背景任务，
        // 手动补齐是用户主动等结果，两者共用同一套接口，但强度不该相同。
        TAG_TIMER_ENABLED: true,
        TAG_TIMER_INTERVAL_MIN: 60,
        TAG_TIMER_GAP_MIN: 1800,
        TAG_TIMER_GAP_MAX: 3200,
        TAG_TIMER_CONCURRENCY: 1,
        TAG_TIMER_MAX_FAIL: 3,
        TAG_TIMER_FIRST_DELAY_MIN: 2,
        TAG_TIMER_FIRST_DELAY_MAX: 5,
        // 412 是全局限流信号：停当前轮并按阶梯退避，只有长时间无拦截才逐级降回。
        TAG_TIMER_COOL_LADDER: [900, 3600, 21600, 86400],
        TAG_TIMER_LEASE_KEY: 'bvh_tag_timer_lease_v1',
        TAG_TIMER_COOL_KEY: 'bvh_tag_timer_cool_v1',
    };

    const COLOR_THEMES = {
        pink: { label: 'B站粉', accent: '#fb7299', accent2: '#f6a0b9', watchCountText: '#27ae60', headerStart: '#f45f8b', headerEnd: '#ffb4ca', headerText: '#f5eff2', sliderDot: '#d65b80', panel: '#fffafd', card: '#ffffff', settingsText: '#624b54', recordText: '#39343a', muted: '#77717c', border: '#eadfe5', searchBorder: '#eadfe5', progressStart: '#fb7299', progressEnd: '#f7a4bd' },
        blue: { label: 'B站蓝', accent: '#00a1d6', accent2: '#66c7e5', watchCountText: '#27ae60', headerStart: '#087fa9', headerEnd: '#56c4e4', headerText: '#cedfe4', sliderDot: '#007da5', panel: '#f5fbff', card: '#ffffff', settingsText: '#36535f', recordText: '#263642', muted: '#657984', border: '#d7e8ef', searchBorder: '#d7e8ef', progressStart: '#00a1d6', progressEnd: '#8dd8ee' },
        dark: { label: '黑金', accent: '#c6a04b', accent2: '#e6ce8c', watchCountText: '#27ae60', headerStart: '#a47a2d', headerEnd: '#e3c774', headerText: '#e6d8b3', sliderDot: '#e6ce8c', panel: '#151618', card: '#202124', settingsText: '#e6d8b3', recordText: '#f1efe9', muted: '#a6a49d', border: '#51452f', searchBorder: '#51452f', progressStart: '#9a7226', progressEnd: '#e6ce8c' }
    };
    const THEME_COLOR_KEYS = ['accent', 'accent2', 'watchCountText', 'headerStart', 'headerEnd', 'headerText', 'sliderDot', 'panel', 'card', 'settingsText', 'recordText', 'muted', 'border', 'searchBorder', 'progressStart', 'progressEnd'];
    const THEME_PRESETS = ['pink', 'blue', 'dark'];
    const isThemeHex = value => /^#[0-9a-f]{6}$/i.test(value || '');
    const cloneColorTheme = value => Object.fromEntries(THEME_COLOR_KEYS.map(key => {
        const fallback = key === 'headerStart' ? (isThemeHex(value?.accent) ? value.accent : COLOR_THEMES.pink.headerStart)
            : key === 'headerEnd' ? (isThemeHex(value?.accent2) ? value.accent2 : COLOR_THEMES.pink.headerEnd)
            : key === 'watchCountText' ? '#27ae60'
                : key === 'searchBorder' ? (isThemeHex(value?.border) ? value.border : COLOR_THEMES.pink.border)
                : key === 'headerText' ? (isThemeHex(value?.settingsText) ? value.settingsText : COLOR_THEMES.pink.headerText)
                : key === 'sliderDot' ? (isThemeHex(value?.accent) ? value.accent : COLOR_THEMES.pink.sliderDot)
                : key === 'settingsText' || key === 'recordText' ? (isThemeHex(value?.text) ? value.text : COLOR_THEMES.pink[key])
                : COLOR_THEMES.pink[key];
        return [key, isThemeHex(value?.[key]) ? value[key] : fallback];
    }));
    function applyColorTheme(theme) {
        const values = cloneColorTheme(theme);
        const root = document.documentElement;
        Object.entries(values).forEach(([key, value]) => {
            const cssKey = key === 'accent2' ? 'accent-2' : key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            root.style.setProperty(`--bvh-theme-${cssKey}`, value);
        });
        root.style.setProperty('--bvh-theme-text', values.settingsText);
        const darkText = theme?.mode === 'dark' ? '#17191e' : values.settingsText;
        const accentText = themeContrastRatio(values.accent, darkText) >= themeContrastRatio(values.accent, '#ffffff') ? darkText : '#ffffff';
        root.style.setProperty('--bvh-theme-accent-text', accentText);
        root.style.setProperty('--bvh-theme-header-text', values.headerText);
        root.dataset.bvhTheme = theme?.mode === 'dark' || theme?.preset === 'dark' ? 'dark' : 'light';
        return values;
    }
    function applyColorThemePreview(theme, preview) {
        if (!preview) return cloneColorTheme(theme);
        const values = cloneColorTheme(theme);
        Object.entries(values).forEach(([key, value]) => {
            const cssKey = key === 'accent2' ? 'accent-2' : key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            const property = `--bvh-theme-${cssKey}`;
            if (preview.style.getPropertyValue(property) !== value) preview.style.setProperty(property, value);
        });
        if (preview.style.getPropertyValue('--bvh-theme-text') !== values.settingsText) preview.style.setProperty('--bvh-theme-text', values.settingsText);
        const darkText = theme?.mode === 'dark' || theme?.preset === 'dark' ? '#17191e' : values.settingsText;
        const accentText = themeContrastRatio(values.accent, darkText) >= themeContrastRatio(values.accent, '#ffffff') ? darkText : '#ffffff';
        if (preview.style.getPropertyValue('--bvh-theme-accent-text') !== accentText) preview.style.setProperty('--bvh-theme-accent-text', accentText);
        return values;
    }
    // 主题配色镜像：从 localStorage 同步读取，避开“油猴扩展刚唤醒、首读为空”的窗口期。
    function readColorThemeMirror() {
        try {
            const raw = window.localStorage.getItem(COLOR_THEME_MIRROR_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (_) { return null; }
    }
    function writeColorThemeMirror(state) {
        try {
            window.localStorage.setItem(COLOR_THEME_MIRROR_KEY, JSON.stringify(state));
        } catch (_) { /* 隐私模式或配额受限时忽略：镜像只是兜底，丢了还有油猴存储 */ }
    }
    // v3 结构（含 activePreset 与 themes）才算有效；空值或旧结构都视为“没读到”。
    function pickThemeSettings(primary, mirror) {
        const valid = value => value && typeof value === 'object' && !Array.isArray(value) && value.version === 3 ? value : null;
        return valid(primary) || valid(mirror);
    }

    function readColorThemeState() {
        // 5.15.5：油猴存储读到的有效设置优先；读不到（长时间闲置后扩展未就绪）就退回页面镜像。
        // 镜像只存配色，不含任何观看数据；localStorage 不可用（隐私模式等）时静默跳过。
        const primary = GM_getValue(COLOR_THEME_SETTINGS_KEY, null);
        const saved = pickThemeSettings(primary, readColorThemeMirror());
        if (saved && saved === primary) writeColorThemeMirror(saved);
        const themes = Object.fromEntries(THEME_PRESETS.map(preset => {
            const stored = saved?.version === 3 ? saved.themes?.[preset] : null;
            const colors = cloneColorTheme(stored ? { ...COLOR_THEMES[preset], ...stored } : COLOR_THEMES[preset]);
            return [preset, { ...COLOR_THEMES[preset], ...colors, preset, basePreset: preset, mode: preset === 'dark' ? 'dark' : 'light' }];
        }));
        let activePreset = THEME_PRESETS.includes(saved?.activePreset) ? saved.activePreset : null;
        if (!activePreset && saved?.preset === 'custom') {
            const legacyPreset = THEME_PRESETS.includes(saved.basePreset)
                ? saved.basePreset
                : THEME_PRESETS.find(preset => saved.accent === COLOR_THEMES[preset].accent) || (saved.mode === 'dark' ? 'dark' : 'pink');
            themes[legacyPreset] = {
                ...themes[legacyPreset],
                ...cloneColorTheme({ ...themes[legacyPreset], ...saved }),
                preset: legacyPreset,
                basePreset: legacyPreset,
                mode: legacyPreset === 'dark' ? 'dark' : 'light'
            };
            activePreset = legacyPreset;
        }
        if (!activePreset) activePreset = THEME_PRESETS.includes(saved?.preset) ? saved.preset : 'pink';
        return { version: 3, activePreset, themes };
    }
    function readColorTheme() {
        const state = readColorThemeState();
        return { ...state.themes[state.activePreset] };
    }
    function themeColorLuminance(hex) {
        const rgb = String(hex || '').match(/^#([0-9a-f]{6})$/i)?.[1];
        if (!rgb) return 0;
        const channels = [0, 2, 4].map(i => parseInt(rgb.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    }
    function themeContrastRatio(a, b) {
        const x = themeColorLuminance(a), y = themeColorLuminance(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    }
    function bestThemeTextColor(backgrounds) {
        return ['#17191e', '#f5f6f8', '#626873', '#b5bbc5']
            .map(color => ({ color, ratio: Math.min(...backgrounds.map(bg => themeContrastRatio(color, bg))) }))
            .sort((a, b) => b.ratio - a.ratio)[0].color;
    }

    // 同一次观看判定统一入口：时间差、进度差可单独启用，也可要求两项同时满足。
    // 进度使用绝对差值，避免进度回退/重看被误判为连续推进。
    function isDuplicateWatchBySettings(lastSnap, newTs, newProgressNum) {
        const lastTs = Number(lastSnap && lastSnap.ts || 0);
        const incomingTs = Number(newTs);
        const oldProgress = parseFloat(lastSnap && lastSnap.progress);
        const currentProgress = Number(newProgressNum);
        if (!lastTs || !Number.isFinite(incomingTs) || !Number.isFinite(currentProgress)) return false;
        const timeMatch = Math.abs(incomingTs - lastTs) <= CONFIG.CONTINUOUS_GAP_MIN * 60000;
        const progressMatch = Number.isFinite(oldProgress)
            && Math.abs(currentProgress - oldProgress) <= CONFIG.CONTINUOUS_PROGRESS_DELTA;
        if (CONFIG.CONTINUOUS_DEDUP_MODE === 'time') return timeMatch;
        if (CONFIG.CONTINUOUS_DEDUP_MODE === 'progress') return progressMatch;
        return timeMatch && progressMatch;
    }

    // 【模块 M03 · 常量层：CSV 导入/导出字段定义】
    // 将内部记录字段映射为稳定的 CSV 列名与中文表头，供导出文件和导入解析共用。
    // 该列表是文件交换格式的一部分；字段名需要与导入、导出代码保持一致。
    const CSV_COLUMNS = [
        ['bv_key', '视频BV号'],
        ['title', '视频标题'],
        ['author_name', '作者名字'],
        ['media_type', '内容类型'],
        ['media_tid', '平台分区号'],
        ['media_subtitle', '分集/副标题'],
        ['collection_title', '合集标题'],
        ['small_collection_title', '小合集标题'],
        ['collection_key', '合集标识'],
        ['part_number', '分集序号'],
        ['part_total', '分集总数'],
        ['is_expired', '是否失效'],
        ['last_ts', '最后播放时间'],
        ['last_progress', '最后播放进度'],
        ['watch_count', '观看次数'],
        ['has_reached_watch_threshold', '是否达到观看阈值'],
        ['snapshot_ts', '快照时间'],
        ['snapshot_pos', '快照播放位置'],
        ['snapshot_progress', '快照进度'],
        ['snapshot_watch_time', '快照观看时长说明'],
        ['snapshot_completed', '快照是否看完'],
        ['snapshot_author', '快照作者'],
        ['file_format', '文件格式'],
        ['file_version', '文件版本'],
        ['exported_at', '导出时间'],
    ];

    // ── 时间工具：时间戳格式化 + 把 B 站相对时间文本解析成时间戳 ──
    // 【模块 M04 · 工具层：时间解析与格式化】
    // 统一处理本地时间显示、B 站官方历史卡片的相对日期文本，以及跨来源快照使用的时间值。
    // 官方页面可能显示“今天/昨天/前天”、月日或完整年月日等不同格式；无法可靠解析时保留无效标记，
    // 避免把无法识别的文本静默当成有效观看时间。
