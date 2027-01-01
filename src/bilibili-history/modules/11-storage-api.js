    function updateCleanupButtonLabels() {
        // 历史页面板上的清理/清空按钮已移除（这两个操作只在设置页保留），
        // 这里只同步仍可能存在的同名入口（例如旧面板遗留的 bvh-clean-expire）的文案。
        const label = `清理已确认备份的过期记录（${CONFIG.EXPIRE_DAY}天）`;
        ['hp-clean', 'bvh-clean-expire'].forEach(id => {
            const button = document.getElementById(id);
            if (button) button.textContent = label;
        });
    }

    // ── 存储业务 API：清理 / 导出 / 导入 / 归并 / 次数重置等按钮背后的具体实现 ──
    // 【模块 M15 · 运维层：面向界面的记录管理操作】
    // 提供清理短观看记录、清理过期记录、调整观看次数、删除记录、导入/导出、
    // 番剧身份修复、旧结构迁移和存储容量提醒等管理功能。
    // 这些操作会调用 RecordStore 维护原始数据，并让索引/列表跟随更新；此处注释不代表额外改变行为。
    const StorageApi = {
        // 最近一次已生成但尚未确认保存的备份（只在本次会话有效，用于设置页的确认闸门）。
        _pendingBackup: null,
        // 按油猴设置清理未达到观看阈值且满足保留期限的短观看记录。
        // ── 清理：短观看 / 过期记录 ──
        cleanShortWatchRecords() {
            const keepMs = CONFIG.SHORT_WATCH_EXPIRE_DAY * 24 * 3600 * 1000;
            const nowTs = TimeTool.now();
            let deletedRecords = 0;
            let deletedSnapshots = 0;

            // 清理单个"观看实体"（扁平记录 或 容器 part）里过期的短观看快照。
            // 返回 null=无可清理；否则 {changed, empty, thresholdChanged}（empty=快照全删光）。
            const cleanEntity = rec => {
                if (!rec || typeof rec !== 'object' || !Array.isArray(rec.snapshots)) return null;
                const oldLength = rec.snapshots.length;
                if (oldLength === 0) return null;
                let hasReachedThreshold = rec.hasReachedWatchThreshold === true;
                let allValidAndShort = true;
                for (const snap of rec.snapshots) {
                    const pos = snap && snap.pos;
                    if (pos === null || pos === undefined || pos === '' || !Number.isFinite(Number(pos)) || Number(pos) < 0) { allValidAndShort = false; continue; }
                    if (Number(pos) >= CONFIG.SHORT_WATCH_MAX_POS_SEC) { hasReachedThreshold = true; allValidAndShort = false; }
                }
                let thresholdChanged = false;
                if (hasReachedThreshold && rec.hasReachedWatchThreshold !== true) { rec.hasReachedWatchThreshold = true; thresholdChanged = true; }
                if (hasReachedThreshold || !allValidAndShort) return { changed: false, empty: false, thresholdChanged };
                const filtered = rec.snapshots.filter(snap => {
                    const ts = snap && snap.ts;
                    const validTimestamp = ts !== null && ts !== undefined && ts !== '' && Number.isFinite(Number(ts)) && Number(ts) > 0;
                    const isDue = validTimestamp && (CONFIG.SHORT_WATCH_EXPIRE_DAY === 0 || nowTs - Number(ts) >= keepMs);
                    if (isDue) { deletedSnapshots++; return false; }
                    return true;
                });
                rec.snapshots = filtered;
                if (filtered.length === 0) return { changed: true, empty: true, thresholdChanged };
                if (filtered.length !== oldLength) {
                    const latest = filtered.reduce((a, b) => (Number(a.ts || 0) >= Number(b.ts || 0) ? a : b));
                    rec.lastTs = Number(latest.ts || rec.lastTs || 0);
                    rec.lastProgress = latest.progress || rec.lastProgress || '0%';
                }
                return { changed: filtered.length !== oldLength, empty: false, thresholdChanged };
            };

            GM_listValues().forEach(key => {
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                if (!rec) return;
                if (rec.type === 'collection') {
                    // 容器：逐 part 清理，快照清空的 part 移除；容器 parts 全空则删容器。
                    let containerChanged = false;
                    rec.parts = rec.parts.filter(part => {
                        const res = cleanEntity(part);
                        if (!res) return true;
                        if (res.changed && res.empty) { deletedRecords++; return false; }
                        if (res.changed || res.thresholdChanged) containerChanged = true;
                        return true;
                    });
                    if (rec.parts.length === 0) { RecordStore.delete(key); deletedRecords++; }
                    else if (containerChanged) RecordStore.set(key, RecordNormalizer.normalize(rec));
                    return;
                }
                const res = cleanEntity(rec);
                if (!res) return;
                if (res.changed && res.empty) { RecordStore.delete(key); deletedRecords++; }
                else if (res.changed || res.thresholdChanged) RecordStore.set(key, RecordNormalizer.normalize(rec));
            });
            return { deletedRecords, deletedSnapshots };
        },

        // 只处理已导出备份且符合过期条件的记录，并在删除前向用户确认。
        // 扫描当前可清理的“已确认备份”记录，分三类：
        // expiredExported（明确超过过期天数）、unknownTimeExported（缺少有效时间戳）、unconfirmedExpired（已过期但不在备份里，不动）。
        // 单独抽出来是为了让设置页的确认面板能先拿到真实条数，再把同一份结果交给 cleanExpireRecords 执行。
        _collectExpireCandidates() {
            const exportedMap = RecordStore._exportedMap();
            const nowTs = TimeTool.now();
            const expiredExported = [];
            const unknownTimeExported = [];
            const addCandidate = (key, episodeKey, entity) => {
                const ts = Number(entity?.lastTs);
                const candidate = { key, episodeKey, ts: Number.isFinite(ts) && ts > 0 ? ts : 0 };
                if (candidate.ts <= 0) unknownTimeExported.push(candidate);
                else if (nowTs - candidate.ts > CONFIG.EXPIRE_MS) expiredExported.push(candidate);
            };

            // 同时统计“已过期但不在任何已确认备份内”的记录：
            // 范围导出后可能只备份了部分记录，这个数字用来解释为什么有些过期记录不会被删。
            let unconfirmedExpired = 0;
            const expiredAt = ts => Number(ts) > 0 && nowTs - Number(ts) > CONFIG.EXPIRE_MS;

            GM_listValues().filter(RecordKey.isRecordKey).forEach(key => {
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                if (!rec || typeof rec !== 'object') return;
                const isExported = Object.prototype.hasOwnProperty.call(exportedMap, key);

                if (RecordKey.isSeasonKey(key) && rec.type === 'collection') {
                    rec.parts.forEach(part => {
                        const episodeKey = [part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey]
                            .map(value => String(value || '').trim().toLowerCase())
                            .find(value => RecordKey.isEpisodeKey(value)) || '';
                        // 缺少 ep 身份的旧分集不能安全地映射到删除入口，留待人工处理。
                        if (!episodeKey) return;
                        if (!isExported) {
                            if (expiredAt(part.lastTs)) unconfirmedExpired++;
                            return;
                        }
                        addCandidate(key, episodeKey, part);
                    });
                    return;
                }

                if (!isExported) {
                    if (expiredAt(rec.lastTs)) unconfirmedExpired++;
                    return;
                }
                addCandidate(key, '', rec);
            });

            return { expiredExported, unknownTimeExported, unconfirmedExpired };
        },

        // 清理过期记录。默认走“先问时间不明 → 再问一次”的原生确认；设置页已经走过三步面板时，
        // 传 { confirmed: true, includeUnknownTime } 就跳过这两次确认，避免同一件事问两遍。
        // 返回值：{ cleared: 删除条数, cancelled?: 用户取消 }，供设置页状态行显示真实结果。
        cleanExpireRecords(options = {}) {
            const plan = options.plan || this._collectExpireCandidates();
            const expiredCount = plan.expiredExported.length;
            const unknownCount = plan.unknownTimeExported.length;
            const unconfirmedExpired = plan.unconfirmedExpired;
            const backupNote = this.hasConfirmedBackup()
                ? ''
                : '\n当前还没有“已确认保存”的备份，因此不会删除任何记录；请先导出并在设置页确认保存。';

            if (expiredCount === 0 && unknownCount === 0) {
                alert(
                    `没有可清理的已备份记录。\n清理条件：已确认保存的备份，并且超过 ${CONFIG.EXPIRE_DAY} 天未更新；时间不明的记录会单独询问。番剧按分集判断。` +
                    (unconfirmedExpired > 0 ? `\n\n另有 ${unconfirmedExpired} 条已过期但不在已确认备份内，不会删除。` : '') +
                    backupNote
                );
                return { cleared: 0 };
            }

            let includeUnknownTime = false;
            if (options.confirmed) {
                includeUnknownTime = options.includeUnknownTime === true;
            } else if (unknownCount > 0) {
                includeUnknownTime = confirm(
                    `⚠ 注意：另发现 ${unknownCount} 条已备份但时间不确定的记录/分集（缺少有效时间戳，无法判断是否超过 ${CONFIG.EXPIRE_DAY} 天）。\n\n` +
                    `点击"确定"：也清理这些时间不明的记录。\n点击"取消"：保留时间不明的记录，只清理明确过期的记录。`
                );
            }
            const selected = includeUnknownTime ? [...plan.expiredExported, ...plan.unknownTimeExported] : plan.expiredExported;
            if (selected.length === 0) {
                alert('没有选择要删除的记录，时间不明的记录已保留。');
                return { cleared: 0 };
            }

            const confirmDelete = options.confirmed ? true : confirm(
                `⚠ 高风险：即将清理 ${selected.length} 条记录/分集（删除后无法恢复）：\n` +
                `- 明确超过 ${CONFIG.EXPIRE_DAY} 天且已确认备份：${expiredCount} 条\n` +
                `- 时间不明且已确认备份：${includeUnknownTime ? unknownCount : 0} 条\n\n` +
                `番剧只删除符合条件的分集；清掉某季最后一集时，该季的旧累计数据也会删除。` +
                `未在已确认备份内的记录不会删除${unconfirmedExpired > 0 ? `（当前有 ${unconfirmedExpired} 条已过期但未备份，将保留）` : ''}。确认继续？`
            );
            if (!confirmDelete) return { cleared: 0, cancelled: true };

            // 执行前重新读一次备份登记：面板停留期间可能有别的页面更新过它。
            const exportedMap = RecordStore._exportedMap();
            const touchedSeasons = new Set();
            selected.forEach(candidate => {
                if (candidate.episodeKey) {
                    RecordStore.delete(candidate.episodeKey);
                    touchedSeasons.add(candidate.key);
                } else {
                    RecordStore.delete(candidate.key);
                }
                delete exportedMap[candidate.key];
                if (candidate.episodeKey) delete exportedMap[candidate.episodeKey];
            });
            touchedSeasons.forEach(seasonKey => {
                const season = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                if (season?.type === 'collection' && season.parts.length === 0) {
                    RecordStore.deleteRaw(seasonKey);
                    delete exportedMap[seasonKey];
                }
            });
            GM_setValue(EXPORTED_RECORDS_KEY, exportedMap);
            alert(`清理完成，共处理 ${selected.length} 条记录/分集。`);
            refreshOpenHistoryLists(true);
            updateCleanupButtonLabels();
            return { cleared: selected.length };
        },

        // 将单条记录的观看次数调低，保留快照、标题、作者和进度等信息。
        // ── 单条编辑：观看次数、删除单条 ──
        async setWatchCount(key, targetCount, collectionContext = null) {
            if (!RecordKey.isRecordKey(key)) return false;
            const nextCount = Number(targetCount);
            if (!Number.isInteger(nextCount) || nextCount < 0 || nextCount > 10000) {
                alert(`请输入 0 到 ${10000} 之间的整数。`);
                return false;
            }
            const episode = RecordKey.isEpisodeKey(key) ? RecordStore.readEpisodeExact(key) : null;
            const partMatch = String(key).match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
            const storageKey = collectionContext?.containerKey || episode?.seasonKey || partMatch?.[1] || key;
            try {
                const changed = await StorageRouter.updateRecord(storageKey, data => {
                    const partKey = collectionContext?.partKey || key;
                    const target = data.type === 'collection'
                        ? RecordStore.findCollectionPart(data, partKey, collectionContext?.partNumber || Number(partMatch?.[2]))
                        : data;
                    if (!target) throw new Error('分集已不存在或身份不明确');
                    target.watchCount = nextCount;
                    return data;
                });
                if (!changed) alert('这条观看记录已不存在。');
                refreshOpenHistoryLists(true);
                return changed;
            } catch (error) {
                alert(`观看次数未完成保存：${error.message}`);
                return false;
            }
        },

        // 删除单条记录，并同步更新索引与备份标记。
        async deleteSingleRecord(key) {
            // 番剧分集保存在 ss 容器的 parts[] 中，先精确定位以取得标题。
            let title;
            if (RecordKey.isEpisodeKey(key)) {
                const episode = RecordStore.readEpisodeExact(key);
                if (!episode?.part) {
                    alert('这条观看记录已不存在。');
                    return false;
                }
                title = episode.part.title || key;
            // 5.3.0：分P键对应容器 part；纯BV键可能本身是容器。
            } else if (RecordKey.isPartKey(key)) {
                const m = String(key).match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                const bv = m[1], p = Number(m[2]);
                const container = RecordNormalizer.normalize(GM_getValue(bv, null));
                const part = container?.parts?.find(pp => pp.p === p);
                if (!part) { alert('这条观看记录已不存在。'); return false; }
                title = part.title || key;
            } else {
                if (GM_getValue(key, null) === null) {
                    alert('这条观看记录已不存在。');
                    return false;
                }
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                title = rec?.title || key;
            }
            if (!confirm(`⚠ 确定删除这条视频记录？\n${title}\n\n删除后无法恢复。`)) return false;
            try {
                await RecordStore.delete(key);
                await StorageRouter.requireCommitted(key);
                refreshOpenHistoryLists(true);
                return true;
            } catch (error) {
                alert(`记录未完成删除：${error.message}`);
                return false;
            }
        },

        // ── 导出：完整备份 / 按范围导出 / CSV ──
        // 备份分三段：prepare 构建内容、save 真正写文件、confirm 登记“可清理”。
        // 只有确认文件确实保存之后才写 EXPORTED_RECORDS_KEY；否则清理会删掉没有备份的数据。
        // 范围筛选只作用在最终合并后的记录集上：payload 格式不变，importRecords 无需改动。

        // 判断一条记录是否落在导出范围内。scope 省略或 kind='all' 表示全量。
        // 时间区间按记录（含合集各分集）的最早/最晚观看时间判断，命中区间即纳入。
        _backupScopeFilter(scope) {
            const kind = String(scope?.kind || 'all');
            const since = Number(scope?.since) > 0 ? Number(scope.since) : 0;
            const until = Number(scope?.until) > 0 ? Number(scope.until) : 0;
            const rangeOf = rec => {
                let min = Number(rec?.lastTs) || 0;
                let max = min;
                if (Array.isArray(rec?.parts)) {
                    rec.parts.forEach(part => {
                        const ts = Number(part?.lastTs) || 0;
                        if (!(ts > 0)) return;
                        min = min > 0 ? Math.min(min, ts) : ts;
                        max = Math.max(max, ts);
                    });
                }
                return { min, max };
            };
            return (key, rec) => {
                // kind='gm' 的数据源本身就只有热层（见 buildFullBackupPayload），这里不再按键筛。
                if (kind !== 'all' && kind !== 'gm') {
                    const isBangumi = RecordKey.isBangumiKey(key) || RecordKey.isEpisodeKey(key) || Number(rec?.seasonId) > 0;
                    const isLive = RecordKey.isLiveKey(key);
                    const isCollection = rec?.type === 'collection' && !RecordKey.isSeasonKey(key);
                    const isVideo = !isBangumi && !isLive && !isCollection;
                    if (kind === 'bangumi' && !isBangumi) return false;
                    if (kind === 'live' && !isLive) return false;
                    if (kind === 'collection' && !isCollection) return false;
                    if (kind === 'video' && !isVideo) return false;
                }
                if (!since && !until) return true;
                const { min, max } = rangeOf(rec);
                if (!(max > 0)) return false;
                if (since && max < since) return false;
                if (until && min > until) return false;
                return true;
            };
        },

        // 只构建备份内容，绝不持久化“已备份”标记。返回值结构与原有调用方保持兼容。
        async buildFullBackupPayload(scope = null) {
            // 只导出油猴存储时读热层原样，不经过冷库合并；其余范围仍是“冷库 + 热层”合并后的全集。
            const allRecords = scope?.kind === 'gm'
                ? await StorageRouter.readHotRecordsForBackup()
                : await StorageRouter.readAllRecordsForBackup();
            const exportedAt = Date.now();
            const nowTs = TimeTool.now();
            const exportedMap = RecordStore._exportedMap();
            const inScope = this._backupScopeFilter(scope);
            const records = {};
            for (const [key, normalized] of allRecords) {
                if (!normalized || !inScope(key, normalized)) continue;
                const ts = Number(normalized.lastTs);
                const isExpired = Number.isFinite(ts) && ts > 0 && nowTs - ts > CONFIG.EXPIRE_MS;
                records[key] = { key, data: normalized, isExpired, exportedAt };
                exportedMap[key] = exportedAt;
            }
            return {
                payload: { format: 'bvh-history-backup', version: 2, exportedAt, scope: scope || null, records },
                exportedMap,
                count: Object.keys(records).length
            };
        },

        // 热层只读收集合集容器：跨层分组时与冷库那一份合并后一起判定。
        collectHotCollectionContainers() {
            const containers = [];
            const keys = new Set();
            for (const key of GM_listValues()) {
                if (!RecordKey.isRecordKey(key)) continue;
                const raw = GM_getValue(key, null);
                const rec = RecordNormalizer.normalize(raw);
                if (!rec || rec.type !== 'collection') continue;
                const groupKey = String(rec.collectionKey || '').trim();
                if (!groupKey) continue;
                const rawAlt = typeof raw?.collectionTitle === 'string' ? raw.collectionTitle.trim() : '';
                containers.push({
                    ...rec,
                    key,
                    collectionKey: groupKey,
                    ...(rawAlt && rawAlt !== String(rec.title || '').trim() ? { altTitle: rawAlt } : {})
                });
                keys.add(key);
            }
            return { containers, keys, count: containers.length };
        },
        // 热层侧按键改标题（只在该键确实存在于热层时调用）。写前试算，没变化不写盘。
        async applyTitleToHotContainer(key, title) {
            const current = RecordNormalizer.normalize(GM_getValue(key, null));
            if (!current || current.type !== 'collection') return false;
            const probe = StorageRouter._clone(current);
            const titleChanged = applyContainerTitle(probe, title, 'official');
            const partsChanged = repairCollectionPartTitles(probe);
            if (!titleChanged && !partsChanged) return false;
            try {
                await RecordStore.updateCommitted(key, latest => {
                    if (!latest || latest.type !== 'collection') return latest;
                    applyContainerTitle(latest, title, 'official');
                    repairCollectionPartTitles(latest);
                    return latest;
                });
                return true;
            } catch (error) {
                console.warn(`${TAG} 热层容器标题对齐未完成，保留原值：${key}`, error);
                return false;
            }
        },
        // 生成待保存的备份：内容、文件名、体积都算好，但不写任何存储键。
        // 文件名单独抽出来，因为系统保存对话框必须在点击瞬间先拿到文件名。
        _backupFileName(scope = null) {
            const stamp = new Date().toISOString().slice(0, 10);
            const scopeSuffix = scope && scope.kind && scope.kind !== 'all' ? `_${scope.kind}` : '';
            return `bvh_history_backup_${stamp}${scopeSuffix}.json`;
        },

        async prepareFullBackup(scope = null) {
            let backup;
            try {
                backup = await this.buildFullBackupPayload(scope);
            } catch (error) {
                throw new Error(reportError('E2006', error.message, { where: 'prepareFullBackup' }));
            }
            if (!backup.count) {
                const reason = scope?.kind === 'gm'
                    ? '油猴存储里没有记录：它们可能已全部归档进冷库，或当前已切到 DB 主存模式'
                    : '所选范围内没有可导出的记录';
                throw new Error(reportError('E1003', reason, { where: 'prepareFullBackup' }));
            }
            const json = JSON.stringify(backup.payload, null, 2);
            const prep = {
                payload: backup.payload,
                exportedMap: backup.exportedMap,
                count: backup.count,
                exportedAt: backup.payload.exportedAt,
                json,
                filename: this._backupFileName(scope),
                bytes: new Blob([json]).size,
                scope: scope || null,
                preparedAt: Date.now()
            };
            StorageApi._pendingBackup = prep;
            return prep;
        },

        // 在脚本沙箱里 window 可能是包装过的对象，直接 window.showSaveFilePicker(...) 会报
        // “Illegal invocation”（原生方法拿到的 this 不是真正的 Window）。
        // 这里按“真实窗口优先”的顺序找函数，始终用正确的接收者调用。
        _nativeWindowMethod(name) {
            const receivers = [];
            try { if (typeof unsafeWindow !== 'undefined' && unsafeWindow) receivers.push(unsafeWindow); } catch (error) { /* 没有 unsafeWindow 就跳过 */ }
            try { if (typeof window !== 'undefined' && window) receivers.push(window); } catch (error) { /* 没有 window 就跳过 */ }
            try { if (typeof globalThis !== 'undefined' && globalThis && globalThis !== receivers[receivers.length - 1]) receivers.push(globalThis); } catch (error) { /* 忽略 */ }
            for (const receiver of receivers) {
                try {
                    const fn = receiver && receiver[name];
                    if (typeof fn === 'function') return { fn, receiver };
                } catch (error) { /* 读属性本身可能抛，换下一个 */ }
            }
            return null;
        },

        _nativeSaveFilePicker() {
            return this._nativeWindowMethod('showSaveFilePicker');
        },

        _nativeDirectoryPicker() {
            return this._nativeWindowMethod('showDirectoryPicker');
        },

        // 打开系统保存对话框。环境本身不提供时抛 NotSupportedError，由调用方降级。
        async _openSavePicker(options) {
            const native = this._nativeSaveFilePicker();
            if (!native) throw Object.assign(new Error('当前环境不提供系统保存对话框'), { name: 'NotSupportedError' });
            try {
                return await native.fn.call(native.receiver, options);
            } catch (error) {
                // 沙箱代理仍可能让原生方法拒绝 this：换成无接收者调用再试一次。
                if (!/Illegal invocation/i.test(String(error && error.message))) throw error;
                return await native.fn(options);
            }
        },

        // 这类错误说明“这个环境用不了系统保存对话框”，属于能力缺失而非保存失败，
        // 只记调试信息、不写进运行日志，避免把降级过程当成错误刷屏。
        _isPickerUnavailable(error) {
            const name = String(error && error.name || '');
            const message = String(error && error.message || '');
            return name === 'NotSupportedError' || /Illegal invocation|not a function|undefined is not/i.test(message);
        },

        // 读一次记住的目录并尝试拿到写权限。requestPermission 必须在点击手势内调用，
        // 否则 Chrome 会静默拒绝，所以只能在 requestBackupTarget / 设置按钮里走这条路。
        async _resolveDefaultBackupDir(requestPermission = false) {
            const handle = await BackupDirStore.read();
            if (!handle) return null;
            if (await this.ensureDirPermission(handle, requestPermission)) return handle;
            return null;
        },

        async ensureDirPermission(handle, request = false) {
            const options = { mode: 'readwrite' };
            try {
                if (typeof handle.queryPermission === 'function') {
                    const state = await handle.queryPermission(options);
                    if (state === 'granted') return true;
                    if (!request) return false;
                } else if (!request) {
                    // 没有查询接口又没授权：当作没权限，交给调用方降级。
                    return false;
                }
                if (typeof handle.requestPermission === 'function') {
                    return (await handle.requestPermission(options)) === 'granted';
                }
                return false;
            } catch (error) {
                console.debug('[BVH] 默认目录权限检查失败：', error && error.message);
                return false;
            }
        },

        // 设定/清除默认保存目录。目录句柄只在 IndexedDB 里留一份，不进任何存储键。
        async pickDefaultBackupDir() {
            const native = this._nativeDirectoryPicker();
            if (!native) throw new Error(reportError('E2011', '当前浏览器不支持选择目录（需要 File System Access API）', { where: 'pickDefaultBackupDir' }));
            let handle;
            try { handle = await native.fn.call(native.receiver, { id: 'bvh-backup-dir' }); }
            catch (error) {
                if (error?.name === 'AbortError') return null;
                throw new Error(reportError('E2011', error?.message || String(error), { where: 'pickDefaultBackupDir' }));
            }
            if (!handle) return null;
            if (!await this.ensureDirPermission(handle, true)) throw new Error(reportError('E2012', handle.name || '', { where: 'pickDefaultBackupDir' }));
            await BackupDirStore.write(handle);
            return handle;
        },

        async clearDefaultBackupDir() {
            await BackupDirStore.clear();
            return true;
        },

        // 给界面用的一句话状态：是否设置了目录、目录名、权限是否仍然有效。
        async readDefaultBackupDirInfo() {
            const handle = await BackupDirStore.read();
            if (!handle) return { configured: false, name: '', granted: false };
            const granted = await this.ensureDirPermission(handle, false);
            return { configured: true, name: String(handle.name || ''), granted };
        },

        // 直接写进已授权的目录：createWritable + close() 完成才算落盘，与系统保存对话框同一判定标准。
        async _writeBackupIntoDir(dirHandle, prep) {
            const fileHandle = await dirHandle.getFileHandle(prep.filename, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(new Blob([prep.json], { type: 'application/json;charset=utf-8' }));
            await writable.close();
            return { ok: true, method: 'default_dir', fileName: prep.filename, dirName: String(dirHandle.name || '') };
        },

        // 决定这次保存落到哪里：有默认目录就直接授权并静默写入，没有才弹系统保存对话框。
        // cancelled 只代表用户在对话框里主动取消；拿不到任何目标时返回空目标，由保存档位继续降级。
        async requestBackupTarget(filename) {
            const dir = await this._resolveDefaultBackupDir(true);
            if (dir) return { dir, handle: null, cancelled: false, viaDefaultDir: true };
            const pick = await this.requestBackupHandle(filename);
            return { dir: null, handle: pick.handle, cancelled: pick.cancelled, viaDefaultDir: false };
        },

        // 在用户手势内立即请求系统保存句柄。拿不到就返回 null，由调用方降级为普通下载。
        // cancelled=true 表示用户主动取消，此时不应再走下载兜底。
        async requestBackupHandle(filename) {
            if (location.protocol !== 'https:' || !this._nativeSaveFilePicker()) return { handle: null, cancelled: false };
            try {
                const handle = await this._openSavePicker({
                    suggestedName: filename,
                    types: [{ description: '观看记录 JSON 备份', accept: { 'application/json': ['.json'] } }]
                });
                return { handle, cancelled: false };
            } catch (error) {
                if (error?.name === 'AbortError') return { handle: null, cancelled: true };
                if (this._isPickerUnavailable(error)) console.debug('[BVH] 系统保存对话框不可用，改用下一档：', error && error.message);
                else reportError('E2005', error?.message || String(error), { where: 'requestBackupHandle', silent: true });
                return { handle: null, cancelled: false };
            }
        },

        // 真正保存备份。传入已打开的句柄时直接写入并等待 close() 完成；
        // 否则按能力逐档降级：系统保存对话框 → GM_download → 普通下载。
        // 返回 ok=true 只代表“已确认落盘”，pending=true 代表“文件已交出去但没确认”。
        // options.pickerTried=true 表示调用方刚试过保存对话框，这里不再重复弹第二个。
        async saveBackupVerified(prep, preHandle = null, options = {}) {
            if (!prep) return { ok: false, method: 'none', pending: false, code: 'E2006', message: '没有待保存的备份内容' };
            // 已记住的默认目录：一次授权后静默写入，既不弹对话框也不产生下载条目，
            // 但仍然以 createWritable().close() 完成为唯一成功判据。
            if (options.dir) {
                try { return await this._writeBackupIntoDir(options.dir, prep); }
                catch (error) {
                    reportError('E2010', error?.message || String(error), { where: 'writeBackupIntoDir', silent: true });
                }
            }
            const writeWithHandle = async handle => {
                const writable = await handle.createWritable();
                await writable.write(new Blob([prep.json], { type: 'application/json;charset=utf-8' }));
                // close() resolve 才代表数据真正落盘；此前任何异常都视为未保存。
                await writable.close();
                prep.filename = handle.name || prep.filename;
                return { ok: true, method: 'picker', fileName: prep.filename };
            };
            if (preHandle) {
                try { return await writeWithHandle(preHandle); }
                catch (error) { reportError('E2005', error?.message || String(error), { where: 'saveBackupVerified', silent: true }); }
            }
            if (!preHandle && !options.pickerTried) {
                try {
                    const handle = await this._openSavePicker({
                        suggestedName: prep.filename,
                        types: [{ description: '观看记录 JSON 备份', accept: { 'application/json': ['.json'] } }]
                    });
                    return await writeWithHandle(handle);
                } catch (error) {
                    if (error?.name === 'AbortError') {
                        return { ok: false, method: 'picker', pending: false, code: 'E2003', message: '已取消保存，备份未生成，本次不登记为已备份' };
                    }
                    // 缺少用户手势、权限被拒、无此 API 等情况继续降级。
                    if (this._isPickerUnavailable(error)) console.debug('[BVH] 系统保存对话框不可用，改用下一档：', error && error.message);
                    else reportError('E2005', error?.message || String(error), { where: 'saveBackupVerified', silent: true });
                }
            }
            // GM_download 档：下载完成的 onload 回调才是“已保存”的证据；
            // 浏览器首次会弹一次“允许下载”确认，那就是用户本人对这次保存的授权。
            const gmResult = await this._gmDownloadBackup(prep);
            if (gmResult) return gmResult;
            const blob = new Blob([prep.json], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = prep.filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            return {
                ok: false,
                method: 'download',
                pending: true,
                fileName: prep.filename,
                code: 'E2004',
                message: '文件已生成并交给浏览器下载，但脚本无法确认它是否真的保存成功'
            };
        },

        // GM_download 档：能真正判定保存结果，代价是需要 @grant GM_download。
        // 返回 null 表示这一档不可用或下载失败，调用方继续降级为普通下载；
        // 返回对象则一定是终态（成功、超时或拦截），不再产生第二个文件。
        async _gmDownloadBackup(prep) {
            if (typeof GM_download !== 'function') return null;
            // data: URL 而不是 blob: URL：GM_download 在内置下载器里解析 blob: 不稳定，data: 各管理器都能取到。
            const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(prep.json);
            return await new Promise(resolve => {
                let settled = false;
                let timer = 0;
                const settle = result => {
                    if (settled) return;
                    settled = true;
                    if (timer) clearTimeout(timer);
                    resolve(result);
                };
                // 用户没点“允许下载”时 onload/onerror 都不会来，必须自己收口，否则设置页会一直卡在忙碌状态。
                timer = setTimeout(() => settle({
                    ok: false, method: 'gm_download', pending: false, code: 'E2007',
                    message: '等待下载结果超时（可能是没有点“允许下载”），无法确认文件是否保存'
                }), 90 * 1000);
                try {
                    GM_download({
                        url: dataUrl,
                        name: prep.filename,
                        saveAs: false,
                        onload: () => settle({ ok: true, method: 'gm_download', fileName: prep.filename }),
                        onerror: error => {
                            reportError('E2008', String(error?.error || error?.details || error?.message || error), { where: 'gmDownloadBackup', silent: true });
                            settle(null);
                        },
                        ontimeout: () => {
                            reportError('E2007', 'GM_download 报告超时', { where: 'gmDownloadBackup', silent: true });
                            settle(null);
                        }
                    });
                } catch (error) {
                    reportError('E2008', error?.message || String(error), { where: 'gmDownloadBackup', silent: true });
                    settle(null);
                }
            });
        },

        // 只有确认保存成功才登记“可清理”。登记前逐键比对当前值：
        // prepare 之后被改动过的记录不能算进这份备份，否则新值会被误标为已备份。
        confirmBackup(prep, method = 'download') {
            if (!prep) return { ok: false, marked: 0, stale: 0 };
            const map = RecordStore._exportedMap();
            let marked = 0;
            let stale = 0;
            Object.values(prep.payload?.records || {}).forEach(item => {
                const key = item?.key;
                if (!key) return;
                const raw = StorageRouter.getValue(key, null);
                const current = raw === null || raw === undefined ? null : RecordNormalizer.normalize(raw);
                if (!current || JSON.stringify(current) !== JSON.stringify(item.data)) { stale++; return; }
                map[key] = prep.exportedAt;
                marked++;
            });
            GM_setValue(EXPORTED_RECORDS_KEY, map);
            GM_setValue(BACKUP_CONFIRM_KEY, {
                ts: Date.now(),
                name: prep.filename,
                count: marked,
                stale,
                method,
                scope: prep.scope || null,
                exportedAt: prep.exportedAt
            });
            StorageApi._pendingBackup = null;
            refreshOpenHistoryLists();
            updateCleanupButtonLabels();
            return { ok: true, marked, stale };
        },

        // 设置页用它确认“本次会话已生成但还没确认保存”的备份。
        confirmPendingBackup(method = 'download') {
            const prep = StorageApi._pendingBackup;
            if (!prep) return { ok: false, marked: 0, stale: 0, reason: '本次会话没有待确认的备份，请重新导出' };
            return this.confirmBackup(prep, method);
        },

        cancelPendingBackup() {
            StorageApi._pendingBackup = null;
            return { ok: true };
        },

        // 是否存在“已确认保存且仍有效”的备份：迁移等破坏性操作的前置条件。
        hasConfirmedBackup() {
            const meta = GM_getValue(BACKUP_CONFIRM_KEY, null);
            return !!meta && Object.keys(RecordStore._exportedMap()).length > 0;
        },

        readConfirmedBackup() {
            return GM_getValue(BACKUP_CONFIRM_KEY, null);
        },

        // 本地完整备份读取 GM、全部 IndexedDB 冷库及待处理队列；任何冷库读取失败都不生成部分文件。
        // 一键导出：构建 → 保存 → 仅当确认成功才登记。返回 true 表示“已登记为已备份”。
        // 历史页与设置页都可能有这个入口：加一道重入锁，按住回车连点也不会生成两份文件。
        async exportAllRecords(scope = null) {
            if (StorageApi._exportingBackup) return false;
            StorageApi._exportingBackup = true;
            try {
                return await this._exportAllRecordsOnce(scope);
            } finally {
                StorageApi._exportingBackup = false;
            }
        },

        async _exportAllRecordsOnce(scope = null) {
            // 目标必须在点击手势里确定：有默认目录就直接拿授权，否则同步弹出系统保存对话框。
            const target = await this.requestBackupTarget(this._backupFileName(scope));
            if (target.cancelled) {
                alert('已取消保存：本次没有生成备份，也没有登记为已备份，不会删除任何记录。');
                return false;
            }
            let prep;
            try {
                prep = await this.prepareFullBackup(scope);
            } catch (error) {
                alert(`完整备份失败，未生成文件，也未删除任何记录。\n${error.message}`);
                return false;
            }
            const save = await this.saveBackupVerified(prep, target.handle, { dir: target.dir, pickerTried: true });
            if (!save.ok) {
                alert(
                    `${save.message}。\n共 ${prep.count} 条记录，文件 ${prep.filename}（${ByteTool.format(prep.bytes)}）。\n\n` +
                    `确认方式：打开设置 → 数据导入导出 → 点击“确认已保存”。未确认前不会登记为已备份，清理也不会删除任何记录。`
                );
                return false;
            }
            const result = this.confirmBackup(prep, save.method);
            alert(
                `备份已保存并登记：${prep.filename}（${ByteTool.format(prep.bytes)}，${result.marked} 条）。\n` +
                (result.stale ? `另有 ${result.stale} 条在生成备份后被改动，未登记为已备份。\n` : '') +
                `源记录仍保留在原存储中；超过 ${CONFIG.EXPIRE_DAY} 天或时间不明的记录显示“可清理”。`
            );
            return true;
        },

        // 归并单集(ep)到整季(ss)：
        //snapshotKey 用"分钟+进度"而非精确 ts——
        // 官方历史卡片只有分钟精度，用精确 ts 永远匹配不上播放页秒级快照，
        // 导致 watchCount 被重复累加。
        async mergeEpIntoSeason(options = {}) {
            const silent = options && options.silent === true;
            const epKeys = GM_listValues().filter(k => RecordKey.isEpisodeKey(k));
            if (!epKeys.length) {
                if (!silent) alert('没有单集(ep)记录需要归并。');
                return { merged: [], skipped: [] };
            }
            if (!silent && !confirm('⚠ 注意：将把单集(ep)记录的快照合并进对应整季(ss)记录，并删除 ep 记录。确认继续？')) {
                return { merged: [], skipped: [], cancelled: true };
            }

            const ssCandidates = GM_listValues()
            .filter(k => RecordKey.isSeasonKey(k))
            .map(k => ({ key: k, rec: RecordNormalizer.normalize(GM_getValue(k)) }));
            const merged = [];
            const skipped = [];

            for (const epKey of epKeys) await (async () => {
                const original = GM_getValue(epKey, null);
                const rawEpRec = RecordNormalizer.normalize(original);
                if (!rawEpRec) {
                    skipped.push(epKey);
                    return;
                }
                // 旧版本可能把 ep 键错误保存成 collection，真实观看事实在 data.parts[]，
                // 必须先提取与 epKey 精确匹配的分集；只有单分集旧容器才允许安全兜底。
                let epRec = rawEpRec;
                if (rawEpRec.type === 'collection' && Array.isArray(rawEpRec.parts)) {
                    // 多分集旧容器不能在只迁移其中一集后整条删除；保留原键并报告跳过，防止误删其他集。
                    if (rawEpRec.parts.length > 1) {
                        skipped.push(epKey);
                        return;
                    }
                    const sourcePart = rawEpRec.parts.find(part =>
                        String(part.bv || part.epKey || '').toLowerCase() === String(epKey).toLowerCase()
                    ) || (rawEpRec.parts.length === 1 ? rawEpRec.parts[0] : null);
                    if (!sourcePart) {
                        skipped.push(epKey);
                        return;
                    }
                    epRec = {
                        ...rawEpRec,
                        ...sourcePart,
                        key: epKey,
                        title: sourcePart.title || rawEpRec.title || '',
                        mediaType: rawEpRec.mediaType || sourcePart.mediaType || '番剧',
                        seasonId: Number(sourcePart.seasonId) || Number(rawEpRec.seasonId) || 0,
                        collectionTitle: rawEpRec.title || rawEpRec.collectionTitle || '',
                        collectionKey: rawEpRec.collectionKey || sourcePart.collectionKey || ''
                    };
                }
                const hasViewingFacts = (Array.isArray(epRec.snapshots) && epRec.snapshots.length > 0)
                    || Number(epRec.watchCount) > 0 || Number(epRec.lastTs) > 0
                    || epRec.officialHistorySeen === true || epRec.hasReachedWatchThreshold === true;
                if (!hasViewingFacts) {
                    skipped.push(epKey);
                    return;
                }

                let target = null;
                if (epRec.seasonId) {
                    target = ssCandidates.find(s => String(s.key).toLowerCase() === `ss${epRec.seasonId}`) || null;
                }
                // 精确 ep 身份已存在于某个 ss.parts[] 时，它比标题猜测更可靠。
                if (!target) {
                    target = ssCandidates.find(s => s.rec?.type === 'collection' && Array.isArray(s.rec.parts)
                        && s.rec.parts.some(part => String(part.bv || part.epKey || '').toLowerCase() === String(epKey).toLowerCase())) || null;
                }
                if (!target) {
                    const seriesTitle = String(epRec.collectionTitle || rawEpRec.title || '').replace(/-.*$/, '').trim();
                    // 标题只作最后兜底，而且必须唯一匹配；相似标题可能对应不同季，不能随便归并到第一条。
                    const titleMatches = ssCandidates.filter(s => {
                        const t = String(s.rec?.title || '').trim();
                        return t && seriesTitle && (seriesTitle === t || seriesTitle.startsWith(t) || t.startsWith(seriesTitle));
                    });
                    if (titleMatches.length === 1) target = titleMatches[0];
                }
                if (!target) {
                    skipped.push(epKey);
                    return;
                }

                const existingTarget = RecordNormalizer.normalize(GM_getValue(target.key));
                // 无论 ss 旧记录是 collection 还是早期扁平格式，都统一经分集归并入口写入 parts[]。
                // _mergeEpisodeIntoSeason 会把旧 ss 自身累计数据保存在 legacyAggregate，避免误分配给某一集。
                const migrated = RecordStore._mergeEpisodeIntoSeason(target.key, epKey, epRec, {
                    seasonId: epRec.seasonId || Number(String(target.key).replace(/^ss/i, '')),
                    partTitle: epRec.partTitle || epRec.title || '',
                    partNumber: Number(epRec.p) || Number(epRec.partNumber)
                        || Number((String(epRec.partTitle || epRec.title || '').match(/第\s*(\d+)\s*集/) || [])[1])
                        || (Array.isArray(existingTarget?.parts) ? existingTarget.parts.length + 1 : 1),
                    containerTitle: existingTarget?.title || epRec.collectionTitle || ''
                });
                if (!migrated || migrated.type !== 'collection' || !Array.isArray(migrated.parts)) {
                    // 无法形成标准 ss 容器时不删除源 ep，保证观看事实仍可恢复。
                    skipped.push(epKey);
                    return;
                }
                try {
                    await RecordStore.setCommitted(target.key, migrated);
                    await RecordStore.deleteRawCommitted(epKey, JSON.stringify(original));
                    merged.push(`${epKey} → ${target.key}`);
                } catch (error) {
                    skipped.push(epKey);
                    console.error(`${TAG} 分集归并未完成，未删除的源键保留：${epKey}`, error);
                }
            })();

            if (silent) {
                if (merged.length) {
                    console.log(`[Bilibili History] 自动归并单集(ep)到整季(ss)：${merged.length} 条`, merged);
                }
            } else {
                alert(
                    `归并完成。\n已归并：${merged.length} 条\n` +
                    `${merged.length ? '· ' + merged.join('\n· ') : ''}\n` +
                    `跳过（找不到对应整季）：${skipped.length} 条` +
                    `${skipped.length ? '\n· ' + skipped.join('\n· ') : ''}`
                );
            }
            refreshOpenHistoryLists();
            return { merged, skipped };
        },

        // 把记录及其快照整理成 CSV 行，格式化时间和播放位置后触发下载。
        // 热层 CSV 与“全部记录”CSV 共用这一套列与格式，差别只在传入的记录集。
        _exportCSV(entries, label, fileSuffix = '') {
            const nowTs = TimeTool.now();
            const exportedAt = new Date().toLocaleString('sv-SE');

            const formatTimestamp = value => {
                if (value === null || value === undefined || value === '') return '';
                const n = Number(value);
                if (!Number.isFinite(n) || n <= 0) return '';
                const ms = n > 1e11 ? n : n * 1000;
                const d = new Date(ms);
                return Number.isNaN(d.getTime())
                    ? String(value)
                : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
            };
            const formatSeconds = value => {
                if (value === null || value === undefined || value === '') return '';
                const n = Number(value);
                if (!Number.isFinite(n) || n < 0) return String(value);
                const total = Math.floor(n);
                const h = Math.floor(total / 3600);
                const m = Math.floor((total % 3600) / 60);
                const sec = total % 60;
                return h > 0
                    ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
                : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
            };
            const csvCell = value => {
                const text = value === null || value === undefined ? '' : String(value);
                return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
            };

            const rows = [CSV_COLUMNS.map(h => csvCell(h[1])).join(',')];
            let recordCount = 0;

            const records = [];
            entries.forEach((normalized, key) => {
                if (!normalized) return;
                if (normalized.type === 'collection' && Array.isArray(normalized.parts)) {
                    // 可读 CSV 按分集展开合集容器；不能把容器本身当成普通视频，否则 watchCount/snapshots 会变成 0/空。
                    normalized.parts.forEach(part => {
                        const p = Math.max(1, Number(part.p) || 1);
                        const bv = String(part.bv || (/^BV/i.test(key) ? key : '')).trim();
                        // CSV 只对真正的 BV 多 P 容器输出 ?p=N，其他合集按原始 BV/ep 键导出。
                        const isBvMultiPartContainer = /^BV[a-zA-Z0-9]+$/i.test(String(key))
                            && /^BV[a-zA-Z0-9]+$/i.test(bv)
                            && bv.toUpperCase() === String(key).toUpperCase();
                        const partKey = part.epKey ? String(part.epKey) : (bv ? (String(bv).includes('?p=') ? bv : `${bv}${isBvMultiPartContainer && p > 1 ? `?p=${p}` : ''}`) : `${key}#part-${p}`);
                        records.push({
                            key: partKey,
                            normalized: {
                                title: part.title || '', authorName: normalized.authorName || '',
                                mediaType: normalized.mediaType || '视频', mediaTags: [], mediaSubtitle: part.smallCollectionTitle || '',
                                mediaTid: Number(part.mediaTid) || Number(normalized.mediaTid) || 0,
                                collectionTitle: normalized.title || '', smallCollectionTitle: part.smallCollectionTitle || '',
                                collectionKey: normalized.collectionKey || key, partNumber: p,
                                partTotal: part.partTotal || normalized.parts.length,
                                lastTs: Number(part.lastTs) || 0, lastProgress: part.lastProgress || '0%',
                                watchCount: Number(part.watchCount) || 0, snapshots: Array.isArray(part.snapshots) ? part.snapshots : [],
                                hasReachedWatchThreshold: part.hasReachedWatchThreshold === true
                            }
                        });
                    });
                    if (normalized.legacyAggregate && typeof normalized.legacyAggregate === 'object') {
                        const legacy = normalized.legacyAggregate;
                        records.push({ key: `${key}#legacy`, normalized: { title: legacy.title || normalized.title || '', authorName: normalized.authorName || '', mediaType: normalized.mediaType || '番剧', mediaTags: [], mediaSubtitle: '', collectionTitle: normalized.title || '', collectionKey: normalized.collectionKey || key, lastTs: Number(legacy.lastTs) || 0, lastProgress: legacy.lastProgress || '0%', watchCount: Number(legacy.watchCount) || 0, snapshots: Array.isArray(legacy.snapshots) ? legacy.snapshots : [], hasReachedWatchThreshold: legacy.hasReachedWatchThreshold === true } });
                    }
                    // 空合集仍导出容器信息，避免仅含元数据的合集在 CSV 中彻底消失。
                    if (!normalized.parts.length && !normalized.legacyAggregate) records.push({ key, normalized: { ...normalized, title: normalized.title || '', watchCount: 0, lastTs: 0, lastProgress: '0%', snapshots: [], collectionTitle: normalized.title || '', collectionKey: normalized.collectionKey || key } });
                    return;
                }
                records.push({ key, normalized });
            });
            records.sort((a, b) => {
                const countDiff = Number(b.normalized.watchCount || 0) - Number(a.normalized.watchCount || 0);
                return countDiff || Number(b.normalized.lastTs || 0) - Number(a.normalized.lastTs || 0);
            });

            records.forEach(({ key, normalized }) => {
                recordCount++;
                const ts = Number(normalized.lastTs) || 0;
                const base = {
                    bv_key: key,
                    title: normalized.title || '',
                    author_name: normalized.authorName || '',
                    media_type: normalized.mediaType || '视频',
                    media_tid: Number(normalized.mediaTid) > 0 ? Number(normalized.mediaTid) : '',
                    media_subtitle: normalized.mediaSubtitle || '',
                    collection_title: normalized.collectionTitle || '',
                    small_collection_title: normalized.smallCollectionTitle || '',
                    collection_key: normalized.collectionKey || '',
                    part_number: normalized.partNumber || '',
                    part_total: normalized.partTotal || '',
                    is_expired: ts > 0 && nowTs - ts > CONFIG.EXPIRE_MS ? '是' : '否',
                    last_ts: formatTimestamp(ts),
                    last_progress: normalized.lastProgress || '',
                    watch_count: normalized.watchCount || 0,
                    has_reached_watch_threshold: normalized.hasReachedWatchThreshold ? '是' : '否',
                    file_format: 'bvh-history-csv',
                    file_version: 1,
                    exported_at: exportedAt
                };

                const snapshots = Array.isArray(normalized.snapshots) ? normalized.snapshots.slice() : [];
                snapshots.sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0));
                const rowSnapshots = snapshots.length ? snapshots : [null];

                rowSnapshots.forEach(snap => {
                    const row = {
                        ...base,
                        snapshot_ts: snap ? formatTimestamp(snap.ts) : '',
                        snapshot_pos: snap ? formatSeconds(snap.pos) : '',
                        snapshot_progress: snap ? (snap.progress || '') : '',
                        snapshot_watch_time: snap ? (snap.watchTimeStr || '') : '',
                        snapshot_completed: snap ? (snap.completed === true ? '是' : '') : '',
                        snapshot_author: snap ? (normalized.authorName || '') : ''
                    };
                    rows.push(CSV_COLUMNS.map(([keyName]) => csvCell(row[keyName])).join(','));
                });
            });

            const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `bvh_history_readable${fileSuffix}_${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            alert(`CSV 导出完成。\n来源：${label}\n视频记录：${recordCount} 条\n导出行数（按快照展开）：${rows.length - 1} 行\n此 CSV 仅用于查看和分析，不会被登记为可清理的 JSON 备份。`);
        },

        // 只导出热层（油猴存储）里的记录；DB 主存模式下热层即当前库，结果等价全量。
        exportCSVRecords() {
            const hot = new Map();
            GM_listValues().filter(RecordKey.isRecordKey).forEach(key => {
                const normalized = RecordNormalizer.normalize(GM_getValue(key));
                if (normalized) hot.set(key, normalized);
            });
            return this._exportCSV(hot, '油猴热层记录', '');
        },

        // 导出全部记录：热层与所有冷库合并后再展开，已归档的记录也会出现在 CSV 里。
        // 与完整备份同源（readAllRecordsForBackup），但不登记任何“已备份”标记。
        async exportAllCSVRecords() {
            let entries;
            try {
                entries = await StorageRouter.readAllRecordsForBackup();
            } catch (error) {
                throw new Error(reportError('E2001', error.message || String(error), { where: 'exportAllCSVRecords' }));
            }
            if (!entries || !entries.size) throw new Error(reportError('E1003', '当前没有任何记录可导出', { where: 'exportAllCSVRecords' }));
            return this._exportCSV(entries, '全部记录（热层 + 冷库）', '_all');
        },

        // 读取 JSON 备份，校验并归一化数据，再按记录键合并或写入本地存储。
        // ── 导入：JSON 导入与同键合并 ──
        importRecords() {
            if (!confirm('⚠ 注意：导入番剧时会按 ss 季和 ep 分集身份合并；无法确认归属的分集会跳过。建议先导出当前数据作为备份，确认继续导入？')) return;

            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,application/json';
            input.onchange = e => {
                const file = e.target.files && e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = async evt => {
                    try {
                        const rawText = String(evt.target.result || '');
                        let rawData;
                        try {
                            rawData = JSON.parse(rawText);
                        } catch (parseError) {
                            let txt = rawText;
                            txt = txt.replace(/'([a-zA-Z0-9_]+)'(\s*:)/g, '"$1"$2');
                            txt = txt.replace(/:\s*'([^']*?)'(?=\s*[,}\]])/g, ':"$1"');
                            txt = txt.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
                            rawData = JSON.parse(txt);
                        }
                        if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
                            throw new Error('备份顶层必须是 JSON 对象。');
                        }

                        const sourceRecords = ['bvh-history-backup', 'bvh-cold-backup'].includes(rawData.format) && rawData.records && typeof rawData.records === 'object'
                        ? rawData.records : rawData;
                        const exportedMap = RecordStore._exportedMap();
                        let importCnt = 0;
                        let skipCnt = 0;
                        const errors = [];
                        const partHasEpisode = (part, episodeKey) => [part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey]
                            .some(value => String(value || '').trim().toLowerCase() === episodeKey);
                        // 只根据明确的合集归属分组；仅标题相同或“第 1 集”不足以推断是同一合集。
                        const flatGroups = new Map();
                        for (const sourceKey of Object.keys(sourceRecords)) {
                            const entry = sourceRecords[sourceKey];
                            const key = RecordKey.isRecordKey(sourceKey) ? sourceKey : (RecordKey.isRecordKey(entry?.key) ? entry.key : '');
                            if (!collectionPartIdentity(key) || RecordKey.isSeasonKey(key) || RecordKey.isEpisodeKey(key)) continue;
                            const raw = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'data') ? entry.data : entry;
                            const record = RecordNormalizer.normalize(raw);
                            if (!record || record.type === 'collection' || Number(record.seasonId) > 0) continue;
                            const collectionKey = String(record.collectionKey || '').trim();
                            const collectionTitle = String(record.collectionTitle || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                            const authorName = String(record.authorName || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                            const explicitParts = Number(record.partTotal) > 1 || Number(record.partNumber) > 1
                                || Number(record.collectionOrder) > 0 || !!String(record.smallCollectionTitle || '').trim();
                            const groupKey = collectionKey ? `key:${collectionKey}`
                                : (collectionTitle && authorName && explicitParts ? `title:${collectionTitle}|author:${authorName}` : '');
                            if (!groupKey) continue;
                            if (!flatGroups.has(groupKey)) flatGroups.set(groupKey, []);
                            flatGroups.get(groupKey).push({ key, record });
                        }
                        const groupedFlatRecords = new Map();
                        const groupedFlatKeys = new Set();
                        for (const [groupKey, members] of flatGroups) {
                            if (members.length < 2) continue;
                            const ids = members.map(({ key, record }) => collectionPartIdentity(key, record));
                            if (ids.some(id => !id) || new Set(ids).size !== ids.length) continue;
                            const stableKey = groupKey.startsWith('key:') ? groupKey.slice(4) : '';
                            const identityTitle = groupKey.startsWith('title:') ? groupKey.slice(6).split('|author:')[0] : '';
                            const identityAuthor = groupKey.startsWith('title:') ? groupKey.split('|author:')[1] || '' : '';
                            const existingContainers = GM_listValues().filter(key => {
                                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                                if (rec?.type !== 'collection' || RecordKey.isSeasonKey(key)) return false;
                                const localKey = String(rec.collectionKey || '').trim();
                                if (stableKey) return localKey === stableKey;
                                const localTitle = String(rec.title || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                                const localAuthor = String(rec.authorName || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                                return localTitle === identityTitle && localAuthor === identityAuthor;
                            });
                            if (existingContainers.length > 1) continue;
                            const targetKey = existingContainers[0] || members.map(member => member.key)
                                .filter(RecordKey.isPlainBvKey).sort((a, b) => a.localeCompare(b))[0];
                            if (!targetKey || groupedFlatRecords.has(targetKey)) continue;
                            const current = RecordNormalizer.normalize(GM_getValue(targetKey, null));
                            const containerGroupKey = stableKey || `import:${groupKey}`;
                            if (current?.type === 'collection' && current.collectionKey && stableKey && current.collectionKey !== stableKey) continue;
                            if (current && current.type !== 'collection' && current.collectionKey && current.collectionKey !== stableKey) continue;
                            let container = current?.type === 'collection' ? current : {
                                type: 'collection', key: targetKey, title: '', authorName: '', mediaType: '视频',
                                collectionKey: containerGroupKey, parts: [], schemaVersion: 4
                            };
                            if (current?.type === 'collection' && !container.collectionKey) container.collectionKey = containerGroupKey;
                            const memberCollectionTitle = members.find(member => member.record.collectionTitle)?.record.collectionTitle || '';
                            if (memberCollectionTitle) applyContainerTitle(container, memberCollectionTitle, 'collection');
                            if (!container.authorName) container.authorName = members.find(member => member.record.authorName)?.record.authorName || '';
                            const originalValues = new Map();
                            let safe = true;
                            for (const member of members) {
                                const previous = GM_getValue(member.key, null);
                                const prior = RecordNormalizer.normalize(previous);
                                if (prior?.type === 'collection' && member.key !== targetKey) { safe = false; break; }
                                if (prior?.type !== 'collection' && prior?.collectionKey && prior.collectionKey !== stableKey) { safe = false; break; }
                                if (previous !== null && prior?.type !== 'collection') originalValues.set(member.key, JSON.stringify(previous));
                                const identity = collectionPartIdentity(member.key, member.record);
                                const page = Number(identity.match(/\?p=(\d+)$/)?.[1]) || 1;
                                const part = { ...member.record, p: page,
                                    bv: `${member.key.split('?')[0]}${page > 1 ? `?p=${page}` : ''}`,
                                    title: member.record.partTitle || member.record.title || '' };
                                // 同键原 GM 记录的快照/次数必须先并入容器，不能直接覆盖。
                                const oldPart = prior && prior.type !== 'collection'
                                    ? { ...prior, p: page, bv: part.bv, title: prior.partTitle || prior.title || '' } : null;
                                if (oldPart) {
                                    const incoming = { type: 'collection', key: targetKey, parts: [part] };
                                    part.snapshots = mergeContainers({ type: 'collection', key: targetKey, parts: [oldPart] }, incoming).parts[0].snapshots;
                                    part.watchCount = Math.max(Number(part.watchCount) || 0, Number(oldPart.watchCount) || 0);
                                    if (Number(oldPart.lastTs) > Number(part.lastTs)) {
                                        part.lastTs = oldPart.lastTs;
                                        part.lastProgress = oldPart.lastProgress;
                                    }
                                }
                                container = mergeContainers(container, { type: 'collection', key: targetKey, parts: [part] });
                            }
                            if (!safe) continue;
                            const expected = new Set(ids);
                            const normalized = RecordNormalizer.normalize(container);
                            if (!normalized || ![...expected].every(id => normalized.parts.some(part => collectionPartIdentity(part.bv, part) === id))) continue;
                            groupedFlatRecords.set(targetKey, {
                                container: normalized,
                                members,
                                originalValues,
                                expected
                            });
                            members.forEach(member => groupedFlatKeys.add(member.key));
                        }
                        for (const sourceKey of Object.keys(sourceRecords)) await (async () => {
                            try {
                                const entry = sourceRecords[sourceKey];
                                const key = RecordKey.isRecordKey(sourceKey)
                                ? sourceKey
                                : (entry && RecordKey.isRecordKey(entry.key) ? entry.key : null);
                                if (!key) return;

                                const data = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'data')
                                ? entry.data : entry;
                                const normalized = RecordNormalizer.normalize(data);
                                if (!normalized) throw new Error('无法识别记录结构');
                                // 预分组将在所有其他记录导入后统一落盘；避免先写扁平键再覆盖合集。
                                if (groupedFlatKeys.has(key) && normalized.type !== 'collection') return;

                                if (RecordKey.isSeasonKey(key)) {
                                    const normalizedKey = key.toLowerCase();
                                    const seasonId = Number(normalizedKey.replace(/^ss/i, ''));
                                    if (!Number.isSafeInteger(seasonId) || seasonId <= 0) throw new Error('季 ID 无效');
                                    if (Number(normalized.seasonId) > 0 && Number(normalized.seasonId) !== seasonId) {
                                        throw new Error(`记录中的 seasonId 与 ${normalizedKey} 不一致`);
                                    }

                                    let incomingSeason;
                                    if (normalized.type === 'collection') {
                                        const mismatchedPart = normalized.parts.find(part => Number(part.seasonId) > 0 && Number(part.seasonId) !== seasonId);
                                        if (mismatchedPart) throw new Error(`分集 ${mismatchedPart.epKey || mismatchedPart.bv || '未知'} 的 seasonId 与 ${normalizedKey} 不一致`);
                                        incomingSeason = { ...normalized, key: normalizedKey };
                                    } else {
                                        incomingSeason = seasonContainerFromFlatRecord(normalizedKey, normalized);
                                    }
                                    if (!incomingSeason || incomingSeason.type !== 'collection') throw new Error('无法转换为季容器');

                                    const existingRaw = GM_getValue(normalizedKey, null);
                                    const existingNormalized = RecordNormalizer.normalize(existingRaw);
                                    const existingSeason = !existingNormalized
                                        ? null
                                        : (existingNormalized.type === 'collection'
                                            ? { ...existingNormalized, key: normalizedKey }
                                            : seasonContainerFromFlatRecord(normalizedKey, existingNormalized));
                                    const mergedSeason = existingSeason
                                        ? mergeContainers(existingSeason, incomingSeason)
                                        : incomingSeason;
                                    await RecordStore.setCommitted(normalizedKey, RecordNormalizer.normalize({ ...mergedSeason, key: normalizedKey }));
                                    delete exportedMap[key];
                                    delete exportedMap[normalizedKey];
                                    importCnt++;
                                    return;
                                }

                                if (RecordKey.isEpisodeKey(key)) {
                                    const episodeKey = key.toLowerCase();
                                    let episodeRecord = normalized;
                                    if (normalized.type === 'collection') {
                                        const sourcePart = normalized.parts.find(part => partHasEpisode(part, episodeKey))
                                            || (normalized.parts.length === 1 ? normalized.parts[0] : null);
                                        if (!sourcePart) throw new Error('备份中的 ep 记录无法唯一对应分集');
                                        episodeRecord = {
                                            ...sourcePart,
                                            title: sourcePart.title || '',
                                            partTitle: sourcePart.title || '',
                                            partNumber: Number(sourcePart.p) || 0,
                                            seasonId: Number(sourcePart.seasonId) || Number(data?.seasonId) || 0,
                                            collectionTitle: normalized.title || '',
                                            collectionKey: normalized.collectionKey || '',
                                            authorName: normalized.authorName || '',
                                            mediaType: normalized.mediaType || '番剧'
                                        };
                                    }

                                    let seasonId = Number(episodeRecord.seasonId) || Number(data?.seasonId) || 0;
                                    let seasonKey = Number.isSafeInteger(seasonId) && seasonId > 0 ? `ss${seasonId}` : '';
                                    if (!seasonKey) {
                                        seasonKey = GM_listValues().find(candidateKey => {
                                            if (!RecordKey.isSeasonKey(candidateKey)) return false;
                                            const container = RecordNormalizer.normalize(GM_getValue(candidateKey, null));
                                            return container?.type === 'collection' && container.parts.some(part => partHasEpisode(part, episodeKey));
                                        }) || '';
                                        if (seasonKey) seasonId = Number(String(seasonKey).replace(/^ss/i, '')) || 0;
                                    }
                                    if (!seasonKey || !seasonId) throw new Error('无法根据 seasonId 或本地精确 ep 身份确定所属 ss，已跳过');

                                    episodeRecord.seasonId = seasonId;
                                    const partNumber = Number(episodeRecord.partNumber) || Number(episodeRecord.p) || 0;
                                    const localSeason = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                                    const collectionKey = localSeason?.type === 'collection' && localSeason.collectionKey
                                        ? localSeason.collectionKey
                                        : (episodeRecord.collectionKey || '');
                                    const written = await RecordStore.upsertRecordCommitted(episodeKey, episodeRecord, {
                                        episodeKey,
                                        seasonKey,
                                        seasonId,
                                        partTitle: episodeRecord.partTitle || episodeRecord.title || '',
                                        verifiedPartNumber: partNumber,
                                        partTotal: Number(episodeRecord.partTotal) || 0,
                                        sectionTitle: episodeRecord.sectionTitle || '',
                                        collectionKey,
                                        disallowLegacyPartFallback: true
                                    });
                                    if (!written) throw new Error('无法安全合并到目标季，已跳过');
                                    delete exportedMap[episodeKey];
                                    delete exportedMap[seasonKey];
                                    importCnt++;
                                    return;
                                }

                                const existing = RecordNormalizer.normalize(GM_getValue(key));
                                // 合集容器导入：同key容器不再整体覆盖。先找本地可合并目标
                                // （去?p=后同BV，或标题相同且作者相同），命中则合并分集与快照，
                                // 避免导入不同版本时产生重复或丢掉本地观看记录；都不命中才整体写入。
                                if (normalized.type === 'collection') {
                                    let target = (existing && existing.type === 'collection') ? existing : null;
                                    let targetKey = target ? key : null;
                                    if (!target) {
                                        const hit = findLocalContainerToMerge(normalized, key);
                                        if (hit) { target = hit.container; targetKey = hit.key; }
                                    }
                                    if (target) {
                                        const merged = mergeContainers(target, normalized);
                                        await RecordStore.setCommitted(targetKey, merged);
                                        delete exportedMap[targetKey];
                                        importCnt++;
                                        return;
                                    }
                                    await RecordStore.setCommitted(key, normalized);
                                    delete exportedMap[key];
                                    importCnt++;
                                    return;
                                }
                                if (existing) {
                                    ['authorName', 'mediaType', 'mediaSubtitle', 'collectionTitle', 'smallCollectionTitle'].forEach(field => {
                                        const incoming = normalized[field];
                                        const local = existing[field];
                                        const incomingEmpty = incoming == null || (typeof incoming === 'string' && !incoming.trim());
                                        if (incomingEmpty && local) normalized[field] = local;
                                    });
                                    // 旧记录没有 titleSource 时按已有本地标题处理：导入不能用另一个来源的标题覆盖它。
                                    if (existing.title && normalized.title && existing.title !== normalized.title) {
                                        // 标题冲突只保留本地具体视频标题；除非明确属于合集，否则不把新标题塞进合集标题字段。
                                        const hasCollectionStructure = normalized.type === 'collection'
                                            || Number(normalized.partTotal) > 1
                                            || Number(normalized.partNumber) > 1
                                            || !!String(normalized.collectionKey || '').trim()
                                            || !!String(normalized.smallCollectionTitle || '').trim()
                                            || Number(normalized.seasonId) > 0;
                                        if (hasCollectionStructure) normalized.collectionTitle = normalized.collectionTitle || normalized.title;
                                        normalized.title = existing.title;
                                        normalized.titleSource = existing.titleSource || 'player';
                                    } else if (!normalized.title && existing.title) {
                                        normalized.title = existing.title;
                                        normalized.titleSource = existing.titleSource || 'player';
                                    }
                                    if (!normalized.titleSource && existing.titleSource) normalized.titleSource = existing.titleSource;
                                    if (normalized.mediaType === '视频' && existing.mediaType && existing.mediaType !== '视频') {
                                        normalized.mediaType = existing.mediaType;
                                    }
                                    if ((!Array.isArray(normalized.mediaTags) || normalized.mediaTags.length === 0)
                                        && Array.isArray(existing.mediaTags) && existing.mediaTags.length) {
                                        normalized.mediaTags = existing.mediaTags.slice();
                                    }

                                    // 普通扁平记录按观看事实合并，避免旧备份回滚本地较新的观看时间/快照。
                                    const getLatestState = record => {
                                        const snapshots = Array.isArray(record.snapshots) ? record.snapshots : [];
                                        const latestSnapshot = snapshots.reduce((latest, snapshot) =>
                                            Number(snapshot?.ts || 0) > Number(latest?.ts || 0) ? snapshot : latest, null);
                                        const lastTs = Number(record.lastTs) || 0;
                                        const snapshotTs = Number(latestSnapshot?.ts) || 0;
                                        return snapshotTs > lastTs
                                            ? { ts: snapshotTs, progress: latestSnapshot.progress || record.lastProgress || '0%' }
                                            : { ts: lastTs, progress: record.lastProgress || '0%' };
                                    };
                                    const localState = getLatestState(existing);
                                    const importedState = getLatestState(normalized);

                                    const mergedSnapshots = new Map();
                                    [...(Array.isArray(existing.snapshots) ? existing.snapshots : []),
                                        ...(Array.isArray(normalized.snapshots) ? normalized.snapshots : [])]
                                        .forEach(snapshot => {
                                            if (!snapshot || typeof snapshot !== 'object') return;
                                            const signature = `${Number(snapshot.ts) || 0}|${snapshot.pos == null ? '' : Number(snapshot.pos)}|${String(snapshot.progress || '')}|${snapshot.completed === true ? 1 : 0}`;
                                            const previous = mergedSnapshots.get(signature);
                                            if (!previous || String(snapshot.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) {
                                                mergedSnapshots.set(signature, { ...snapshot });
                                            }
                                        });
                                    normalized.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(
                                        [...mergedSnapshots.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
                                    );

                                    const latestState = importedState.ts > localState.ts ? importedState : localState;
                                    normalized.lastTs = latestState.ts;
                                    normalized.lastProgress = latestState.progress;
                                    normalized.watchCount = Math.max(
                                        Number(existing.watchCount) || 0,
                                        Number(normalized.watchCount) || 0,
                                        normalized.snapshots.length
                                    );
                                    normalized.hasReachedWatchThreshold = existing.hasReachedWatchThreshold === true
                                        || normalized.hasReachedWatchThreshold === true;
                                    normalized.officialHistorySeen = existing.officialHistorySeen === true
                                        || normalized.officialHistorySeen === true;
                                }

                                await RecordStore.setCommitted(key, normalized);
                                delete exportedMap[key];
                                importCnt++;
                            } catch (itemError) {
                                skipCnt++;
                                // 单条失败按错误码记录：详情带上是哪个键，方便逐条定位。
                                const detail = `${sourceKey}: ${itemError.message}`;
                                reportError('E1203', detail, { where: 'importRecords' });
                                errors.push({ code: 'E1203', label: ERR.E1203, detail });
                                console.warn(`导入记录 ${sourceKey} 失败：`, itemError);
                            }
                        })();

                        // 先处理非分组记录，再迁移扁平合集，避免同一份备份里已成型容器被后续覆盖。
                        for (const [targetKey, grouped] of groupedFlatRecords) {
                            try {
                                let latest = RecordNormalizer.normalize(GM_getValue(targetKey, null));
                                if (latest?.type === 'collection') {
                                    if (latest.collectionKey && latest.collectionKey !== grouped.container.collectionKey) {
                                        throw new Error('目标合集身份已变化');
                                    }
                                    latest = mergeContainers(latest, grouped.container);
                                } else {
                                    latest = grouped.container;
                                }
                                if (!latest || latest.type !== 'collection') throw new Error('合集容器无效');
                                const existingIds = new Set(latest.parts.map(part => collectionPartIdentity(part.bv, part)));
                                if ([...grouped.expected].some(id => !existingIds.has(id))) throw new Error('合集分集身份校验失败');
                                const persisted = RecordNormalizer.normalize(await RecordStore.setCommitted(targetKey, latest));
                                if (!persisted || grouped.expected.size > persisted.parts.length
                                    || [...grouped.expected].some(id => !persisted.parts.some(part => collectionPartIdentity(part.bv, part) === id))) {
                                    throw new Error('合集写入回读校验失败；原始 GM 记录未删除');
                                }
                                for (const [sourceKey, original] of grouped.originalValues) {
                                    if (sourceKey !== targetKey) await RecordStore.deleteRawCommitted(sourceKey, original);
                                }
                                grouped.members.forEach(({ key }) => { delete exportedMap[key]; importCnt++; });
                                delete exportedMap[targetKey];
                            } catch (error) {
                                skipCnt += grouped.members.length;
                                // 合集相关失败分两类：身份冲突（E1201）与写入回读不一致（E1202）。
                                const code = /身份/.test(String(error.message)) ? 'E1201' : 'E1202';
                                const detail = `${targetKey}: ${error.message}`;
                                reportError(code, detail, { where: 'importRecords' });
                                errors.push({ code, label: ERR[code], detail });
                                console.warn(`归并扁平合集 ${targetKey} 失败：`, error);
                            }
                        }

                        GM_setValue(EXPORTED_RECORDS_KEY, exportedMap);
                        // 失败按错误码归类显示：同类失败合并成“E1201 ×2”，不再只截取前 5 条自由文本。
                        const errorLines = ErrorLog.summarize(errors)
                            .map(bucket => `${bucket.code} · ${bucket.label} ×${bucket.count}${bucket.first ? `｜例：${bucket.first}` : ''}`);
                        alert(
                            `导入完成 · 新增 ${importCnt} 条 / 跳过 ${skipCnt} 条 / 失败 ${errors.length} 条\n` +
                            (errorLines.length ? `\n失败明细：\n${errorLines.join('\n')}` : '') +
                            `\n\n导入的记录需要重新导出备份并确认保存后，才会被标记为可清理。\n完整记录见设置页“运行日志”。`
                        );
                        refreshOpenHistoryLists();
                    } catch (err) {
                        // 解析阶段失败与后续写入失败分开报码，便于判断是文件问题还是数据问题。
                        const code = err?.name === 'SyntaxError' ? 'E1001' : 'E1101';
                        alert(`导入失败：${reportError(code, err.message, { where: 'importRecords' })}`);
                    }
                };
                reader.readAsText(file, 'utf-8');
            };
            input.click();
        },

        // 删除当前视频或番剧单集对应的本地记录，并处理关联整季记录。
        async deleteCurrentRecord() {
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed) return;
            try {
                await RecordStore.delete(parsed.key);
                await StorageRouter.requireCommitted(parsed.key);
                // ep 单集已由 RecordStore.delete 从 ss 容器中精准移除，不再删除整季容器。
                alert('已删除本条（当前p）观看记录');
                location.reload();
            } catch (error) { alert(`记录未完成删除：${error.message}`); }
        },

        // 清除全部观看记录及备份标记，并重置索引。
        // options.confirmed：设置页已经走完三步确认面板，这里就不再弹原生确认（避免同一件事问两遍）。
        deleteAllRecords(options = {}) {
            if (!options.confirmed && !confirm('⚠ 高风险：确认删除全部观看历史？该操作不可恢复！\n建议先完成一次“已确认保存”的备份（设置页 → 数据导入导出）。')) return false;
            GM_listValues().filter(k => RecordKey.isRecordKey(k)).forEach(k => RecordStore.delete(k));
            GM_setValue(EXPORTED_RECORDS_KEY, {});
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            alert('全部记录清除完成');
            location.reload();
            return true;
        },
        // 把所有记录的观看次数重置为 1。
        // 适用场景：旧版本误判导致次数虚高、或只想保留"看过/没看过"信息时一键纠正。
        // 只改 watchCount，快照、标题、作者、进度等信息全部保留。
        resetAllWatchCounts(options = {}) {
            const keys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
            if (!keys.length) {
                alert('当前没有任何观看记录。');
                return { count: 0 };
            }
            if (!options.confirmed && !confirm(`⚠ 高风险：将把 ${keys.length} 条记录的观看次数全部重置为 1（快照、标题、作者等信息保留）。\n确认继续？`)) return { count: 0, cancelled: true };
            keys.forEach(key => {
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                if (!rec) return;
                if (rec.type === 'collection') {
                    // 容器：重置每个分集的观看次数。
                    let changed = false;
                    rec.parts.forEach(part => {
                        if (Number(part.watchCount) !== 1) { part.watchCount = 1; changed = true; }
                    });
                    if (rec.legacyAggregate && Number(rec.legacyAggregate.watchCount) !== 1) { rec.legacyAggregate.watchCount = 1; changed = true; }
                    if (changed) RecordStore.set(key, rec);
                    return;
                }
                rec.watchCount = 1;
                RecordStore.set(key, rec);
            });
            // 次数变了，排序索引需要重建（索引按 watchCount 排序）
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            HistoryViewIndex.ensure();
            alert(`重置完成，共处理 ${keys.length} 条记录，观看次数已全部变为 1。`);
            return { count: keys.length };
        },

        // 5.4.9：只根据本地已有的 ep 记录修复旧 ss 容器，不依赖当前页面或 DOM。
        // 旧数据 bv=ssNNNNN、p=N 时，从其他本地记录中寻找同系列、同 p 的明确 ep 身份。
        // 只有唯一候选才改写；p=1 的疑似整季聚合行、候选冲突、没有映射的行全部保留。
        // ── 迁移与修复：番剧身份、容器结构 ──
        async repairBangumiIdentityFromLocalData() {
            const keys = GM_listValues().filter(key => RecordKey.isRecordKey(key));
            const records = new Map();
            for (const key of keys) {
                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                if (rec) records.set(key, rec);
            }

            const seriesTokens = rec => {
                if (!rec || typeof rec !== 'object') return [];
                const ck = String(rec.collectionKey || '').trim().toLocaleLowerCase();
                if (ck) return [`ck:${ck}`];
                const title = String(rec.title || rec.collectionTitle || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                const media = String(rec.mediaType || '').trim().toLocaleLowerCase();
                return title ? [`title:${title}|${media}`] : [];
            };
            const epPattern = /^ep\d+$/i;
            const mapKey = (token, p) => `${token}|p:${Number(p)}`;
            const candidates = new Map();
            const addCandidate = (token, p, ep) => {
                if (!token || !(Number(p) > 0) || !epPattern.test(String(ep || ''))) return;
                const k = mapKey(token, p);
                if (!candidates.has(k)) candidates.set(k, new Set());
                candidates.get(k).add(String(ep).toLowerCase());
            };

            // 建映射时只信任已经存在的 ep ID，不根据相邻集数或 ep 数字推算。
            for (const [key, rec] of records) {
                const keyEp = epPattern.test(key) ? key.toLowerCase() : '';
                const tokens = seriesTokens(rec);
                if (!tokens.length) continue;
                if (rec.type === 'collection' && Array.isArray(rec.parts)) {
                    for (const part of rec.parts) {
                        const pnum = Number(part.p || part.partNumber || part.collectionOrder) || 0;
                        const ep = epPattern.test(String(part.bv || '')) ? String(part.bv).toLowerCase()
                            : (epPattern.test(String(part.epKey || '')) ? String(part.epKey).toLowerCase()
                            : (keyEp && rec.parts.length === 1 ? keyEp : ''));
                        if (!ep) continue;
                        for (const token of tokens) addCandidate(token, pnum, ep);
                    }
                } else if (keyEp) {
                    const pnum = Number(rec.partNumber || rec.collectionOrder || rec.p) || 0;
                    for (const token of tokens) addCandidate(token, pnum, keyEp);
                }
            }

            const mergeSnapshots = (a, b) => {
                const bySignature = new Map();
                for (const snap of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = bySignature.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) bySignature.set(sig, snap);
                }
                return RecordNormalizer.keepSnapshotsWithinLimit([...bySignature.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
            };

            const changes = [];
            // 旧版 BV?p=N 可能仍独立存在。先将其完整合并进 BV 容器，确认备份成功后才删除旧键。
            const legacyPartKeysToDelete = new Set();
            let restoredLegacyParts = 0;
            let repaired = 0, merged = 0, ambiguous = 0, unmapped = 0, aggregateSkipped = 0;
            for (const [seasonKey, rec] of records) {
                if (!RecordKey.isSeasonKey(seasonKey) || rec.type !== 'collection' || !Array.isArray(rec.parts)) continue;
                const tokens = seriesTokens(rec);
                if (!tokens.length) continue;
                let changed = false;
                for (let i = 0; i < rec.parts.length; i++) {
                    const part = rec.parts[i];
                    const pnum = Number(part.p) || 0;
                    const oldBv = String(part.bv || '').trim().toLowerCase();
                    const oldEp = String(part.epKey || '').trim().toLowerCase();
                    if (epPattern.test(oldBv) || epPattern.test(oldEp)) {
                        const canonicalEp = epPattern.test(oldBv) ? oldBv : oldEp;
                        if (part.bv !== canonicalEp || part.epKey !== canonicalEp) { part.bv = canonicalEp; part.epKey = canonicalEp; changed = true; }
                        continue;
                    }
                    // 只处理明显把整季 ID 写进分集 bv 的旧记录，避免碰普通分集/其他类型数据。
                    if (oldBv && !/^ss\d+$/i.test(oldBv)) continue;
                    if (!pnum) { unmapped++; continue; }
                    if (pnum === 1 && !String(part.title || part.partTitle || '').trim()
                        && !(Number(part.partTotal) > 0) && !(Number(part.collectionOrder) > 0)
                        && oldBv === seasonKey.toLowerCase()) {
                        aggregateSkipped++;
                        continue;
                    }
                    const found = new Set();
                    for (const token of tokens) {
                        const set = candidates.get(mapKey(token, pnum));
                        if (set) for (const ep of set) found.add(ep);
                    }
                    if (found.size !== 1) {
                        if (found.size > 1) ambiguous++; else unmapped++;
                        continue;
                    }
                    const ep = [...found][0];
                    const duplicateIndex = rec.parts.findIndex((other, idx) => idx !== i &&
                        (String(other.epKey || '').toLowerCase() === ep || String(other.bv || '').toLowerCase() === ep));
                    if (duplicateIndex >= 0) {
                        const target = rec.parts[duplicateIndex];
                        target.snapshots = mergeSnapshots(target.snapshots, part.snapshots);
                        target.watchCount = Math.max(Number(target.watchCount) || 0, Number(part.watchCount) || 0, target.snapshots.length);
                        if (Number(part.lastTs || 0) > Number(target.lastTs || 0)) {
                            target.lastTs = Number(part.lastTs) || 0;
                            target.lastProgress = part.lastProgress || target.lastProgress || '0%';
                        }
                        target.title = target.title || part.title || part.partTitle || '';
                        target.partTotal = Math.max(Number(target.partTotal) || 0, Number(part.partTotal) || 0);
                        target.hasReachedWatchThreshold = target.hasReachedWatchThreshold === true || part.hasReachedWatchThreshold === true;
                        target.officialHistorySeen = target.officialHistorySeen === true || part.officialHistorySeen === true;
                        rec.parts.splice(i, 1);
                        i--;
                        merged++;
                    } else {
                        part.bv = ep;
                        part.epKey = ep;
                        repaired++;
                    }
                    changed = true;
                }
                if (changed) changes.push([seasonKey, rec]);
            }

            // 把仍然存在的旧扁平 BV?p=N 记录重新整合进同 BV 容器。
            // 这是“其他集不显示”的关键兼容：不能只修当前容器已有的 part，必须把残留旧键也并回来。
            const legacyGroups = new Map();
            for (const key of keys) {
                if (!RecordKey.isPartKey(key)) continue;
                const m = key.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                if (!m) continue;
                const base = m[1];
                if (!legacyGroups.has(base)) legacyGroups.set(base, []);
                legacyGroups.get(base).push({ key, p: Number(m[2]) });
            }
            for (const [baseKey, legacyParts] of legacyGroups) {
                const rawBase = records.get(baseKey) || RecordNormalizer.normalize(GM_getValue(baseKey, null));
                let container = rawBase && rawBase.type === 'collection'
                    ? rawBase
                    : { type: 'collection', key: baseKey, title: rawBase?.title || '', authorName: rawBase?.authorName || '', mediaType: rawBase?.mediaType || '视频', collectionKey: rawBase?.collectionKey || '', smallCollections: [], parts: [], schemaVersion: 4, updatedAt: 0 };
                let changed = !(rawBase && rawBase.type === 'collection');
                // 若 BV 主键原本是单视频扁平记录，保留为第 1 P，而不是被容器化时覆盖。
                if (rawBase && rawBase.type !== 'collection' && !container.parts.some(part => Number(part.p) === 1)) {
                    container.parts.push({
                        p: 1, bv: baseKey, title: rawBase.partTitle || (rawBase.title && rawBase.title !== container.title ? rawBase.title : ''),
                        partTotal: Number(rawBase.partTotal) || 0, smallCollectionTitle: rawBase.smallCollectionTitle || '', collectionOrder: Number(rawBase.collectionOrder) || 0,
                        lastTs: Number(rawBase.lastTs) || 0, lastProgress: rawBase.lastProgress || '0%', watchCount: Number(rawBase.watchCount) || 0,
                        snapshots: Array.isArray(rawBase.snapshots) ? rawBase.snapshots : [], hasReachedWatchThreshold: rawBase.hasReachedWatchThreshold === true,
                        officialHistorySeen: rawBase.officialHistorySeen === true, emptyRecord: rawBase.emptyRecord === true
                    });
                    changed = true;
                }
                for (const legacy of legacyParts.sort((a, b) => a.p - b.p)) {
                    const flat = records.get(legacy.key) || RecordNormalizer.normalize(GM_getValue(legacy.key, null));
                    if (!flat || flat.type === 'collection') continue;
                    const incoming = {
                        p: legacy.p, bv: legacy.key,
                        title: flat.partTitle || (flat.title && flat.title !== container.title ? flat.title : ''),
                        partTotal: Number(flat.partTotal) || 0, smallCollectionTitle: flat.smallCollectionTitle || '', collectionOrder: Number(flat.collectionOrder) || 0,
                        lastTs: Number(flat.lastTs) || 0, lastProgress: flat.lastProgress || '0%', watchCount: Number(flat.watchCount) || 0,
                        snapshots: Array.isArray(flat.snapshots) ? flat.snapshots : [], hasReachedWatchThreshold: flat.hasReachedWatchThreshold === true,
                        officialHistorySeen: flat.officialHistorySeen === true, emptyRecord: flat.emptyRecord === true
                    };
                    const target = container.parts.find(part => Number(part.p) === legacy.p);
                    if (target) {
                        const oldSignature = JSON.stringify([target.bv, target.lastTs, target.watchCount, (target.snapshots || []).length]);
                        target.bv = legacy.key;
                        target.snapshots = mergeSnapshots(target.snapshots, incoming.snapshots);
                        target.watchCount = Math.max(Number(target.watchCount) || 0, Number(incoming.watchCount) || 0, target.snapshots.length);
                        if (!target.title && incoming.title) target.title = incoming.title;
                        target.partTotal = Math.max(Number(target.partTotal) || 0, incoming.partTotal);
                        target.smallCollectionTitle = target.smallCollectionTitle || incoming.smallCollectionTitle;
                        target.collectionOrder = Number(target.collectionOrder) || incoming.collectionOrder || 0;
                        if (Number(incoming.lastTs) > Number(target.lastTs)) { target.lastTs = incoming.lastTs; target.lastProgress = incoming.lastProgress; }
                        target.hasReachedWatchThreshold = target.hasReachedWatchThreshold === true || incoming.hasReachedWatchThreshold;
                        target.officialHistorySeen = target.officialHistorySeen === true || incoming.officialHistorySeen;
                        const newSignature = JSON.stringify([target.bv, target.lastTs, target.watchCount, (target.snapshots || []).length]);
                        if (oldSignature !== newSignature) changed = true;
                    } else {
                        container.parts.push(incoming);
                        changed = true;
                    }
                    legacyPartKeysToDelete.add(legacy.key);
                    restoredLegacyParts++;
                }
                if (changed) {
                    container.parts.sort((a, b) => (Number(a.p) || 0) - (Number(b.p) || 0));
                    records.set(baseKey, RecordNormalizer.normalize(container) || container);
                    const idx = changes.findIndex(([key]) => key === baseKey);
                    if (idx >= 0) changes[idx] = [baseKey, records.get(baseKey)];
                    else changes.push([baseKey, records.get(baseKey)]);
                }
            }

            // 普通 BV 多P 合集也直接修正 bv：bv 保存完整的 BV 或 BV?p=N，不增加额外字段。
            let collectionKeysFixed = 0;
            for (const [containerKey, rec] of records) {
                if (RecordKey.isSeasonKey(containerKey) || !/^BV[a-zA-Z0-9]+$/i.test(containerKey)
                    || rec.type !== 'collection' || !Array.isArray(rec.parts)) continue;
                let changed = false;
                for (const part of rec.parts) {
                    const pnum = Math.max(1, Number(part.p) || 1);
                    const rawBv = String(part.bv || containerKey).trim();
                    const baseBv = rawBv.match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || containerKey;
                    const canonicalBv = `${baseBv}${baseBv.toUpperCase() === containerKey.toUpperCase() && pnum > 1 ? `?p=${pnum}` : ''}`;
                    if (part.bv !== canonicalBv) {
                        part.bv = canonicalBv;
                        changed = true;
                        collectionKeysFixed++;
                    }
                }
                if (changed) {
                    const existingChange = changes.findIndex(([k]) => k === containerKey);
                    if (existingChange >= 0) changes[existingChange] = [containerKey, rec];
                    else changes.push([containerKey, rec]);
                }
            }

            if (!changes.length && !legacyPartKeysToDelete.size) {
                alert(`本地数据扫描完成，没有需要修改的记录。\n番剧无映射：${unmapped} 条\n番剧映射冲突：${ambiguous} 条\n疑似整季聚合记录保留：${aggregateSkipped} 条\n普通合集完整分集键修正：${collectionKeysFixed} 条`);
                return;
            }
            if (!confirm(`⚠ 高风险：将直接整合油猴本地存储，不需要打开播放页。\n\n待写入容器：${changes.length} 个\n从旧 BV?p=N 键恢复/合并分集：${restoredLegacyParts} 条\n修正番剧旧分集身份：${repaired} 条\n合并重复分集：${merged} 条\n修正普通合集完整分集键：${collectionKeysFixed} 条\n番剧无映射保留：${unmapped} 条\n番剧映射冲突保留：${ambiguous} 条\n疑似整季聚合保留：${aggregateSkipped} 条\n\n将先备份受影响容器和旧分P记录；写入成功后才删除已合并的旧分P键。是否继续？`)) return;

            const backupKey = `bvh_bangumi_identity_backup_${Date.now()}`;
            const backup = { createdAt: Date.now(), records: {} };
            for (const [key] of changes) {
                const raw = GM_getValue(key, null);
                if (raw !== null) backup.records[key] = raw;
            }
            for (const key of legacyPartKeysToDelete) {
                const raw = GM_getValue(key, null);
                if (raw !== null) backup.records[key] = raw;
            }
            try { GM_setValue(backupKey, backup); }
            catch (error) {
                alert(`无法保存修复前备份，已取消修改。\n${String(error && error.message || error)}`);
                return;
            }
            try {
                for (const [key, rec] of changes) await RecordStore.setCommitted(key, RecordNormalizer.normalize(rec) || rec);
                // 所有目标持久化核验完成后才开始删源。
                for (const key of legacyPartKeysToDelete) {
                    const m = key.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                    if (m && changes.some(([changedKey]) => changedKey.toUpperCase() === m[1].toUpperCase())) {
                        await RecordStore.deleteRawCommitted(key, JSON.stringify(backup.records[key]));
                    }
                }
            } catch (error) {
                alert(`整合未完成，未删除的源记录已保留：${error.message}`);
                return;
            }
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            HistoryViewIndex.ensure();
            refreshOpenHistoryLists(true);
            alert(`本地分集数据整合完成。\n从旧 BV?p=N 键恢复/合并：${restoredLegacyParts} 条\n修正番剧分集身份：${repaired} 条\n合并重复分集：${merged} 条\n修正普通合集完整分集键：${collectionKeysFixed} 条\n写入容器：${changes.length} 个\n番剧无映射保留：${unmapped} 条\n番剧映射冲突保留：${ambiguous} 条\n疑似整季聚合保留：${aggregateSkipped} 条\n\n修复前备份已保存在油猴内部键：${backupKey}。如果某些分集旧键已被此前版本删除且没有备份，本脚本无法凭空恢复这些观看数据。`);
        },

        // 5.3.0：把旧版本扁平记录迁移到「合集容器」结构（设置菜单"更新本地数据结构"触发）。
        //   - 同BV多P（BV?p=N）归并成容器 BV（parts[] 按 p 排序）；
        //   - 纯单视频 BV（无分P）保持单独一条；番剧 ep/ss、直播 live 保持；
        //   - 跨BV合集（旧数据无 collectionKey）先按单视频保留，播放页扫描后并入；
        //   - 分集标题：从记录 partTitle 取，取不到留空，等播放页选集列表回填；
        //   - 删除旧键前逐条确认；开始前必须已有一份“已确认保存”的备份，不做隐式导出。
        async migrateToContainerStructure(options = {}) {
            const allKeys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
            if (!allKeys.length) { alert('当前没有任何记录。'); return; }

            // options.confirmed：设置页三步面板已经解释过这次迁移，这里跳过第一道确认。
            // 扫描完成后“列出待删旧键”的那次确认仍然保留——那一步给的是真实键名，属于执行前最后一次核对。
            if (!options.confirmed && !confirm(
                '⚠ 高风险：即将把本地历史迁移到「合集容器」结构：\n' +
                '- 同BV多P（BV?p=N）归并成合集容器，分集进 parts[]\n' +
                '- 删除旧的分P键（删除前会逐条确认）\n' +
                '- 开始前必须已有一份“已确认保存”的备份\n\n继续？'
            )) return;
            if (!this.hasConfirmedBackup()) {
                alert(reportError('E2004', '迁移会删除旧的分P键，需要先完成一次已确认保存的备份；请到设置页“数据导入导出”导出并点击“确认已保存”后再执行迁移', { where: 'migrateToContainerStructure' }));
                return;
            }

            const mergeSnapshots = (listA, listB) => {
                const snapMap = new Map();
                for (const s of [...(listA || []), ...(listB || [])]) {
                    if (!s || typeof s !== 'object') continue;
                    const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                    const old = snapMap.get(sig);
                    if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
                }
                return RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
            };

            // 1) 扫描归组：bv -> {parts:[{p,key}], plain:null}。
            // 只清理“确实没有观看事实、也没有可用于合集匹配的元数据”的空记录；
            // 有标题/作者/合集信息的空记录仍保留，避免破坏后续合集识别与标题回填。
            const hasUsefulEmptyMetadata = rec => !!(rec && (
                String(rec.title || '').trim() || String(rec.partTitle || '').trim() ||
                String(rec.collectionTitle || '').trim() || String(rec.smallCollectionTitle || '').trim() ||
                String(rec.collectionKey || '').trim() || String(rec.authorName || '').trim() ||
                String(rec.author || '').trim() || Number(rec.collectionOrder) > 0 ||
                Number(rec.partTotal) > 1 || Number(rec.seasonId) > 0
            ));
            const isUselessEmptyFlatRecord = rec => !!(
                rec && rec.type !== 'collection' && rec.emptyRecord === true &&
                !hasUsefulEmptyMetadata(rec)
            );
            const groups = new Map();
            const uselessEmptyKeys = new Set();
            for (const key of allKeys) {
                const raw = GM_getValue(key, null);
                const rec = RecordNormalizer.normalize(raw);
                if (rec && rec.type !== 'collection' && isUselessEmptyFlatRecord(rec)) {
                    uselessEmptyKeys.add(key);
                    continue;
                }
                if (RecordKey.isPartKey(key)) {
                    const m = key.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                    const g = groups.get(m[1]) || { parts: [], plain: null };
                    g.parts.push({ p: Number(m[2]), key });
                    groups.set(m[1], g);
                } else if (RecordKey.isPlainBvKey(key)) {
                    const g = groups.get(key) || { parts: [], plain: null };
                    g.plain = key;
                    groups.set(key, g);
                }
                // 其余（ep/ss/live/已有容器/标题容器）保持原键；空容器分集会在下面安全裁剪。
            }

            // 2) 构造容器与待删键。
            const toWrite = [];
            const toDelete = [...uselessEmptyKeys];
            let collectionCount = 0;
            for (const [bv, g] of groups) {
                const existing = RecordNormalizer.normalize(GM_getValue(bv, null));
                const hasContainer = !!(existing && existing.type === 'collection');
                if (hasContainer) {
                    const beforeCount = existing.parts.length;
                    existing.parts = existing.parts.filter(part => !(part.emptyRecord === true &&
                        !String(part.title || '').trim() && !String(part.smallCollectionTitle || '').trim() &&
                        !(Number(part.collectionOrder) > 0)));
                    if (existing.parts.length !== beforeCount) {
                        // 空分集既无观看事实，也没有标题/分组元数据，属于可安全移除的冗余项。
                        existing.updatedAt = TimeTool.now();
                    }
                }
                if (!g.parts.length) {
                    if (hasContainer) toWrite.push({ key: bv, value: RecordNormalizer.normalize(existing) });
                    continue; // 纯单视频：保持原键
                }
                let container = hasContainer ? existing : { type: 'collection', key: bv, title: '', authorName: '', mediaType: '视频', parts: [], schemaVersion: 4 };
                for (const part of g.parts) {
                    const rec = RecordNormalizer.normalize(GM_getValue(part.key, null));
                    if (!rec) { toDelete.push(part.key); continue; }
                    if (isUselessEmptyFlatRecord(rec)) { toDelete.push(part.key); continue; }
                    // 这里只有分集标题可用，按 video 级补空；已有标题（哪怕只是视频名）不再被改。
                    if (rec.title) applyContainerTitle(container, rec.title, 'video');
                    if (!container.authorName && rec.authorName) container.authorName = rec.authorName;
                    const newPart = {
                        p: part.p, bv,
                        title: rec.partTitle || '',
                        partTotal: rec.partTotal || 0,
                        smallCollectionTitle: rec.smallCollectionTitle || '',
                        collectionOrder: rec.collectionOrder || 0,
                        lastTs: rec.lastTs || 0,
                        lastProgress: rec.lastProgress || '0%',
                        watchCount: rec.watchCount || 0,
                        snapshots: rec.snapshots || [],
                        hasReachedWatchThreshold: rec.hasReachedWatchThreshold === true,
                        officialHistorySeen: rec.officialHistorySeen === true
                    };
                    const existingPart = container.parts.find(pp => pp.p === part.p);
                    if (existingPart) {
                        existingPart.snapshots = mergeSnapshots(existingPart.snapshots, newPart.snapshots);
                        existingPart.watchCount = Math.max(Number(existingPart.watchCount) || 0, Number(newPart.watchCount) || 0);
                        if (!existingPart.title && newPart.title) existingPart.title = newPart.title;
                        if (Number(newPart.lastTs) > Number(existingPart.lastTs) || 0) { existingPart.lastTs = newPart.lastTs; existingPart.lastProgress = newPart.lastProgress; }
                        existingPart.hasReachedWatchThreshold = existingPart.hasReachedWatchThreshold || newPart.hasReachedWatchThreshold;
                    } else {
                        container.parts.push(newPart);
                    }
                    toDelete.push(part.key);
                }
                if (g.plain) {
                    const rec = RecordNormalizer.normalize(GM_getValue(g.plain, null));
                    if (rec && isUselessEmptyFlatRecord(rec)) {
                        toDelete.push(g.plain);
                    } else if (rec && !container.parts.some(pp => pp.p === 1)) {
                        container.parts.push({
                            p: 1, bv, title: rec.partTitle || (rec.title && rec.title !== container.title ? rec.title : ''),
                            partTotal: rec.partTotal || 0, smallCollectionTitle: rec.smallCollectionTitle || '', collectionOrder: 0,
                            lastTs: rec.lastTs || 0, lastProgress: rec.lastProgress || '0%', watchCount: rec.watchCount || 0,
                            snapshots: rec.snapshots || [], hasReachedWatchThreshold: rec.hasReachedWatchThreshold === true, officialHistorySeen: rec.officialHistorySeen === true
                        });
                    }
                    toDelete.push(g.plain);
                }
                container.parts.sort((a, b) => a.p - b.p);
                if (container.parts.length || hasContainer) { toWrite.push({ key: bv, value: RecordNormalizer.normalize(container) }); if (container.parts.length) collectionCount++; }
            }

            // 去重待删键，避免“空记录清理”和“旧键迁移”重复计数。
            const targetKeys = new Set(toWrite.filter(({ value }) => value?.type === 'collection').map(({ key }) => key));
            const uniqueToDelete = [...new Set(toDelete)].filter(key => !targetKeys.has(key));
            const originalSources = new Map(uniqueToDelete.map(key => [key, JSON.stringify(GM_getValue(key, null))]));

            // 3) 删除旧键前确认。
            if (uniqueToDelete.length) {
                const sample = uniqueToDelete.slice(0, 20).map(k => `- ${k}`).join('\n');
                if (!confirm(
                    `⚠ 高风险：本次整理将删除 ${uniqueToDelete.length} 条旧扁平键或无效空记录（有观看事实或有用标题/合集元数据的记录会保留）：\n${sample}` +
                    (uniqueToDelete.length > 20 ? `\n… 还有 ${uniqueToDelete.length - 20} 条` : '') +
                    `\n\n点击"确定"删除并完成迁移；点击"取消"中止（不删任何键、不做改动）。`
                )) { alert('已中止迁移，未做任何删除。'); return; }
            }

            // 4) 写入容器、删除旧键（旧扁平键用 deleteRaw 直接删，避免容器感知误删刚并入的 part）、重建索引。
            let deletedCount = 0;
            try {
                for (const { key, value } of toWrite) {
                    if (value && value.type === 'collection') await RecordStore.setCommitted(key, value);
                }
                for (const key of uniqueToDelete) {
                    if (await RecordStore.deleteRawCommitted(key, originalSources.get(key))) deletedCount++;
                }
            } catch (error) {
                alert(`迁移未完成，未删除的源记录已保留：${error.message}`);
                return;
            }
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            HistoryViewIndex.ensure();
            alert(`整理完成：处理 ${toWrite.length} 个键（含 ${collectionCount} 个合集容器），删除旧扁平键/无效空记录 ${deletedCount} 条。带观看事实或可用于合集匹配的标题、作者、分组元数据均予以保留；分集标题留空的会在播放页扫描合集时回填。`);
        },

        // 检查油猴存储是否接近容量上限，超过警戒线时提示用户。
        // ── 容量提醒 ──
        // 读的是缓存口径，不在这里触发全量扫描；提醒本身两天内只弹一次，
        // 避免播放中每次进度存档都弹窗。
        checkStorageWarn() {
            const used = ByteTool.calcStorageSize();
            if (used <= CONFIG.STORAGE_WARN_THRESHOLD) return false;
            let lastWarnAt = 0;
            try { lastWarnAt = Number(GM_getValue(STORAGE_WARN_AT_KEY, 0)) || 0; } catch (_) { lastWarnAt = 0; }
            if (Date.now() - lastWarnAt < 2 * 86400000) return true;
            try { GM_setValue(STORAGE_WARN_AT_KEY, Date.now()); } catch (_) { /* 记不上就下次再提醒 */ }
            alert(`⚠️ 存储即将满！已用 ${ByteTool.format(used)}，建议值 ${ByteTool.format(CONFIG.STORAGE_MAX_BYTE)}，建议导出备份+清理过期记录（两天内不再重复提醒）`);
            return true;
        }
    };

    // 给一条记录或快照补上备份、过期状态。
    // 只在【真正要渲染出来的那几条】上调用：不再为全部记录预先复制一份带状态的中间数组，
    // 也不再在每次搜索输入时把整份历史重新整理一遍。
    // 【模块 M16 · 渲染层：为列表条目补充展示状态】
    // 根据原始条目、已导出标记和当前时间计算界面所需的附加状态，例如是否已导出或是否过期。
    // 该步骤只服务于展示，不应改变原始记录内容。
