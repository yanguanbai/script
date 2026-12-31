    const RecordStore = {
        _keyIndex: null,

        // 按需建立记录分组索引，避免每次查找都遍历全部存储键。
        _ensureKeyIndex() {
            if (this._keyIndex) return this._keyIndex;
            this._keyIndex = new Map();
            GM_listValues().filter(k => RecordKey.isRecordKey(k)).forEach(k => this._addToIndex(k));
            return this._keyIndex;
        },

        // 把记录键加入对应内容组。
        _addToIndex(key) {
            if (!this._keyIndex || !RecordKey.isRecordKey(key)) return;
            const groupKey = RecordKey.getGroupKey(key);
            if (!groupKey) return;
            if (!this._keyIndex.has(groupKey)) this._keyIndex.set(groupKey, new Set());
            this._keyIndex.get(groupKey).add(key);
        },

        // 从内容组中移除记录键，并清理空分组。
        _removeFromIndex(key) {
            if (!this._keyIndex || !RecordKey.isRecordKey(key)) return;
            const groupKey = RecordKey.getGroupKey(key);
            if (!groupKey) return;
            const keys = this._keyIndex.get(groupKey);
            if (!keys) return;
            keys.delete(key);
            if (keys.size === 0) this._keyIndex.delete(groupKey);
        },

        // 根据存储中的最新状态更新分组索引。
        _refreshIndexKey(key) {
            if (!this._keyIndex || !RecordKey.isRecordKey(key)) return;
            if (GM_getValue(key, null) === null) this._removeFromIndex(key);
            else this._addToIndex(key);
        },

        // 清空内存中的分组索引，后续访问时重新建立。
        clearIndex() {
            // 置空而不是只清空 Map；否则 _ensureKeyIndex 会误以为索引已建立，后续永远漏掉旧记录。
            this._keyIndex = null;
        },

        // 读取同一内容组的记录，归一化后按最近观看时间排序。
        getGroupRecords(groupKey) {
            const keys = this._ensureKeyIndex().get(groupKey);
            if (!keys || keys.size === 0) return [];
            const out = [];
            keys.forEach(k => {
                const rec = RecordNormalizer.normalize(GM_getValue(k));
                if (rec) out.push({ key: k, ...rec });
            });
            out.sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0));
            return out;
        },

        // 向当前页面发送记录变更事件，通知其他界面刷新相关内容。
        notifyChange(key, source = 'local') {
            if (!RecordKey.isRecordKey(key)) return;
            window.dispatchEvent(new CustomEvent(RECORD_CHANGE_EVENT, {
                detail: {
                    key,
                    bvid: (key.match(/^BV[a-zA-Z0-9]+/) || key.match(/^(?:ss|ep)\d+/i) || [key])[0],
                    source
                }
            }));
        },

        // 本地记录变化后同时触发页面事件和油猴跨标签页通知。
        _notifiedWrites: new WeakSet(),
        _broadcast(key) {
            if (!RecordKey.isRecordKey(key)) return;
            this.notifyChange(key, 'local');
            const pending = StorageRouter._pendingWrites.get(key);
            if (pending) {
                if (this._notifiedWrites.has(pending)) return;
                this._notifiedWrites.add(pending);
                const operationId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
                pending.then(() => this._broadcastCommitted(key, operationId), () => {
                    this.notifyChange(key, 'write-failed');
                }).catch(error => console.warn(`${TAG} 写入完成后的通知失败`, error));
                return;
            }
            if (StorageRouter.isPrimaryMode() && StorageRouter._queue()[key]) return;
            this._broadcastCommitted(key);
        },
        // silentLocal（5.16.19）：只跳过本页的 notifyChange，跨标签页的 GM 信号照旧发。
        // 补封面这类"只改一个显示字段"的写入用它可以不惊动本页列表 —— 否则每补一条都整表重画。
        _broadcastCommitted(key, operationId = '', silentLocal = false) {
            if (!RecordKey.isRecordKey(key)) return;
            if (!silentLocal) this.notifyChange(key, 'committed');
            GM_setValue(RECORD_CHANGE_SIGNAL_KEY, {
                key,
                phase: 'committed',
                operationId: operationId || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                ts: Date.now(),
                nonce: Math.random().toString(36).slice(2)
            });
        },

        // 读取已备份记录标记，并确保返回值为对象。
        _exportedMap() {
            const value = GM_getValue(EXPORTED_RECORDS_KEY, {});
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        },

        // 记录发生修改后移除旧的已备份标记，避免把未重新备份的数据误认为已备份。
        _clearExportedMark(key) {
            if (!RecordKey.isRecordKey(key)) return;
            const exported = this._exportedMap();
            if (Object.prototype.hasOwnProperty.call(exported, key)) {
                delete exported[key];
                GM_setValue(EXPORTED_RECORDS_KEY, exported);
            }
        },

        // 写入记录后同步维护分组索引、视图索引、备份标记和跨标签通知。
        set(key, value, options) {
            const completion = GM_setValue(key, value, options);
            this._addToIndex(key);
            HistoryViewIndex.updateKey(key, value, false);
            this._clearExportedMark(key);
            this._broadcast(key);
            return completion;
        },

        // 删除记录并同步清理索引、备份标记及跨标签通知。
        // 5.3.0：删除分P键时映射到容器——删对应 part，而非整个容器；parts 清空则删容器。
        delete(key) {
            if (RecordKey.isEpisodeKey(key)) {
                const epKey = String(key).toLowerCase();
                for (const seasonKey of GM_listValues().filter(k => RecordKey.isSeasonKey(k))) {
                    const season = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                    if (!season || season.type !== 'collection') continue;
                    const before = season.parts.length;
                    const keepPart = part => ![
                        part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey
                    ].some(value => String(value || '').trim().toLowerCase() === epKey);
                    if (season.parts.filter(keepPart).length !== before) {
                        return StorageRouter.updateRecord(seasonKey, current => {
                            if (!current || current.type !== 'collection') return current;
                            current.parts = current.parts.filter(keepPart);
                            return current.parts.length || current.legacyAggregate ? RecordNormalizer.normalize(current) : null;
                        });
                    }
                }
            }
            if (RecordKey.isPartKey(key)) {
                const m = String(key).match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                const bv = m[1], p = Number(m[2]);
                const container = RecordNormalizer.normalize(GM_getValue(bv, null));
                if (container && container.type === 'collection') {
                    return StorageRouter.updateRecord(bv, current => {
                        if (!current || current.type !== 'collection') return current;
                        const target = this.findCollectionPart(current, key, p);
                        if (!target) throw new Error('分集身份不明确，未执行删除');
                        current.parts = current.parts.filter(part => part !== target);
                        return current.parts.length || current.legacyAggregate ? RecordNormalizer.normalize(current) : null;
                    });
                }
            }
            const completion = GM_deleteValue(key);
            this._removeFromIndex(key);
            HistoryViewIndex.updateKey(key, null, true);
            this._clearExportedMark(key);
            this._broadcast(key);
            return completion;
        },

        // 5.3.0：直接删除一个原始存储键（不经过容器感知），供迁移/合集修复删除旧扁平键时使用。
        deleteRaw(key, expectedSerializedValue, { hotOnly = false } = {}) {
            const current = GM_getValue(key, null);
            if (current === null) return false;
            // Archive callers pass the serialized snapshot they copied to IndexedDB; avoid
            // deleting a newer hot-tier value if another writer changed it meanwhile.
            if (arguments.length > 1 && JSON.stringify(current) !== expectedSerializedValue) return false;
            if (hotOnly) GMNative.deleteValue(key);
            else GM_deleteValue(key);
            this._removeFromIndex(key);
            HistoryViewIndex.updateKey(key, null, true);
            this._clearExportedMark(key);
            this._broadcast(key);
            return true;
        },

        async readCommitted(key) {
            await StorageRouter.requireCommitted(key);
            if (StorageRouter.isPrimaryMode()) {
                const row = await ColdArchiveStore.getRecord(GMNative.getValue(COLD_PRIMARY_DB_KEY, ''), key);
                return row?.data ?? null;
            }
            return GMNative.getValue(key, null);
        },
        async _verifyCommitted(key, value, completion) {
            await completion;
            const saved = await this.readCommitted(key);
            const normalizedSaved = RecordNormalizer.normalize(saved);
            const normalizedValue = RecordNormalizer.normalize(value);
            if (JSON.stringify(normalizedSaved) === JSON.stringify(normalizedValue)) return saved;
            // 5.15.4：历史页非主存模式下，set() 写完热层会紧接着 _promoteColdRecordToHot 把冷库残留副本
            // 合并进热层（快照取并集、次数取最大），而 await completion 等的是合并后的完成信号，
            // 拿合并前的值做全等比较必然不等。只要“磁盘值再和本次写入合并一次仍等于磁盘值”，
            // 说明本次写入内容确实都在盘上（saved 是 value 的合法超集），按成功处理；
            // 半截写入（内容丢失）合并后不会等于 saved，仍会在这里报错。
            if (normalizedSaved
                && JSON.stringify(RecordNormalizer.normalize(StorageRouter._mergeRecords(key, value, saved))) === JSON.stringify(normalizedSaved)) {
                return saved;
            }
            throw new Error(`记录落盘核验不一致，源记录保留：${key}`);
        },
        setCommitted(key, value) {
            return this._verifyCommitted(key, value, this.set(key, value, { copy: true }));
        },
        updateCommitted(key, update, sources = [], options = {}) {
            return StorageRouter.updateRecord(key, update, {
                create: true,
                returnValue: true,
                sourceEntries: sources,
                silent: options.silent === true
            });
        },
        async deleteRawCommitted(key, expectedSerializedValue) {
            await StorageRouter.requireCommitted(key);
            const current = await this.readCommitted(key);
            if (current === null) return false;
            if (arguments.length > 1 && JSON.stringify(current) !== expectedSerializedValue) {
                throw new Error(`源记录已变化，保留原键：${key}`);
            }
            // 原值检查放在锁内；不能经普通副本合并处理删除。
            const expected = JSON.stringify(current);
            await StorageRouter.updateRecord(key, latest => {
                if (JSON.stringify(latest) !== expected) throw new Error(`源记录已变化，保留原键：${key}`);
                return null;
            });
            if (await this.readCommitted(key) !== null) throw new Error(`源记录删除未完成：${key}`);
            return true;
        },
        _finishUpsert(key, value, sources, options) {
            const sourceEntries = [...sources];
            // 普通录制只交给 pending tracker；迁移删源或显式等待才额外回读。
            const write = sourceEntries.length || options.awaitCommit
                ? this.setCommitted(key, value)
                : Promise.resolve(this.set(key, value)).then(() => StorageRouter.requireCommitted(key));
            const completion = write.then(async () => {
                for (const [sourceKey, original] of sourceEntries) {
                    if (sourceKey !== key) await this.deleteRawCommitted(sourceKey, original);
                }
                return true;
            });
            completion.catch(error => console.error(`${TAG} 记录归并未完成，未删除的源键保留：${key}`, error));
            options.onCommitted?.(completion);
            return true;
        },
        async upsertRecordCommitted(key, record, options = {}) {
            let completion;
            const accepted = this.upsertRecord(key, record, { ...options, awaitCommit: true, onCommitted: pending => { completion = pending; } });
            if (!accepted) return false;
            if (!completion) throw new Error(`记录写入缺少提交结果：${key}`);
            return await completion;
        },

        // 5.3.0：统一写入入口——把一条记录（可能是分P）合并进合集容器，或作为单视频扁平存储。
        // options 可带：partTitle/partNumber/partTotal/containerTitle/collectionKey/smallCollectionTitle/collectionOrder/isCollection
        // 容器判定：分P(BV?p=N)、明确合集(isCollection/partTotal>1)、或本地已存在同BV容器。
        upsertRecord(key, record, options = {}) {
            if (!record || typeof record !== 'object') return false;
            const episodeKey = String(options.episodeKey || (RecordKey.isEpisodeKey(String(key || '')) ? key : '')).toLowerCase();
            let seasonKey = String(options.seasonKey || (episodeKey && (Number(options.seasonId) || Number(record.seasonId)) ? `ss${Number(options.seasonId) || Number(record.seasonId)}` : '')).toLowerCase();
            // ep 永远是分集身份，不允许落入通用合集分支而生成 ep-key 的 collection 容器。
            // 若当前页面未提供 seasonId，先用已有 ss.parts 中的精确 ep 身份反查所属整季。
            if (episodeKey && RecordKey.isEpisodeKey(episodeKey) && !RecordKey.isSeasonKey(seasonKey)) {
                for (const candidateKey of GM_listValues()) {
                    if (!RecordKey.isSeasonKey(candidateKey)) continue;
                    const candidate = RecordNormalizer.normalize(GM_getValue(candidateKey, null));
                    if (candidate?.type === 'collection' && candidate.parts.some(part =>
                        [part.bv, part.epKey].some(value => String(value || '').trim().toLowerCase() === episodeKey)
                    )) {
                        seasonKey = String(candidateKey).toLowerCase();
                        break;
                    }
                }
            }
            const mergeLegacyEpisodeData = () => {
                const oldEpisode = RecordNormalizer.normalize(GM_getValue(episodeKey, null));
                if (!oldEpisode) return oldEpisode;
                let oldData = oldEpisode;
                if (oldEpisode.type === 'collection' && Array.isArray(oldEpisode.parts)) {
                    oldData = oldEpisode.parts.find(part =>
                        [part.bv, part.epKey].some(value => String(value || '').trim().toLowerCase() === episodeKey)
                    ) || (oldEpisode.parts.length === 1 ? oldEpisode.parts[0] : null);
                }
                if (!oldData) return oldEpisode;
                const snaps = new Map();
                for (const snap of [...(oldData.snapshots || []), ...(record.snapshots || [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = snaps.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snaps.set(sig, snap);
                }
                record.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snaps.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
                record.watchCount = Math.max(Number(record.watchCount) || 0, Number(oldData.watchCount) || 0, record.snapshots.length);
                if (Number(oldData.lastTs || 0) > Number(record.lastTs || 0)) {
                    record.lastTs = Number(oldData.lastTs) || 0;
                    record.lastProgress = oldData.lastProgress || record.lastProgress || '0%';
                }
                if (!record.title && oldData.title) record.title = oldData.title;
                if (!record.authorName && oldData.authorName) record.authorName = oldData.authorName;
                return oldEpisode;
            };
            if (episodeKey && RecordKey.isEpisodeKey(episodeKey)) {
                const originalEpisode = GM_getValue(episodeKey, null);
                const oldEpisode = mergeLegacyEpisodeData();
                if (RecordKey.isSeasonKey(seasonKey)) {
                    const unsafeLegacyCollection = oldEpisode?.type === 'collection'
                        && Array.isArray(oldEpisode.parts)
                        && oldEpisode.parts.length > 1;
                    if (unsafeLegacyCollection) {
                        reportError('E1102', `${episodeKey}｜存在无法安全识别的旧多分集容器，本次未覆盖`, {
                            where: 'bangumiUpsert',
                            silent: true
                        });
                        console.warn(`${TAG} [番剧分集写入] ${episodeKey} 存在无法安全识别的旧多分集容器，暂不覆盖或删除以避免丢数据。`);
                        return false;
                    }
                    const container = this._mergeEpisodeIntoSeason(seasonKey, episodeKey, record, options);
                    if (!container || container.type !== 'collection' || !Array.isArray(container.parts)) return false;
                    const sources = originalEpisode !== null ? [[episodeKey, JSON.stringify(originalEpisode)]] : [];
                    return this._finishUpsert(seasonKey, container, sources, options);
                }
                // ep 只能作为 ss.parts[] 内的分集身份，绝不再写成独立顶层记录。
                // 如果页面没有提供 seasonId，且本地也找不到该 ep 所属 ss，则停止本次写入；
                // 旧 ep 键原样保留，等待后续有明确归属时迁移，避免丢失观看事实。
                reportError('E1102', `${episodeKey}｜未能确定所属 ss 整季，已跳过写入`, {
                    where: 'bangumiUpsert',
                    silent: true
                });
                console.warn(`${TAG} [番剧分集写入] ${episodeKey} 未能确定所属 ss 整季，跳过写入以避免生成独立 ep 记录或错误归季。`);
                return false;
            }
            const s = String(key || '');
            let bv = s, p = 1;
            const pm = s.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
            if (pm) { bv = pm[1]; p = Number(pm[2]); }
            else if (RecordKey.isPlainBvKey(s)) { bv = s; p = 1; }
            const partTotal = Number(options.partTotal) || Number(record.partTotal) || 0;
            const existingContainer = RecordNormalizer.normalize(GM_getValue(bv, null));
            const hasContainer = !!(existingContainer && existingContainer.type === 'collection');
            const shouldContainer = RecordKey.isPartKey(s) || options.isCollection === true || partTotal > 1 || hasContainer;
            if (!shouldContainer) {
                // 普通视频写入前统一归一化：自动省略空的合集/分集专用字段，不改变观看事实。
                return this._finishUpsert(s, RecordNormalizer.normalize(record) || record, [], options);
            }
            // 首次建容器前，把本地已存在的同BV扁平记录（BV 单视频、BV?p=*）一并并入，避免丢失。
            const sources = new Map();
            let assembled = existingContainer;
            if (!hasContainer) {
                const rawFlat = GM_getValue(bv, null);
                if (rawFlat && typeof rawFlat === 'object' && !Array.isArray(rawFlat) && !rawFlat.type) {
                    assembled = this._mergePartIntoContainer(bv, RecordNormalizer.normalize(rawFlat), { partNumber: 1 }, assembled);
                }
                for (const k of GM_listValues()) {
                    if (k === s || k === bv) continue;
                    if (RecordKey.isPartKey(k)) {
                        const m = k.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                        if (m && m[1] === bv) {
                            const original = GM_getValue(k, null);
                            const normalized = RecordNormalizer.normalize(original);
                            if (!normalized || normalized.type === 'collection') continue;
                            assembled = this._mergePartIntoContainer(bv, normalized, { partNumber: Number(m[2]) }, assembled);
                            sources.set(k, JSON.stringify(original));
                        }
                    }
                }
            }
            const originalPart = s !== bv ? GM_getValue(s, null) : null;
            if (originalPart !== null) {
                const normalizedPart = RecordNormalizer.normalize(originalPart);
                if (!normalizedPart || normalizedPart.type === 'collection') return false;
                assembled = this._mergePartIntoContainer(bv, normalizedPart, { partNumber: p }, assembled);
                sources.set(s, JSON.stringify(originalPart));
            }
            const container = this._mergePartIntoContainer(bv, record, {
                ...options,
                partNumber: Number(options.partNumber) || p,
                partTotal
            }, assembled);
            if (!container) return false;
            return this._finishUpsert(bv, container, sources, options);
        },

        // 番剧/电视剧统一使用整季 ss 容器，单集 ep 作为 parts[] 中的独立观看实体。
        // 每集独立保留次数、快照、标题；整季统计由索引层聚合，避免不同集的记录混在一起。
        _mergeEpisodeIntoSeason(seasonKey, episodeKey, record, options = {}) {
            const sid = Number(options.seasonId) || Number(String(seasonKey).replace(/^ss/i, '')) || Number(record.seasonId) || 0;
            const old = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
            const container = old && old.type === 'collection'
                ? old
                : {
                    type: 'collection', key: seasonKey, title: '', authorName: record.authorName || '', mediaType: record.mediaType || '番剧',
                    collectionKey: `season:${sid || seasonKey}`, parts: [], schemaVersion: 4,
                    ...(old && !old.type ? { legacyAggregate: { title: old.title || '', watchCount: Number(old.watchCount) || 0, lastTs: Number(old.lastTs) || 0, lastProgress: old.lastProgress || '0%', snapshots: Array.isArray(old.snapshots) ? old.snapshots : [], hasReachedWatchThreshold: old.hasReachedWatchThreshold === true } } : {})
                };
            const seriesTitle = String(options.containerTitle || record.collectionTitle || '').trim();
            // 仅当明确拿到系列级 key 时，才把旧的“第 N 季”容器标题升级为系列标题。
            // 不写入空字段，也不覆盖无法确认系列身份的旧记录；来源按是否真系列名分级。
            if (seriesTitle && (String(options.collectionKey || '').startsWith('series:') || !container.title || container.title === seasonKey)) {
                applyContainerTitle(container, seriesTitle,
                    options.containerTitleVerified === true || record.collectionTitleVerified === true ? 'collection' : 'video');
            }
            container.mediaType = /电视剧|番剧|电影|纪录片/.test(String(record.mediaType || container.mediaType || '番剧')) ? String(record.mediaType || container.mediaType) : '番剧';
            // 整季容器没有“UP 主”这一概念：番剧/国创/电影/电视剧都是版权内容。
            // 旧版本曾从推荐位/评论区误抓路人 UP 写进来，这里判定为坏值，遇到就清空（只清 authorName，不动观看数据）。
            if (container.authorName) container.authorName = '';
            container.collectionKey = String(options.collectionKey || container.collectionKey || `season:${sid || seasonKey}`);

            // 旧版可能把 ss 整季自身的累计记录误写成 p=1 的 part（无 epKey、bv=ss、无标题/总集数）。
            // 这类数据无法证明属于第 1 集，必须原样保存在 legacyAggregate，不能误分配给 ep1。
            const ambiguousSeasonRows = container.parts.filter(item =>
                ![item.bv, item.epKey].some(value => /^ep\d+$/i.test(String(value || '').trim())) &&
                Number(item.p) === 1 &&
                !String(item.title || item.partTitle || '').trim() &&
                !(Number(item.partTotal) > 0) &&
                !(Number(item.collectionOrder) > 0) &&
                String(item.bv || '').toLowerCase() === String(seasonKey).toLowerCase()
            );
            if (ambiguousSeasonRows.length) {
                const oldAggregate = container.legacyAggregate && typeof container.legacyAggregate === 'object'
                    ? { ...container.legacyAggregate }
                    : {};
                const snapMap = new Map();
                for (const snap of [...(oldAggregate.snapshots || []), ...ambiguousSeasonRows.flatMap(item => item.snapshots || [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = snapMap.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snapMap.set(sig, snap);
                }
                const aggregateSnapshots = [...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
                const latestAggregateRow = [...ambiguousSeasonRows].sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0))[0];
                container.legacyAggregate = {
                    ...oldAggregate,
                    title: oldAggregate.title || container.title || '',
                    watchCount: Math.max(Number(oldAggregate.watchCount) || 0, ...ambiguousSeasonRows.map(item => Number(item.watchCount) || 0), aggregateSnapshots.length),
                    lastTs: Math.max(Number(oldAggregate.lastTs) || 0, ...ambiguousSeasonRows.map(item => Number(item.lastTs) || 0)),
                    lastProgress: Number(latestAggregateRow?.lastTs || 0) >= Number(oldAggregate.lastTs || 0)
                        ? (latestAggregateRow?.lastProgress || oldAggregate.lastProgress || '0%')
                        : (oldAggregate.lastProgress || '0%'),
                    snapshots: RecordNormalizer.keepSnapshotsWithinLimit(aggregateSnapshots),
                    hasReachedWatchThreshold: oldAggregate.hasReachedWatchThreshold === true || ambiguousSeasonRows.some(item => item.hasReachedWatchThreshold === true)
                };
                container.parts = container.parts.filter(item => !ambiguousSeasonRows.includes(item));
            }

            const title = String(options.partTitle || record.partTitle || record.title || '').trim();
            const titleEpisodeNumber = title.match(/第\s*(\d+)\s*集/);
            // 切换刚发生而页面集列表尚未同步时，不能用旧标题/旧 active 节点推导集号。
            const episodeNumberVerified = options.disallowLegacyPartFallback !== true;
            const explicitP = episodeNumberVerified
                ? (Number(options.partNumber) || Number(record.partNumber) || (titleEpisodeNumber ? Number(titleEpisodeNumber[1]) : 0))
                : (Number(options.verifiedPartNumber) || 0);
            const existingExact = container.parts.find(item =>
                [item.bv, item.epKey].some(value => String(value || '').trim().toLowerCase() === episodeKey)
            );
            // 旧结构按 p 接回只允许使用当前 ep 链接证实的集号；没有证据就新建独立 ep 身份，不能吞并别集。
            const legacyPart = !existingExact && episodeNumberVerified && explicitP > 0
                ? container.parts.find(item =>
                    ![item.bv, item.epKey].some(value => /^ep\d+$/i.test(String(value || '').trim())) &&
                    Number(item.p) === explicitP &&
                    (!String(item.bv || '').trim() ||
                     String(item.bv || '').toLowerCase() === String(seasonKey).toLowerCase() ||
                     String(item.bv || '').toLowerCase() === `ss${sid}`)
                )
                : null;
            let part = existingExact || legacyPart;
            if (!part) {
                part = { p: explicitP || (options.disallowLegacyPartFallback === true ? 0 : container.parts.length + 1), bv: episodeKey, epKey: episodeKey, seasonId: sid, sectionTitle: String(options.sectionTitle || record.sectionTitle || '').trim(), title: '', partTotal: Number(options.partTotal) || 0, lastTs: 0, lastProgress: '0%', watchCount: 0, snapshots: [], hasReachedWatchThreshold: false, officialHistorySeen: false };
                container.parts.push(part);
            }
            const p = explicitP || Number(part.p) || (options.disallowLegacyPartFallback === true ? 0 : container.parts.length);
            // 如果之前已经生成了 epKey 分集，同时还残留一条旧的 ss-bv 同 p 分集，
            // 把旧分集的快照/观看信息并入标准分集后再移除旧项，避免重复或丢数据。
            const duplicateLegacyParts = container.parts.filter(item =>
                options.disallowLegacyPartFallback !== true &&
                item !== part &&
                ![item.bv, item.epKey].some(value => /^ep\d+$/i.test(String(value || '').trim())) &&
                Number(item.p) === p &&
                (!String(item.bv || '').trim() ||
                 String(item.bv || '').toLowerCase() === String(seasonKey).toLowerCase() ||
                 String(item.bv || '').toLowerCase() === `ss${sid}`)
            );
            for (const legacy of duplicateLegacyParts) {
                const snapMap = new Map();
                for (const snap of [...(part.snapshots || []), ...(legacy.snapshots || [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = snapMap.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snapMap.set(sig, snap);
                }
                part.snapshots = [...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
                part.watchCount = Math.max(Number(part.watchCount) || 0, Number(legacy.watchCount) || 0, part.snapshots.length);
                if (Number(legacy.lastTs || 0) > Number(part.lastTs || 0)) {
                    part.lastTs = Number(legacy.lastTs);
                    part.lastProgress = legacy.lastProgress || part.lastProgress || '0%';
                }
                if (!part.title && legacy.title) part.title = legacy.title;
                part.partTotal = Math.max(Number(part.partTotal) || 0, Number(legacy.partTotal) || 0);
                part.hasReachedWatchThreshold = part.hasReachedWatchThreshold === true || legacy.hasReachedWatchThreshold === true;
                part.officialHistorySeen = part.officialHistorySeen === true || legacy.officialHistorySeen === true;
                container.parts = container.parts.filter(item => item !== legacy);
            }
            part.p = p;
            part.bv = episodeKey;
            part.epKey = episodeKey;
            if (sid) part.seasonId = sid;
            if (title) part.title = title;
            if (options.sectionTitle || record.sectionTitle) part.sectionTitle = String(options.sectionTitle || record.sectionTitle).trim();
            const smallCollectionTitle = String(options.smallCollectionTitle || record.smallCollectionTitle || '').trim();
            if (smallCollectionTitle) part.smallCollectionTitle = smallCollectionTitle;
            if (options.seasonTitleVerified === true && smallCollectionTitle) part.seasonTitleVerified = true;
            part.partTotal = Math.max(Number(part.partTotal) || 0, Number(options.partTotal) || 0);
            const snapshots = new Map();
            [...(part.snapshots || []), ...(record.snapshots || [])].forEach(snap => {
                if (!snap || typeof snap !== 'object') return;
                const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                const previous = snapshots.get(sig);
                if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snapshots.set(sig, snap);
            });
            part.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapshots.values()].sort((a,b) => Number(a.ts || 0) - Number(b.ts || 0)));
            part.watchCount = Math.max(Number(part.watchCount) || 0, Number(record.watchCount) || 0, part.snapshots.length);
            if (Number(record.lastTs || 0) >= Number(part.lastTs || 0)) {
                part.lastTs = Number(record.lastTs) || Number(part.lastTs) || 0;
                part.lastProgress = record.lastProgress || part.lastProgress || '0%';
            }
            part.hasReachedWatchThreshold = part.hasReachedWatchThreshold === true || record.hasReachedWatchThreshold === true;
            part.officialHistorySeen = part.officialHistorySeen === true || record.officialHistorySeen === true;
            container.parts.sort((a,b) => (Number(a.p) || 0) - (Number(b.p) || 0));
            return RecordNormalizer.normalize(container);
        },

        // 5.3.0：把一条扁平记录合并进容器对应分集（p）。
        // 分集标题取选集(options.partTitle)/已有；合集标题只接受明确识别的合集标题，不能用分集标题回填。
        _mergePartIntoContainer(containerKey, record, options = {}, assembled = null) {
            const existing = assembled || RecordNormalizer.normalize(GM_getValue(containerKey, null));
            const container = existing && existing.type === 'collection'
                ? existing
                : { type: 'collection', key: containerKey, title: '', authorName: '', mediaType: '视频', parts: [], schemaVersion: 4 };
            const p = Math.max(1, Number(options.partNumber) || 1);
            // 合集标题走来源锁（applyContainerTitle）：只有采集到“真合集名”（播放页合集框 title 属性、
            // 合集页扫描）才允许改写已有标题；分集名/视频名/官方历史标题只能在容器还没有标题时先填上。
            if (options.containerTitle) {
                applyContainerTitle(container, options.containerTitle,
                    options.containerTitleVerified === true ? 'collection' : (options.containerTitleSource || 'video'));
            } else if (!container.title && record.collectionTitle) {
                applyContainerTitle(container, record.collectionTitle, record.collectionTitleVerified === true ? 'collection' : 'video');
            }
            if (!container.authorName && record.authorName) container.authorName = String(record.authorName).trim();
            if (record.mediaType && record.mediaType !== '视频') container.mediaType = record.mediaType;
            // 稳定归属键（collectionKey）：优先播放页传入的指纹；已有非空值不被空值覆盖；缺省可从记录继承。
            if (options.collectionKey) container.collectionKey = String(options.collectionKey);
            else if (!container.collectionKey && record.collectionKey) container.collectionKey = String(record.collectionKey);

            const incomingTitle = String(options.partTitle || record.partTitle || '').trim();
            const suppliedPartKey = String(options.partKey || record.bv || record.bvid || '').trim();
            let completePartKey = '';
            if (/^BV[a-zA-Z0-9]+(?:\?p=\d+)?$/i.test(suppliedPartKey)) {
                const suppliedMatch = suppliedPartKey.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                const suppliedBv = suppliedMatch[1];
                const suppliedPage = Number(suppliedMatch[2]) || 1;
                completePartKey = suppliedPage > 1
                    ? `${suppliedBv}?p=${suppliedPage}`
                    : (suppliedBv.toUpperCase() === String(containerKey).split('?')[0].toUpperCase() && p > 1 ? `${suppliedBv}?p=${p}` : suppliedBv);
            } else if (/^BV[a-zA-Z0-9]+$/i.test(String(containerKey))) {
                completePartKey = `${containerKey}${p > 1 ? `?p=${p}` : ''}`;
            } else {
                completePartKey = suppliedPartKey || String(containerKey);
            }
            const wantedBase = completePartKey.split('?')[0].toLowerCase();
            const wantedPage = Number((completePartKey.match(/[?&]p=(\d+)/i) || [])[1]) || 1;
            // 优先按完整分集身份匹配。仅同 BV 多P 容器才允许用 p 作为身份兜底；
            // 跨 BV 合集不能因为顺序号相同就把另一个视频的快照覆盖掉。
            const existingPart = container.parts.find(pp => String(pp.bv || '').trim().toLowerCase() === completePartKey.toLowerCase())
                || container.parts.find(pp => {
                    const oldKey = String(pp.bv || '').trim();
                    if (!oldKey) return Number(pp.p) === p; // 无身份的旧分集允许按序号接回
                    const oldBase = oldKey.split('?')[0].toLowerCase();
                    const oldPage = Number((oldKey.match(/[?&]p=(\d+)/i) || [])[1]) || 1;
                    const sameVideo = oldBase === wantedBase;
                    const sameContainerBv = /^BV[a-z0-9]+$/i.test(String(containerKey))
                        && oldBase === String(containerKey).toLowerCase()
                        && wantedBase === String(containerKey).toLowerCase();
                    return Number(pp.p) === p && sameVideo && (oldPage === wantedPage || sameContainerBv);
                });
            if (existingPart) {
                existingPart.bv = completePartKey;
                const snapMap = new Map();
                for (const s of [...(existingPart.snapshots || []), ...(record.snapshots || [])]) {
                    if (!s || typeof s !== 'object') continue;
                    const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                    const old = snapMap.get(sig);
                    if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
                }
                existingPart.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
                existingPart.watchCount = Math.max(Number(existingPart.watchCount) || 0, Number(record.watchCount) || 0, existingPart.snapshots.length);
                if (incomingTitle) existingPart.title = incomingTitle;
                if (Number(record.lastTs || 0) > Number(existingPart.lastTs || 0)) {
                    existingPart.lastTs = Number(record.lastTs);
                    existingPart.lastProgress = record.lastProgress || existingPart.lastProgress;
                }
                existingPart.partTotal = Math.max(Number(existingPart.partTotal) || 0, Number(options.partTotal) || 0);
                if (record.hasReachedWatchThreshold === true) existingPart.hasReachedWatchThreshold = true;
                if (record.officialHistorySeen === true) existingPart.officialHistorySeen = true;
                if (options.smallCollectionTitle) existingPart.smallCollectionTitle = String(options.smallCollectionTitle).trim();
                if (Number.isFinite(Number(options.collectionOrder)) && Number(options.collectionOrder) >= 0) existingPart.collectionOrder = Math.floor(Number(options.collectionOrder));
            } else {
                const snapshots = (Array.isArray(record.snapshots) ? record.snapshots : [])
                    .filter(s => s && typeof s === 'object')
                    .map(s => ({ ...s }));
                const part = {
                    p, bv: completePartKey,
                    title: incomingTitle || '',
                    partTotal: Number(options.partTotal) || Number(record.partTotal) || 0,
                    smallCollectionTitle: String(options.smallCollectionTitle || record.smallCollectionTitle || '').trim(),
                    collectionOrder: Number.isFinite(Number(options.collectionOrder)) ? Math.floor(Number(options.collectionOrder)) : (Number.isFinite(Number(record.collectionOrder)) ? Math.floor(Number(record.collectionOrder)) : 0),
                    lastTs: Number(record.lastTs) || 0,
                    lastProgress: record.lastProgress || '0%',
                    watchCount: Math.max(1, Number(record.watchCount) || 0, snapshots.length),
                    snapshots: RecordNormalizer.keepSnapshotsWithinLimit(snapshots),
                    hasReachedWatchThreshold: record.hasReachedWatchThreshold === true,
                    officialHistorySeen: record.officialHistorySeen === true,
                    emptyRecord: false
                };
                container.parts.push(part);
            }
            container.parts.sort((a, b) => a.p - b.p);
            return RecordNormalizer.normalize(container);
        },

        // 从指定合集容器中精确读取一个分集；containerKey 是真实 GM 存储键，partKey 是展示层分集身份。
        // 跨 BV 合集不能只按 p 猜测，避免同序号分集修改到错误的视频。
        readCollectionPart(containerKey, partKey, partNumber = 0) {
            const storageKey = String(containerKey || '').trim();
            const wantedKey = String(partKey || '').trim().toLowerCase();
            if (!storageKey || !wantedKey) return null;
            const container = RecordNormalizer.normalize(GM_getValue(storageKey, null));
            const part = this.findCollectionPart(container, wantedKey, partNumber);
            return part ? { container, part, storageKey } : null;
        },

        findCollectionPart(container, partKey, partNumber = 0) {
            if (!container || container.type !== 'collection' || !Array.isArray(container.parts)) return null;
            const wantedKey = String(partKey || '').trim().toLowerCase();
            if (!wantedKey) return null;
            const wantedEpisode = /^ep\d+$/i.test(wantedKey) ? wantedKey : '';
            const wantedBvMatch = wantedKey.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
            const wantedBv = wantedBvMatch ? wantedBvMatch[1].toLowerCase() : '';
            const wantedP = wantedBvMatch ? Number(wantedBvMatch[2]) || Number(partNumber) || 1 : Number(partNumber) || 0;
            const identityOf = part => [part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey]
                .map(value => String(value || '').trim().toLowerCase()).filter(Boolean);
            const matches = container.parts.filter(part => {
                const identities = identityOf(part);
                if (identities.includes(wantedKey)) return true;
                if (wantedEpisode) return identities.some(value => value === wantedEpisode);
                if (!wantedBv) return false;
                return identities.some(value => {
                    const match = value.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                    if (!match || match[1].toLowerCase() !== wantedBv) return false;
                    const storedP = Number(match[2]) || Number(part.p) || 1;
                    return storedP === wantedP;
                });
            });
            return matches.length === 1 ? matches[0] : null;
        },
        // 播放页读取 ep 历史的只读入口：只按真实 ep 身份精确匹配，不按 p 猜集、不迁移、不写入。
        // 悬浮窗渲染和暂停前读取都必须是纯读取；按集数回填旧 ss part 只能留在明确的写入/修复流程。
        readEpisodeExact(key) {
            const episodeKey = String(key || '').trim().toLowerCase();
            if (!RecordKey.isEpisodeKey(episodeKey)) return null;

            const asFlat = (part, container = null) => ({
                key: episodeKey,
                ...part,
                bv: episodeKey,
                title: part.title || part.partTitle || '',
                collectionTitle: part.collectionTitle || container?.title || container?.collectionTitle || '',
                collectionKey: part.collectionKey || container?.collectionKey || '',
                mediaType: part.mediaType || container?.mediaType || '番剧',
                authorName: part.authorName || container?.authorName || '',
                snapshots: [...(Array.isArray(part.snapshots) ? part.snapshots : [])]
            });
            const matchesEpisode = part => part && [
                part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey
            ].some(value => String(value || '').trim().toLowerCase() === episodeKey);

            try {
                const direct = RecordNormalizer.normalize(GM_getValue(episodeKey, null));
                if (direct && direct.type !== 'collection') {
                    return { key: episodeKey, bv: episodeKey, p: Number(direct.p) || 0, container: null, part: direct, flat: asFlat(direct) };
                }
                if (direct?.type === 'collection' && Array.isArray(direct.parts)) {
                    const part = direct.parts.find(matchesEpisode);
                    if (part) return { key: episodeKey, bv: episodeKey, p: Number(part.p) || 0, container: direct, part, flat: asFlat(part, direct) };
                }

                // 只扫描 ss 原始容器，并且要求分集内部的身份字段精确命中当前 ep。
                for (const seasonKey of GM_listValues().filter(RecordKey.isSeasonKey)) {
                    let container = null;
                    try { container = RecordNormalizer.normalize(GM_getValue(seasonKey, null)); } catch (_) { continue; }
                    if (!container || container.type !== 'collection' || !Array.isArray(container.parts)) continue;
                    const part = container.parts.find(matchesEpisode);
                    if (!part) continue;
                    return { key: episodeKey, bv: episodeKey, p: Number(part.p) || 0, container, part, flat: asFlat(part, container), seasonKey };
                }
            } catch (error) {
                console.warn(`${TAG} [精确分集读取] 读取失败：${episodeKey}`, error);
            }
            return null;
        },

        // 5.3.0：官方历史同步读取本地记录的统一入口。
        // 分P键(BV?p=N)→ 读同BV容器的对应 part，构造扁平记录供同步逻辑处理；
        // 纯BV键→ 若已是容器取 p1 part，否则返回扁平单视频记录。
        // 返回 { key, bv, p, container, part, flat }；flat 为 null 表示本地无该记录（走首次创建）。
        readSyncRecord(key) {
            const s = String(key || '');
            if (RecordKey.isEpisodeKey(s)) {
                const epKey = s.toLowerCase();
                const seasonKeys = GM_listValues().filter(k => RecordKey.isSeasonKey(k));
                let preferredSeasonKey = '';
                try {
                    const currentSeasonId = typeof PageData !== 'undefined' && PageData.resolveBangumiSeasonId
                        ? Number(PageData.resolveBangumiSeasonId()) || 0
                        : 0;
                    if (currentSeasonId) preferredSeasonKey = `ss${currentSeasonId}`;
                } catch (_) {}

                // 由当前页面真实 ep 链接读取集数；p 在番剧容器里只表示集数序号，不拼接为 ?p=N。
                let episodeNumber = 0;
                try {
                    const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
                    for (const panel of panels) {
                        const heading = String(panel.querySelector('.SectionHeader_titleWrap__n0F38 h3')?.textContent || '').trim();
                        if (/预告|预览|预热视频|PV/i.test(heading)) continue;
                        const links = Array.from(panel.querySelectorAll('a[href*="/bangumi/play/ep"]'));
                        const link = links.find(a => {
                            const match = String(a.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                            return match && match[1].toLowerCase() === epKey;
                        });
                        if (!link) continue;
                        const numberText = [
                            link.querySelector('.EpisodeVirtualList_numberTitle__6SOS6')?.textContent,
                            link.getAttribute('title'),
                            link.textContent
                        ].filter(Boolean).join(' ');
                        const numMatch = numberText.match(/第\s*(\d+)\s*集/);
                        if (numMatch) episodeNumber = Number(numMatch[1]) || 0;
                        if (!episodeNumber) {
                            const parentText = String(link.closest('[class*="EpisodeVirtualList"]')?.textContent || '');
                            const parentMatch = parentText.match(/第\s*(\d+)\s*集/);
                            if (parentMatch) episodeNumber = Number(parentMatch[1]) || 0;
                        }
                        break;
                    }
                } catch (_) {}

                const orderedSeasonKeys = preferredSeasonKey && seasonKeys.includes(preferredSeasonKey)
                    ? [preferredSeasonKey, ...seasonKeys.filter(k => k !== preferredSeasonKey)]
                    : seasonKeys;
                for (const seasonKey of orderedSeasonKeys) {
                    const container = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                    if (!container || container.type !== 'collection') continue;
                    let part = container.parts.find(item =>
                    [item.bv, item.epKey].some(value => String(value || '').trim().toLowerCase() === epKey)
                );
                    // 旧版没有 epKey、bv 错存为 ss 的分集，只有当前页面能把 ep 与集数对应时才按 p 接回旧数据。
                    if (!part && episodeNumber > 0 && preferredSeasonKey && seasonKey === preferredSeasonKey) {
                        part = container.parts.find(item =>
                            !/^ep\d+$/i.test(String(item.bv || item.epKey || '')) &&
                            Number(item.p) === episodeNumber &&
                            !(Number(item.p) === 1 &&
                              !String(item.title || item.partTitle || '').trim() &&
                              !(Number(item.partTotal) > 0) &&
                              !(Number(item.collectionOrder) > 0) &&
                              String(item.bv || '').toLowerCase() === seasonKey.toLowerCase()) &&
                            (!String(item.bv || '').trim() ||
                             String(item.bv || '').toLowerCase() === seasonKey.toLowerCase())
                        );
                    }
                    if (part) {
                        const isLegacyIdentity = String(part.bv || part.epKey || '').toLowerCase() !== epKey;
                        if (isLegacyIdentity && episodeNumber > 0) {
                            // 现在有真实页面证据证明“这个 ep = 这一集”，立即原位修复身份字段。
                            // 不重建 part、不清空观看数据；p 仍是集数序号而不是 ?p 参数。
                            part.bv = epKey;
                            part.epKey = epKey;
                            part.p = Number(part.p) || episodeNumber;
                            const sid = Number(String(seasonKey).replace(/^ss/i, '')) || 0;
                            if (sid) part.seasonId = sid;
                            this.set(seasonKey, RecordNormalizer.normalize(container) || container);
                            const savedContainer = RecordNormalizer.normalize(GM_getValue(seasonKey, null)) || container;
                            part = savedContainer.parts.find(item => String(item.bv || item.epKey || '').toLowerCase() === epKey) || part;
                            return {
                                key: s, bv: epKey, p: Number(part.p) || episodeNumber || 1, container: savedContainer, part,
                                flat: {
                                    key: epKey, ...part, bv: epKey,
                                    title: part.title || '',
                                    mediaType: savedContainer.mediaType || '番剧',
                                    authorName: savedContainer.authorName || '',
                                    snapshots: [...(part.snapshots || [])]
                                }
                            };
                        }
                        return {
                            key: s, bv: epKey, p: Number(part.p) || episodeNumber || 1, container, part,
                            flat: {
                                key: epKey, ...part, bv: epKey,
                                title: part.title || '',
                                mediaType: container.mediaType || '番剧',
                                authorName: container.authorName || '',
                                snapshots: [...(part.snapshots || [])]
                            }
                        };
                    }
                }
            }
            const isPart = RecordKey.isPartKey(s);
            let bv = s, p = 1;
            if (isPart) {
                const m = s.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                bv = m[1]; p = Number(m[2]);
            }
            const container = RecordNormalizer.normalize(GM_getValue(bv, null));
            if (container && container.type === 'collection') {
                const part = container.parts.find(pp => String(pp.bv || '').toLowerCase() === s.toLowerCase() || String(pp.epKey || '').toLowerCase() === s.toLowerCase())
                    || container.parts.find(pp => pp.p === p) || null;
                const flat = part ? { key: isPart ? s : s, ...part, snapshots: [...(part.snapshots || [])] } : null;
                return { key: s, bv, p, container, part, flat };
            }
            if (isPart) return { key: s, bv, p, container: null, part: null, flat: null };
            const rec = RecordNormalizer.normalize(GM_getValue(s, null));
            if (rec && !rec.type) return { key: s, bv, p, container: null, part: null, flat: { ...rec, snapshots: [...(rec.snapshots || [])] } };
            return { key: s, bv, p, container: rec, part: null, flat: null };
        },

        // 整季（ss 键）自身的观看事实：官方历史里部分番剧/国创卡片只给 /bangumi/play/ssNNN，
        // 没有 ep 身份，无法归属到具体分集。这类事实只能落在整季聚合 legacyAggregate 里，
        // 不能写进 parts——否则要么占用“第 1 集”，要么造出一条假分集。
        readSeasonAggregate(seasonKey) {
            const key = String(seasonKey || '').toLowerCase();
            if (!RecordKey.isSeasonKey(key)) return null;
            const container = RecordNormalizer.normalize(GM_getValue(key, null));
            if (!container || container.type !== 'collection') return null;
            const aggregate = container.legacyAggregate && typeof container.legacyAggregate === 'object'
                ? container.legacyAggregate
                : null;
            const snapshots = [
                ...(Array.isArray(aggregate?.snapshots) ? aggregate.snapshots : []),
                ...(Array.isArray(container.parts) ? container.parts.flatMap(part => part?.snapshots || []) : [])
            ].filter(snap => snap && typeof snap === 'object');
            return {
                key,
                container,
                aggregate,
                snapshots,
                watchCount: Number(aggregate?.watchCount) || 0,
                lastTs: Number(aggregate?.lastTs) || 0,
                lastProgress: aggregate?.lastProgress || '0%'
            };
        },

        // 把一条“整季级”观看事实并进 container.legacyAggregate。
        // 返回 { changed, container, key }：changed=false 表示这条事实在整季里已经有了，调用方应计为跳过。
        upsertSeasonAggregate(seasonKey, record = {}) {
            const key = String(seasonKey || '').toLowerCase();
            if (!RecordKey.isSeasonKey(key)) return null;
            const old = RecordNormalizer.normalize(GM_getValue(key, null));
            // 没有本地季容器就不写：单独造一个只有 legacyAggregate、没有任何分集的季节，
            // 在历史列表里既说不出是哪一集，也容易被当成新番剧，宁可不记也不写脏数据。
            if (!old || old.type !== 'collection') return { changed: false, container: null, key, reason: 'missingSeason' };
            const container = old;
            const aggregate = container.legacyAggregate && typeof container.legacyAggregate === 'object'
                ? { ...container.legacyAggregate }
                : {};
            const sigOf = snap => `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
            const existing = Array.isArray(aggregate.snapshots) ? aggregate.snapshots : [];
            const seen = new Set(existing.map(sigOf));
            const incoming = (Array.isArray(record.snapshots) ? record.snapshots : []).filter(snap => snap && typeof snap === 'object');
            const additions = incoming.filter(snap => !seen.has(sigOf(snap)));
            const thresholdChanged = record.hasReachedWatchThreshold === true && aggregate.hasReachedWatchThreshold !== true;
            const mediaTypeIncoming = String(record.mediaType || '');
            const mediaTypeChanged = !!mediaTypeIncoming
                && /电视剧|番剧|电影|纪录片/.test(mediaTypeIncoming)
                && mediaTypeIncoming !== String(container.mediaType || '');
            if (!additions.length && !thresholdChanged && !mediaTypeChanged) {
                return { changed: false, container: null, key, reason: 'noChange' };
            }
            const merged = new Map();
            for (const snap of [...existing, ...additions]) {
                const sig = sigOf(snap);
                const previous = merged.get(sig);
                if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) merged.set(sig, snap);
            }
            aggregate.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(
                [...merged.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
            );
            aggregate.watchCount = Math.max(Number(aggregate.watchCount) || 0, Number(record.watchCount) || 0, aggregate.snapshots.length);
            if (Number(record.lastTs || 0) >= Number(aggregate.lastTs || 0)) {
                aggregate.lastTs = Number(record.lastTs) || Number(aggregate.lastTs) || 0;
                aggregate.lastProgress = record.lastProgress || aggregate.lastProgress || '0%';
            }
            aggregate.hasReachedWatchThreshold = aggregate.hasReachedWatchThreshold === true || record.hasReachedWatchThreshold === true;
            if (!String(aggregate.title || '').trim()) aggregate.title = String(container.title || record.title || '').trim();
            container.legacyAggregate = aggregate;
            if (mediaTypeChanged) container.mediaType = mediaTypeIncoming;
            // 整季时间只在确实更晚时前移，避免把整季进度写回旧时间。
            return { changed: true, container: RecordNormalizer.normalize(container) || container, key };
        },

        // 注：写入整季聚合统一用 `upsertSeasonAggregate` 先算计划、再 `setCommitted` 落盘，
        // 不做“算一次、写一次”的二次覆盖，避免两次读取之间被别的标签页插队。

        // 监听其他标签页发来的记录变更，读取最新数据并更新当前标签的索引。
        initRemoteListener() {
            if (typeof GM_addValueChangeListener !== 'function') return;
            GM_addValueChangeListener(COLD_PRIMARY_MODE_KEY, (_key, _oldValue, enabled, remote) => {
                if (!remote || enabled !== true || !StorageRouter._isDatabaseOrigin()) return;
                StorageRouter.initialize().then(() => {
                    this.clearIndex();
                    HistoryViewIndex._rebuildAsync();
                    refreshOpenHistoryLists(true, { quiet: true });
                }).catch(error => console.warn(`${TAG} 主存模式同步失败，待处理记录保留`, error));
            });
            GM_addValueChangeListener(RECORD_CHANGE_SIGNAL_KEY, (_key, _oldValue, newValue, remote) => {
                if (!remote || !newValue || !RecordKey.isRecordKey(newValue.key)) return;
                if (newValue.phase && newValue.phase !== 'committed') return;
                StorageRouter.refreshKey(newValue.key, newValue.phase === 'committed').then(value => {
                    this._refreshIndexKey(newValue.key);
                    HistoryViewIndex.updateKey(newValue.key, value, value === null);
                    this.notifyChange(newValue.key, 'remote');
                }).catch(error => console.warn(`${TAG} 跨标签页记录刷新失败：${newValue.key}`, error));
            });
        }
    };

    // ── 子模块 S1 · 事务与发布（StorageOperations）：跨标签页锁、提交广播、回读核验 ──
    // 锁顺序固定：维护锁 → 排序后的记录锁。底层事务不加锁，避免重入死锁。
