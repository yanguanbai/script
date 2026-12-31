    // ── 分区服务（2.1）──
    // 【模块 M39 · 采集层：视频所属分区的获取与批量补齐】
    //
    // 只处理"分区号"这一个整数（tid），不在这里翻译分区名，也不做内容域判定：
    // 分区名对照表与域映射随报告端版本演进，写进记录的只留平台给出的原始事实，
    // 规则升级时不必回写历史数据。
    //
    // 接口与封面一致（x/web-interface/view 返回 tid 与 pic），因此复用 CoverService.endpointOf
    // 拼接地址，不重复维护一套端点解析。与封面的差别有两处：
    //   1. 分区不会变动，拿到一次即永久有效，写入时不做覆盖；
    //   2. 稿件已删、私密、不可见时接口稳定返回 62002 / 62012 / -404，
    //      这类结论记入负缓存，避免每次重扫重复请求。
    //
    // 只对 BV 号键采集：番剧（ep/ss）与直播（live）没有 tid，报告端按 mediaType 归类。

    const REGION_MISS_KEY = 'bvh_region_miss_v1';

    const RegionMissStore = {
        _map: null,
        _dirty: false,
        _timer: null,
        _ttlMs() {
            const days = Number(CONFIG.REGION_MISS_TTL_DAYS);
            return (Number.isFinite(days) && days > 0 ? days : 180) * 24 * 60 * 60 * 1000;
        },
        _load() {
            if (this._map) return this._map;
            const map = new Map();
            try {
                const raw = GM_getValue(REGION_MISS_KEY, null);
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    for (const [key, ts] of Object.entries(raw)) {
                        const when = Number(ts) || 0;
                        if (key && when) map.set(String(key), when);
                    }
                }
            } catch (_) { /* 读不到按空表处理 */ }
            this._map = map;
            return map;
        },
        isMiss(key) {
            const id = String(key || '').trim();
            if (!id) return false;
            const map = this._load();
            const when = map.get(id);
            if (!when) return false;
            if (Date.now() - when > this._ttlMs()) {
                map.delete(id);
                this._dirty = true;
                this._schedule();
                return false;
            }
            return true;
        },
        mark(key) {
            const id = String(key || '').trim();
            if (!id) return false;
            const map = this._load();
            if (map.has(id)) return false;
            map.set(id, Date.now());
            this._dirty = true;
            this._schedule();
            return true;
        },
        forget(key) {
            const id = String(key || '').trim();
            const map = this._load();
            if (!map.delete(id)) return false;
            this._dirty = true;
            this._schedule();
            return true;
        },
        clear() {
            const map = this._load();
            const had = map.size;
            map.clear();
            this._dirty = true;
            this.flush(true);
            return had;
        },
        count() { return this._load().size; },
        flush(force = false) {
            if (!this._dirty && !force) return false;
            const map = this._load();
            const now = Date.now();
            const ttl = this._ttlMs();
            for (const [key, when] of [...map]) if (now - when > ttl) map.delete(key);
            const max = Math.max(0, Number(CONFIG.REGION_MISS_MAX) || 0);
            if (max && map.size > max) {
                const entries = [...map.entries()].sort((a, b) => a[1] - b[1]);
                for (let index = 0; index < entries.length - max; index += 1) map.delete(entries[index][0]);
            }
            const plain = {};
            for (const [key, when] of map) plain[key] = when;
            this._dirty = false;
            try { GM_setValue(REGION_MISS_KEY, plain); } catch (_) { this._dirty = true; }
            return true;
        },
        _schedule() {
            if (this._timer) return;
            this._timer = setTimeout(() => {
                this._timer = null;
                this.flush();
            }, 1500);
        },
    };

    const RegionService = {
        _failed: new Set(),
        _lastError: new Map(),
        _lastKind: new Map(),
        _inflight: new Map(),
        _aborted: false,
        _batching: false,

        isBusy() { return this._batching; },

        // 只处理 BV 号：ep / ss / live 没有分区字段。
        endpointOf(key) {
            const raw = String(key || '').trim();
            if (!/^BV[0-9A-Za-z]+(?:\?p=\d+)?$/.test(raw)) return '';
            return CoverService.endpointOf(raw);
        },

        async fetchRegion(key) {
            const url = this.endpointOf(key);
            if (!url) return 0;
            const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
            if (!response.ok) {
                const error = new Error(`HTTP ${response.status}`);
                error.status = response.status;
                throw error;
            }
            const json = await response.json();
            // 62002 稿件不可见、62012 稿件已删、-404 稿件不存在：都属于"这条没有分区可用"。
            if (!json || Number(json.code) !== 0) {
                const error = new Error(`接口返回 ${json?.code ?? '未知'} ${json?.message || ''}`.trim());
                error.code = Number(json?.code) || 0;
                throw error;
            }
            const tid = Math.floor(Number(json.data?.tid) || 0);
            return tid > 0 ? tid : 0;
        },

        // 把分区号写进记录副本；与现有值相同则不写，避免每次渲染都重写存储。
        // 现值不同时以接口返回为准覆盖：记录里的旧值可能来自过期缓存或旧版接口。
        _patchTid(raw, tid, target) {
            if (!raw || typeof raw !== 'object') return null;
            if (Array.isArray(raw.parts)) {
                let hitPart = false;
                const parts = raw.parts.map(part => {
                    if (!part || typeof part !== 'object') return part;
                    const ident = String(part.epKey || part.bv || part.key || '').toLowerCase();
                    if (ident !== target && ident !== target.split('?')[0]) return part;
                    if (Number(part.mediaTid) === tid) return part;
                    hitPart = true;
                    return { ...part, mediaTid: tid };
                });
                if (hitPart) return { ...raw, parts };
                return Number(raw.mediaTid) === tid ? null : { ...raw, mediaTid: tid };
            }
            return Number(raw.mediaTid) === tid ? null : { ...raw, mediaTid: tid };
        },

        async writeRegion(key, tid) {
            const target = String(key || '').toLowerCase();
            if (!target || !tid) return false;
            for (const storageKey of CoverService.storageKeysOf(key)) {
                if (!CoverService.hasRecord(storageKey)) continue;
                let changed = false;
                // silent：补齐分区是批量任务，逐条重画列表会让整页持续闪动。
                await RecordStore.updateCommitted(storageKey, raw => {
                    const patched = this._patchTid(raw, tid, target);
                    if (!patched) return raw;
                    changed = true;
                    return patched;
                }, [], { silent: true });
                if (changed) return true;
            }
            return false;
        },

        async writeRegionToCold(coldIds, key, tid, { silent = true } = {}) {
            const list = Array.isArray(coldIds) ? coldIds.filter(Boolean) : [];
            if (!list.length || !tid) return false;
            const target = String(key || '').toLowerCase();
            let changed = false;
            try {
                await ColdArchiveStore.updateMergedRecord(list, key, data => {
                    const patched = this._patchTid(data, tid, target);
                    if (!patched) return data;
                    changed = true;
                    return patched;
                }, { silent });
            } catch (_) {
                return false;
            }
            return changed;
        },

        _giveUp(id, reason, kind = 'unknown') {
            this._failed.add(id);
            this._lastKind.set(id, kind);
            if (reason) this._lastError.set(id, String(reason).slice(0, 80));
            if (kind === 'gone') RegionMissStore.mark(id);
            return false;
        },

        isKnownMiss(key) { return RegionMissStore.isMiss(key); },
        forgetMiss(key) { return RegionMissStore.forget(key); },
        clearMiss() { return RegionMissStore.clear(); },
        missCount() { return RegionMissStore.count(); },
        flushMiss() { return RegionMissStore.flush(true); },

        // 补一条。同一键并发调用共享同一个请求。
        fillOne(key, coldIds = []) {
            const id = String(key || '').trim();
            if (!id || this._failed.has(id)) return Promise.resolve(false);
            if (!this.endpointOf(id)) return Promise.resolve(false);
            if (RegionMissStore.isMiss(id)) return Promise.resolve(false);
            if (this._inflight.has(id)) return this._inflight.get(id);
            const task = (async () => {
                try {
                    const tid = await this.fetchRegion(id);
                    if (!tid) return this._giveUp(id, '接口未返回分区号', 'gone');
                    let ok = await this.writeRegion(id, tid);
                    if (!ok) ok = await this.writeRegionToCold(coldIds, id, tid);
                    if (ok) {
                        this._lastError.delete(id);
                        this._lastKind.delete(id);
                        return true;
                    }
                    return this._giveUp(id, '记录不在热层也没有可用的冷库副本', 'gone');
                } catch (error) {
                    const status = Number(error?.status) || 0;
                    const code = Number(error?.code) || 0;
                    const gone = status === 404 || code === 62002 || code === 62012 || code === -404;
                    const throttled = !gone && (!status || status === 412 || status === 403 || status === 429 || status >= 500);
                    const reason = String(error?.message || error || '请求失败');
                    if (devModeCached()) {
                        try { console.debug(`${TAG} [分区] 取不到 ${id}：`, reason); } catch (_) {}
                    }
                    return this._giveUp(id, reason, gone ? 'gone' : throttled ? 'throttled' : 'gone');
                } finally {
                    this._inflight.delete(id);
                }
            })();
            this._inflight.set(id, task);
            return task;
        },

        // 列表渲染时按需补：一次最多 limit 条，批量补齐期间不接。
        backfillFromList(entries, limit = 4) {
            if (this._batching) return [];
            const pending = (Array.isArray(entries) ? entries : [])
                .map(entry => (entry && typeof entry === 'object'
                    ? { key: String(entry.key || '').trim(), coldIds: entry.coldIds || entry._coldDatabaseIds || [] }
                    : { key: String(entry || '').trim(), coldIds: [] }))
                .filter(item => item.key && this.endpointOf(item.key)
                    && !this._failed.has(item.key) && !RegionMissStore.isMiss(item.key))
                .slice(0, Math.max(0, limit));
            pending.forEach(item => { this.fillOne(item.key, item.coldIds); });
            return pending.map(item => item.key);
        },

        // 批量补齐：与封面补齐同一套节奏（分页让出主线程、分段休整、冷却退让、可中断）。
        async fillMany(keys, { onProgress = null, coldIdsOf = null } = {}) {
            const list = [...new Set((Array.isArray(keys) ? keys : [])
                .map(key => String(key || '').trim())
                .filter(key => key && this.endpointOf(key)))];
            if (this._batching) {
                return { total: list.length, done: 0, filled: 0, failed: 0, filledKeys: [], cooled: 0, stopped: true, stopReason: 'busy', reasons: ['上一批补齐还没结束'] };
            }
            this._aborted = false;
            this._batching = true;
            this._stopReason = '';
            const total = list.length;
            let done = 0, filled = 0, failed = 0, consecutiveFail = 0;
            const filledKeys = [];
            const gap = Math.max(0, Number(CONFIG.REGION_BATCH_INTERVAL) || 0);
            const width = Math.max(1, Math.min(16, Number(CONFIG.REGION_BATCH_CONCURRENCY) || 8));
            const maxFail = Math.max(1, Number(CONFIG.REGION_BATCH_MAX_FAIL) || 5);
            const chunk = Math.max(0, Number(CONFIG.REGION_BATCH_CHUNK) || 0);
            const restSeconds = Math.max(0, Number(CONFIG.REGION_BATCH_REST) || 0);
            const coolSeconds = Math.max(0, Number(CONFIG.REGION_BATCH_COOL) || 0);
            const maxCool = Math.max(0, Number(CONFIG.REGION_BATCH_MAX_COOL) || 0);
            let coolCount = 0;
            const state = { coolingUntil: 0, coolingAttempt: 0, resting: false };
            const pageSize = Math.max(1, Number(CONFIG.REGION_FILL_PAGE) || 120);
            const pageTotal = Math.max(1, Math.ceil(total / pageSize));
            let pageIndex = 0;
            let lastReportAt = 0;
            const report = (force = false) => {
                const now = Date.now();
                if (!force && now - lastReportAt < 200) return;
                lastReportAt = now;
                try {
                    const left = state.coolingUntil ? Math.max(1, Math.ceil((state.coolingUntil - Date.now()) / 1000)) : 0;
                    onProgress?.({
                        done, total, filled, failed,
                        stopped: this._aborted,
                        stopReason: this._stopReason,
                        coolingSeconds: left,
                        coolingAttempt: state.coolingAttempt,
                        resting: state.resting,
                        pageIndex, pageTotal,
                        reasons: [...this._lastError.values()].slice(-3)
                    });
                } catch (_) {}
            };
            report(true);

            const wait = ms => new Promise(resolve => {
                const until = Date.now() + Math.max(0, ms);
                const tick = () => {
                    if (this._aborted || Date.now() >= until) { resolve(); return; }
                    setTimeout(tick, Math.min(500, Math.max(0, until - Date.now())));
                };
                tick();
            });

            const queue = [];
            let restedAt = 0;
            let restGate = null;
            const restIfNeeded = async () => {
                if (!chunk || !restSeconds || done - restedAt < chunk) return;
                if (restGate) { await restGate; return; }
                restedAt = done;
                state.resting = true;
                report(true);
                restGate = wait(restSeconds * 1000).then(() => {
                    state.resting = false;
                    restGate = null;
                    report(true);
                });
                await restGate;
            };

            const throttledKeys = [];
            let coolGate = null;
            const coolDown = async () => {
                if (coolGate) { await coolGate; return true; }
                if (coolCount >= maxCool || !coolSeconds) return false;
                coolCount += 1;
                const ms = coolSeconds * 1000 * Math.pow(2, coolCount - 1);
                state.coolingUntil = Date.now() + ms;
                state.coolingAttempt = coolCount;
                report(true);
                coolGate = wait(ms).then(() => {
                    state.coolingUntil = 0;
                    coolGate = null;
                });
                await coolGate;
                if (this._aborted) return false;
                consecutiveFail = 0;
                this.resetFailures('throttled');
                const retry = throttledKeys.splice(0);
                if (retry.length) {
                    done = Math.max(0, done - retry.length);
                    failed = Math.max(0, failed - retry.length);
                    queue.push(...retry);
                }
                report(true);
                return true;
            };

            const worker = async () => {
                while (queue.length && !this._aborted) {
                    const key = queue.shift();
                    let ok = false;
                    try {
                        ok = await this.fillOne(key, typeof coldIdsOf === 'function' ? (coldIdsOf(key) || []) : []);
                    } catch (_) {
                        ok = false;
                    }
                    done += 1;
                    if (ok) { filled += 1; filledKeys.push(key); consecutiveFail = 0; } else {
                        failed += 1;
                        if (this._lastKind.get(key) !== 'gone') {
                            consecutiveFail += 1;
                            throttledKeys.push(key);
                        }
                    }
                    report();
                    if (consecutiveFail >= maxFail) {
                        if (await coolDown()) continue;
                        this._stopReason = 'throttled';
                        this._aborted = true;
                        break;
                    }
                    await restIfNeeded();
                    if (queue.length && !this._aborted && gap) await wait(gap);
                }
            };

            try {
                try { setHistoryListRefreshHold(true); } catch (_) {}
                for (let start = 0; start < total && !this._aborted; start += pageSize) {
                    pageIndex += 1;
                    queue.push(...list.slice(start, start + pageSize));
                    await Promise.all(Array.from({ length: width }, () => worker()));
                    report(true);
                    if (this._aborted) break;
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            } finally {
                try { setHistoryListRefreshHold(false); } catch (_) {}
                this._batching = false;
                try { RegionMissStore.flush(true); } catch (_) {}
            }
            report();
            return {
                total, done, filled, failed,
                stopped: this._aborted,
                stopReason: this._stopReason,
                cooled: coolCount,
                filledKeys,
                reasons: [...this._lastError.values()].slice(-3)
            };
        },

        abort() { this._aborted = true; },

        resetFailures(kind = null) {
            if (!kind) {
                this._failed.clear();
                this._lastError.clear();
                this._lastKind.clear();
                return;
            }
            for (const id of [...this._failed]) {
                if (this._lastKind.get(id) === kind) {
                    this._failed.delete(id);
                    this._lastError.delete(id);
                    this._lastKind.delete(id);
                }
            }
        },
    };

    // ── 标签服务（2.1）──
    // 【模块 M40 · 采集层：平台标签的获取与批量补齐】
    //
    // 标签是发布者逐条标注的内容描述，比标题干净、比分区准确，作为内容域判定的第一级证据。
    // 历史记录本身不带标签字段（备份里只有 2% 的条目有值），所以这里补的是采集缺口。
    //
    // 与分区服务的差别：接口不同（x/tag/archive/tags），返回的是字符串数组而不是整数；
    // 标签可能随发布者改稿变化，写入时按并集合并，不做整组覆盖。

    const TAG_MISS_KEY = 'bvh_tag_miss_v1';

    const TagMissStore = {
        _map: null,
        _dirty: false,
        _timer: null,
        _ttlMs() {
            const days = Number(CONFIG.TAG_MISS_TTL_DAYS);
            return (Number.isFinite(days) && days > 0 ? days : 90) * 24 * 60 * 60 * 1000;
        },
        _load() {
            if (this._map) return this._map;
            const map = new Map();
            try {
                const raw = GM_getValue(TAG_MISS_KEY, null);
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    for (const [key, ts] of Object.entries(raw)) {
                        const when = Number(ts) || 0;
                        if (key && when) map.set(String(key), when);
                    }
                }
            } catch (_) { /* 读不到按空表处理 */ }
            this._map = map;
            return map;
        },
        isMiss(key) {
            const id = String(key || '').trim();
            if (!id) return false;
            const map = this._load();
            const when = map.get(id);
            if (!when) return false;
            if (Date.now() - when > this._ttlMs()) {
                map.delete(id);
                this._dirty = true;
                this._schedule();
                return false;
            }
            return true;
        },
        mark(key) {
            const id = String(key || '').trim();
            if (!id) return false;
            const map = this._load();
            if (map.has(id)) return false;
            map.set(id, Date.now());
            this._dirty = true;
            this._schedule();
            return true;
        },
        forget(key) {
            const id = String(key || '').trim();
            const map = this._load();
            if (!map.delete(id)) return false;
            this._dirty = true;
            this._schedule();
            return true;
        },
        clear() {
            const map = this._load();
            const had = map.size;
            map.clear();
            this._dirty = true;
            this.flush(true);
            return had;
        },
        count() { return this._load().size; },
        flush(force = false) {
            if (!this._dirty && !force) return false;
            const map = this._load();
            const now = Date.now();
            const ttl = this._ttlMs();
            for (const [key, when] of [...map]) if (now - when > ttl) map.delete(key);
            const max = Math.max(0, Number(CONFIG.TAG_MISS_MAX) || 0);
            if (max && map.size > max) {
                const entries = [...map.entries()].sort((a, b) => a[1] - b[1]);
                for (let index = 0; index < entries.length - max; index += 1) map.delete(entries[index][0]);
            }
            const plain = {};
            for (const [key, when] of map) plain[key] = when;
            this._dirty = false;
            try { GM_setValue(TAG_MISS_KEY, plain); } catch (_) { this._dirty = true; }
            return true;
        },
        _schedule() {
            if (this._timer) return;
            this._timer = setTimeout(() => {
                this._timer = null;
                this.flush();
            }, 1500);
        },
    };

    const TagService = {
        _failed: new Set(),
        _lastError: new Map(),
        _lastKind: new Map(),
        _inflight: new Map(),
        _aborted: false,
        _batching: false,
        _stopReason: '',

        isBusy() { return this._batching; },

        endpointOf(key) {
            const raw = String(key || '').trim().split('?')[0];
            if (!/^BV[0-9A-Za-z]+$/.test(raw)) return '';
            return `https://api.bilibili.com/x/tag/archive/tags?bvid=${raw}`;
        },

        async fetchTags(key) {
            const url = this.endpointOf(key);
            if (!url) return [];
            const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
            if (!response.ok) {
                const error = new Error(`HTTP ${response.status}`);
                error.status = response.status;
                throw error;
            }
            const json = await response.json();
            if (!json || Number(json.code) !== 0) {
                const error = new Error(`接口返回 ${json?.code ?? '未知'} ${json?.message || ''}`.trim());
                error.code = Number(json?.code) || 0;
                throw error;
            }
            return (Array.isArray(json.data) ? json.data : [])
                .map(item => String(item?.tag_name || '').trim())
                .filter(Boolean);
        },

        // 标签按并集合并：发布者可能改标签，已有记录保留旧值同时补进新值，
        // 报告端按并集判定，不会因为一次改稿丢掉原有关键词。
        _patchTags(raw, tags, target) {
            if (!raw || typeof raw !== 'object' || !Array.isArray(tags) || !tags.length) return null;
            const apply = source => {
                const own = Array.isArray(source.mediaTags) ? source.mediaTags : (Array.isArray(source.tags) ? source.tags : []);
                const merged = [...new Set([...own, ...tags].map(item => String(item || '').trim()).filter(Boolean))];
                if (merged.length === own.length && merged.every((item, index) => item === own[index])) return null;
                return { ...source, mediaTags: merged };
            };
            if (Array.isArray(raw.parts)) {
                let hitPart = false;
                const parts = raw.parts.map(part => {
                    if (!part || typeof part !== 'object') return part;
                    const ident = String(part.epKey || part.bv || part.key || '').toLowerCase();
                    if (ident !== target && ident !== target.split('?')[0]) return part;
                    const patched = apply(part);
                    if (!patched) return part;
                    hitPart = true;
                    return patched;
                });
                if (hitPart) return { ...raw, parts };
                return apply(raw);
            }
            return apply(raw);
        },

        async writeTags(key, tags) {
            const target = String(key || '').toLowerCase();
            if (!target || !Array.isArray(tags) || !tags.length) return false;
            for (const storageKey of CoverService.storageKeysOf(key)) {
                if (!CoverService.hasRecord(storageKey)) continue;
                let changed = false;
                await RecordStore.updateCommitted(storageKey, raw => {
                    const patched = this._patchTags(raw, tags, target);
                    if (!patched) return raw;
                    changed = true;
                    return patched;
                }, [], { silent: true });
                if (changed) return true;
            }
            return false;
        },

        async writeTagsToCold(coldIds, key, tags, { silent = true } = {}) {
            const list = Array.isArray(coldIds) ? coldIds.filter(Boolean) : [];
            if (!list.length || !Array.isArray(tags) || !tags.length) return false;
            const target = String(key || '').toLowerCase();
            let changed = false;
            try {
                await ColdArchiveStore.updateMergedRecord(list, key, data => {
                    const patched = this._patchTags(data, tags, target);
                    if (!patched) return data;
                    changed = true;
                    return patched;
                }, { silent });
            } catch (_) {
                return false;
            }
            return changed;
        },

        _giveUp(id, reason, kind = 'unknown') {
            this._failed.add(id);
            this._lastKind.set(id, kind);
            if (reason) this._lastError.set(id, String(reason).slice(0, 80));
            if (kind === 'gone') TagMissStore.mark(id);
            return false;
        },

        isKnownMiss(key) { return TagMissStore.isMiss(key); },
        forgetMiss(key) { return TagMissStore.forget(key); },
        clearMiss() { return TagMissStore.clear(); },
        missCount() { return TagMissStore.count(); },
        flushMiss() { return TagMissStore.flush(true); },

        fillOne(key, coldIds = []) {
            const id = String(key || '').trim();
            if (!id || this._failed.has(id)) return Promise.resolve(false);
            if (!this.endpointOf(id)) return Promise.resolve(false);
            if (TagMissStore.isMiss(id)) return Promise.resolve(false);
            if (this._inflight.has(id)) return this._inflight.get(id);
            const task = (async () => {
                try {
                    const tags = await this.fetchTags(id);
                    if (!tags.length) return this._giveUp(id, '接口未返回标签', 'gone');
                    let ok = await this.writeTags(id, tags);
                    if (!ok) ok = await this.writeTagsToCold(coldIds, id, tags);
                    if (ok) {
                        this._lastError.delete(id);
                        this._lastKind.delete(id);
                        return true;
                    }
                    return this._giveUp(id, '记录不在热层也没有可用的冷库副本', 'gone');
                } catch (error) {
                    const status = Number(error?.status) || 0;
                    const code = Number(error?.code) || 0;
                    const gone = status === 404 || code === 62002 || code === 62012 || code === -404;
                    const reason = String(error?.message || error || '请求失败');
                    if (devModeCached()) {
                        try { console.debug(`${TAG} [标签] 取不到 ${id}：`, reason); } catch (_) {}
                    }
                    return this._giveUp(id, reason, gone ? 'gone' : 'throttled');
                } finally {
                    this._inflight.delete(id);
                }
            })();
            this._inflight.set(id, task);
            return task;
        },

        // rhythm 用于覆盖批量节奏：定时补齐用它走低强度参数（并发 1、每次请求约 2 秒）；
        // 手动补齐不传，继续用 CONFIG 的高吞吐值。两者共用同一份接口与写入链路。
        async fillMany(keys, { onProgress = null, coldIdsOf = null, rhythm = null } = {}) {
            const list = [...new Set((Array.isArray(keys) ? keys : [])
                .map(key => String(key || '').trim())
                .filter(key => key && this.endpointOf(key)))];
            if (this._batching) {
                return { total: list.length, done: 0, filled: 0, failed: 0, filledKeys: [], stopped: true, stopReason: 'busy', reasons: ['上一批补齐还没结束'] };
            }
            this._aborted = false;
            this._batching = true;
            this._stopReason = '';
            const total = list.length;
            let done = 0, filled = 0, failed = 0, consecutiveFail = 0, coolCount = 0;
            const filledKeys = [];
            const gap = Math.max(0, Number(rhythm?.gap ?? CONFIG.TAG_BATCH_INTERVAL) || 0);
            const width = Math.max(1, Math.min(8, Number(rhythm?.width ?? CONFIG.TAG_BATCH_CONCURRENCY) || 6));
            const maxFail = Math.max(1, Number(rhythm?.maxFail ?? CONFIG.TAG_BATCH_MAX_FAIL) || 5);
            const chunk = Math.max(0, Number(CONFIG.TAG_BATCH_CHUNK) || 0);
            const restSeconds = Math.max(0, Number(CONFIG.TAG_BATCH_REST) || 0);
            const coolSeconds = Math.max(0, Number(rhythm?.coolSeconds ?? CONFIG.TAG_BATCH_COOL) || 0);
            const maxCool = Math.max(0, Number(rhythm?.maxCool ?? CONFIG.TAG_BATCH_MAX_COOL) || 0);
            const state = { coolingUntil: 0, coolingAttempt: 0, resting: false };
            const pageSize = Math.max(1, Number(CONFIG.TAG_FILL_PAGE) || 120);
            const pageTotal = Math.max(1, Math.ceil(total / pageSize));
            let pageIndex = 0;
            let lastReportAt = 0;
            let restedAt = 0;
            let restGate = null;
            let coolGate = null;
            const throttledKeys = [];

            const report = (force = false) => {
                const now = Date.now();
                if (!force && now - lastReportAt < 200) return;
                lastReportAt = now;
                try {
                    const left = state.coolingUntil ? Math.max(1, Math.ceil((state.coolingUntil - Date.now()) / 1000)) : 0;
                    onProgress?.({
                        done, total, filled, failed,
                        stopped: this._aborted,
                        stopReason: this._stopReason,
                        coolingSeconds: left,
                        coolingAttempt: state.coolingAttempt,
                        resting: state.resting,
                        pageIndex, pageTotal,
                        reasons: [...this._lastError.values()].slice(-3)
                    });
                } catch (_) {}
            };
            report(true);

            const wait = ms => new Promise(resolve => {
                const until = Date.now() + Math.max(0, ms);
                const tick = () => {
                    if (this._aborted || Date.now() >= until) { resolve(); return; }
                    setTimeout(tick, Math.min(500, Math.max(0, until - Date.now())));
                };
                tick();
            });

            const restIfNeeded = async () => {
                if (!chunk || !restSeconds || done - restedAt < chunk) return;
                if (restGate) { await restGate; return; }
                restedAt = done;
                state.resting = true;
                report(true);
                restGate = wait(restSeconds * 1000).then(() => {
                    state.resting = false;
                    restGate = null;
                    report(true);
                });
                await restGate;
            };

            const coolDown = async () => {
                if (coolGate) { await coolGate; return true; }
                if (coolCount >= maxCool || !coolSeconds) return false;
                coolCount += 1;
                const ms = coolSeconds * 1000 * Math.pow(2, coolCount - 1);
                state.coolingUntil = Date.now() + ms;
                state.coolingAttempt = coolCount;
                report(true);
                coolGate = wait(ms).then(() => {
                    state.coolingUntil = 0;
                    coolGate = null;
                });
                await coolGate;
                if (this._aborted) return false;
                consecutiveFail = 0;
                this.resetFailures('throttled');
                const retry = throttledKeys.splice(0);
                if (retry.length) {
                    done = Math.max(0, done - retry.length);
                    failed = Math.max(0, failed - retry.length);
                    queue.push(...retry);
                }
                report(true);
                return true;
            };

            const queue = [];
            const worker = async () => {
                while (queue.length && !this._aborted) {
                    const key = queue.shift();
                    let ok = false;
                    try {
                        ok = await this.fillOne(key, typeof coldIdsOf === 'function' ? (coldIdsOf(key) || []) : []);
                    } catch (_) {
                        ok = false;
                    }
                    done += 1;
                    if (ok) { filled += 1; filledKeys.push(key); consecutiveFail = 0; } else {
                        failed += 1;
                        if (this._lastKind.get(key) !== 'gone') {
                            consecutiveFail += 1;
                            throttledKeys.push(key);
                        }
                    }
                    report();
                    if (consecutiveFail >= maxFail) {
                        if (await coolDown()) continue;
                        this._stopReason = 'throttled';
                        this._aborted = true;
                        break;
                    }
                    await restIfNeeded();
                    if (queue.length && !this._aborted && gap) await wait(gap);
                }
            };

            try {
                try { setHistoryListRefreshHold(true); } catch (_) {}
                for (let start = 0; start < total && !this._aborted; start += pageSize) {
                    pageIndex += 1;
                    queue.push(...list.slice(start, start + pageSize));
                    await Promise.all(Array.from({ length: width }, () => worker()));
                    report(true);
                    if (this._aborted) break;
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            } finally {
                try { setHistoryListRefreshHold(false); } catch (_) {}
                this._batching = false;
                try { TagMissStore.flush(true); } catch (_) {}
            }
            report();
            return {
                total, done, filled, failed,
                stopped: this._aborted,
                stopReason: this._stopReason,
                cooled: coolCount,
                filledKeys,
                reasons: [...this._lastError.values()].slice(-3)
            };
        },

        abort() { this._aborted = true; },

        resetFailures(kind = null) {
            if (!kind) {
                this._failed.clear();
                this._lastError.clear();
                this._lastKind.clear();
                return;
            }
            for (const id of [...this._failed]) {
                if (this._lastKind.get(id) === kind) {
                    this._failed.delete(id);
                    this._lastError.delete(id);
                    this._lastKind.delete(id);
                }
            }
        },
    };

    // ── 同步后标签补缺（6.1.7）──
    // 【模块 M41 · 采集层：官方历史同步结果的标签补缺】
    //
    // 「同步官方历史」写进来的记录只有历史卡片上的媒体类型，没有平台标签。
    // 全交给手动补齐会漏，完全放开自动补又容易被接口风控，所以取中间：
    // 每轮只补本次新增里仍无标签、且没被判定失效的那批，条数上限由 SYNC_TAG_BACKFILL_LIMIT 固定；
    // 并发、间隔、分页休息与冷却全部沿用 TagService 的批量参数，不另起一套节奏。
    // 播放页顺带读标签（CardDom.readPageTags）之后，同步来的记录在看过一次视频后也能自然带上标签。
    const SyncTagBackfill = {
        _running: false,
        _lastResult: null,

        // 这条记录是否已经有标签。合集容器按分集身份再查一遍，避免为同一集重复请求。
        _hasTags(key) {
            const target = String(key || '').toLowerCase();
            for (const storageKey of CoverService.storageKeysOf(key)) {
                let raw = null;
                try { raw = StorageRouter.getValue(storageKey, null); } catch (_) { continue; }
                const record = RecordNormalizer.normalize(raw);
                if (!record) continue;
                if (Array.isArray(record.mediaTags) && record.mediaTags.length) return true;
                if (Array.isArray(record.parts)) {
                    for (const part of record.parts) {
                        const ident = String(part?.epKey || part?.bv || part?.key || '').toLowerCase();
                        if (ident !== target && ident !== target.split('?')[0]) continue;
                        if (Array.isArray(part.mediaTags) && part.mediaTags.length) return true;
                    }
                }
            }
            return false;
        },

        // 候选只留：能构造接口地址、不在负缓存、当前确实没有标签。
        candidatesOf(keys) {
            const out = [];
            for (const raw of (Array.isArray(keys) ? keys : [])) {
                const key = String(raw || '').trim();
                if (!key || out.includes(key)) continue;
                if (!TagService.endpointOf(key)) continue;
                if (TagService.isKnownMiss(key)) continue;
                if (this._hasTags(key)) continue;
                out.push(key);
            }
            return out;
        },

        // changes 为同步过程的明细数组（含 kind，新增条目的 kind 以「新增」开头）。
        // 返回 { skipped, ... } 表示本轮没补；补了则返回 TagService.fillMany 的结果。
        async afterSync(changes) {
            if (this._running) return { skipped: true, stopReason: 'running' };
            if (TagService.isBusy()) return { skipped: true, stopReason: 'busy' };
            const limit = Math.max(0, Number(CONFIG.SYNC_TAG_BACKFILL_LIMIT) || 0);
            if (!limit) return { skipped: true, stopReason: 'off' };
            const addedKeys = (Array.isArray(changes) ? changes : [])
                .filter(item => item && /新增/.test(String(item.kind || '')))
                .map(item => item.key);
            const list = this.candidatesOf(addedKeys).slice(0, limit);
            if (!list.length) return { skipped: true, stopReason: 'nothing' };
            this._running = true;
            try {
                const result = await TagService.fillMany(list);
                this._lastResult = { at: Date.now(), total: list.length, filled: Number(result?.filled) || 0 };
                console.log(`${TAG} [标签补缺] 本次同步新增里补 ${this._lastResult.filled}/${list.length} 条`);
                return result;
            } finally {
                this._running = false;
            }
        },

        isRunning() { return this._running; },
        lastResult() { return this._lastResult; },

        // 定时轮：候选来自当前全部缺标签记录，不再限定「本次新增」。
        // 索引未就绪或候选为空时返回空清单，由调用方当作“本轮无事可做”处理。
        scheduledCandidates(limit) {
            const coldIdsOf = new Map();
            const keys = [];
            const index = (typeof HistoryViewIndex !== 'undefined' && HistoryViewIndex._ready)
                ? (HistoryViewIndex._index?.itemsByKey || {})
                : {};
            for (const key of Object.keys(index)) {
                if (keys.length >= limit) break;
                if (!TagService.endpointOf(key)) continue;
                if (TagService.isKnownMiss(key)) continue;
                const item = index[key];
                if (Array.isArray(item?.mediaTags) && item.mediaTags.length) continue;
                if (this._hasTags(key)) continue;
                const ids = (item?._coldDatabaseIds || (item?._coldDatabaseId ? [item._coldDatabaseId] : [])).filter(Boolean);
                if (ids.length) coldIdsOf.set(key, ids);
                keys.push(key);
            }
            return { keys, coldIdsOf };
        },

        // 每轮上限与间隔成正比：间隔越短单轮越小，避免短间隔下把接口打成突发。
        async runScheduled(limit = 100) {
            if (this._running) return { skipped: true, stopReason: 'running' };
            if (TagService.isBusy() || (typeof RegionService !== 'undefined' && RegionService.isBusy?.())) {
                return { skipped: true, stopReason: 'busy' };
            }
            const { keys, coldIdsOf } = this.scheduledCandidates(limit);
            if (!keys.length) return { skipped: true, stopReason: 'nothing' };
            this._running = true;
            const startedAt = Date.now();
            try {
                const result = await TagService.fillMany(keys, {
                    rhythm: TagTimer.rhythm(),
                    coldIdsOf: key => coldIdsOf.get(key) || []
                });
                this._lastResult = { at: Date.now(), total: keys.length, filled: Number(result?.filled) || 0, scheduled: true };
                console.log(`${TAG} [标签定时补齐] 本轮 ${this._lastResult.filled}/${keys.length} 条，耗时 ${Math.round((Date.now() - startedAt) / 1000)} 秒，结束原因=${result?.stopReason || '完成'}`);
                return result;
            } finally {
                this._running = false;
            }
        },
    };

    // ── 标签定时补齐（6.1.9）──
    // 【模块 M43 · 运维层：按时间间隔补存量标签】
    //
    // 触发与节奏：
    //   - 仅在官方历史页启动，间隔由设置面板的滑动条决定（5 分钟至 2 天，指数档位）。
    //   - 间隔从上一轮结束时刻起算，页面在后台或本轮被跳过都不补跑，避免切回页面时集中爆发。
    //   - 首轮随机延后 2–5 分钟，避开页面刚打开时官方历史同步与封面补齐的时段。
    //   - 多标签页用油猴存储里的租约互斥，租约到期自动失效，关掉标签页不会留下永久占锁。
    //   - 撞 412 视为全局限流，按 15 分钟 / 1 小时 / 6 小时 / 24 小时阶梯退避并持久化，
    //     只有连续跑通才逐级降回；退避状态跨标签页、跨会话有效。
    const TagTimer = {
        _timer: null,
        _id: Math.random().toString(36).slice(2),
        _lastRunAt: 0,
        _lastOutcome: '',

        intervalMs() {
            const minutes = Math.max(5, Math.min(2880, Number(CONFIG.TAG_TIMER_INTERVAL_MIN) || 60));
            return minutes * 60000;
        },

        // 单轮上限：5→10、15→20、30→40、60→80，60 分钟以上固定 100。
        limitFor(minutes) {
            const value = Math.max(5, Math.min(2880, Number(minutes) || 60));
            if (value <= 5) return 10;
            if (value <= 15) return 20;
            if (value <= 30) return 40;
            if (value <= 60) return 80;
            return 100;
        },

        rhythm() {
            const gapMin = Math.max(0, Number(CONFIG.TAG_TIMER_GAP_MIN) || 1800);
            const gapMax = Math.max(gapMin, Number(CONFIG.TAG_TIMER_GAP_MAX) || 3200);
            const ladder = Array.isArray(CONFIG.TAG_TIMER_COOL_LADDER) ? CONFIG.TAG_TIMER_COOL_LADDER : [900];
            return {
                gap: gapMin + Math.round(Math.random() * (gapMax - gapMin)),
                width: Math.max(1, Math.min(2, Number(CONFIG.TAG_TIMER_CONCURRENCY) || 1)),
                maxFail: Math.max(1, Number(CONFIG.TAG_TIMER_MAX_FAIL) || 3),
                coolSeconds: Number(ladder[0]) || 900,
                maxCool: 1
            };
        },

        _readLease() {
            try { return GM_getValue(CONFIG.TAG_TIMER_LEASE_KEY, null); } catch (_) { return null; }
        },

        _takeLease() {
            const now = Date.now();
            const lease = this._readLease();
            if (lease && Number(lease.until) > now && lease.id !== this._id) return false;
            try {
                GM_setValue(CONFIG.TAG_TIMER_LEASE_KEY, { id: this._id, until: now + Math.max(120000, this.intervalMs()) });
            } catch (_) {
                return false;
            }
            return true;
        },

        _releaseLease() {
            const lease = this._readLease();
            if (!lease || lease.id !== this._id) return;
            try { GM_setValue(CONFIG.TAG_TIMER_LEASE_KEY, { id: this._id, until: 0 }); } catch (_) {}
        },

        _readCool() {
            let value = null;
            try { value = GM_getValue(CONFIG.TAG_TIMER_COOL_KEY, null); } catch (_) {}
            return { level: Math.max(0, Number(value?.level) || 0), until: Number(value?.until) || 0 };
        },

        _writeCool(state) {
            try { GM_setValue(CONFIG.TAG_TIMER_COOL_KEY, { level: Math.max(0, Number(state.level) || 0), until: Number(state.until) || 0 }); } catch (_) {}
        },

        async tick() {
            if (!CONFIG.TAG_TIMER_ENABLED) return 'off';
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return 'hidden';
            const cool = this._readCool();
            if (cool.until > Date.now()) return 'cooling';
            if (!this._takeLease()) return 'leased';
            let result = null;
            try {
                result = await SyncTagBackfill.runScheduled(this.limitFor(CONFIG.TAG_TIMER_INTERVAL_MIN));
            } finally {
                this._releaseLease();
            }
            this._lastRunAt = Date.now();
            if (result?.stopReason === 'throttled') {
                const ladder = Array.isArray(CONFIG.TAG_TIMER_COOL_LADDER) && CONFIG.TAG_TIMER_COOL_LADDER.length
                    ? CONFIG.TAG_TIMER_COOL_LADDER : [900];
                const level = Math.min(ladder.length, cool.level + 1);
                const seconds = Number(ladder[level - 1]) || Number(ladder[ladder.length - 1]) || 900;
                this._writeCool({ level, until: Date.now() + seconds * 1000 });
                this._lastOutcome = `被限流，冷却 ${Math.round(seconds / 60)} 分钟后重试（第 ${level} 级）`;
                console.warn(`${TAG} [标签定时补齐] 触发限流，暂停 ${seconds} 秒（第 ${level} 级）`);
                return 'throttled';
            }
            // 跑完一轮没被限流就把冷却级别降回一档，失败一次再升回去。
            if (cool.level > 0) this._writeCool({ level: cool.level - 1, until: 0 });
            this._lastOutcome = result?.skipped
                ? `跳过（${result.stopReason || '无候选'}）`
                : `补 ${Number(result?.filled) || 0} 条`;
            return this._lastOutcome;
        },

        _schedule(delayMs) {
            this._timer = setTimeout(async () => {
                this._timer = null;
                try {
                    await this.tick();
                } catch (error) {
                    console.warn(`${TAG} [标签定时补齐] 本轮异常，下一轮继续：`, error);
                }
                this._schedule(this.intervalMs());
            }, Math.max(60000, Number(delayMs) || 60000));
        },

        start() {
            if (this._timer || !CONFIG.TAG_TIMER_ENABLED) return false;
            // 定时补齐只在官方历史页运行：同步读数据、补标签都在同一页，不在播放页额外占接口。
            if (typeof location !== 'undefined' && !location.href.startsWith('https://www.bilibili.com/history')) return false;
            const min = Math.max(0, Number(CONFIG.TAG_TIMER_FIRST_DELAY_MIN) || 2);
            const max = Math.max(min, Number(CONFIG.TAG_TIMER_FIRST_DELAY_MAX) || 5);
            const firstDelay = (min + Math.random() * (max - min)) * 60000;
            this._schedule(firstDelay);
            return true;
        },

        stop() {
            if (this._timer) { clearTimeout(this._timer); this._timer = null; }
            this._releaseLease();
        },

        status() {
            return {
                running: !!this._timer,
                intervalMin: Number(CONFIG.TAG_TIMER_INTERVAL_MIN) || 0,
                lastRunAt: this._lastRunAt,
                lastOutcome: this._lastOutcome,
                cool: this._readCool()
            };
        },
    };

    // ── 平台元数据导入（2.1）──
    // 【模块 M42 · 采集层：离线导入标签与分区】
    //
    // 在线补齐受接口配额与 412 拦截限制，一次跑不完上万条；离线导入把外部已采集的
    // { BV: { tags, tid } } 直接写进记录，不发起任何网络请求，速度只受存储写入限制。
    //
    // 格式约定（三种写法都接受，任一存在即可）：
    //   { "BV1xx": { "tags": ["a","b"], "tid": 183 } }
    //   { "BV1xx": ["a","b"] }   只给标签
    //   { "BV1xx": 183 }         只给分区
    // 键按 BV 号匹配，不区分大小写；非 BV 键（ep/ss/live）跳过。
    //
    // 写入规则与在线补齐一致：标签按并集合并、分区以导入值为准，相同值不重写；
    // 热层走 updateCommitted（静默），归档条目经冷库 updateMergedRecord 同步。
    const PlatformImport = {
        _busy: false,
        _aborted: false,
        isBusy() { return this._busy; },

        normalizeEntry(value) {
            const tags = Array.isArray(value)
                ? value
                : Array.isArray(value?.tags) ? value.tags : (Array.isArray(value?.mediaTags) ? value.mediaTags : []);
            const tid = Number(Array.isArray(value) ? 0 : (value?.tid ?? value?.mediaTid)) || 0;
            return {
                tags: [...new Set(tags.map(item => String(item || '').trim()).filter(Boolean))],
                tid: tid > 0 ? Math.floor(tid) : 0,
            };
        },

        // 一次事务里同时写标签与分区，避免同一记录被两条链路各写一次。
        _patchMeta(raw, meta, target) {
            if (!raw || typeof raw !== 'object') return null;
            const apply = source => {
                let next = source;
                let changed = false;
                if (meta.tags.length) {
                    const own = Array.isArray(source.mediaTags) ? source.mediaTags : (Array.isArray(source.tags) ? source.tags : []);
                    const merged = [...new Set([...own, ...meta.tags].map(item => String(item || '').trim()).filter(Boolean))];
                    if (merged.length !== own.length || merged.some((item, index) => item !== own[index])) {
                        next = { ...next, mediaTags: merged };
                        changed = true;
                    }
                }
                if (meta.tid && Number(next.mediaTid) !== meta.tid) {
                    next = { ...next, mediaTid: meta.tid };
                    changed = true;
                }
                return changed ? next : null;
            };
            if (Array.isArray(raw.parts)) {
                let hitPart = false;
                const parts = raw.parts.map(part => {
                    if (!part || typeof part !== 'object') return part;
                    const ident = String(part.epKey || part.bv || part.key || '').toLowerCase();
                    if (ident !== target && ident !== target.split('?')[0]) return part;
                    const patched = apply(part);
                    if (!patched) return part;
                    hitPart = true;
                    return patched;
                });
                if (hitPart) return { ...raw, parts };
                return apply(raw);
            }
            return apply(raw);
        },

        async writeOne(key, meta, coldIds = []) {
            const target = String(key || '').toLowerCase();
            if (!target || (!meta.tags.length && !meta.tid)) return false;
            let written = false;
            for (const storageKey of CoverService.storageKeysOf(key)) {
                if (!CoverService.hasRecord(storageKey)) continue;
                await RecordStore.updateCommitted(storageKey, raw => {
                    const patched = this._patchMeta(raw, meta, target);
                    if (!patched) return raw;
                    written = true;
                    return patched;
                }, [], { silent: true });
                if (written) break;
            }
            const list = (Array.isArray(coldIds) ? coldIds : []).filter(Boolean);
            if (written && list.length) {
                try {
                    await ColdArchiveStore.updateMergedRecord(list, key, data => this._patchMeta(data, meta, target) || data, { silent: true });
                } catch (_) { /* 冷库副本同步失败不影响热层结论 */ }
            }
            return written;
        },

        /**
         * 把导入表批量写进本地记录。
         * 候选只取本地存在的键：导入表可能来自另一台机器，键对不上时直接计入 missing。
         * @param {object} table 形如 { BV: { tags, tid } }
         * @param {{ onProgress?: Function, coldIdsOf?: Function }} options
         */
        async importTable(table, { onProgress = null, coldIdsOf = null } = {}) {
            if (this._busy) return { total: 0, done: 0, written: 0, missing: 0, stopped: true, reason: 'busy' };
            const index = HistoryViewIndex._index;
            const itemsByKey = index?.itemsByKey || {};
            const keys = [];
            for (const [rawKey, value] of Object.entries(table || {})) {
                const key = String(rawKey || '').trim();
                if (!/^BV[0-9A-Za-z]+$/i.test(key)) continue;
                const meta = this.normalizeEntry(value);
                if (!meta.tags.length && !meta.tid) continue;
                if (!itemsByKey[key] && !CoverService.hasRecord(key)) continue;
                keys.push([key, meta]);
            }
            this._busy = true;
            this._aborted = false;
            const total = keys.length;
            let done = 0, written = 0, missing = 0;
            try {
                try { setHistoryListRefreshHold(true); } catch (_) {}
                for (let i = 0; i < total; i += 1) {
                    if (this._aborted) break;
                    const [key, meta] = keys[i];
                    let ok = false;
                    try {
                        ok = await this.writeOne(key, meta, typeof coldIdsOf === 'function' ? (coldIdsOf(key) || []) : []);
                    } catch (_) {
                        ok = false;
                    }
                    done += 1;
                    if (ok) written += 1; else missing += 1;
                    if (done % 100 === 0 || done === total) {
                        try { onProgress?.({ done, total, written, missing }); } catch (_) {}
                        await new Promise(resolve => setTimeout(resolve, 0));
                    }
                }
            } finally {
                try { setHistoryListRefreshHold(false); } catch (_) {}
                this._busy = false;
            }
            return { total, done, written, missing, stopped: this._aborted };
        },

        abort() { this._aborted = true; },
    };
