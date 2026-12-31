    function startHistoryAutoSync() {
        if (!location.href.startsWith('https://www.bilibili.com/history')) return;
        let timer = null;
        let countFrame = 0;
        let lastCount = document.querySelectorAll('.history-card__main .bili-video-card').length;
        let lastSyncAt = 0;
        const MIN_SYNC_INTERVAL = 8000;

        // 只在官方历史卡片数量确实增加时安排同步；同一批卡片的属性/子节点反复变化不重启任务。
        const scheduleSync = () => {
            if (timer || OfficialHistorySync._syncing) return;
            const wait = Math.max(CONFIG.AUTO_SYNC_DEBOUNCE, MIN_SYNC_INTERVAL - (Date.now() - lastSyncAt));
            timer = setTimeout(async () => {
                timer = null;
                if (OfficialHistorySync._syncing) return;
                lastSyncAt = Date.now();
                await OfficialHistorySync.sync(true);
            }, wait);
        };

        const observer = new MutationObserver(() => {
            if (countFrame) return;
            countFrame = requestAnimationFrame(() => {
                countFrame = 0;
                const count = document.querySelectorAll('.history-card__main .bili-video-card').length;
                if (count > lastCount) {
                    lastCount = count;
                    scheduleSync();
                } else if (count < lastCount) {
                    // 页面切换分组或清理历史时更新基准，但不因此启动全量同步。
                    lastCount = count;
                }
            });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        window.addEventListener('beforeunload', () => {
            clearTimeout(timer);
            if (countFrame) cancelAnimationFrame(countFrame);
            observer.disconnect();
        });

        if (lastCount > 0) scheduleSync();
    }

    // ── 加载用户设置：启动时把 GM 里持久化的配置覆盖到 CONFIG ──
    // 【模块 M32 · 运维层：读取并应用用户设置】
    // 从 GM 存储读取过期天数、同步页数、最近快照数量/来源配额、短观看阈值和连续观看间隔等设置，
    // 对缺失或不合法的值回退到配置默认值，保证后续功能使用一致的参数。
    function loadSettings() {
        const expire = GM_getValue(EXPIRE_SETTINGS_KEY, null);
        if (expire && Number.isFinite(Number(expire.days)) && Number(expire.days) >= 1) {
            CONFIG.EXPIRE_DAY = Math.floor(Number(expire.days));
            CONFIG.EXPIRE_MS = CONFIG.EXPIRE_DAY * 24 * 3600 * 1000;
        }

        const sync = GM_getValue(HISTORY_SYNC_SETTINGS_KEY, null);
        const pages = Number(sync?.pages);
        if (Number.isFinite(pages) && pages >= 1) {
            CONFIG.HISTORY_SYNC_PAGES = Math.min(100, Math.floor(pages));
        }

        const tagTimer = GM_getValue(TAG_TIMER_SETTINGS_KEY, null);
        const tagInterval = Number(tagTimer?.intervalMin);
        if (Number.isFinite(tagInterval) && tagInterval >= 5) {
            CONFIG.TAG_TIMER_INTERVAL_MIN = Math.min(2880, Math.round(tagInterval));
        }

        const recent = GM_getValue(RECENT_SNAPSHOT_SETTINGS_KEY, null);
        const recentCount = Number(recent?.count);
        if (Number.isFinite(recentCount) && recentCount >= 1) {
            CONFIG.RECENT_SNAPSHOT_COUNT = Math.min(CONFIG.RECENT_SNAPSHOT_MAX, Math.floor(recentCount));
        }

        const quotaSetting = GM_getValue(RECENT_SNAPSHOT_QUOTA_SETTINGS_KEY, null);
        const quotaValue = Number(quotaSetting?.quota);
        if (Number.isFinite(quotaValue)) {
            CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA = Math.max(
                CONFIG.RECENT_SNAPSHOT_QUOTA_MIN,
                Math.min(CONFIG.RECENT_SNAPSHOT_QUOTA_MAX, quotaValue)
            );
        }

        const gap = GM_getValue(CONTINUOUS_GAP_SETTINGS_KEY, null);
        const gapMin = Number(gap?.minutes);
        if (Number.isFinite(gapMin) && gapMin >= 1) {
            CONFIG.CONTINUOUS_GAP_MIN = Math.min(180, Math.floor(gapMin));
        }

        const progressSetting = GM_getValue(CONTINUOUS_PROGRESS_SETTINGS_KEY, null);
        const progressDelta = Number(progressSetting?.delta);
        if (Number.isFinite(progressDelta) && progressDelta >= 0) {
            CONFIG.CONTINUOUS_PROGRESS_DELTA = Math.min(100, progressDelta);
        }
        const modeSetting = GM_getValue(CONTINUOUS_MODE_SETTINGS_KEY, null);
        if (['time', 'progress', 'both'].includes(modeSetting?.mode)) {
            CONFIG.CONTINUOUS_DEDUP_MODE = modeSetting.mode;
        }

        const cold = GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, null);
        CONFIG.COLD_PRIMARY_MODE = GMNative.getValue(COLD_PRIMARY_MODE_KEY, false) === true;
        if (cold && typeof cold === 'object') {
            const age = Number(cold.ageDays);
            if (Number.isFinite(age)) CONFIG.COLD_ARCHIVE_AGE_DAY = Math.max(0, Math.min(180, Math.floor(age)));
            CONFIG.COLD_ARCHIVE_TARGET_ID = typeof cold.targetId === 'string' ? cold.targetId : '';
            const interval = Number(cold.intervalDays);
            if (Number.isFinite(interval)) CONFIG.COLD_ARCHIVE_INTERVAL_DAY = Math.max(1, Math.min(90, Math.floor(interval)));
            CONFIG.COLD_ARCHIVE_ENABLED = cold.enabled === true;
            CONFIG.COLD_SEARCH_AUTO = cold.searchAuto === true;
            const hotRetain = Number(cold.hotRetainDays);
            if (Number.isFinite(hotRetain)) CONFIG.COLD_HOT_RETAIN_DAY = Math.max(0, Math.min(365, Math.floor(hotRetain)));
        }
        if (CONFIG.COLD_PRIMARY_MODE) CONFIG.COLD_ARCHIVE_AGE_DAY = 0;
        else if (CONFIG.COLD_ARCHIVE_AGE_DAY === 0) CONFIG.COLD_ARCHIVE_AGE_DAY = 30;

        const uiFontSetting = Number(GM_getValue(UI_FONT_SIZE_SETTINGS_KEY, 16));
        if (Number.isFinite(uiFontSetting)) CONFIG.UI_FONT_SIZE = Math.max(14, Math.min(20, Math.round(uiFontSetting)));
        document.documentElement.style.setProperty('--bvh-ui-font-size', `${CONFIG.UI_FONT_SIZE}px`);
        applyColorTheme(readColorTheme());

        const short = GM_getValue(SHORT_WATCH_SETTINGS_KEY, null);
        if (short && typeof short === 'object') {
            if (Number.isFinite(Number(short.days))) {
                CONFIG.SHORT_WATCH_EXPIRE_DAY = Math.max(0, Math.floor(Number(short.days)));
            }
            if (Number.isFinite(Number(short.seconds))) {
                CONFIG.SHORT_WATCH_MAX_POS_SEC = Math.max(0, Number(short.seconds));
            }
        }

        // 封面开关（5.16.0）：缺省或结构不对一律按“关”处理，保证不加设置的人和旧版行为一致。
        const cover = GM_getValue(COVER_SETTINGS_KEY, null);
        if (cover && typeof cover === 'object') {
            CONFIG.COVER_RECORD = cover.record === true;
            CONFIG.COVER_SHOW = cover.show === true;
        }

        // 历史页「本次同步明细」卡片（5.16.15）：同样缺省即关。
        const syncCard = GM_getValue(SYNC_CARD_SETTINGS_KEY, null);
        if (syncCard && typeof syncCard === 'object') {
            CONFIG.SYNC_CHANGES_CARD = syncCard.show === true;
        }
    }

    // ── 油猴菜单：仅保留数据维护操作；普通参数统一由脚本内设置窗口管理 ──
    // 容器标题对齐的共用入口：先冷库后热层（热层写入会删同键冷库副本），两边都跑完再刷新列表。
    // onProgress 用于把“读到第几个库、扫了多少条”推给设置窗口的忙碌文案，长任务不至于只有转圈。
    async function reconcileCollectionTitlesNow(onProgress) {
        const cold = await ColdArchiveStore.collectCollectionContainers(8000, onProgress);
        const hot = StorageApi.collectHotCollectionContainers();
        // 超过上限时冷库那一份是残缺的，只用热层，避免拿半截分组做判断。
        const all = cold.reason === 'tooLarge' ? hot.containers : [...cold.containers, ...hot.containers];
        const groups = groupContainersByCollectionKey(all);
        const multiGroups = [...groups.values()].filter(list => list.length > 1);
        if (multiGroups.length) {
            // 没命中时多半是分组拆散了：把多容器组的 key/标题/分集标题打到控制台，方便对照。
            console.info(`${TAG} [容器标题对齐] 多容器组 ${multiGroups.length} 个：`,
                multiGroups.slice(0, 15).map(list => list.map(c => `${c.key}|${c.title}|${(c.parts || []).map(p => p.title).join('/')}`).join(' || ')));
        }
        const probe = multiGroups.slice(0, 4).map(list => {
            const heads = list.slice(0, 3).map(c => {
                const parts = Array.isArray(c.parts) ? c.parts : [];
                const alt = String(c.altTitle || '').trim();
                return `「${String(c.title || '')}」${alt ? `(旧名「${alt}」)` : ''}/${parts.length === 1 ? `分集「${String(parts[0].title || '')}」` : `分集×${parts.length}`}`;
            });
            return `${list[0].collectionKey}×${list.length}：${heads.join('，')}${list.length > 3 ? '…' : ''}`;
        });
        // “视频名型”容器单独统计：它才是可被纠正的对象；0 个就说明规则根本没得判，
        // 不能误以为“分组拆散”。
        const videoLikeList = [];
        for (const [groupKey, list] of groups) {
            for (const c of list) {
                if (!isVideoLikeContainer(c)) continue;
                videoLikeList.push(`${groupKey}（组内 ${list.length} 条）「${String(c.title || '')}」`);
            }
        }
        // 卡住的组：组内全是“视频名型”且没有任何合集名候选——这种不是分组问题，是本地真的没有合集名。
        const stuckGroups = [...groups].filter(([, list]) => list.length > 1 && list.every(isVideoLikeContainer));
        if (stuckGroups.length) {
            console.info(`${TAG} [容器标题对齐] 全视频名型组 ${stuckGroups.length} 个（无合集名候选）：`,
                stuckGroups.slice(0, 20).map(([key, list]) => `${key}×${list.length}：${list.map(c => c.title).join(' / ')}`));
        }
        onProgress?.({ phase: 'write', scanned: cold.scanned, total: cold.databases, groups: groups.size, multi: multiGroups.length });
        let changedCold = 0, changedHot = 0;
        for (const containers of groups.values()) {
            const plan = resolveSiblingCollectionTitle(containers);
            if (!plan) continue;
            for (const key of plan.targets) {
                if (!key) continue;
                // 热层有这条键就走热层写入；否则按冷库键就地改（冷库写入会带回热层，等级规则在内部）。
                if (hot.keys.has(key)) {
                    if (await StorageApi.applyTitleToHotContainer(key, plan.title)) changedHot++;
                } else {
                    const result = await ColdArchiveStore.applyTitleToArchivedContainer(key, plan.title);
                    if (result?.changed) changedCold++;
                }
            }
        }
        const total = changedCold + changedHot;
        if (total) refreshOpenHistoryLists(true);
        return {
            cold: { changed: changedCold, scanned: cold.scanned, databases: cold.databases, reason: cold.reason },
            hot: { changed: changedHot, containers: hot.count },
            total,
            groups: groups.size,
            multiGroups: multiGroups.length,
            probe,
            videoLike: videoLikeList,
            stuck: stuckGroups.slice(0, 4).map(([key, list]) => `${key}×${list.length}：${list.map(c => `「${String(c.title || '')}」`).join(' / ')}`)
        };
    }

    // 忙碌遮罩的文案由 sync() 按任务键重置，任务进行中想报进度就直接改这段文字。
    function setSettingsBusyText(text) {
        const node = document.querySelector('[data-settings-busy-text]');
        if (node && text) node.textContent = text;
    }

    // 轻量通知条：任务往往几百毫秒就结束，遮罩一闪而过看不清；结果用这条固定在页面底部显示几秒。
    function showBvhToast(text, ms = 8000) {
        if (!text || !document.body) return;
        let host = document.querySelector('.bvh-toast-host');
        if (!host) {
            host = document.createElement('div');
            host.className = 'bvh-toast-host';
            document.body.appendChild(host);
        }
        const node = document.createElement('div');
        node.className = 'bvh-toast';
        node.textContent = text;
        host.appendChild(node);
        setTimeout(() => node.remove(), ms);
    }

    // 【模块 M33 · 运维层：注册油猴菜单命令】
    // 油猴菜单只保留重置次数、归并分集和数据结构迁移等维护操作；可调参数由 openSettingsWindow 统一保存。
    function registerMenus() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        // 设置窗口是所有参数与数据操作的统一入口；菜单里保留入口，避免在非历史页时无处可点。
        GM_registerMenuCommand('打开设置窗口', () => openSettingsWindow());
        // 普通参数统一放在脚本自己的设置窗口；油猴菜单只保留数据维护类操作。
        GM_registerMenuCommand('重置所有观看次数为 1', () => StorageApi.resetAllWatchCounts());
        GM_registerMenuCommand('归并单集残留到整季', () => StorageApi.mergeEpIntoSeason());
        GM_registerMenuCommand('整合本地分集数据并修复完整键', () => StorageApi.repairBangumiIdentityFromLocalData());
        // 5.3.0：手动触发"更新本地历史数据结构"——把旧扁平记录迁移到合集容器。
        GM_registerMenuCommand('更新本地数据结构（迁移到合集容器）', () => StorageApi.migrateToContainerStructure());
        // 5.15.2：手动触发同一 collectionKey 下多容器标题对齐（跨 BV 合集每个 BV 一个容器）。
        // 菜单触发不经过设置窗口，结果用底部通知条给出，避免“点完没反应”。
        GM_registerMenuCommand('对齐同合集容器标题', async () => {
            try {
                const { cold, hot, total } = await reconcileCollectionTitlesNow();
                if (total) showBvhToast(`已对齐 ${total} 个容器标题（冷库 ${cold.changed || 0} 个、热层 ${hot.changed || 0} 个）`);
                else showBvhToast(`没有需要对齐的容器：扫描冷库 ${cold.databases || 0} 个（${cold.scanned || 0} 条）、热层 ${hot.containers || 0} 个容器。`);
            } catch (error) {
                showBvhToast(`对齐失败：${error?.message || error}`);
            }
        });
    }

    // ── 脚本内设置窗口：普通参数集中调整，不再依赖油猴菜单逐项输入 ──
    // 忙碌状态的中文说明：遮罩上显示“在等什么”，而不是只给一个转圈让人猜。
    const BUSY_TEXT = {
        save: '正在保存设置并核验…',
        export: '正在生成备份文件…',
        'export-save': '正在写入备份文件…',
        'export-confirm': '正在核对并登记备份…',
        'dir-pick': '正在设置默认保存目录…',
        'dir-clear': '正在清除默认保存目录…',
        'exit-primary': '正在把当前库转为归档并退出主存模式…',
        csv: '正在导出热层 CSV…',
        'csv-all': '正在读取全部冷库并导出 CSV，记录较多时需要等待…',
        sync: '正在同步官方历史…',
        import: '正在导入记录并核验…',
        'delete-empty': '正在清理空白冷库…',
        archive: '正在把过期记录归档到冷库…',
        'reset-counts': '正在重置观看次数…',
        'maint-reconcile-titles': '正在按 collectionKey 对齐容器标题…',
        'merge-ep': '正在归并单集到合集…',
        'repair-identity': '正在修复分集身份…',
        migrate: '正在迁移记录结构…',
        'clean-expire': '正在检查可清理的过期记录…',
        'clean-short': '正在清理短观看记录…',
        'delete-all': '正在删除全部记录…',
        scan: '正在扫描并读取冷库信息…'
    };
    const BUSY_FALLBACK = '正在处理，完成前请勿重复操作…';

    // 设置任务状态放在窗口节点上，关闭、重新打开都不会绕过同一任务的忙碌状态。
    const SettingsOperations = {
        bind(element, event, handler) {
            if (!element) return;
            const handlers = element._bvhHandlers || (element._bvhHandlers = {});
            if (!handlers[event]) element.addEventListener(event, e => element._bvhHandlers[event](e));
            handlers[event] = handler;
        },
        sync(overlay) {
            const saving = overlay._bvhTask === 'save';
            if (saving) {
                const disabledStates = overlay._bvhSaveDisabledStates || (overlay._bvhSaveDisabledStates = new Map());
                overlay.querySelectorAll('input, select, textarea, button').forEach(el => {
                    if (!disabledStates.has(el)) disabledStates.set(el, el.disabled);
                });
            } else if (overlay._bvhSaveDisabledStates) {
                for (const [el, disabled] of overlay._bvhSaveDisabledStates) el.disabled = disabled;
                delete overlay._bvhSaveDisabledStates;
            }
            const busy = !!overlay._bvhTask || !!overlay._bvhScanning;
            // 遮罩只用于真正的长任务（_bvhTask）；冷库扫描很快，只锁它自己的刷新按钮，避免每次开窗闪一下。
            const taskRunning = !!overlay._bvhTask;
            const primary = StorageRouter.isPrimaryMode();
            const busyLayer = overlay.querySelector('[data-settings-busy]');
            const busyText = overlay.querySelector('[data-settings-busy-text]');
            if (busyLayer) busyLayer.hidden = !taskRunning;
            if (busyText) busyText.textContent = taskRunning ? (BUSY_TEXT[overlay._bvhTask] || BUSY_FALLBACK) : '';
            overlay.querySelector('.bvh-settings-dialog')?.setAttribute('aria-busy', String(taskRunning));
            // 任务进行中把可交互元素全部锁住：返回前不允许重复点击，也不允许中途改设置。
            if (taskRunning) {
                overlay.querySelectorAll('button, input, select, textarea').forEach(el => { el.disabled = true; });
                overlay._bvhBusyLocked = true;
            } else if (overlay._bvhBusyLocked) {
                // 只解锁上次由忙碌锁禁用的元素，随后由下面的规则重新算出正确状态。
                overlay.querySelectorAll('button, input, select, textarea').forEach(el => { el.disabled = false; });
                overlay._bvhBusyLocked = false;
            }
            overlay.querySelectorAll('[data-save], .bvh-cold-management button, [data-cold-file]').forEach(el => {
                // “立即归档”只在 GM 模式有意义；“退出主存模式”只在主存模式有意义，反向置灰。
                const archiveOnly = el.hasAttribute('data-cold-archive');
                const primaryOnly = el.hasAttribute('data-cold-exit-primary');
                el.disabled = busy || (primary ? archiveOnly : primaryOnly);
                if (primaryOnly) {
                    el.title = primary
                        ? '把当前主库整份转为归档、油猴热层从零开始；执行前连续确认三步。'
                        : '当前不在 DB 主存模式，无需退出。';
                }
            });
            for (const id of ['bvh-setting-cold-age', 'bvh-setting-cold-interval', 'bvh-setting-hot-retain']) {
                const input = overlay.querySelector(`#${id}`);
                if (!input) continue;
                input.disabled = primary || busy;
                const control = input.closest('.bvh-setting-control');
                control?.querySelectorAll('input, button').forEach(el => { el.disabled = input.disabled; });
                control?.setAttribute('aria-disabled', String(input.disabled));
            }
            const auto = overlay.querySelector('[data-cold-auto]');
            if (auto) auto.disabled = primary || busy;
            // 默认保存目录：不支持 File System Access API 的环境里，“选择目录”始终禁用。
            const dirPick = overlay.querySelector('[data-backup-dir-pick]');
            if (dirPick) dirPick.disabled = busy || !StorageApi._nativeDirectoryPicker();
            // ── DB 主存模式下的联动置灰 ──
            // 主存模式的语义是“不再有热层、冷库就是当前库”，与归档/查冷库相关的控件因此无效：
            // 置灰 + 写明原因，而不是让用户点下去才发现不生效。
            const primaryNote = overlay.querySelector('[data-primary-note]');
            if (primaryNote) {
                primaryNote.hidden = !primary;
                primaryNote.textContent = primary
                    ? '当前为 DB 主存模式（归档年龄 = 0）：记录直接写入当前冷库，因此归档年龄、归档周期、自动归档、立即归档、无结果自动查冷库 都已停用；“只导出油猴存储”不可选，“导出热层 CSV”与“导出全部 CSV”内容相同故置灰。冷库清单、导入 JSON 到冷库、导出与清理仍可正常使用。想回到油猴存储，可用下方“退出主存模式”：当前库整份转为归档、热层从零开始。'
                    : '';
            }
            overlay.querySelectorAll('.bvh-setting-row:has(input:disabled)').forEach(row => row.setAttribute('aria-disabled', 'true'));
            // 置灰的按钮也补一句悬停原因，避免只看到灰按钮却不知道为什么。
            const primaryButtonReasons = {
                '[data-cold-archive]': 'DB 主存模式下不归档：记录本来就写在冷库里。',
                '[data-cold-auto]': 'DB 主存模式下没有热层可归档，自动归档已失去意义。'
            };
            Object.entries(primaryButtonReasons).forEach(([selector, reason]) => {
                const el = overlay.querySelector(selector);
                if (el) el.title = primary ? reason : '';
            });
            const searchAuto = overlay.querySelector('[data-cold-search-auto]');
            if (searchAuto) {
                searchAuto.disabled = primary || busy;
                searchAuto.title = primary ? 'DB 主存模式下当前库就是冷库，当前记录本身已在 IndexedDB 里，无需再“查冷库”。' : '';
            }
            const ageInput = overlay.querySelector('#bvh-setting-cold-age');
            if (primary && ageInput) ageInput.title = 'DB 主存模式固定为 0：记录直接写 IndexedDB，不再从热层归档。';
            // 主存模式下热层就是当前库：热层 CSV 与“全部 CSV”内容完全一致，属于重复入口，置灰留一个。
            const hotCsvButton = overlay.querySelector('[data-backup-csv]');
            if (hotCsvButton) {
                hotCsvButton.disabled = primary || busy;
                hotCsvButton.title = primary
                    ? 'DB 主存模式下热层就是当前库，“导出热层 CSV”与“导出全部 CSV”内容完全一致，请用后者。'
                    : '';
            }
            // “只导出油猴存储”在主存模式下等价于全量（记录都在库里），因此禁用并回退到“全部记录”。
            const scopeSelect = overlay.querySelector('[data-backup-scope]');
            if (scopeSelect) {
                const gmOption = scopeSelect.querySelector('option[value="gm"]');
                if (gmOption) {
                    gmOption.disabled = primary;
                    gmOption.title = primary ? 'DB 主存模式下油猴里已没有记录，这份范围没有意义。' : '';
                }
                if (primary && scopeSelect.value === 'gm') scopeSelect.value = 'all';
            }
            // 先恢复原状态并应用当前 primary 规则，保存锁只在最后叠加。
            if (saving) {
                overlay.querySelectorAll('input, select, textarea, button').forEach(el => { el.disabled = true; });
            }
        },
        async run(overlay, name, action) {
            if (overlay._bvhTask || overlay._bvhScanning) return;
            overlay._bvhTask = name;
            this.sync(overlay);
            try { return await action(); }
            finally { overlay._bvhTask = ''; this.sync(overlay); }
        },

        // 同步型任务（例如整理 CSV 行、写下载链接）可能在几十毫秒内结束，
        // 浏览器的绘制还没轮到，遮罩和“按钮已禁用”就一起撤销了，用户什么反馈都看不到。
        // 这里主动让出一个任务：先让状态画上屏，再继续干活。
        async paintBusyFrame(ms = 60) {
            if (typeof setTimeout !== 'function') return;
            await new Promise(resolve => setTimeout(resolve, ms));
        }
    };

    // ── 三重确认面板：设置窗口内的三步确认（进入/退出 DB 主存模式这类高风险操作共用）──
    // 为什么不用连续三个 window.confirm：浏览器在连续弹窗后会给出“阻止此页面创建更多对话框”，
    // 第二步会被静默吞掉，三重确认就形同虚设。这里改成设置窗口内的三步面板：
    // 每步都要用户主动点“继续”，任何一步点“取消”都整体放弃、不改动任何设置或数据。
    // steps: [{ heading?, lines: string[], confirm?, extra?: [{ label, value }] }]；以 ! / ！开头的行按红色风险样式渲染并加 ⚠ 图标。
    // 返回 true=走完三步确认；false=任何一步取消；其它值=最后一步点了附加选项按钮，对应 extra[].value。
