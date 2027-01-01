    const StorageOperations = {
        _tail: Promise.resolve(),
        _warned: false,
        get crossTabSafe() { return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'; },
        run(keys, action, exclusive = false) {
            const ids = [...new Set(keys)].sort();
            if (this.crossTabSafe) {
                const lockNext = index => index === ids.length ? action()
                    : navigator.locks.request(`bvh-record:${ids[index]}`, () => lockNext(index + 1));
                return navigator.locks.request('bvh-record-maintenance', { mode: exclusive ? 'exclusive' : 'shared' }, () => lockNext(0));
            }
            if (!this._warned) {
                this._warned = true;
                console.warn(`${TAG} 浏览器不支持 Web Locks，写入仅在本页串行；跨标签并发未保证。`);
            }
            const result = this._tail.catch(() => {}).then(action);
            this._tail = result.catch(() => {});
            return result;
        },
        async publish(key, operationId = '') {
            // 主存远端刷新使用已提交数据；待处理队列仍由原有恢复入口处理。
            if (StorageRouter.isPrimaryMode()) await StorageRouter.refreshKey(key, true);
            RecordStore._refreshIndexKey(key);
            HistoryViewIndex.updateKey(key, StorageRouter.getValue(key, null), StorageRouter.getValue(key, null) === null);
            RecordStore._clearExportedMark(key);
            RecordStore._broadcastCommitted(key, operationId);
        },
        async verifyRows(id, expected) {
            for (const [key, row] of expected) {
                const saved = await ColdArchiveStore.getRecord(id, key);
                if (!saved || JSON.stringify(saved.data) !== JSON.stringify(row.data)) throw new Error(`冷库回读核验失败：${key}`);
            }
        }
    };

    // ── 子模块 S2 · 冷库读写（ColdArchiveStore）：库发现、单条读写、合并与失效标记 ──
    // IndexedDB 冷层：自动发现已有库；不支持数据库枚举时使用 GM 目录。
    const ColdArchiveStore = {
        DB_PREFIX: 'bvh_cold_',
        DB_VERSION: 1,
        RECORDS_STORE: 'records',
        META_STORE: 'metadata',
        _directory() {
            const saved = GM_getValue(COLD_DIRECTORY_KEY, []);
            return Array.isArray(saved) ? saved.filter(item => item && typeof item.id === 'string' && item.name?.startsWith(this.DB_PREFIX)) : [];
        },
        async reconcileDirectory() {
            const known = new Map(this._directory().map(meta => [meta.id, meta]));
            const reconciled = new Map(known);
            const validated = new Set();
            const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
            const markUnavailable = (id, meta, error, databaseMissing = false) => {
                const reason = error?.message || String(error || '冷库不可用');
                if (id !== primaryId && (Number(meta?.count) || 0) <= 0 && databaseMissing) {
                    reconciled.delete(id);
                    return;
                }
                reconciled.set(id, { ...meta, unavailable: true, unavailableReason: reason, databaseMissing });
            };
            const readMetadata = async (id, name) => {
                const db = await this._open({ id, name });
                try {
                    const dbMeta = await new Promise((resolve, reject) => {
                        const request = db.transaction(this.META_STORE, 'readonly').objectStore(this.META_STORE).get('database');
                        request.onsuccess = () => resolve(request.result || null);
                        request.onerror = () => reject(request.error || new Error('读取库元信息失败'));
                    });
                    if (!dbMeta) return null;
                    if (dbMeta.id !== id || dbMeta.name !== name || !name.startsWith(this.DB_PREFIX)) {
                        throw new Error('数据库元信息与数据库名称不匹配');
                    }
                    return dbMeta;
                } finally { db.close(); }
            };

            if (typeof indexedDB.databases === 'function') {
                try {
                    const databases = await indexedDB.databases();
                    const databaseNames = new Set(databases.map(info => String(info?.name || '')));
                    for (const [id, meta] of known) {
                        if (databaseNames.has(meta.name)) continue;
                        validated.add(id);
                        markUnavailable(id, meta, new Error('冷库目录存在，但数据库已丢失'), true);
                    }
                    for (const info of databases) {
                        const name = String(info?.name || '');
                        if (!name.startsWith(this.DB_PREFIX)) continue;
                        const id = name.slice(this.DB_PREFIX.length);
                        if (!id) continue;
                        try {
                            const dbMeta = await readMetadata(id, name);
                            if (dbMeta) reconciled.set(id, { ...dbMeta, unavailable: false, unavailableReason: '', metadataMissing: false, databaseMissing: false });
                            else reconciled.set(id, {
                                ...(known.get(id) || { id, name, createdAt: 0, archivedAt: 0, count: 0, minTs: 0, maxTs: 0 }),
                                unavailable: false,
                                unavailableReason: '',
                                databaseMissing: false,
                                metadataMissing: true
                            });
                            validated.add(id);
                        } catch (error) {
                            markUnavailable(id, known.get(id) || { id, name }, error);
                            console.warn(`${TAG} 无法自动识别冷库 ${name}`, error);
                        }
                    }
                } catch (error) {
                    console.warn(`${TAG} IndexedDB 数据库枚举不可用，使用已登记冷库目录`, error);
                }
            }

            for (const [id, meta] of known) {
                if (validated.has(id)) continue;
                try {
                    const dbMeta = await readMetadata(id, meta.name);
                    if (dbMeta) reconciled.set(id, { ...meta, ...dbMeta, unavailable: false, unavailableReason: '', metadataMissing: false, databaseMissing: false });
                    else reconciled.set(id, { ...meta, unavailable: false, unavailableReason: '', metadataMissing: true, databaseMissing: false });
                } catch (error) {
                    markUnavailable(id, meta, error);
                    console.warn(`${TAG} 无法校验冷库目录项 ${meta.name}`, error);
                }
            }
            this._saveDirectory([...reconciled.values()]);
            return this.list();
        },
        async deleteEmptyDatabases() {
            return StorageOperations.run([], () => this._deleteEmptyDatabases(), true);
        },
        async _deleteEmptyDatabases() {
            await this.reconcileDirectory();
            const removed = [];
            for (const meta of this._directory()) {
                // 主库存储连接仍在使用，空主库也必须保留。
                if (meta.id === GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || meta.id === StorageRouter._activeId) continue;
                if (meta.unavailable) continue;
                const db = await this._open(meta);
                let count;
                try {
                    count = await new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).count();
                        request.onsuccess = () => resolve(Number(request.result) || 0);
                        request.onerror = () => reject(request.error || new Error('检查冷库记录数失败'));
                    });
                } finally { db.close(); }
                if (count !== 0) continue;
                await new Promise((resolve, reject) => {
                    const request = indexedDB.deleteDatabase(meta.name);
                    request.onsuccess = resolve;
                    request.onerror = () => reject(request.error || new Error(`删除空冷库失败：${meta.name}`));
                    request.onblocked = () => reject(new Error(`冷库 ${meta.name} 正被其他页面使用；关闭其他 B 站页面后重试`));
                });
                removed.push(meta.id);
                this._saveDirectory(this._directory().filter(item => item.id !== meta.id));
            }
            if (removed.length) {
                const settings = GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
                if (removed.includes(settings.targetId)) {
                    const next = this.list()[0];
                    GM_setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, targetId: next?.id || '' });
                    CONFIG.COLD_ARCHIVE_TARGET_ID = next?.id || '';
                }
            }
            return { removed, remaining: this.list() };
        },
        async removeMissingDatabaseRegistration(id) {
            if (location.hostname !== 'www.bilibili.com' || location.protocol !== 'https:') {
                throw new Error('请到 B 站历史页面移除旧库登记');
            }
            await this.reconcileDirectory();
            const meta = this.getMeta(id);
            if (!meta) throw new Error('旧冷库登记不存在，可能已被自动清理');
            if (meta.id === GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || meta.id === StorageRouter._activeId) {
                throw new Error('主存库或正在使用的冷库不能移除');
            }
            if (!meta.unavailable || meta.databaseMissing !== true) {
                throw new Error('只能移除已确认不存在的旧冷库登记；实际存在但结构异常的数据库需先导出或修复');
            }
            if (typeof indexedDB.databases !== 'function') {
                throw new Error('当前浏览器不能可靠枚举数据库，无法确认旧库已不存在，因此不移除登记');
            }
            const databases = await indexedDB.databases();
            if (databases.some(info => String(info?.name || '') === meta.name)) {
                throw new Error('数据库实体仍然存在，已停止移除；请先刷新数据库信息');
            }
            const current = this.getMeta(id);
            if (id === GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || id === StorageRouter._activeId) {
                throw new Error('该冷库已成为主存库或活动库，已停止移除');
            }
            if (!current || current.name !== meta.name || !current.unavailable || !current.databaseMissing) {
                throw new Error('冷库登记状态已变化，请刷新数据库信息后重试');
            }
            this._saveDirectory(this._directory().filter(item => item.id !== id));
            const settings = GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
            if (settings.targetId === id || CONFIG.COLD_ARCHIVE_TARGET_ID === id) {
                const next = this.list().find(item => !item.unavailable);
                GM_setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, targetId: next?.id || '', updatedAt: Date.now() });
                CONFIG.COLD_ARCHIVE_TARGET_ID = next?.id || '';
            }
            return meta;
        },
        _saveDirectory(items) {
            GM_setValue(COLD_DIRECTORY_KEY, items);
        },
        _makeId() {
            const random = typeof crypto?.randomUUID === 'function'
                ? crypto.randomUUID().replace(/-/g, '')
                : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
            return `${Date.now().toString(36)}_${random}`;
        },
        async _open(meta, create = false) {
            if (!window.indexedDB) throw new Error('当前浏览器不支持 IndexedDB');
            return new Promise((resolve, reject) => {
                const request = indexedDB.open(meta.name, this.DB_VERSION);
                let upgradeFailed = false;
                request.onupgradeneeded = () => {
                    // 目录中的库如果已被浏览器清除，不能在查询/归档时悄悄重建一个空库。
                    if (!create) {
                        upgradeFailed = true;
                        request.transaction.abort();
                        return;
                    }
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.RECORDS_STORE)) {
                        const store = db.createObjectStore(this.RECORDS_STORE, { keyPath: 'key' });
                        store.createIndex('lastTs', 'lastTs', { unique: false });
                    }
                    if (!db.objectStoreNames.contains(this.META_STORE)) db.createObjectStore(this.META_STORE, { keyPath: 'key' });
                };
                request.onsuccess = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.RECORDS_STORE) || !db.objectStoreNames.contains(this.META_STORE)) {
                        db.close();
                        reject(new Error('冷库结构缺失，请检查浏览器的站点数据'));
                        return;
                    }
                    db.onversionchange = () => db.close();
                    resolve(db);
                };
                request.onerror = () => reject(upgradeFailed
                    ? new Error('冷库目录存在，但数据库已丢失；请先从备份导入新冷库')
                    : (request.error || new Error(create ? '创建冷库失败' : '冷库无法打开，请检查浏览器的站点数据')));
                request.onblocked = () => reject(new Error('冷库正在被其他标签页占用，请关闭其他历史页后重试'));
            });
        },
        async create() {
            const id = this._makeId();
            const meta = { id, name: `${this.DB_PREFIX}${id}`, createdAt: Date.now(), archivedAt: 0, count: 0, minTs: 0, maxTs: 0 };
            if (this._directory().some(item => item.name === meta.name)) throw new Error('数据库名冲突，请重新创建冷库');
            const db = await this._open(meta, true);
            try {
                await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.META_STORE, 'readwrite');
                    tx.objectStore(this.META_STORE).put({ key: 'database', ...meta });
                    tx.oncomplete = resolve;
                    tx.onerror = () => reject(tx.error || new Error('写入冷库元数据失败'));
                    tx.onabort = () => reject(tx.error || new Error('写入冷库元数据已中止'));
                });
            } finally { db.close(); }
            const directory = this._directory();
            directory.push(meta);
            this._saveDirectory(directory);
            return meta;
        },
        list() {
            return this._directory().sort((a, b) => Number(b.archivedAt || b.createdAt) - Number(a.archivedAt || a.createdAt));
        },
        getMeta(id) {
            return this._directory().find(item => item.id === id) || null;
        },
        _recordTimestampRange(data) {
            let minTs = 0, maxTs = 0;
            const collect = value => {
                if (!value || typeof value !== 'object') return;
                const add = raw => {
                    const ts = Number(raw);
                    if (!Number.isFinite(ts) || ts <= 0) return;
                    if (!minTs || ts < minTs) minTs = ts;
                    if (ts > maxTs) maxTs = ts;
                };
                (Array.isArray(value.snapshots) ? value.snapshots : []).forEach(snapshot => add(snapshot?.ts));
                add(value.lastTs);
            };
            if (data?.type === 'collection') {
                collect(data.legacyAggregate);
                (data.parts || []).forEach(collect);
            } else collect(data);
            return { minTs, maxTs };
        },
        async putRecords(id, records, options = {}) {
            return StorageOperations.run(records.map(row => row.key), () => this._putRecords(id, records, options));
        },
        async _putRecords(id, records, { skipExisting = false, mergeExisting = false, preferIncomingTitle = false } = {}) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                // Records and their directory metadata must commit together. A retry after
                // a failed GM directory write can then reconcile from the committed DB.
                const result = await new Promise((resolve, reject) => {
                    const tx = db.transaction([this.RECORDS_STORE, this.META_STORE], 'readwrite');
                    const store = tx.objectStore(this.RECORDS_STORE);
                    const insertedKeys = [];
                    const existingKeys = [];
                    const writtenRecords = new Map();
                    let pendingMerges = 0;
                    let metadataStarted = false;
                    let updated;
                    const writeValue = (record, existing = null) => {
                        const data = mergeExisting && existing
                            ? StorageRouter._mergeRecords(record.key, existing.data, record.data)
                            : RecordNormalizer.normalize(record.data);
                        if (preferIncomingTitle && existing && typeof record.data.title === 'string' && record.data.title.trim()) {
                            // 合集容器按 titleSource 等级比较（video < official < collection）；
                            // 扁平记录沿用“player 标题 > official”的旧优先级。低等级永远压不掉高等级标题。
                            const titlePriority = value => {
                                if (!value || !String(value?.title || '').trim()) return 0;
                                if (value.type === 'collection') return CONTAINER_TITLE_RANK[value.titleSource] || CONTAINER_TITLE_RANK.official;
                                return value.titleSource === 'official' ? 1 : 2;
                            };
                            if (titlePriority(record.data) >= titlePriority(existing.data)
                                && Number(record.data.lastTs) > Number(existing.data.lastTs)) {
                                data.title = record.data.title;
                                if (CONTAINER_TITLE_SOURCES.includes(record.data.titleSource)) data.titleSource = record.data.titleSource;
                                else delete data.titleSource;
                            }
                        }
                        const range = this._recordTimestampRange(data);
                        const value = { key: record.key, data, lastTs: range.maxTs };
                        const request = store.put(value);
                        request.onsuccess = () => {
                            writtenRecords.set(record.key, value);
                            if (mergeExisting && existing) existingKeys.push(record.key);
                            else insertedKeys.push(record.key);
                            pendingMerges--;
                            startMetadataWhenReady();
                        };
                        request.onerror = () => { pendingMerges--; };
                    };
                    const startMetadataWhenReady = () => {
                        if (!mergeExisting || pendingMerges !== 0 || metadataStarted) return;
                        metadataStarted = true;
                        rebuildMetadata();
                    };
                    const rebuildMetadata = () => {
                        let count = 0, minTs = 0, maxTs = 0;
                        const cursorRequest = store.openCursor();
                        cursorRequest.onsuccess = () => {
                            const cursor = cursorRequest.result;
                            if (!cursor) {
                                updated = { ...meta, count, minTs, maxTs, archivedAt: Date.now() };
                                tx.objectStore(this.META_STORE).put({ ...updated, key: 'database' });
                                return;
                            }
                            count++;
                            const range = this._recordTimestampRange(cursor.value.data);
                            if (range.minTs && (!minTs || range.minTs < minTs)) minTs = range.minTs;
                            if (range.maxTs > maxTs) maxTs = range.maxTs;
                            cursor.continue();
                        };
                        cursorRequest.onerror = () => { tx.abort(); };
                    };
                    tx.oncomplete = () => resolve({ insertedKeys, existingKeys, meta: updated, writtenRecords });
                    tx.onabort = () => reject(tx.error || new Error('冷库写入已中止'));
                    tx.onerror = () => reject(tx.error || new Error('写入冷库事务失败'));
                    for (const record of records) {
                        if (!record || !RecordKey.isRecordKey(record.key) || !record.data) continue;
                        if (mergeExisting) {
                            pendingMerges++;
                            const getRequest = store.get(record.key);
                            getRequest.onsuccess = () => writeValue(record, getRequest.result || null);
                            getRequest.onerror = () => { pendingMerges--; tx.abort(); };
                            continue;
                        }
                        const value = { key: record.key, data: record.data, lastTs: Number(record.lastTs) || 0 };
                        const request = skipExisting ? store.add(value) : store.put(value);
                        request.onsuccess = () => insertedKeys.push(record.key);
                        if (skipExisting) request.onerror = event => {
                            if (request.error?.name !== 'ConstraintError') return;
                            existingKeys.push(record.key);
                            event.preventDefault();
                            event.stopPropagation();
                        };
                    }
                    if (mergeExisting) {
                        startMetadataWhenReady();
                        return;
                    }
                    // Rebuild metadata from committed rows, including existing duplicate keys.
                    // This repairs a stale GM directory after an earlier interrupted run.
                    let count = 0, minTs = 0, maxTs = 0;
                    const cursorRequest = store.openCursor();
                    cursorRequest.onsuccess = () => {
                        const cursor = cursorRequest.result;
                        if (!cursor) {
                            updated = { ...meta, count, minTs, maxTs, archivedAt: Date.now() };
                            tx.objectStore(this.META_STORE).put({ ...updated, key: 'database' });
                            return;
                        }
                        count++;
                        const range = this._recordTimestampRange(cursor.value.data);
                        if (range.minTs && (!minTs || range.minTs < minTs)) minTs = range.minTs;
                        if (range.maxTs > maxTs) maxTs = range.maxTs;
                        cursor.continue();
                    };
                });
                // If GM_setValue fails, callers retain hot records. The IDB metadata is
                // already durable and a subsequent attempt can safely reconcile it.
                this._saveDirectory(this._directory().map(item => item.id === id ? result.meta : item));
                return {
                    inserted: result.insertedKeys.length,
                    insertedKeys: result.insertedKeys,
                    existingKeys: result.existingKeys,
                    writtenRecords: result.writtenRecords
                };
            } finally {
                db.close();
            }
        },
        async count(id) {
            const meta = this.getMeta(id);
            if (!meta) return 0;
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).count();
                    request.onsuccess = () => resolve(request.result || 0);
                    request.onerror = () => reject(request.error || new Error('读取冷库数量失败'));
                });
            } finally { db.close(); }
        },
        async readRecords(id) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('冷库目录已变更，请刷新设置后重试');
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const records = [];
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).openCursor();
                    request.onsuccess = () => {
                        const cursor = request.result;
                        if (!cursor) { resolve(records); return; }
                        records.push(cursor.value);
                        cursor.continue();
                    };
                    request.onerror = () => reject(request.error || new Error('读取冷库失败'));
                });
            } finally { db.close(); }
        },
        // 逐行扫描一个冷库，边读边把行交给 onRow，不在内存里攒整库副本。
        // readRecords 会把整个库读成一个数组，冷库上万条时峰值很高；这里只做"按条件筛候选"
        // 这类只需要个别字段的事，攒候选由调用方自己决定。
        // 有上限也有超时：一个库扫不完总比整个功能卡死好，返回 stopped 说明是超时、超上限
        // 还是库本身不可用，调用方据此提示用户。
        //
        // 分页 + 页间让出：IndexedDB 的事务一旦让出事件循环就失效，所以不能在同一条 cursor
        // 链里 sleep，只能一页一个新事务、页与页之间让主线程喘口气。否则上万行连续跑，
        // 页面会在这几秒里完全没有响应（点关闭都点不动），用户会认定是脚本卡死。
        async scanRecords(id, { onRow = null, limitRows = 20000, timeoutMs = 8000, pageSize = 800 } = {}) {
            const meta = this.getMeta(id);
            if (!meta) return { scanned: 0, stopped: 'missing' };
            const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 8000);
            // 没有 IDBKeyRange 就没法从上次读到的位置续读，只能退化成一次读完，
            // 否则"分页"会变成反复从头读同一段。
            const canPage = typeof IDBKeyRange !== 'undefined';
            const perPage = canPage ? Math.max(50, Math.min(5000, Number(pageSize) || 800)) : Number.MAX_SAFE_INTEGER;
            let scanned = 0;
            let stopped = '';
            let lastKey = null;
            while (!stopped) {
                if (Date.now() > deadline) { stopped = 'timeout'; break; }
                let batch = 0;
                let nextKey = null;
                let db = null;
                try {
                    db = await this._open(meta);
                    const range = canPage && lastKey != null ? IDBKeyRange.lowerBound(lastKey, true) : null;
                    await new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly')
                            .objectStore(this.RECORDS_STORE).openCursor(range);
                        request.onsuccess = () => {
                            const cursor = request.result;
                            if (!cursor) { resolve(); return; }
                            scanned += 1;
                            batch += 1;
                            nextKey = cursor.primaryKey !== undefined ? cursor.primaryKey : cursor.key;
                            if (scanned > limitRows) { stopped = 'limit'; resolve(); return; }
                            try { onRow?.(cursor.value); } catch (_) { /* 单行出错不该中断整轮扫描 */ }
                            // 这一页读够了就收手，事务正常结束；下一页另开事务并让出主线程。
                            if (batch >= perPage) { resolve(); return; }
                            cursor.continue();
                        };
                        request.onerror = () => reject(request.error || new Error('读取冷库失败'));
                    });
                } catch (error) {
                    stopped = String(error?.message || error || '读取冷库失败');
                } finally {
                    try { db?.close(); } catch (_) {}
                }
                // 没有前进（空库、或主键读不出来）就停，避免死循环。
                if (stopped || nextKey == null || nextKey === lastKey) break;
                lastKey = nextKey;
                if (scanned >= limitRows) break;
                // 让出主线程：给界面一次响应点击、重绘的机会。
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            return { scanned, stopped };
        },
        // 一次连接内并发取多条：IndexedDB 的 get 本来就是并发请求，逐条 await 只是把 N 次往返
        // 拉成 N 个事件循环回合。归档的回读校验与台账释放都按这个走，返回顺序与入参一致。
        async _readMany(id, keys) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const list = Array.isArray(keys) ? keys : [];
            if (!list.length) return [];
            const db = await this._open(meta);
            try {
                return await Promise.all(list.map(key => new Promise((resolve, reject) => {
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).get(key);
                    request.onsuccess = () => resolve(request.result || null);
                    request.onerror = () => reject(request.error || new Error('读取冷库记录失败'));
                })));
            } finally { try { db.close(); } catch (_) {} }
        },
        // 只读键的游标：收集"这个库里有哪些键"时，值里带着标题与快照，比键重一个数量级，
        // 整库读成数组只为拿键名既慢又占内存。与 scanRecords 一样分页并页间让出主线程。
        async scanKeys(id, { onKeys = null, limitRows = 20000, timeoutMs = 8000, pageSize = 800 } = {}) {
            const meta = this.getMeta(id);
            if (!meta) return { keys: [], scanned: 0, stopped: 'missing' };
            const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 8000);
            const canPage = typeof IDBKeyRange !== 'undefined';
            const perPage = canPage ? Math.max(50, Math.min(5000, Number(pageSize) || 800)) : Number.MAX_SAFE_INTEGER;
            const keys = [];
            let scanned = 0;
            let stopped = '';
            let lastKey = null;
            while (!stopped) {
                if (Date.now() > deadline) { stopped = 'timeout'; break; }
                let batch = 0;
                let nextKey = null;
                let db = null;
                try {
                    db = await this._open(meta);
                    const range = canPage && lastKey != null ? IDBKeyRange.lowerBound(lastKey, true) : null;
                    await new Promise((resolve, reject) => {
                        const objectStore = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE);
                        // openKeyCursor 只加载主键，最省；个别环境（含测试桩）没有它时退回普通游标，
                        // 仍按 primaryKey 取值，页面逻辑不受影响。
                        const request = typeof objectStore.openKeyCursor === 'function'
                            ? objectStore.openKeyCursor(range)
                            : objectStore.openCursor(range);
                        request.onsuccess = () => {
                            const cursor = request.result;
                            if (!cursor) { resolve(); return; }
                            scanned += 1;
                            batch += 1;
                            nextKey = cursor.primaryKey !== undefined ? cursor.primaryKey : cursor.key;
                            keys.push(nextKey);
                            if (scanned > limitRows) { stopped = 'limit'; resolve(); return; }
                            try { onKeys?.(nextKey); } catch (_) { /* 单个键回调出错不该中断整轮扫描 */ }
                            if (batch >= perPage) { resolve(); return; }
                            cursor.continue();
                        };
                        request.onerror = () => reject(request.error || new Error('读取冷库键失败'));
                    });
                } catch (error) {
                    stopped = String(error?.message || error || '读取冷库键失败');
                } finally {
                    try { db?.close(); } catch (_) {}
                }
                if (stopped || nextKey == null || nextKey === lastKey) break;
                lastKey = nextKey;
                if (scanned >= limitRows) break;
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            return { keys, scanned, stopped };
        },
        async getRecord(id, key) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).get(key);
                    request.onsuccess = () => resolve(request.result || null);
                    request.onerror = () => reject(request.error || new Error('读取冷库记录失败'));
                });
            } finally { db.close(); }
        },
        // 这条记录可能同时躺在多个冷库里；逐个点读，返回 { ids, data（多库合并后） }。
        // 每库只开一次连接、一次批量 get，不遍历整库——用于“归档记录就地纠错”。
        async locateRecords(keys) {
            const wanted = [...new Set((Array.isArray(keys) ? keys : [keys])
                .filter(key => typeof key === 'string' && key))];
            const located = new Map();
            if (!wanted.length) return located;
            for (const meta of this.list()) {
                if (!meta || meta.unavailable) continue;
                let db = null;
                try {
                    db = await this._open(meta);
                    const rows = await Promise.all(wanted.map(key => new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).get(key);
                        request.onsuccess = () => resolve({ key, row: request.result || null });
                        request.onerror = () => reject(request.error || new Error('读取冷库记录失败'));
                    })));
                    for (const { key, row } of rows) {
                        if (!row || !row.data) continue;
                        const normalized = RecordNormalizer.normalize(row.data);
                        if (!normalized) continue;
                        const entry = located.get(key) || { ids: [], data: null };
                        if (!entry.ids.includes(meta.id)) entry.ids.push(meta.id);
                        entry.data = entry.data ? StorageRouter._mergeRecords(key, entry.data, normalized) : normalized;
                        located.set(key, entry);
                    }
                } catch (error) {
                    console.warn(`${TAG} 冷库点读失败，跳过该库：${meta.id}`, error);
                } finally {
                    if (db) { try { db.close(); } catch (_) {} }
                }
            }
            return located;
        },
        // 归档记录就地纠正合集标题：只改标题与缺省的归属元数据，不搬回热层、不动观看事实。
        // 调用方必须确认 incoming 是“真合集名”（collectionTitleVerified）；低等级来源绝不进这里。
        async applyCollectionTitleToArchived(key, incoming = {}) {
            const title = String(incoming.title || '').trim();
            if (!title) return { changed: false, reason: 'noTitle' };
            const entry = (await this.locateRecords([key])).get(key);
            if (!entry || !entry.data) return { changed: false, reason: 'missing' };

            const rewrite = value => {
                const current = StorageRouter._clone(value);
                if (!current) return null;
                if (current.type === 'collection') {
                    const changedTitle = applyContainerTitle(current, title, incoming.titleSource || 'collection');
                    let changed = changedTitle;
                    if (!current.collectionKey && incoming.collectionKey) { current.collectionKey = incoming.collectionKey; changed = true; }
                    if (!current.authorName && incoming.authorName) { current.authorName = incoming.authorName; changed = true; }
                    // 容器里的分集标题同样做一次自检：被写成合集名的那几条改成自己的小合集名/第N集。
                    if (repairCollectionPartTitles(current)) changed = true;
                    return changed ? current : null;
                }
                const currentTitle = String(current.collectionTitle || '').trim();
                // 已经是确认过的合集名、但名字不同：不自动推翻，留给人工体检判断。
                if (current.collectionTitleVerified === true && currentTitle && currentTitle !== title) return null;
                let changed = false;
                if (currentTitle !== title) { current.collectionTitle = title; changed = true; }
                if (current.collectionTitleVerified !== true) { current.collectionTitleVerified = true; changed = true; }
                if (!current.collectionKey && incoming.collectionKey) { current.collectionKey = incoming.collectionKey; changed = true; }
                if (!current.authorName && incoming.authorName) { current.authorName = incoming.authorName; changed = true; }
                return changed ? current : null;
            };

            // 先按合并后的当前值试算，没变化就不写盘（避免每次打开视频页都碰一遍冷库）。
            if (!rewrite(entry.data)) return { changed: false, reason: 'noChange' };
            await this.updateMergedRecord(entry.ids, key, latest => {
                const next = rewrite(latest);
                return next || latest;
            });
            return { changed: true, ids: entry.ids.slice() };
        },
        // 只读收集冷库里所有合集容器（不写盘）。分组与纠偏由 reconcileCollectionTitlesNow 统一做：
        // 容器可能一半在冷库、一半在热层，必须在两层合并后按 collectionKey 才能凑成同一组。
        async collectCollectionContainers(limitRows = 8000, onProgress, timeoutMs = 8000) {
            if (!StorageRouter._isDatabaseOrigin()) return { containers: [], reason: 'origin', scanned: 0, databases: 0 };
            const timeout = (promise) => {
                let timer = 0;
                const guard = new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error(`等待 ${timeoutMs}ms 无响应`)), timeoutMs);
                });
                return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
            };
            const containers = [];
            const seen = new Set();
            let scanned = 0;
            const metaList = this.list().filter(meta => meta && !meta.unavailable);
            onProgress?.({ phase: 'start', total: metaList.length, scanned: 0 });
            if (!metaList.length) onProgress?.({ phase: 'empty', total: 0, scanned: 0 });
            let dbIndex = 0;
            for (const meta of metaList) {
                dbIndex++;
                onProgress?.({ phase: 'read', index: dbIndex, total: metaList.length, scanned });
                let rows = [];
                try {
                    // 某个库的 IDB 请求不回调（被别的标签页占用/库已失效）时不能把整趟拖死，超时就跳过。
                    rows = await timeout(this.readRecords(meta.id));
                } catch (error) {
                    console.warn(`${TAG} 冷库容器标题对齐：跳过不可读库 ${meta.id}`, error);
                    continue;
                }
                for (const row of rows) {
                    scanned++;
                    if (scanned > limitRows) return { containers, reason: 'tooLarge', scanned, databases: metaList.length };
                    // 每 300 条让出一次主线程：否则几千条归一化会把转圈动画冻住，看起来像卡死。
                    if (scanned % 300 === 0) {
                        await new Promise(resolve => setTimeout(resolve, 0));
                        onProgress?.({ phase: 'read', index: dbIndex, total: metaList.length, scanned });
                    }
                    const normalized = RecordNormalizer.normalize(row.data);
                    if (!normalized || normalized.type !== 'collection') continue;
                    const groupKey = String(normalized.collectionKey || '').trim();
                    if (!groupKey) continue;
                    // 老记录可能同时有 title（被视频名覆盖）与 collectionTitle（真合集名），把后者带出来做候选。
                    const rawAlt = typeof row.data?.collectionTitle === 'string' ? row.data.collectionTitle.trim() : '';
                    // 同一个键在多个库各有一份：只留一份，避免同容器被判成两条。
                    const dedupe = `${groupKey}\u0000${row.key}`;
                    if (seen.has(dedupe)) continue;
                    seen.add(dedupe);
                    containers.push({
                        ...normalized,
                        key: row.key,
                        collectionKey: groupKey,
                        ...(rawAlt && rawAlt !== String(normalized.title || '').trim() ? { altTitle: rawAlt } : {})
                    });
                }
            }
            return { containers, reason: '', scanned, databases: metaList.length };
        },
        // 冷库侧按键写回标题（跨层编排用；容器级的等级规则仍在 applyCollectionTitleToArchived 里）。
        async applyTitleToArchivedContainer(key, title) {
            try {
                return await this.applyCollectionTitleToArchived(key, { title, titleSource: 'official' });
            } catch (error) {
                console.warn(`${TAG} 冷库容器标题对齐未完成，保留原值：${key}`, error);
                return { changed: false };
            }
        },
        async updateRecord(id, key, update) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.RECORDS_STORE, 'readwrite');
                    const store = tx.objectStore(this.RECORDS_STORE);
                    const request = store.get(key);
                    let changed = false;
                    request.onsuccess = () => {
                        if (!request.result) return;
                        const next = update(request.result.data);
                        if (!next) return;
                        const data = RecordNormalizer.normalize(next);
                        if (!data) return;
                        store.put({ key, data, lastTs: this._recordTimestampRange(data).maxTs });
                        changed = true;
                    };
                    tx.oncomplete = () => resolve(changed);
                    tx.onerror = () => reject(tx.error || new Error('更新冷库记录失败'));
                    tx.onabort = () => reject(tx.error || new Error('更新冷库记录已中止'));
                });
            } finally { db.close(); }
        },
        async deleteRecord(id, key, update = null) {
            return StorageOperations.run([key], () => this._deleteRecord(id, key, update));
        },
        async _deleteRecord(id, key, update = null, expectedData = undefined) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                const changed = await new Promise((resolve, reject) => {
                    const tx = db.transaction([this.RECORDS_STORE, this.META_STORE], 'readwrite');
                    const store = tx.objectStore(this.RECORDS_STORE);
                    const request = store.get(key);
                    let removed = false;
                    request.onsuccess = () => {
                        if (!request.result) return;
                        if (expectedData !== undefined && JSON.stringify(request.result.data) !== expectedData) return;
                        if (update) {
                            const next = update(request.result.data);
                            if (next) {
                                const data = RecordNormalizer.normalize(next);
                                store.put({ key, data, lastTs: this._recordTimestampRange(data).maxTs });
                                removed = true;
                                return;
                            }
                        }
                        store.delete(key);
                        removed = true;
                        const countRequest = store.count();
                        countRequest.onsuccess = () => {
                            const updated = { ...meta, count: countRequest.result, archivedAt: Date.now() };
                            tx.objectStore(this.META_STORE).put({ ...updated, key: 'database' });
                        };
                    };
                    tx.oncomplete = () => resolve(removed);
                    tx.onerror = () => reject(tx.error || new Error('删除冷库记录失败'));
                    tx.onabort = () => reject(tx.error || new Error('删除冷库记录已中止'));
                });
                if (changed) await this.reconcileDirectory();
                return changed;
            } finally { db.close(); }
        },
        // silent：批量任务（如补齐封面）逐条写入时不要每写一条就刷新列表，
        // 否则几百条下来页面一直在重渲染，滚动位置也会来回跳。调用方负责最后刷新一次。
        async updateMergedRecord(ids, key, update, { silent = false } = {}) {
            return StorageOperations.run([key], async () => {
                try { return await this._updateMergedRecord(ids, key, update); }
                finally { if (!silent) refreshOpenHistoryLists(true, { quiet: true }); }
            });
        },
        async _updateMergedRecord(ids, key, update) {
            const sourceIds = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))];
            if (!sourceIds.length) throw new Error('冷库来源不存在');
            let merged = null;
            for (const id of sourceIds) {
                const row = await this.getRecord(id, key);
                if (row?.data) merged = merged ? StorageRouter._mergeRecords(key, merged, row.data) : row.data;
            }
            if (!merged) return false;
            const next = update(RecordNormalizer.normalize(merged));
            if (!next) {
                await this._deleteMergedRecord(sourceIds, key);
                return true;
            }
            const data = RecordNormalizer.normalize(next);
            const failed = [];
            for (const id of sourceIds) {
                try {
                    await this._putRecords(id, [{ key, data, lastTs: this._recordTimestampRange(data).maxTs }]);
                    await StorageOperations.verifyRows(id, new Map([[key, { data }]]));
                } catch (error) { failed.push(`${id}：${error.message}`); }
            }
            RecordStore._clearExportedMark(key);
            if (failed.length) throw new Error(`冷库修改未全部完成；失败库：${failed.join('；')}`);
            await StorageOperations.publish(key);
            return true;
        },
        async deleteMergedRecord(ids, key) {
            return StorageOperations.run([key], async () => {
                try { return await this._deleteMergedRecord(ids, key); }
                finally { refreshOpenHistoryLists(true, { quiet: true }); }
            });
        },
        async _deleteMergedRecord(ids, key, notify = true) {
            const sourceIds = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))];
            let changed = false;
            const failed = [];
            for (const id of sourceIds) {
                try {
                    changed = await this._deleteRecord(id, key) || changed;
                    if (await this.getRecord(id, key)) throw new Error('删除后记录仍存在');
                } catch (error) { failed.push(`${id}：${error.message}`); }
            }
            RecordStore._clearExportedMark(key);
            if (failed.length) throw new Error(`冷库删除未全部完成；失败库：${failed.join('；')}`);
            if (changed && notify) await StorageOperations.publish(key);
            return changed;
        },
        async search(query, hotKeys = new Set()) {
            const recordsByKey = new Map();
            const sourceDatabases = StorageRouter.isPrimaryMode()
                ? [this.getMeta(GMNative.getValue(COLD_PRIMARY_DB_KEY, ''))].filter(Boolean)
                : this.list().filter(meta => !meta.unavailable);
            for (const meta of sourceDatabases) {
                const db = await this._open(meta);
                try {
                    await new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).openCursor();
                        request.onsuccess = () => {
                            const cursor = request.result;
                            if (!cursor) { resolve(); return; }
                            const row = cursor.value;
                            if (row && RecordKey.isRecordKey(row.key)) {
                                const previous = recordsByKey.get(row.key);
                                recordsByKey.set(row.key, {
                                    data: previous ? StorageRouter._mergeRecords(row.key, previous.data, row.data) : row.data,
                                    databaseIds: [...(previous?.databaseIds || []), meta.id]
                                });
                            }
                            cursor.continue();
                        };
                        request.onerror = () => reject(request.error || new Error('搜索冷库失败'));
                    });
                } finally { db.close(); }
            }
            const results = [];
            const seenItems = new Set(hotKeys);
            for (const [key, record] of recordsByKey) {
                for (const item of RecordNormalizer.expandToIndexItems(key, record.data)) {
                    if (seenItems.has(item.key)) continue;
                    seenItems.add(item.key);
                    results.push({ ...item, _coldDatabaseId: record.databaseIds[0], _coldDatabaseIds: record.databaseIds });
                }
            }
            const index = { itemsByKey: Object.fromEntries(results.map(item => [item.key, item])), sortedKeys: results.map(item => item.key) };
            const matcher = HistoryListRenderer._buildRecordMatcher(query, index);
            const matchedCount = results.reduce((count, item) => count + (matcher(item) ? 1 : 0), 0);
            return { index, matcher, matchedCount };
        },
        async importFile(id, file) {
            const raw = JSON.parse(await file.text());
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('JSON 顶层必须是对象');
            const source = raw.format === 'bvh-cold-backup' && raw.records && typeof raw.records === 'object'
                ? raw.records
                : raw.format === 'bvh-history-backup' && raw.records && typeof raw.records === 'object'
                    ? raw.records : raw;
            const incoming = new Map();
            Object.keys(source).forEach(sourceKey => {
                const entry = source[sourceKey];
                const key = RecordKey.isRecordKey(sourceKey) ? sourceKey : (RecordKey.isRecordKey(entry?.key) ? entry.key : null);
                if (!key) return;
                const rawData = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'data') ? entry.data : entry;
                const data = RecordNormalizer.normalize(rawData);
                if (!data) return;
                incoming.set(key, incoming.has(key) ? StorageRouter._mergeRecords(key, incoming.get(key), data) : data);
            });
            return StorageOperations.run([...incoming.keys()], async () => {
                const records = [...incoming].map(([key, data]) => ({ key, data, lastTs: this._recordTimestampRange(data).maxTs }));
                const result = await this._putRecords(id, records, { mergeExisting: true });
                await StorageOperations.verifyRows(id, result.writtenRecords);
                for (const key of incoming.keys()) await StorageOperations.publish(key);
                return { read: incoming.size, inserted: result.inserted, merged: result.existingKeys.length, keys: [...incoming.keys()] };
            });
        },
        readHold() {
            const raw = GM_getValue(COLD_HOLD_KEY, null);
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
            const hold = {};
            for (const [key, entry] of Object.entries(raw)) {
                const at = Number(entry?.at);
                if (!RecordKey.isRecordKey(key) || !Number.isFinite(at) || at <= 0) continue;
                const expireAt = Number(entry?.expireAt);
                hold[key] = {
                    at,
                    // 到期时刻在归档当时定死；为 0 的是旧台账，由 releaseHeldRecords 折算一次后回写。
                    expireAt: Number.isFinite(expireAt) && expireAt > 0 ? expireAt : 0,
                    coldId: typeof entry.coldId === 'string' ? entry.coldId : ''
                };
            }
            return hold;
        },
        writeHold(hold) {
            const entries = Object.entries(hold || {});
            if (!entries.length) { GM_deleteValue(COLD_HOLD_KEY); return; }
            GM_setValue(COLD_HOLD_KEY, Object.fromEntries(entries));
        },
        // 归档后热层的延迟删除：到期时把热层当前值再归档一次（宽限期内可能又看了同一条），
        // 回读校验通过才删热层，避免把宽限期里新增的观看丢掉。
        //
        // 5.x：按目标库分批。原实现是每条一次事务（写 + 回读 + 删除三次往返），台账几百条就是
        // 上千次 IndexedDB 往返，面板上只显示一句“正在归档”时用户会以为卡死。现在同一库的
        // 待释放记录合成一次批量写、一次批量回读，往返次数与条数脱钩。
        async releaseHeldRecords({ retainDays = CONFIG.COLD_HOT_RETAIN_DAY, targetId = null, onProgress = null } = {}) {
            const days = Math.max(0, Number(retainDays) || 0);
            const fallbackMeta = this.getMeta(targetId || CONFIG.COLD_ARCHIVE_TARGET_ID);
            const hold = this.readHold();
            const now = Date.now();
            const windowMs = days * 86400000;
            // 到期判据只看台账里定死的 expireAt。
            // 6.1.17 之前的台账把 expireAt 记成“归档时刻 + 保留天数”，是很久以前就存在、
            // 而语义又是错的：一归档就往后推一个保留期，永远等不到删除，热层因此长期只增不减。
            // 这类旧条目带着“有值但语义错”的 expireAt，用“缺值才重算”判断不出来，于是永远不释放。
            // 现改为按台账版本区分：没有 v2 标记的一律按记录自身观看时间重算一次，
            // 打上版本后固定不变，此后只比绝对值。
            let migrated = false;
            const expireOf = key => {
                const entry = hold[key];
                if (Number(entry.v) >= 2) return entry.expireAt;
                const raw = GM_getValue(key, null);
                const data = raw === null || raw === undefined ? null : RecordNormalizer.normalize(raw);
                // base 为 0 是有效结果（按最旧处理），不能被下面的兜底当成“没取到”再覆盖回归档时刻。
                let base = 0;
                let decided = false;
                if (data) {
                    const range = this._recordTimestampRange(data);
                    if (range.maxTs > 0) { base = range.maxTs; decided = true; }
                    // 没有观看时间但确实是条记录的，按最旧处理，归档即到期。
                    else if (data.title || Number(data.watchCount) > 0 || (Array.isArray(data.parts) && data.parts.length)) { base = 0; decided = true; }
                }
                if (!decided) {
                    base = Number(entry.refTs) || 0;
                    if (!base) base = Number(entry.at) || 0;
                }
                entry.refTs = base;
                entry.expireAt = base + windowMs;
                entry.v = 2;
                migrated = true;
                return entry.expireAt;
            };
            const purgeGhosts = () => {
                let purged = 0;
                Object.keys(hold).forEach(key => {
                    if (GM_getValue(key, null) === null) { delete hold[key]; purged++; }
                });
                return purged;
            };
            const purged = purgeGhosts();
            // 先清扫再算到期集合：被清掉的键不能再进 due，否则后面取台账条目会拿到空值。
            const due = Object.keys(hold).filter(key => now >= expireOf(key));
            if (migrated || purged) this.writeHold(hold);
            let released = 0;
            let kept = 0;
            // 归档后立即到期的条目，热层值与归档时记录的快照一致，说明冷库副本就是这一份，
            // 不必再写一遍、再回读一遍，直接按快照做乐观校验删除即可。
            const directDelete = [];
            // 先按“当初归档进的那个库”分组；库没了退回默认目标库，两边都没有就计数保留。
            const groups = new Map();
            for (const key of due) {
                const entry = hold[key];
                const meta = this.getMeta(entry.coldId) || fallbackMeta;
                if (!meta) { kept++; continue; }
                const raw = GM_getValue(key, null);
                if (raw === null || raw === undefined) { delete hold[key]; continue; }
                const data = RecordNormalizer.normalize(raw);
                if (!data) { delete hold[key]; continue; }
                const rawSnapshot = JSON.stringify(raw);
                if (entry.rawSnapshot === rawSnapshot) {
                    directDelete.push({ key, rawSnapshot, coldId: meta.id });
                    continue;
                }
                if (!groups.has(meta.id)) groups.set(meta.id, []);
                // raw 快照留着做删除时的乐观并发校验：热层在这期间被改过就不能删。
                groups.get(meta.id).push({ key, data, lastTs: this._recordTimestampRange(data).maxTs, rawSnapshot });
            }
            let handled = 0;
            const total = due.length;
            // 直删前先核对冷库确实存着这份副本：台账可能记过快照而当时的写入其实没成，
            // 这时直接删热层就是丢数据。核对按库批量读一次，代价可控。
            if (directDelete.length) {
                const checking = new Map();
                directDelete.forEach(item => {
                    if (!checking.has(item.coldId)) checking.set(item.coldId, []);
                    checking.get(item.coldId).push(item);
                });
                const confirmed = [];
                for (const [dbId, items] of checking) {
                    let rows = [];
                    try {
                        rows = await this._readMany(dbId, items.map(item => item.key));
                    } catch (error) {
                        kept += items.length;
                        reportError('E4002', `释放前核对冷库失败｜${error?.message || String(error)}`, { where: 'releaseHold', silent: true });
                        continue;
                    }
                    items.forEach((item, index) => {
                        const row = rows[index];
                        // 冷库没有这条：不能删热层，留着等正常归档把它写进去。
                        if (!row || row.key !== item.key) { kept++; return; }
                        confirmed.push(item);
                    });
                }
                confirmed.forEach(item => {
                    handled++;
                    if (RecordStore.deleteRaw(item.key, item.rawSnapshot, { hotOnly: true })) {
                        released++;
                        delete hold[item.key];
                    } else {
                        // 校验不过说明热层在此期间被改过，保留并由正常链路处理。
                        kept++;
                    }
                });
                this.writeHold(hold);
                try { onProgress?.({ phase: 'release', done: handled, total }); } catch (_) {}
            }
            for (const [id, items] of groups) {
                let written = null;
                try {
                    written = await this._putRecords(id, items, { mergeExisting: true, preferIncomingTitle: true });
                } catch (error) {
                    kept += items.length;
                    handled += items.length;
                    reportError('E4002', `热层延迟删除批量写入失败｜${error?.message || String(error)}`, { where: 'releaseHold', silent: true });
                    try { onProgress?.({ phase: 'release', done: handled, total }); } catch (_) {}
                    continue;
                }
                const expected = written.writtenRecords;
                let rows = [];
                try {
                    rows = await this._readMany(id, items.map(item => item.key));
                } catch (error) {
                    kept += items.length;
                    handled += items.length;
                    reportError('E4002', `热层延迟删除批量回读失败｜${error?.message || String(error)}`, { where: 'releaseHold', silent: true });
                    try { onProgress?.({ phase: 'release', done: handled, total }); } catch (_) {}
                    continue;
                }
                items.forEach((item, index) => {
                    handled++;
                    const row = rows[index];
                    const expect = expected.get(item.key);
                    if (!row || !expect || JSON.stringify(row.data) !== JSON.stringify(expect.data)) {
                        kept++;
                        reportError('E4002', `热层延迟删除失败：${item.key}｜冷库回读校验失败，热层记录已保留`, { where: 'releaseHold', silent: true });
                        return;
                    }
                    if (RecordStore.deleteRaw(item.key, item.rawSnapshot, { hotOnly: true })) { released++; delete hold[item.key]; } else { kept++; }
                });
                // 每处理完一个库落一次台账，避免中途出错丢掉已成功的部分。
                this.writeHold(hold);
                try { onProgress?.({ phase: 'release', done: handled, total }); } catch (_) {}
            }
            this.writeHold(hold);
            return { released, kept, due: total, purged };
        },
        // 待释放台账现状：把“记录还在热层”与“热层已没有这条”分开报，
        // 否则一堆早已没有副本的记账条目会全部算成“未到期”，看着像台账不肯删。
        holdStats() {
            const hold = this.readHold();
            const now = Date.now();
            const keys = Object.keys(hold);
            let due = 0;
            let alive = 0;
            keys.forEach(key => {
                if (GM_getValue(key, null) === null) return;
                alive += 1;
                if (now >= Number(hold[key]?.expireAt || 0)) due += 1;
            });
            return { total: keys.length, alive, ghost: keys.length - alive, due, pending: alive - due };
        },
        // 热层年龄分布：按记录最近一次观看时间（快照最大时间戳，缺失退回 lastTs）分档计数。
        // 只统计油猴存储这一层，冷库不参与。用来回答“保留期设成 N 天时热层还剩多少条”。
        hotAgeHistogram(buckets = [7, 15, 30, 45]) {
            const now = Date.now();
            const edges = buckets.map(day => Number(day)).filter(day => day > 0).sort((a, b) => a - b);
            const result = { total: 0, unknown: 0, over: 0, oldestDays: 0, buckets: edges.map(day => ({ day, count: 0 })) };
            let oldest = 0;
            for (const key of GM_listValues()) {
                if (!RecordKey.isRecordKey(key)) continue;
                result.total += 1;
                const raw = GM_getValue(key, null);
                const data = raw === null || raw === undefined ? null : RecordNormalizer.normalize(raw);
                const maxTs = data ? this._recordTimestampRange(data).maxTs : 0;
                if (!maxTs) { result.unknown += 1; continue; }
                const ageDays = (now - maxTs) / 86400000;
                if (ageDays > oldest) oldest = ageDays;
                const slot = result.buckets.find(bucket => ageDays <= bucket.day);
                if (slot) slot.count += 1; else result.over += 1;
            }
            result.oldestDays = Math.round(oldest);
            return result;
        },
        // 归档后热层会剩多少：分档写成互斥区间，并给出最大档的累计条数。
        // 只写“≤N 天”会让两个数字读起来像累计值，实际是区间值，容易和保留期对不上。
        describeHotAge(hist) {
            const parts = [];
            let lower = 0;
            hist.buckets.forEach(bucket => {
                parts.push(`${lower ? `${lower}~${bucket.day} 天` : `${bucket.day} 天内`} ${bucket.count} 条`);
                lower = bucket.day;
            });
            const edge = hist.buckets.length ? hist.buckets[hist.buckets.length - 1].day : 0;
            const within = hist.total - hist.over - hist.unknown;
            return `热层共 ${hist.total} 条：${parts.join('，')}；${edge} 天内合计 ${within} 条；更早 ${hist.over} 条；无观看时间 ${hist.unknown} 条；最旧约 ${hist.oldestDays} 天前`;
        },
        async archiveOldRecords({ ageDays = CONFIG.COLD_ARCHIVE_AGE_DAY, targetId = null, retainDays = CONFIG.COLD_HOT_RETAIN_DAY, onProgress = null } = {}) {
            if (StorageRouter.isPrimaryMode() || !(Number(ageDays) > 0)) throw new Error('年龄为 0 时请保存设置并确认启用主存模式');
            await Promise.all([...StorageRouter._pendingWrites.values()]);
            const keys = GM_listValues().filter(RecordKey.isRecordKey);
            return StorageOperations.run(keys, () => this._archiveOldRecords({ ageDays, targetId, keys, retainDays, onProgress }));
        },
        async _archiveOldRecords({ ageDays, targetId, keys, retainDays, onProgress = null }) {
            if (StorageRouter.isPrimaryMode() || !(Number(ageDays) > 0)) throw new Error('年龄为 0 时请保存设置并确认启用主存模式');
            await ColdArchiveApi.ensureDefault();
            const id = targetId || CONFIG.COLD_ARCHIVE_TARGET_ID;
            if (!this.getMeta(id)) throw new Error('归档目标冷库不存在');
            const report = (phase, done, total, note = '') => {
                try { onProgress?.({ phase, done, total, note }); } catch (_) { /* 进度回调出错不能影响归档 */ }
            };
            // 先处理到期的延迟删除，再判断有没有新的待归档记录。
            report('release', 0, 0);
            const released = await this.releaseHeldRecords({ targetId: id, retainDays, onProgress });
            // 已在等延迟删除的键不要再归档一遍，否则每次归档都会把到期时间往后推，永远等不到删除。
            const hold = this.readHold();
            const cutoff = Date.now() - Math.max(1, Number(ageDays) || CONFIG.COLD_ARCHIVE_AGE_DAY) * 86400000;
            const directory = this._directory();
            const keysInOtherDatabases = new Set();
            const unavailableDatabases = [];
            const scannable = directory.filter(dbMeta => dbMeta.id !== id && !dbMeta.unavailable);
            directory.filter(dbMeta => dbMeta.id !== id && dbMeta.unavailable).forEach(dbMeta => unavailableDatabases.push(dbMeta.name));
            report('scan', 0, scannable.length);
            for (let index = 0; index < scannable.length; index += 1) {
                const dbMeta = scannable[index];
                try {
                    // 只取键：整库读成数组只为收集键名时，值与标题、快照一起被搬进内存，代价远大于收益。
                    const scanned = await this.scanKeys(dbMeta.id);
                    scanned.keys.forEach(key => keysInOtherDatabases.add(key));
                    if (scanned.stopped && scanned.stopped !== 'limit') unavailableDatabases.push(dbMeta.name);
                } catch (error) {
                    unavailableDatabases.push(dbMeta.name);
                    console.warn(`${TAG} 归档时跳过不可用冷库 ${dbMeta.name}`, error);
                }
                report('scan', index + 1, scannable.length, dbMeta.name);
            }
            const candidates = keys.map(key => {
                const raw = GM_getValue(key, null);
                const data = RecordNormalizer.normalize(raw);
                if (!data) return null;
                const range = this._recordTimestampRange(data);
                // 没有时间戳的记录（历史同步或导入带来的）按最旧处理：它无法参与按年龄判断，
                // 若一律排除，这类记录会永久占住热层，既归档不了也清理不掉。
                const eligible = range.maxTs > 0
                    ? range.maxTs < cutoff
                    : !!(data.title || Number(data.watchCount) > 0 || (Array.isArray(data.parts) && data.parts.length));
                // 冷库已有副本的记录不能跳过：跳过等于它永远不进待释放台账，
                // 而 releaseHeldRecords 只遍历台账，那批热层副本就再也删不掉，
                // 表现为每轮归档都报 0 条、热层长期停在原量。这里照常归档：
                // 写入走 mergeExisting 合并同键旧行（不覆盖既有快照），回读校验通过后
                // 登记待释放，超过保留期的当轮即删热层副本。
                return eligible && !hold[key]
                    ? { key, data, lastTs: range.maxTs, original: JSON.stringify(raw), fromCold: keysInOtherDatabases.has(key) } : null;
            }).filter(Boolean);
            if (!candidates.length) {
                GM_setValue(COLD_ARCHIVE_RUN_KEY, Date.now());
                return { archived: 0, held: 0, merged: 0, released, holdAfter: this.holdStats(), targetId: id, unavailableDatabases };
            }
            report('write', 0, candidates.length);
            const writeResult = await this._putRecords(id, candidates, { mergeExisting: true, preferIncomingTitle: true });
            const expectedByKey = writeResult.writtenRecords;
            report('write', candidates.length, candidates.length);
            // A same-key row may have appeared after the initial cold-tier scan. Keep the
            // existing row rather than overwriting it, then use the read-back below to
            // accept an identical copy or reject a conflicting one before touching hot data.
            // Confirm every candidate is readable from the cold tier before deleting any hot-tier row.
            report('verify', 0, candidates.length);
            const verified = await this._readMany(id, candidates.map(record => record.key));
            if (verified.some((row, index) => !row || row.key !== candidates[index].key
                || JSON.stringify(row.data) !== JSON.stringify(expectedByKey.get(candidates[index].key)?.data))) {
                throw new Error('冷库回读校验失败，热层记录已保留');
            }
            report('verify', candidates.length, candidates.length);
            // 写入期间若热层有新观看，不能删除这些比冷库副本更新的记录。
            // 5.13.0 起热层不再即时删除：先登记“已归档、待延迟删除”，到期后再核验一次再删。
            const now = Date.now();
            const windowMs = Math.max(0, Number(retainDays) || 0) * 86400000;
            // 保留期从记录的“最后一次观看”往回推，不是从归档时刻往后推。
            // 后者等于把归档年龄与保留期叠成两倍：很久没看的记录归档后还要再等满一个保留期，
            // 热层因此长期只增不减。按最后观看时间计算，超过保留期的记录归档后即时到期。
            // 同时把当时的热层快照记进台账，到期释放时若热层未改动，可跳过回写直接核验删除。
            let held = 0;
            candidates.forEach(record => {
                hold[record.key] = {
                    at: now,
                    refTs: record.lastTs,
                    expireAt: record.lastTs + windowMs,
                    rawSnapshot: record.original,
                    coldId: id
                };
                held++;
            });
            this.writeHold(hold);
            // 归档即已过保留期的记录不等到下一轮：本轮核验后直接删除热层副本，
            // 否则归档对热层容量没有任何作用，用户看到的仍是原量。
            let releasedNow = Number(released?.released) || 0;
            let keptNow = Number(released?.kept) || 0;
            try {
                const again = await this.releaseHeldRecords({ targetId: id, retainDays, onProgress });
                releasedNow += Number(again?.released) || 0;
                keptNow += Number(again?.kept) || 0;
            } catch (error) {
                reportError('E4002', `归档后即时释放失败｜${error?.message || String(error)}`, { where: 'archiveRelease', silent: true });
            }
            GM_setValue(COLD_ARCHIVE_RUN_KEY, Date.now());
            return {
                archived: candidates.length,
                held,
                // 其中冷库本来就有副本、这次只做合并的条数。
                merged: candidates.filter(record => record.fromCold).length,
                // 调用方（设置面板、启动时的自动归档）都按 { released, kept } 读，这里保持一致。
                released: { released: releasedNow, kept: keptNow },
                holdAfter: this.holdStats(),
                targetId: id,
                unavailableDatabases
            };
        },
    };

    // ── 子模块 S3 · 冷热路由（StorageRouter）：同步读取、主存模式、队列回放 ──
    // 记录存储路由：GM 热层与冷库合并；DB 主存模式用内存索引适配同步调用。
