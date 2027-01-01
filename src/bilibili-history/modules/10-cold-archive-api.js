    const ColdArchiveApi = {
        _ensurePromise: null,
        async ensureDefault() {
            if (this._ensurePromise) return this._ensurePromise;
            const choose = async () => {
                await ColdArchiveStore.reconcileDirectory();
                if (StorageRouter.isPrimaryMode()) {
                    const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                    const primary = primaryId && ColdArchiveStore.getMeta(primaryId);
                    if (!primary) throw new Error('DB 主存库不可用，不能自动创建替代库');
                    const db = await ColdArchiveStore._open(primary);
                    db.close();
                    CONFIG.COLD_ARCHIVE_TARGET_ID = primary.id;
                    return primary;
                }
                const settings = GMNative.getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
                let meta = ColdArchiveStore.getMeta(CONFIG.COLD_ARCHIVE_TARGET_ID) || ColdArchiveStore.getMeta(settings.targetId);
                const candidates = [...(meta ? [meta] : []), ...ColdArchiveStore.list().filter(item => item.id !== meta?.id)];
                let selected = null;
                for (const candidate of candidates) {
                    try {
                        const db = await ColdArchiveStore._open(candidate);
                        db.close();
                        selected = candidate;
                        break;
                    } catch (error) { console.warn(`${TAG} 跳过不可用冷库 ${candidate.name}`, error); }
                }
                meta = selected || await ColdArchiveStore.create();
                CONFIG.COLD_ARCHIVE_TARGET_ID = meta.id;
                GMNative.setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, targetId: meta.id, updatedAt: Date.now() });
                return meta;
            };
            const current = Promise.resolve(typeof navigator !== 'undefined' && navigator.locks?.request
                ? navigator.locks.request('bvh-cold-default-database', choose)
                : choose());
            let wrapped;
            wrapped = current.finally(() => { if (this._ensurePromise === wrapped) this._ensurePromise = null; });
            this._ensurePromise = wrapped;
            return wrapped;
        },
        async archiveNow(ageDays = CONFIG.COLD_ARCHIVE_AGE_DAY, retainDays = CONFIG.COLD_HOT_RETAIN_DAY, onProgress = null) {
            if (!(Number(ageDays) > 0)) throw new Error('年龄为 0 时请保存设置并确认启用主存模式');
            const meta = await this.ensureDefault();
            const result = await ColdArchiveStore.archiveOldRecords({ ageDays, targetId: meta.id, retainDays, onProgress });
            const skipped = result.unavailableDatabases?.length
                ? `\n另有 ${result.unavailableDatabases.length} 个失联冷库已跳过（${reportError('E3003', '冷库无法打开，本次归档跳过，源记录仍在热层', { where: 'archiveNow', silent: true })}）；完整导出仍会提示处理。`
                : '';
            const releasedNote = result.released?.released
                ? `其中 ${result.released.released} 条热层副本已过保留期并删除`
                : '';
            const keptNote = result.released?.kept
                ? `\n另有 ${result.released.kept} 条热层副本还没到保留期或校验未通过，暂时保留。`
                : '';
            const mergedNote = result.merged
                ? `（其中 ${result.merged} 条冷库已有副本，合并后按保留期释放）`
                : '';
            // 归档完把热层实际分布一并报出来：保留期设成多少天、热层实际还剩多少条，一眼能对上。
            let hotNote = '';
            try {
                const hist = ColdArchiveStore.hotAgeHistogram([ageDays, retainDays]);
                hotNote = `\n${ColdArchiveStore.describeHotAge(hist)}`;
            } catch (_) { /* 统计失败不影响归档结果 */ }
            // 台账现状：区分“记录还在热层、在等到期”与“记录已不在热层、只剩记账”，
            // 后者没有东西可删，会在归档时被清掉。
            const holdNote = result.holdAfter
                ? `\n待释放台账 ${result.holdAfter.total} 条：记录仍在热层 ${result.holdAfter.alive} 条（已到期 ${result.holdAfter.due}，未到期 ${result.holdAfter.pending}），记录已不在热层 ${result.holdAfter.ghost} 条。`
                : '';
            alert(`归档完成：${result.held} 条记录已写入冷库${mergedNote}，热层副本先保留 ${retainDays} 天${releasedNote ? `（${releasedNote}）` : ''}。${skipped}${keptNote}${holdNote}${hotNote}`);
            refreshOpenHistoryLists(true);
            HistoryListRenderer._scheduleStorageLabelUpdate();
            return result;
        },
        async importFile(file) {
            if (!file || typeof file.text !== 'function') throw new Error('未选择有效的 JSON 文件');
            try {
                const meta = await this.ensureDefault();
                const result = await ColdArchiveStore.importFile(meta.id, file);
                if (StorageRouter.isPrimaryMode()) {
                    await StorageRouter.initialize();
                    result.keys.forEach(key => RecordStore._refreshIndexKey(key));
                    if (HistoryViewIndex._index) HistoryViewIndex._rebuild(HistoryViewIndex._index.itemsByKey, true);
                    result.keys.forEach(key => RecordStore._broadcast(key));
                }
                alert(`冷库导入完成：读取 ${result.read} 条，新增 ${result.inserted} 条，合并 ${result.merged} 条。\n本次只写入冷库，未合并到当前记录。`);
                return result;
            } catch (error) {
                throw new Error(`冷库导入失败：${reportError('E4001', error.message, { where: 'ColdArchiveApi.importFile' })}`);
            }
        }
    };

    // ── 备份默认目录：记住用户选定的保存目录，之后每次导出直接写进去 ──
    // 目录句柄不能序列化成字符串，只能存进 IndexedDB；这里单独开一个小库，
    // 绝不与冷库共用库版本，避免升版时把现有冷库判成失联。
    const BackupDirStore = {
        DB_NAME: 'bvh-backup-dir-v1',
        STORE: 'handles',
        KEY: 'default',
        _db: null,
        _open() {
            if (this._db) return Promise.resolve(this._db);
            return new Promise((resolve, reject) => {
                let request;
                try { request = indexedDB.open(this.DB_NAME, 1); } catch (error) { reject(error); return; }
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.STORE)) db.createObjectStore(this.STORE, { keyPath: 'id' });
                };
                request.onsuccess = () => { this._db = request.result; resolve(this._db); };
                request.onerror = () => reject(request.error || new Error('无法打开默认目录库'));
            });
        },
        // 读取已记住的目录句柄；库打不开或没设置过都返回 null，调用方照常降级。
        async read() {
            try {
                const db = await this._open();
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.STORE, 'readonly');
                    const request = tx.objectStore(this.STORE).get(this.KEY);
                    request.onsuccess = () => resolve(request.result?.handle || null);
                    request.onerror = () => reject(request.error || new Error('读取默认目录失败'));
                });
            } catch (error) {
                console.warn(`${TAG} 读取默认保存目录失败`, error);
                return null;
            }
        },
        async write(handle) {
            const db = await this._open();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE, 'readwrite');
                // 目录名单独存一份：Firefox 等不支持句柄的浏览器也能显示“上次设的是哪个目录”。
                tx.objectStore(this.STORE).put({ id: this.KEY, handle, name: String(handle?.name || ''), ts: Date.now() });
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('保存默认目录失败'));
            });
            return true;
        },
        async clear() {
            const db = await this._open();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE, 'readwrite');
                tx.objectStore(this.STORE).delete(this.KEY);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('清除默认目录失败'));
            });
            return true;
        }
    };

    // 根据当前过期天数设置更新清理按钮文字。
