    const StorageRouter = {
        _cache: new Map(),
        _ready: false,
        _degraded: false,
        _activeId: '',
        _pendingWrites: new Map(),
        isPrimaryMode() {
            const enabled = GMNative.getValue(COLD_PRIMARY_MODE_KEY, false) === true;
            CONFIG.COLD_PRIMARY_MODE = enabled;
            if (enabled) CONFIG.COLD_ARCHIVE_AGE_DAY = 0;
            return enabled;
        },
        _isDatabaseOrigin() { return location.hostname === 'www.bilibili.com'; },
        _clone(value) {
            if (value === undefined || value === null) return value;
            return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
        },
        _mergeMetadata(left, right) {
            const hasText = value => typeof value === 'string' && value.trim().length > 0;
            const titlePriority = record => !hasText(record.title) ? 0 : record.titleSource === 'official' ? 1 : 2;
            // player 与无来源的已有标题同级；标题优先级相同时保留 left，来源跟随标题。
            const titleOwner = titlePriority(right) > titlePriority(left) ? right : left;
            const newer = (Number(right.lastTs) || 0) > (Number(left.lastTs) || 0) ? right : left;
            const older = newer === right ? left : right;
            const nonempty = field => hasText(newer[field]) ? newer[field] : hasText(older[field]) ? older[field] : newer[field];
            const mediaType = nonempty('mediaType');
            return {
                title: titleOwner.title,
                titleSource: titleOwner.titleSource,
                authorName: nonempty('authorName'),
                mediaSubtitle: nonempty('mediaSubtitle'),
                mediaType: mediaType === '视频' && hasText(older.mediaType) && older.mediaType !== '视频' ? older.mediaType : mediaType,
                mediaTags: [...new Set([...(left.mediaTags || []), ...(right.mediaTags || [])])]
            };
        },
        _mergeRecords(key, leftRaw, rightRaw) {
            const left = RecordNormalizer.normalize(leftRaw);
            const right = RecordNormalizer.normalize(rightRaw);
            if (!left) return right;
            if (!right) return left;
            if (left.type === 'collection' || right.type === 'collection') {
                const toContainer = value => value.type === 'collection' ? value : ({
                    type: 'collection', key, title: value.collectionTitle || value.title || '',
                    authorName: value.authorName || '', mediaType: value.mediaType || '视频',
                    parts: [{ ...value, p: Number(value.partNumber) || 1, bv: key, title: value.partTitle || value.title || '' }]
                });
                return RecordNormalizer.normalize(mergeContainers(toContainer(left), toContainer(right)));
            }
            const leftTs = Number(left.lastTs) || 0;
            const rightTs = Number(right.lastTs) || 0;
            const newer = rightTs > leftTs ? right : left;
            const older = newer === right ? left : right;
            const snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...(left.snapshots || []), ...(right.snapshots || [])]);
            return RecordNormalizer.normalize({
                ...older, ...newer, ...this._mergeMetadata(left, right), snapshots,
                watchCount: Math.max(Number(left.watchCount) || 0, Number(right.watchCount) || 0),
                hasReachedWatchThreshold: left.hasReachedWatchThreshold === true || right.hasReachedWatchThreshold === true,
                officialHistorySeen: left.officialHistorySeen === true || right.officialHistorySeen === true
            });
        },
        // 仅用于正在运行的普通写入；副本导入仍按原合并规则，故障队列恢复也不走这里。
        _replaySetDelta(key, baselineRaw, incomingRaw, currentRaw) {
            const baseline = RecordNormalizer.normalize(baselineRaw);
            const incoming = RecordNormalizer.normalize(incomingRaw);
            const current = RecordNormalizer.normalize(currentRaw);
            if (!baseline) return this._mergeRecords(key, current, incoming);
            if (!current) throw new Error('记录已被其他操作删除，旧写入未覆盖删除结果');
            if (!incoming || baseline.type !== incoming.type || current.type !== incoming.type) {
                throw new Error('记录结构已变化，旧写入已保留待处理');
            }
            const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
            const applyEntity = (before, next, latest) => {
                const result = this._clone(latest);
                for (const field of Object.keys(next)) {
                    if (['snapshots', 'watchCount', 'lastTs', 'lastProgress', 'parts', 'legacyAggregate', 'title', 'titleSource'].includes(field)) continue;
                    if (!same(next[field], before[field]) && same(latest[field], before[field])) result[field] = this._clone(next[field]);
                }
                if (same(latest.title, before.title) && same(latest.titleSource, before.titleSource)
                    && containerTitleRank(next) >= containerTitleRank(latest)) {
                    result.title = next.title;
                    if (Object.prototype.hasOwnProperty.call(next, 'titleSource')) result.titleSource = next.titleSource;
                    else delete result.titleSource;
                }
                const oldSnapshots = new Set((before.snapshots || []).map(snapshot => JSON.stringify(snapshot)));
                const additions = (next.snapshots || []).filter(snapshot => !oldSnapshots.has(JSON.stringify(snapshot)));
                if (Array.isArray(latest.snapshots) || additions.length) {
                    const retained = (latest.snapshots || []).filter(snapshot => !oldSnapshots.has(JSON.stringify(snapshot))
                        || !additions.some(nextSnapshot => nextSnapshot.ts === snapshot.ts && nextSnapshot.source === snapshot.source));
                    result.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...additions, ...retained]);
                }
                const delta = (Number(next.watchCount) || 0) - (Number(before.watchCount) || 0);
                result.watchCount = Math.max(0, (Number(latest.watchCount) || 0) + Math.max(0, delta));
                if (delta < 0 && Number(latest.watchCount) === Number(before.watchCount)) result.watchCount = next.watchCount;
                const unchangedLatestState = same([latest.lastTs, latest.lastProgress], [before.lastTs, before.lastProgress]);
                if ((unchangedLatestState && Number(next.lastTs) >= Number(latest.lastTs))
                    || (Number(next.lastTs) > Number(before.lastTs) && Number(next.lastTs) > Number(latest.lastTs))) {
                    result.lastTs = next.lastTs;
                    result.lastProgress = next.lastProgress;
                }
                return result;
            };
            const result = applyEntity(baseline, incoming, current);
            if (current.type === 'collection') {
                const identity = part => [part.epKey, part.episodeKey, part.key, part.bv, part.bvid, part.bvKey]
                    .map(value => String(value || '').trim().toLowerCase()).find(value => /^ep\d+$/.test(value))
                    || collectionPartIdentity(part.bv || part.bvid || key, part);
                const beforeParts = new Map(baseline.parts.map(part => [identity(part), part]));
                const currentParts = new Map(current.parts.map(part => [identity(part), part]));
                const incomingIds = incoming.parts.map(identity);
                if (beforeParts.has('') || currentParts.has('') || incomingIds.includes('')
                    || new Set(incomingIds).size !== incomingIds.length
                    || beforeParts.size !== baseline.parts.length || currentParts.size !== current.parts.length) {
                    throw new Error('合集身份存在歧义，未重放旧写入');
                }
                for (const part of incoming.parts) {
                    const id = identity(part);
                    if (!id) throw new Error('分集身份缺失，未重放旧写入');
                    const before = beforeParts.get(id);
                    const latest = currentParts.get(id);
                    if (before && !latest) continue; // 当前删除优先，旧完整容器不能补回已删分集。
                    if (before) currentParts.set(id, applyEntity(before, part, latest));
                    else if (!latest) currentParts.set(id, part);
                    else currentParts.set(id, this._mergeRecords(id, latest, part));
                }
                result.parts = [...currentParts.values()];
                if (baseline.legacyAggregate && incoming.legacyAggregate && current.legacyAggregate) {
                    result.legacyAggregate = applyEntity(baseline.legacyAggregate, incoming.legacyAggregate, current.legacyAggregate);
                } else if (!baseline.legacyAggregate && incoming.legacyAggregate && !current.legacyAggregate) {
                    result.legacyAggregate = incoming.legacyAggregate;
                }
            }
            return RecordNormalizer.normalize(result);
        },
        _countMap(key, raw) {
            const data = RecordNormalizer.normalize(raw);
            const counts = new Map();
            if (!data) return counts;
            if (data.type === 'collection') {
                for (const part of data.parts || []) {
                    const rawIdentity = [part.epKey, part.episodeKey, part.key, part.bv, part.bvid, part.bvKey]
                        .map(value => String(value || '').trim()).find(value => /^ep\d+$/i.test(value))
                        || collectionPartIdentity(part.bv || part.bvid || key, part);
                    if (rawIdentity) counts.set(String(rawIdentity).toLowerCase(), Number(part.watchCount) || 0);
                }
            } else counts.set(String(key).toLowerCase(), Number(data.watchCount) || 0);
            return counts;
        },
        _mergeQueuedRecord(key, existingRaw, operation) {
            const existing = RecordNormalizer.normalize(existingRaw);
            let merged = existing
                ? this._mergeRecords(key, existing, operation.data)
                : RecordNormalizer.normalize(operation.data);
            if (!merged || !existing || operation.countMode !== 'delta') return merged;
            const deltaByIdentity = operation.countDeltas || {};
            if (merged.type === 'collection' && existing.type === 'collection') {
                const incomingParts = operation.data?.type === 'collection' ? operation.data.parts || [] : [];
                for (const incomingPart of incomingParts) {
                    const identity = collectionPartIdentity(incomingPart.bv || incomingPart.bvid || key, incomingPart);
                    const oldPart = existing.parts.find(part => collectionPartIdentity(part.bv || part.bvid || key, part) === identity);
                    const nextPart = merged.parts.find(part => collectionPartIdentity(part.bv || part.bvid || key, part) === identity);
                    if (!oldPart || !nextPart) continue;
                    const delta = Number(deltaByIdentity[identity]) || 0;
                    if (delta > 0 && Number(incomingPart.lastTs) > Number(oldPart.lastTs)) {
                        nextPart.watchCount = Math.max(Number(nextPart.watchCount) || 0, (Number(oldPart.watchCount) || 0) + delta);
                    }
                }
            } else if (merged.type !== 'collection' && existing.type !== 'collection') {
                const delta = Number(deltaByIdentity[String(key).toLowerCase()]) || 0;
                if (delta > 0 && Number(operation.data?.lastTs) > Number(existing.lastTs)) {
                    merged.watchCount = Math.max(Number(merged.watchCount) || 0, (Number(existing.watchCount) || 0) + delta);
                }
            }
            return RecordNormalizer.normalize(merged);
        },
        _queue() {
            const value = GMNative.getValue(COLD_WRITE_QUEUE_KEY, {});
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        },
        _queueOperation(key, operation) {
            const queue = this._queue();
            const previous = queue[key];
            if (operation.type === 'set' && previous?.type === 'set') {
                if (operation.countMode === 'delta') {
                    const before = this._countMap(key, previous.data);
                    const after = this._countMap(key, operation.data);
                    const deltas = { ...(previous.countDeltas || {}) };
                    for (const [identity, count] of after) {
                        const difference = Math.max(0, count - (before.get(identity) || 0));
                        if (difference) deltas[identity] = (Number(deltas[identity]) || 0) + difference;
                    }
                    operation.countDeltas = deltas;
                }
                operation = { ...operation, data: this._mergeRecords(key, previous.data, operation.data) };
            } else if (operation.type === 'set' && operation.countMode === 'delta') {
                operation.countDeltas = Object.fromEntries(this._countMap(key, operation.data));
            }
            queue[key] = { ...operation, queuedAt: Date.now() };
            GMNative.setValue(COLD_WRITE_QUEUE_KEY, queue);
            return queue[key];
        },
        _ackQueueOperation(key, operation) {
            const queue = this._queue();
            if (JSON.stringify(queue[key]) !== JSON.stringify(operation)) return;
            delete queue[key];
            if (Object.keys(queue).length) GMNative.setValue(COLD_WRITE_QUEUE_KEY, queue);
            else GMNative.deleteValue(COLD_WRITE_QUEUE_KEY);
        },
        async _promoteColdRecordToHot(key) {
            // 等待维护锁期间其他页面可能完成迁移，必须重新分流，不能删除主库。
            if (this.isPrimaryMode()) {
                const hot = GMNative.getValue(key, null);
                if (hot === null) return;
                const id = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                const current = await ColdArchiveStore.getRecord(id, key);
                const data = this._mergeRecords(key, current?.data, hot);
                await this._writePrimary(key, data, null, id);
                if (this._ready) this._cache.set(key, data);
                if (JSON.stringify(GMNative.getValue(key, null)) === JSON.stringify(hot)) GMNative.deleteValue(key);
                return;
            }
            for (const meta of ColdArchiveStore.list()) {
                if (meta.unavailable) continue;
                const cold = await ColdArchiveStore.getRecord(meta.id, key);
                if (!cold) continue;
                const hot = GMNative.getValue(key, null);
                if (hot === null) return;
                const merged = this._mergeRecords(key, hot, cold.data);
                GMNative.setValue(key, merged);
                if (JSON.stringify(GMNative.getValue(key, null)) !== JSON.stringify(merged)) {
                    throw new Error(`热层回读核验失败：${key}`);
                }
                await ColdArchiveStore._deleteRecord(meta.id, key, null, JSON.stringify(cold.data));
                HistoryViewIndex.updateKey(key, merged, false);
                RecordStore._clearExportedMark(key);
            }
        },
        _trackWrite(key, action, lockKeys = []) {
            const prior = this._pendingWrites.get(key) || Promise.resolve();
            const pending = prior.catch(() => {}).then(() => StorageOperations.run([key, ...lockKeys], action)).then(result => {
                const value = this.getValue(key, null);
                RecordStore._refreshIndexKey(key);
                HistoryViewIndex.updateKey(key, value, value === null);
                return result;
            })
                .finally(() => { if (this._pendingWrites.get(key) === pending) this._pendingWrites.delete(key); });
            this._pendingWrites.set(key, pending);
            // 观察错误，但不把供调用者等待的 Promise 变成成功。
            pending.catch(error => console.error(`${TAG} 记录未完成持久化：${key}`, error));
            return pending;
        },
        whenSettled(key) { return this._pendingWrites.get(key) || Promise.resolve(); },
        async requireCommitted(key) {
            await this.whenSettled(key);
            if (this.isPrimaryMode() && this._queue()[key]) throw new Error(`记录尚在待处理队列，未完成落盘：${key}`);
        },
        async _writePrimary(key, data, queuedOperation, id = GMNative.getValue(COLD_PRIMARY_DB_KEY, '')) {
            if (data === null) {
                await ColdArchiveStore._deleteRecord(id, key);
                if (await ColdArchiveStore.getRecord(id, key)) throw new Error('DB 删除核验失败');
            } else {
                await ColdArchiveStore._putRecords(id, [{ key, data, lastTs: ColdArchiveStore._recordTimestampRange(data).maxTs }]);
                const saved = await ColdArchiveStore.getRecord(id, key);
                if (!saved || JSON.stringify(saved.data) !== JSON.stringify(data)) throw new Error('DB 回读核验失败');
            }
            if (queuedOperation) this._ackQueueOperation(key, queuedOperation);
        },
        // 主动编辑在锁内应用到最新值；不能借用副本合并的“次数取最大”等规则。
        updateRecord(key, update, { create = false, returnValue = false, sourceEntries = [], silent = false } = {}) {
            if (!RecordKey.isRecordKey(key)) return Promise.reject(new Error('记录键无效'));
            const lockKeys = sourceEntries.map(source => source.key).filter(sourceKey => sourceKey !== key);
            const completion = this._trackWrite(key, async () => {
                const primary = this.isPrimaryMode();
                if (primary && (!this._isDatabaseOrigin() || !this._ready || this._degraded)) {
                    throw new Error('DB 主存尚未就绪，未执行修改');
                }
                const id = primary ? GMNative.getValue(COLD_PRIMARY_DB_KEY, '') : '';
                const sources = [];
                for (const source of sourceEntries) {
                    const current = GMNative.getValue(source.key, null);
                    if (JSON.stringify(current) !== source.serialized) {
                        throw new Error(`整理来源已变化，保留原键：${source.key}`);
                    }
                }
                if (!primary && this._isDatabaseOrigin()) {
                    for (const meta of ColdArchiveStore.list().filter(item => !item.unavailable)) {
                        const row = await ColdArchiveStore.getRecord(meta.id, key);
                        if (row) sources.push({ id: meta.id, data: row.data });
                    }
                }
                let raw = primary ? (await ColdArchiveStore.getRecord(id, key))?.data : GMNative.getValue(key, null);
                for (const source of sources) raw = this._mergeRecords(key, raw, source.data);
                if (!raw && !create) return returnValue ? null : false;
                const data = RecordNormalizer.normalize(update(this._clone(raw)));
                if (primary) {
                    const operation = this._queueOperation(key, data ? { type: 'set', data } : { type: 'delete' });
                    await this._writePrimary(key, data, operation, id);
                    // 尚有后续本页乐观写入时保留它，否则刷新为本次已提交值。
                    if (this._pendingWrites.get(key) === completion) {
                        if (data) this._cache.set(key, data); else this._cache.delete(key);
                    }
                } else {
                    if (data) GMNative.setValue(key, data); else GMNative.deleteValue(key);
                    if (JSON.stringify(GMNative.getValue(key, null)) !== JSON.stringify(data)) throw new Error('GM 修改回读核验失败');
                    for (const source of sources) {
                        await ColdArchiveStore._deleteRecord(source.id, key, null, JSON.stringify(source.data));
                    }
                }
                for (const source of sourceEntries) {
                    if (source.key === key) continue;
                    RecordStore.deleteRaw(source.key, source.serialized);
                }
                RecordStore._refreshIndexKey(key);
                HistoryViewIndex.updateKey(key, this.getValue(key, null), this.getValue(key, null) === null, silent === true);
                RecordStore._clearExportedMark(key);
                RecordStore._broadcastCommitted(key, '', silent === true);
                return returnValue ? data : true;
            }, lockKeys);
            return completion;
        },
        getValue(key, fallback) {
            if (!RecordKey.isRecordKey(key) || !this.isPrimaryMode()) return GMNative.getValue(key, fallback);
            if (this._degraded) {
                const pending = this._queue()[key];
                if (pending?.type === 'delete') return fallback;
                if (pending?.type === 'set') return this._clone(pending.data);
                return fallback;
            }
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                return this._cache.has(key) ? this._clone(this._cache.get(key)) : fallback;
            }
            const pending = this._queue()[key];
            return pending?.type === 'set' ? this._clone(pending.data) : fallback;
        },
        setValue(key, value, { copy = false } = {}) {
            if (!RecordKey.isRecordKey(key)) return GMNative.setValue(key, value);
            if (!this.isPrimaryMode()) {
                const result = GMNative.setValue(key, value);
                if (this._isDatabaseOrigin() && ColdArchiveStore.list().length) {
                    return this._trackWrite(key, () => this._promoteColdRecordToHot(key));
                }
                return result;
            }
            if (this._degraded) {
                this._queueOperation(key, { type: 'set', data: this._clone(value), countMode: 'delta' });
                return;
            }
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                const baseline = this._clone(this._cache.get(key));
                const data = this._clone(value);
                this._cache.set(key, data);
                const queuedOperation = this._queueOperation(key, { type: 'set', data });
                return this._trackWrite(key, async () => {
                    const id = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                    const current = (await ColdArchiveStore.getRecord(id, key))?.data;
                    const next = JSON.stringify(current) === JSON.stringify(baseline)
                        ? RecordNormalizer.normalize(data)
                        : copy ? this._mergeRecords(key, current, data) : this._replaySetDelta(key, baseline, data, current);
                    await this._writePrimary(key, next, queuedOperation, id);
                    if (JSON.stringify(this._cache.get(key)) === JSON.stringify(data)) this._cache.set(key, next);
                });
            }
            this._queueOperation(key, { type: 'set', data: this._clone(value), countMode: 'delta' });
        },
        deleteValue(key) {
            if (!RecordKey.isRecordKey(key)) return GMNative.deleteValue(key);
            if (!this.isPrimaryMode()) {
                const result = GMNative.deleteValue(key);
                if (this._isDatabaseOrigin() && ColdArchiveStore.list().length) {
                    return this._trackWrite(key, async () => {
                        if (this.isPrimaryMode()) throw new Error('存储模式已切换，未删除主库记录，请刷新后重试');
                        // 删除后又发生观看时，保留新热层及其待合并冷库副本。
                        if (GMNative.getValue(key, null) !== null) return;
                        await ColdArchiveStore._deleteMergedRecord(ColdArchiveStore.list().map(meta => meta.id), key, false);
                    });
                }
                return result;
            }
            if (this._degraded) {
                this._queueOperation(key, { type: 'delete' });
                return;
            }
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                this._cache.delete(key);
                const queuedOperation = this._queueOperation(key, { type: 'delete' });
                return this._trackWrite(key, async () => {
                    await this._writePrimary(key, null, queuedOperation);
                });
            }
            this._queueOperation(key, { type: 'delete' });
        },
        listValues() {
            const keys = GMNative.listValues();
            if (!this.isPrimaryMode()) return keys;
            const nonRecordKeys = keys.filter(key => !RecordKey.isRecordKey(key));
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                return [...new Set([...nonRecordKeys, ...this._cache.keys()])];
            }
            const queue = this._queue();
            return [...new Set([...nonRecordKeys, ...Object.entries(queue).filter(([, op]) => op?.type === 'set').map(([key]) => key)])];
        },
        async _readMergedRecords() {
            const merged = new Map();
            for (const meta of ColdArchiveStore.list()) {
                for (const row of await ColdArchiveStore.readRecords(meta.id)) {
                    merged.set(row.key, merged.has(row.key) ? this._mergeRecords(row.key, merged.get(row.key), row.data) : RecordNormalizer.normalize(row.data));
                }
            }
            const rawGM = new Map();
            for (const key of GMNative.listValues().filter(RecordKey.isRecordKey)) {
                const raw = GMNative.getValue(key, null);
                if (raw === null) continue;
                rawGM.set(key, raw);
                merged.set(key, merged.has(key) ? this._mergeRecords(key, merged.get(key), raw) : RecordNormalizer.normalize(raw));
            }
            return { merged, rawGM };
        },
        async readAllRecordsForBackup() {
            if (!this._isDatabaseOrigin()) throw new Error('请到 B 站历史页面导出完整备份');
            await ColdArchiveStore.reconcileDirectory();
            await Promise.all([...this._pendingWrites.values()]);
            if (this.isPrimaryMode()) {
                const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                if (!primaryId || !ColdArchiveStore.getMeta(primaryId)) throw new Error('DB 主存库不可用，无法生成完整备份');
                const records = new Map((await ColdArchiveStore.readRecords(primaryId))
                    .map(row => [row.key, RecordNormalizer.normalize(row.data)]));
                for (const [key, operation] of Object.entries(this._queue())) {
                    if (!RecordKey.isRecordKey(key)) continue;
                    if (operation?.type === 'delete') records.delete(key);
                    else if (operation?.type === 'set' && operation.data) {
                        records.set(key, this._mergeQueuedRecord(key, records.get(key), operation));
                    }
                }
                return records;
            }
            const { merged } = await this._readMergedRecords();
            for (const [key, operation] of Object.entries(this._queue())) {
                if (!RecordKey.isRecordKey(key)) continue;
                if (operation?.type === 'delete') merged.delete(key);
                else if (operation?.type === 'set' && operation.data) {
                    merged.set(key, this._mergeQueuedRecord(key, merged.get(key), operation));
                }
            }
            return merged;
        },
        // 只读油猴热层，原样归一化、不与冷库合并：给“只导出油猴存储”用。
        // 与 CSV 的“导出热层 CSV”同源，这样两种导出看到的是同一份热层数据。
        async readHotRecordsForBackup() {
            if (!this._isDatabaseOrigin()) throw new Error('请到 B 站历史页面导出完整备份');
            await Promise.all([...this._pendingWrites.values()]);
            const records = new Map();
            for (const key of GMNative.listValues()) {
                if (!RecordKey.isRecordKey(key)) continue;
                const normalized = RecordNormalizer.normalize(GMNative.getValue(key, null));
                if (normalized) records.set(key, normalized);
            }
            return records;
        },
        async _migrateToPrimary(activate) {
            if (!this._isDatabaseOrigin()) throw new Error('请到 B 站历史页面启用主存模式');
            await ColdArchiveStore.reconcileDirectory();
            let targetId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || CONFIG.COLD_ARCHIVE_TARGET_ID;
            if (!targetId || !ColdArchiveStore.getMeta(targetId)) targetId = ColdArchiveStore.list()[0]?.id || (await ColdArchiveStore.create()).id;
            const { merged, rawGM } = await this._readMergedRecords();
            const originalQueue = this._queue();
            const queueSnapshot = JSON.stringify(originalQueue);
            // 删除意图不能在激活前应用到任何源库。此种迁移使用空目标库，失败仍保留全部源副本。
            if (activate && Object.values(originalQueue).some(operation => operation?.type === 'delete')) {
                targetId = (await ColdArchiveStore.create()).id;
            }
            for (const [key, operation] of Object.entries(originalQueue)) {
                if (!RecordKey.isRecordKey(key)) continue;
                if (operation?.type === 'delete') merged.delete(key);
                else if (operation?.type === 'set' && operation.data) {
                    merged.set(key, this._mergeQueuedRecord(key, merged.get(key), operation));
                }
            }
            const rows = [...merged.entries()].filter(([, data]) => data).map(([key, data]) => ({
                key, data, lastTs: ColdArchiveStore._recordTimestampRange(data).maxTs
            }));
            for (let offset = 0; offset < rows.length; offset += 100) {
                await ColdArchiveStore._putRecords(targetId, rows.slice(offset, offset + 100));
            }
            const persisted = new Map((await ColdArchiveStore.readRecords(targetId)).map(row => [row.key, row.data]));
            for (const [key, data] of merged) {
                if (!persisted.has(key) || JSON.stringify(persisted.get(key)) !== JSON.stringify(data)) {
                    throw new Error(`DB 主存迁移核验失败：${key}；原 GM/冷库记录均已保留`);
                }
            }
            if (activate) {
                const currentKeys = GMNative.listValues().filter(RecordKey.isRecordKey);
                if (currentKeys.length !== rawGM.size || currentKeys.some(key =>
                    !rawGM.has(key) || JSON.stringify(GMNative.getValue(key, null)) !== JSON.stringify(rawGM.get(key)))) {
                    throw new Error('迁移期间本地记录已变化，原模式与记录保留，请重新保存设置');
                }
                GMNative.setValue(COLD_PRIMARY_DB_KEY, targetId);
                const settings = GMNative.getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
                // 先留一份“迁移前的归档设置”，否则退出主存模式时无从知道该恢复成多少天。
                GMNative.setValue(COLD_PRIMARY_PREV_KEY, {
                    ageDays: Math.max(1, Number(settings.ageDays) || 30),
                    targetId: settings.targetId || '',
                    savedAt: Date.now()
                });
                GMNative.setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, ageDays: 0, targetId, updatedAt: Date.now() });
                GMNative.setValue(COLD_PRIMARY_MODE_KEY, true);
                CONFIG.COLD_PRIMARY_MODE = true;
                CONFIG.COLD_ARCHIVE_AGE_DAY = 0;
            }
            this._activeId = targetId;
            CONFIG.COLD_ARCHIVE_TARGET_ID = targetId;
            this._cache = merged;
            this._ready = true;
            this._degraded = false;
            for (const [key, raw] of rawGM) {
                try {
                    if (JSON.stringify(GMNative.getValue(key, null)) === JSON.stringify(raw)) GMNative.deleteValue(key);
                } catch (error) { console.warn(`${TAG} GM 源记录待下次启动清理：${key}`, error); }
            }
            try {
                const pendingQueue = this._queue();
                if (JSON.stringify(pendingQueue) === queueSnapshot) GMNative.deleteValue(COLD_WRITE_QUEUE_KEY);
                else {
                    for (const [key, operation] of Object.entries(pendingQueue)) {
                        if (!RecordKey.isRecordKey(key) || JSON.stringify(operation) === JSON.stringify(originalQueue[key])) continue;
                        if (operation?.type === 'delete') this.deleteValue(key);
                        else if (operation?.type === 'set' && operation.data) this.setValue(key, operation.data);
                    }
                }
            } catch (error) { console.warn(`${TAG} 跨域写入队列待下次启动清理`, error); }
            // 旧库可能被其他标签页继续写入，不能在迁移完成后整库清空。
            // 保留旧库恢复副本；主存完整备份仅使用指定权威主库。
            return { count: merged.size, targetId };
        },
        // 退出前的只读盘点：只看不写，任何一条读不全就返回 ok=false。
        // identical = GM 残留但内容与冷库逐字节相同的键（可以安全清掉）；
        // keepOnly   = 只存在于 GM 的键（切回后就是热层记录，原样保留）；
        // conflict   = 同键但内容不同（此时切回会在热层/冷库各留一份不一致的副本，必须拒绝）。
        async preparePrimaryExit() {
            if (!this._isDatabaseOrigin()) return { ok: false, reason: '请到 B 站历史页面执行这个操作' };
            if (!this.isPrimaryMode()) return { ok: false, reason: '当前不在 DB 主存模式，不需要退出' };
            await ColdArchiveStore.reconcileDirectory();
            await Promise.all([...this._pendingWrites.values()]);
            const queued = Object.keys(this._queue()).filter(key => RecordKey.isRecordKey(key));
            if (queued.length) {
                return { ok: false, reason: `还有 ${queued.length} 条写入没完成落盘（${queued.slice(0, 3).join('、')}${queued.length > 3 ? '…' : ''}），请稍后重试` };
            }
            const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
            const meta = primaryId && ColdArchiveStore.getMeta(primaryId);
            if (!meta) return { ok: false, reason: '找不到当前主库，无法把它登记为归档库' };
            const rows = await ColdArchiveStore.readRecords(primaryId);
            const cold = new Map(rows.map(row => [row.key, row.data]));
            const identical = [];
            const keepOnly = [];
            const conflict = [];
            for (const key of GMNative.listValues().filter(RecordKey.isRecordKey)) {
                const raw = GMNative.getValue(key, null);
                if (raw === null) continue;
                if (!cold.has(key)) { keepOnly.push(key); continue; }
                if (JSON.stringify(cold.get(key)) === JSON.stringify(raw)) identical.push(key);
                else conflict.push(key);
            }
            return { ok: true, primaryId, dbName: meta.name, count: cold.size, identical, keepOnly, conflict };
        },

        // 启用主存前的预估：只读汇总，用来在确认框里写清“要搬多少条”。
        async previewPrimaryEnable() {
            if (!this._isDatabaseOrigin()) return { ok: false, reason: '请到 B 站历史页面执行这个操作' };
            await ColdArchiveStore.reconcileDirectory();
            const { merged, rawGM } = await this._readMergedRecords();
            const queued = Object.keys(this._queue()).filter(key => RecordKey.isRecordKey(key));
            const databases = ColdArchiveStore.list().filter(meta => !meta.unavailable).length;
            return { ok: true, total: merged.size, gmCount: rawGM.size, coldCount: databases, queued: queued.length };
        },

        // 退出 DB 主存模式：不搬运任何记录，把当前主库直接当成一份普通冷库，
        // 热层清空后由 GM 重新开始记录。全程只改开关，不动记录内容。
        async disablePrimaryMode() {
            const prep = await this.preparePrimaryExit();
            if (!prep.ok) throw new Error(prep.reason);
            if (prep.conflict.length) {
                throw new Error(`GM 里有 ${prep.conflict.length} 条记录与冷库同名但内容不同（${prep.conflict.slice(0, 3).join('、')}${prep.conflict.length > 3 ? '…' : ''}），` +
                    '为免产生两份不一致的副本，本次不执行。请先导出完整备份，再手动处理这些记录');
            }
            // 盘点与真正落盘之间可能被其他标签页改动，写入前再核一次。
            const again = await this.preparePrimaryExit();
            if (!again.ok) throw new Error(again.reason);
            if (again.conflict.length) throw new Error(`复核时发现 ${again.conflict.length} 条同键不同内容，本次不执行`);
            const settings = GMNative.getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
            const prev = GMNative.getValue(COLD_PRIMARY_PREV_KEY, null) || {};
            const restoreAge = Math.max(1, Number(prev.ageDays) || 30);
            const targetId = again.primaryId;
            // 先写设置、最后才关主存标志：中途失败仍然是主存模式，不会留下“模式已关但库没登记”的半态。
            GMNative.setValue(COLD_ARCHIVE_SETTINGS_KEY, {
                ...settings,
                ageDays: restoreAge,
                targetId,
                enabled: settings.enabled === true,
                updatedAt: Date.now()
            });
            GMNative.setValue(COLD_PRIMARY_MODE_KEY, false);
            GMNative.deleteValue(COLD_PRIMARY_DB_KEY);
            GMNative.deleteValue(COLD_PRIMARY_PREV_KEY);
            // 只清掉“与冷库逐字节相同”的残留副本：宁可多留一份热层记录，也不按猜测删。
            let cleared = 0;
            for (const key of again.identical) {
                try {
                    GMNative.deleteValue(key);
                    if (GMNative.getValue(key, null) === null) cleared++;
                } catch (error) { console.warn(`${TAG} GM 残留副本待下次启动清理：${key}`, error); }
            }
            CONFIG.COLD_PRIMARY_MODE = false;
            CONFIG.COLD_ARCHIVE_AGE_DAY = restoreAge;
            CONFIG.COLD_ARCHIVE_TARGET_ID = targetId;
            this._activeId = '';
            this._ready = false;
            this._degraded = false;
            this._cache = new Map();
            // 索引必须丢掉重算：主存模式的索引来自数据库，切回后热层是空的，
            // 沿用旧索引会让历史面板继续显示已经不在热层里的记录。
            HistoryViewIndex._index = null;
            HistoryViewIndex._ready = false;
            RecordStore._keyIndex = null;
            refreshOpenHistoryLists();
            HistoryListRenderer._scheduleStorageLabelUpdate();
            return {
                ok: true,
                count: again.count,
                cleared,
                kept: again.keepOnly.length,
                ageDays: restoreAge,
                dbName: again.dbName
            };
        },

        _migrationState: 'idle',
        _migrationPromise: null,
        async enablePrimaryMode() {
            if (this._migrationPromise) return this._migrationPromise;
            if (this.isPrimaryMode()) return { count: this._cache.size, targetId: this._activeId };
            this._migrationState = 'running';
            this._migrationPromise = Promise.all([...this._pendingWrites.values()])
                .then(() => StorageOperations.run([], async () => {
                    // 等锁期间可能已由另一个标签页完成迁移，不能再次汇总旧恢复副本。
                    if (this.isPrimaryMode()) {
                        await this._initialize();
                        return { count: this._cache.size, targetId: this._activeId };
                    }
                    return this._migrateToPrimary(true);
                }, true)).then(result => {
                this._migrationState = 'succeeded';
                return result;
            }, error => {
                this._migrationState = 'failed';
                throw error;
            }).finally(() => { this._migrationPromise = null; });
            return this._migrationPromise;
        },
        _initializationPromise: null,
        async initialize() {
            if (!this.isPrimaryMode()) return;
            if (!this._isDatabaseOrigin()) return;
            if (this._initializationPromise) return this._initializationPromise;
            this._initializationPromise = Promise.all([...this._pendingWrites.values()])
                .then(() => StorageOperations.run([], () => this._initialize(), true))
                .finally(() => { this._initializationPromise = null; });
            return this._initializationPromise;
        },
        async _initialize() {
            try {
                const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                const meta = primaryId && ColdArchiveStore.getMeta(primaryId);
                if (!meta) throw new Error('DB 主存库目录缺失；旧库副本不会自动恢复为有效数据');
                const rows = await ColdArchiveStore.readRecords(primaryId);
                const records = new Map(rows.map(row => [row.key, RecordNormalizer.normalize(row.data)]));
                const queue = this._queue();
                const queueSnapshot = JSON.stringify(queue);
                const updates = [];
                for (const [key, operation] of Object.entries(queue)) {
                    if (!RecordKey.isRecordKey(key)) continue;
                    if (operation?.type === 'delete') {
                        records.delete(key);
                        updates.push({ key, type: 'delete' });
                    } else if (operation?.type === 'set' && operation.data) {
                        const data = this._mergeQueuedRecord(key, records.get(key), operation);
                        records.set(key, data);
                        updates.push({ key, type: 'set', data, lastTs: ColdArchiveStore._recordTimestampRange(data).maxTs });
                    }
                }
                if (updates.length) {
                    const db = await ColdArchiveStore._open(meta);
                    try {
                        await new Promise((resolve, reject) => {
                            const tx = db.transaction(ColdArchiveStore.RECORDS_STORE, 'readwrite');
                            const store = tx.objectStore(ColdArchiveStore.RECORDS_STORE);
                            updates.forEach(update => update.type === 'delete' ? store.delete(update.key) : store.put({
                                key: update.key, data: update.data, lastTs: update.lastTs
                            }));
                            tx.oncomplete = resolve;
                            tx.onerror = () => reject(tx.error || new Error('应用跨域待处理操作失败'));
                            tx.onabort = () => reject(tx.error || new Error('应用跨域待处理操作已中止'));
                        });
                    } finally { db.close(); }
                    const persisted = new Map((await ColdArchiveStore.readRecords(primaryId)).map(row => [row.key, row.data]));
                    for (const update of updates) {
                        if (update.type === 'delete' ? persisted.has(update.key) : JSON.stringify(persisted.get(update.key)) !== JSON.stringify(update.data)) {
                            throw new Error(`应用跨域待处理操作核验失败：${update.key}`);
                        }
                    }
                }
                this._activeId = primaryId;
                // 读库期间本页可能已产生新乐观写入，它们正在等待维护锁，不能用旧快照盖掉。
                for (const key of this._pendingWrites.keys()) {
                    if (this._cache.has(key)) records.set(key, this._cache.get(key));
                    else records.delete(key);
                }
                this._cache = records;
                this._ready = true;
                this._degraded = false;
                const currentQueue = this._queue();
                if (JSON.stringify(currentQueue) === queueSnapshot && !Object.keys(queue).some(key => this._pendingWrites.has(key))) {
                    GMNative.deleteValue(COLD_WRITE_QUEUE_KEY);
                }
            } catch (error) {
                this._degraded = true;
                this._ready = false;
                console.error(`${TAG} DB 主存暂不可用；仍保留 GM 数据并进入待恢复状态：`, error);
                throw error;
            }
        },
        async refreshKey(key, committed = false) {
            if (!this.isPrimaryMode() || !this._isDatabaseOrigin() || !this._activeId) return this.getValue(key, null);
            if (committed && this._pendingWrites.has(key)) return this.getValue(key, null);
            const row = await ColdArchiveStore.getRecord(this._activeId, key);
            if (this._pendingWrites.has(key)) return this.getValue(key, null);
            const queued = committed ? null : this._queue()[key];
            if (queued?.type === 'delete') { this._cache.delete(key); return null; }
            const value = queued?.type === 'set' ? this._mergeQueuedRecord(key, row?.data, queued) : row?.data;
            if (value) this._cache.set(key, value); else this._cache.delete(key);
            return value || null;
        }
    };

    // ── 子模块 S4 · 冷库目录管理（ColdArchiveApi）：扫描、登记、归档那些按钮的实现 ──
    // 冷库目录的管理与迁移操作只在 history 页面提供。
