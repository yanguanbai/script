    function normalizeAllLocalRecords() {
        let fixed = 0;
        GM_listValues().filter(k => RecordKey.isRecordKey(k)).forEach(key => {
            const oldValue = GM_getValue(key);
            const current = RecordNormalizer.normalize(oldValue);
            if (!current) return;
            if (JSON.stringify(oldValue) !== JSON.stringify(current)) {
                RecordStore.set(key, current);
                fixed++;
            }
        });
        return fixed;
    }

    // 启动时自动整理本地记录，但绝不自动删除记录。
    // 没有观看事实的记录只标记 emptyRecord=true，保留原始键、标题、作者和合集信息，
    // 供后续合集扫描与本地分集匹配使用。是否删除必须由用户在设置/清理操作中主动决定。
    // 【模块 M36 · 运维层：启动阶段的本地数据修复与清理】
    // 执行有版本标记保护的一次性修复，以及必要的无效/过期数据整理，避免每次启动重复执行同一迁移。
    // 清理条件应与长期记录、短观看记录各自的保留规则一致。
    function repairAndCleanLocalRecords() {
        const doneVersion = Number(GM_getValue(LOCAL_DATA_REPAIR_VERSION_KEY, 0)) || 0;
        if (doneVersion >= 2) return { skipped: true, deletedEmpty: 0, markedEmpty: 0 };

        let markedEmpty = 0;
        let normalizedCount = 0;
        const keys = GM_listValues().filter(key => RecordKey.isRecordKey(key));
        try {
            for (const key of keys) {
                const raw = GM_getValue(key, null);
                const record = RecordNormalizer.normalize(raw);
                if (!record) continue;

                if (record.emptyRecord) markedEmpty++;
                if (JSON.stringify(raw) !== JSON.stringify(record)) {
                    RecordStore.set(key, record);
                    normalizedCount++;
                }
            }

            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            GM_setValue(LOCAL_DATA_REPAIR_VERSION_KEY, 2);
            const result = { skipped: false, scanned: keys.length, deletedEmpty: 0, markedEmpty, normalized: normalizedCount };
            console.info(`${TAG} [本地数据整理] 扫描=${result.scanned}，标记空记录=${markedEmpty}，删除记录=0，格式归一=${normalizedCount}`);
            return result;
        } catch (error) {
            console.error(`${TAG} [本地数据整理] 未完整完成，下次启动会重试：`, error);
            return { skipped: false, deletedEmpty: 0, markedEmpty, normalized: normalizedCount, error };
        }
    }

    // 容器标题对齐每个标签页只跑一次，避免反复读冷库。
    let siblingTitleSyncDone = false;

    // ── 入口：注入样式 → 加载设置 → 注册菜单 → 归一化存量记录 → 启动各子系统 ──
    // 【模块 M37 · 入口层：脚本启动入口】
    // 在页面 DOM 可用后按顺序加载设置、注入样式、初始化存储/索引、执行必要的数据修复，
    // 再根据当前页面类型启动播放采集、卡片标记、悬浮窗或历史页面 UI。
    // 页面专属功能由这里统一调度，避免在不相关页面重复安装监听器或渲染界面。
    async function mainInit() {
        injectStyle();
        loadSettings();
        // 按钮高度是纯显示偏好，存在独立键里，和 CONFIG 的“保存设置”互不影响；这里先应用一次，
        // 保证首屏的历史页面板就是这个高度，不必等打开设置页。
        applyHpActionsHeight(readHpActionsHeight());
        registerMenus();

        if (CONFIG.COLD_PRIMARY_MODE) {
            try { await StorageRouter.initialize(); }
            catch (_) { /* StorageRouter logs the failure and keeps GM records available for recovery. */ }
        }

        normalizeAllLocalRecords();
        repairAndCleanLocalRecords();
        updateCleanupButtonLabels();

        StorageApi.cleanShortWatchRecords();
        setInterval(() => StorageApi.cleanShortWatchRecords(), 6 * 3600 * 1000);

        RecordStore.initRemoteListener();

        // 启动收尾后回刷根节点配色，并在油猴首读为空时按递增间隔重试几次：
        // 浏览器长时间闲置后扩展刚被唤醒，首次 GM_getValue 可能返回空，主题就先落在默认粉，只有下次刷新才对。
        // 首屏颜色由页面镜像保证，这里只负责把油猴里的权威值补上；读到有效值即停，不干扰用户真的选粉色。
        const THEME_READY_RETRY_MS = [500, 1500, 4000, 8000];
        const syncThemeUntilReady = (attempt = 0) => {
            try { applyColorTheme(readColorTheme()); } catch (_) { /* 主题兜底失败可忽略 */ }
            if (GM_getValue(COLOR_THEME_SETTINGS_KEY, null)) return;
            const delay = THEME_READY_RETRY_MS[attempt];
            if (delay === undefined) return;
            setTimeout(() => syncThemeUntilReady(attempt + 1), delay);
        };
        setTimeout(() => syncThemeUntilReady(0), 300);

        PageRecorderController.start();

        if (location.href.startsWith('https://www.bilibili.com/history')) {
            if (window.indexedDB) {
                try { await ColdArchiveStore.reconcileDirectory(); }
                catch (error) { console.warn(`${TAG} 冷库目录校验失败：`, error); }
                // 同 collectionKey 下有多个容器时对齐标题：跨 BV 合集每个 BV 一个容器，
                // 有的容器标题被填成分集视频名，靠这一趟用合集级标题统一。每个标签页只跑一次。
                if (!siblingTitleSyncDone) {
                    siblingTitleSyncDone = true;
                    setTimeout(async () => {
                        try {
                            await reconcileCollectionTitlesNow();
                        } catch (error) {
                            console.warn(`${TAG} 容器标题对齐未完成：`, error);
                        }
                    }, 1800);
                }
                const lastRun = Number(GM_getValue(COLD_ARCHIVE_RUN_KEY, 0)) || 0;
                const intervalMs = Math.max(1, CONFIG.COLD_ARCHIVE_INTERVAL_DAY) * 86400000;
                const archiveDue = !lastRun || Date.now() - lastRun >= intervalMs;
                // 热层延迟删除与归档周期解耦：过了保留期就该清，不必等下一次归档。
                // 只有在“本次归档会顺带处理”时才跳过这次独立释放，避免同一批记录被处理两遍。
                const archiveWillRun = CONFIG.COLD_ARCHIVE_ENABLED && CONFIG.COLD_ARCHIVE_AGE_DAY > 0 && archiveDue;
                const holdDue = !StorageRouter.isPrimaryMode() && Object.keys(ColdArchiveStore.readHold()).length > 0;
                if (holdDue && !archiveWillRun) {
                    setTimeout(async () => {
                        try {
                            const keys = Object.keys(ColdArchiveStore.readHold());
                            const released = await StorageOperations.run(keys, () => ColdArchiveStore.releaseHeldRecords({}));
                            if (released.released) {
                                console.info(`${TAG} 热层延迟删除：${released.released} 条`);
                                refreshOpenHistoryLists(true, { quiet: true });
                            }
                        } catch (error) {
                            reportError('E4002', String(error?.message || error), { where: 'releaseHold', silent: true });
                        }
                    }, 1500);
                }
                if (CONFIG.COLD_ARCHIVE_ENABLED && CONFIG.COLD_ARCHIVE_AGE_DAY > 0 && archiveDue) {
                    setTimeout(async () => {
                        try {
                            const meta = await ColdArchiveApi.ensureDefault();
                            const result = await ColdArchiveStore.archiveOldRecords({ ageDays: CONFIG.COLD_ARCHIVE_AGE_DAY, targetId: meta.id });
                            console.info(`${TAG} 自动归档完成：${result.held} 条待延迟删除；${result.released?.released || 0} 条热层副本已删除；跳过失联库 ${result.unavailableDatabases?.length || 0} 个`);
                        } catch (error) {
                            reportError('E4002', String(error?.message || error), { where: 'autoArchive', silent: true });
                            console.warn(`${TAG} 自动归档失败，热层数据保留：`, error);
                        }
                    }, 1500);
                }
            }
            HistoryPageUI.init();
            startHistoryAutoSync();
            // 后台校准一次真实占用，之后的容量提示与进度条都读缓存值，不再触发全量扫描。
            ByteTool.refreshStorageSize();
            // 定时补齐与自动同步都在历史页：同步负责新增，定时轮负责存量，两者互不替代。
            TagTimer.start();
            return;
        }

        startCardBadgeRenderer();
    }

    mainInit().catch(error => console.error(`${TAG} 脚本初始化失败：`, error));
})(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues);
