    const HistoryViewIndex = {
        _index: null,
        _ready: false,
        _building: false,
        _generation: 0,
        _saveTimer: null,
        // 构建进行中收到的保存请求不落盘（半成品索引会被下次误当完整索引复用），
        // 只置此标记，等重建收尾时统一写一次。
        _savePending: false,
        _refreshTimer: null,
        _refreshIdleId: null,
        _pendingChanges: new Map(),
        // 自上次重建以来发生过变更的记录键：热池据此【只并入这些键】，
        // 因此面板级快照列表的维护代价与本地总记录数无关。
        _dirtyKeys: new Set(),
        _recentCacheMemory: null,
        _recentCacheLoaded: false,
        _recentCacheSaveTimer: null,
        // 官方历史页每次整页加载后，固定首次读取到的前 N 条 official 候选；player 桶仍实时维护。
        _pageOfficialSnapshots: null,
        _ensureAfterPaintScheduled: false,

        // 快照来源分桶：只认显式的 official / player，其余一律 unknown。
        // 改前：source 缺失（旧格式迁移、直播页写入）会被默认判成 player，
        // 于是"自动获取那 N 条"里混进无出处快照，池一满就顶掉真正的新 player 候选。
        // 改后：unknown 不入热池；写入路径已在源头补齐 source，存量 unknown 会随
        // 下一次 _pruneHotPool / 同步自然淘汰，无需手动清库。
        _sourceBucket(snap) {
            const src = snap && snap.source;
            if (src === 'official') return 'official';
            if (src === 'player') return 'player';
            return 'unknown';
        },

        _isOfficialHistoryPage() {
            return location.pathname === '/history' || location.pathname.startsWith('/history/');
        },

        // 首次官方同步读满 N 张卡片后，只固定这些卡片对应的 official 快照；本页后续同步照常写历史。
        pinOfficialSnapshotsFromHistoryCards(cardDataList, nowTs = TimeTool.now()) {
            if (!this._isOfficialHistoryPage() || Array.isArray(this._pageOfficialSnapshots)) return false;
            const count = Math.max(1, Math.min(CONFIG.RECENT_SNAPSHOT_MAX,
                Math.floor(Number(CONFIG.RECENT_SNAPSHOT_COUNT) || 1)));
            if (!Array.isArray(cardDataList) || cardDataList.length < count) return false;

            const firstCards = cardDataList.slice(0, count);
            const parsedTimes = firstCards.map(data => TimeTool.parseWatchTime(data?.dateText, nowTs));
            // 未成功读出前 N 张卡片的时间时不冻结；后续同步仍可重试。
            if (parsedTimes.some(parsed => !parsed.valid || !parsed.ts)) return false;

            const pinned = [];
            for (let i = 0; i < firstCards.length; i++) {
                const data = firstCards[i];
                const ident = data?.ident;
                if (!ident?.key) continue;
                const record = RecordStore.readSyncRecord(ident.key)?.flat;
                if (!record || !Array.isArray(record.snapshots)) continue;
                const targetMinute = minuteKeyOf(parsedTimes[i].ts);
                const snapshot = record.snapshots
                    .filter(snap => snap?.source === 'official' && minuteKeyOf(snap.ts) === targetMinute)
                    .sort((a, b) => Math.abs(Number(a.ts || 0) - parsedTimes[i].ts) - Math.abs(Number(b.ts || 0) - parsedTimes[i].ts))[0];
                if (!snapshot) continue;
                pinned.push({
                    ...snapshot,
                    bvKey: ident.key,
                    title: record.title || data.title || '',
                    authorName: record.authorName || data.authorName || '',
                    watchCount: Number(record.watchCount) || 0,
                    mediaType: record.mediaType || data.mediaType || '',
                    mediaSubtitle: record.mediaSubtitle || data.subtitle || '',
                    mediaTags: Array.isArray(record.mediaTags) ? record.mediaTags : (data.mediaTags || [])
                });
            }
            pinned.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
            this._pageOfficialSnapshots = pinned;
            return true;
        },

        // 把 keys 对应的记录快照插入有序数组 latest（按 ts 降序，最多 maxCount 条）。
        // _collectLatestSnapshots（全量）和 _mergeSnapshotsIntoLatest（增量）都走这里。
        // sourceFilter 非空时只收该来源桶的快照，供热池分来源使用。
        _insertSnapshots(latest, keys, itemsByKey, limit, sourceFilter = null) {
            const maxCount = Math.max(1, Math.min(CONFIG.RECENT_SNAPSHOT_MAX, Number(limit) || 5));
            for (const key of keys) {
                const it = itemsByKey[key];
                if (!it) continue;
                for (const snap of (Array.isArray(it.snapshots) ? it.snapshots : [])) {
                    if (sourceFilter && this._sourceBucket(snap) !== sourceFilter) continue;
                    const candidate = {
                        ...snap,
                        bvKey: it.key,
                        title: it.title,
                        authorName: it.authorName || '',
                        watchCount: it.watchCount,
                        mediaType: it.mediaType || '',
                        mediaTags: it.mediaTags || [],
                        mediaSubtitle: it.mediaSubtitle || ''
                    };
                    const ts = Number(candidate.ts || 0);
                    let insertAt = latest.findIndex(item => ts > Number(item.ts || 0));
                    if (insertAt < 0) insertAt = latest.length;
                    if (insertAt < maxCount) {
                        latest.splice(insertAt, 0, candidate);
                        if (latest.length > maxCount) latest.pop();
                    }
                }
            }
        },

        // 从全部记录中汇总最近的 N 条快照。
        _collectLatestSnapshots(itemsByKey, limit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            const latest = [];
            this._insertSnapshots(latest, Object.keys(itemsByKey), itemsByKey, limit);
            return latest;
        },

        // 只把新变更记录的快照并入最近快照列表，供增量更新使用。
        _mergeSnapshotsIntoLatest(latest, itemsByKey, newKeys, limit) {
            this._insertSnapshots(latest, newKeys, itemsByKey, limit);
        },

        // ── 最近快照热池 ──
        // 结构：{ player: [...], official: [...] }，两桶各自按 ts 降序、各限 N 条
        // （N = RECENT_SNAPSHOT_COUNT），因此候选总量恒为 2N，与本地历史条数无关。
        //   player  桶：播放页 / 直播页自动写入的快照（自动获取那一批）；
        //   official桶：官方历史页同步进来的快照（视频页同步加载那一批）。
        // 因为容量恒定，全量重建和增量并入的单条代价都只是 O(池容量)，
        // 与本地总记录数无关，所以打开面板时不会因为数据总量大而卡顿。
        _emptyHotPool() {
            return { player: [], official: [] };
        },

        // 全量汇总两桶热池（后台分批构建结束时使用）。
        _collectHotSnapshots(itemsByKey, perSourceLimit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            const hot = this._emptyHotPool();
            const keys = Object.keys(itemsByKey);
            this._insertSnapshots(hot.player, keys, itemsByKey, perSourceLimit, 'player');
            this._insertSnapshots(hot.official, keys, itemsByKey, perSourceLimit, 'official');
            return hot;
        },

        // 增量并入：只处理本次变更的 keys，单次代价 = 池容量 + 该记录快照条数，
        // 与本地总记录数无关。变更记录的旧条目先整条摘掉再重插，
        // 保证同一条快照不会因反复同步在池里重复堆积。
        _mergeSnapshotsIntoHot(hot, itemsByKey, newKeys, perSourceLimit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            if (!hot || !Array.isArray(hot.player) || !Array.isArray(hot.official)) return;
            const touched = new Set(newKeys.map(k => String(k)));
            const keep = list => list.filter(entry => !touched.has(String(entry.bvKey)));
            hot.player = keep(hot.player);
            hot.official = keep(hot.official);
            this._insertSnapshots(hot.player, newKeys, itemsByKey, perSourceLimit, 'player');
            this._insertSnapshots(hot.official, newKeys, itemsByKey, perSourceLimit, 'official');
        },

        // 清理池中已失效的条目：记录被删、或该分钟快照已不在记录里（清理/重置等）。
        _pruneHotPool(hot, itemsByKey, perSourceLimit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            // 桶内本就按 ts 降序，剪枝后截到 N 条：N 调小时旧池会随之收敛
            const cap = Math.max(1, Number(perSourceLimit) || CONFIG.RECENT_SNAPSHOT_COUNT);
            const alive = list => (Array.isArray(list) ? list : []).filter(entry => {
                // 清理旧缓存中缺少来源标记的快照，避免错误归入自动采集来源。
                // 在下一次重建时一次性清出，之后由带 source 的新快照填回。
                if (this._sourceBucket(entry) === 'unknown') return false;
                const it = itemsByKey[entry.bvKey];
                if (!it) return false;
                const mk = minuteKeyOf(entry.ts);
                return (Array.isArray(it.snapshots) ? it.snapshots : [])
                    .some(s => minuteKeyOf(s.ts) === mk);
            }).slice(0, cap);
            return { player: alive(hot && hot.player), official: alive(hot && hot.official) };
        },

        // 来源配额比例（夹在允许区间内，非法值回退 0.5）。
        _quotaRatio() {
            const raw = Number(CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA);
            if (!Number.isFinite(raw)) return 0.5;
            const min = Number(CONFIG.RECENT_SNAPSHOT_QUOTA_MIN) || 0;
            const max = Number.isFinite(Number(CONFIG.RECENT_SNAPSHOT_QUOTA_MAX))
            ? Number(CONFIG.RECENT_SNAPSHOT_QUOTA_MAX) : 1;
            return Math.max(min, Math.min(max, raw));
        },

        // 从独立的小缓存读取最近快照。该缓存不包含 itemsByKey / sortedKeys，体积只随 N 增长。
        _readRecentCache() {
            if (this._recentCacheLoaded) return this._recentCacheMemory;
            this._recentCacheLoaded = true;
            try {
                const saved = GM_getValue(RECENT_SNAPSHOT_CACHE_KEY, null);
                if (saved && saved.version === 1
                    && saved.hotSnapshots
                    && Array.isArray(saved.hotSnapshots.player)
                    && Array.isArray(saved.hotSnapshots.official)
                    && Array.isArray(saved.latestSnapshots)) {
                    // 缓存可能是旧设置留下的较大池；页面读取时按当前可调数量裁到前 N，
                    // 同一标签页后续渲染直接复用内存，不再反复读取 GM 存储。
                    const count = Math.max(1, Math.min(CONFIG.RECENT_SNAPSHOT_MAX,
                        Math.floor(Number(CONFIG.RECENT_SNAPSHOT_COUNT) || 1)));
                    const byNewest = (a, b) => Number(b?.ts || 0) - Number(a?.ts || 0);
                    this._recentCacheMemory = {
                        ...saved,
                        count,
                        hotSnapshots: {
                            player: saved.hotSnapshots.player.filter(entry => RecordKey.isRecordKey(entry?.bvKey)).sort(byNewest).slice(0, count),
                            official: saved.hotSnapshots.official.filter(entry => RecordKey.isRecordKey(entry?.bvKey)).sort(byNewest).slice(0, count)
                        },
                        latestSnapshots: saved.latestSnapshots.filter(entry => RecordKey.isRecordKey(entry?.bvKey)).sort(byNewest).slice(0, count)
                    };
                }
            } catch (err) {
                console.warn('[Bilibili History] 读取最近快照缓存失败：', err);
            }
            return this._recentCacheMemory;
        },

        // 只把最近快照相关字段写入独立缓存，不复制整份历史索引。
        _makeRecentCache(index) {
            if (!index || !index.hotSnapshots) return null;
            return {
                version: 1,
                indexVersion: HISTORY_VIEW_INDEX_VERSION,
                count: CONFIG.RECENT_SNAPSHOT_COUNT,
                hotSnapshots: index.hotSnapshots,
                latestSnapshots: Array.isArray(index.latestSnapshots) ? index.latestSnapshots : [],
                savedAt: Date.now(),
                building: index.building === true
            };
        },

        // 后台重建期间也定时保存小缓存，让首次安装的最近记录尽早可用；写入做防抖。
        _scheduleRecentCacheSave() {
            if (this._recentCacheSaveTimer) clearTimeout(this._recentCacheSaveTimer);
            this._recentCacheSaveTimer = setTimeout(() => {
                this._recentCacheSaveTimer = null;
                const cache = this._makeRecentCache(this._index);
                if (!cache) return;
                try {
                    GM_setValue(RECENT_SNAPSHOT_CACHE_KEY, cache);
                    this._recentCacheMemory = cache;
                    this._recentCacheLoaded = true;
                } catch (err) {
                    console.warn('[Bilibili History] 保存最近快照缓存失败：', err);
                }
            }, 350);
        },

        // 首屏先显示独立缓存，再延后读取完整索引，避免大索引读取阻塞最近记录的首次绘制。
        _ensureAfterRecentPaint(listDom, variant) {
            if (this._ensureAfterPaintScheduled) return;
            this._ensureAfterPaintScheduled = true;
            setTimeout(() => {
                this._ensureAfterPaintScheduled = false;
                if (!listDom || !listDom.isConnected) return;
                const index = this.ensure();
                if (this._ready && !this._building) {
                    const inputId = variant === 'history-page' ? 'bvh-hp-search' : 'bvh-history-search';
                    const input = document.getElementById(inputId);
                    HistoryListRenderer.renderInto(listDom, input ? input.value : '', variant);
                }
                // 若索引需要后台重建，重建批次会自行刷新已打开的面板。
            }, 50);
        },

        // 面板显示取用：从两桶（各 N 条，合计 2N 候选）里选出 N 条展示。
        // player 先满足 ceil(N * quota) 的最低名额；剩余名额从两桶未选候选中按时间补齐。
        // quota 为 0 时不锁定任何来源，全部名额都按时间从两桶中选取。
        // 选完再按 ts 降序排一次，保证面板呈现仍是"最近的在上"。
        // 同一视频在 RECENT_SNAPSHOT_DEDUP_WINDOW_MS 窗口内的多条快照算同一次观看，只占 1 格；
        // 用窗口而非整分钟，是因为官方 ts 被截断到分钟、播放页是秒级，二者可能差到 59 秒。
        // 热池不足 limit 时用 latestSnapshots 兜底补齐（兼容升级前索引 / 只有官方来源的早期数据）。
        recentDisplaySnapshots(limit = CONFIG.RECENT_SNAPSHOT_COUNT, sourceIndex = null) {
            // 不调用 ensure()：这里必须只读内存或小缓存，不能为了最近 N 条触发整份索引加载。
            const index = sourceIndex || (this._index && this._index.hotSnapshots ? this._index : this._readRecentCache());
            if (!index) return [];
            const maxCount = Math.max(1, Number(limit) || CONFIG.RECENT_SNAPSHOT_COUNT);
            const windowMs = Number(CONFIG.RECENT_SNAPSHOT_DEDUP_WINDOW_MS) || 60 * 1000;
            const picked = [];

            const isSameView = snap => {
                const ts = Number(snap.ts || 0);
                const key = String(snap.bvKey);
                return picked.some(item => String(item.bvKey) === key
                                   && Math.abs(Number(item.ts || 0) - ts) < windowMs);
            };
            const push = snap => {
                if (!snap || !snap.bvKey) return false;
                if (isSameView(snap)) return false;
                picked.push(snap);
                return true;
            };
            const sortByTs = () => picked.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));

            const hot = index.hotSnapshots;
            const playerList = hot && Array.isArray(hot.player) ? hot.player : [];
            const pinnedOfficial = this._isOfficialHistoryPage() && Array.isArray(this._pageOfficialSnapshots);
            const officialList = pinnedOfficial
                ? this._pageOfficialSnapshots
                : hot && Array.isArray(hot.official) ? hot.official : [];

            // 先满足 player 的最低名额。去重命中也要前进指针，否则会原地打转。
            const playerQuota = Math.ceil(maxCount * this._quotaRatio());
            let i = 0;
            let playerTaken = 0;
            while (i < playerList.length && playerTaken < playerQuota && picked.length < maxCount) {
                if (push(playerList[i])) playerTaken++;
                i++;
            }

            // 剩余展示位不预留给某个来源，按时间从两桶候选中全局补齐。
            const remaining = playerList.slice(i).concat(officialList)
                .sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0));
            for (const snap of remaining) {
                if (picked.length >= maxCount) break;
                push(snap);
            }

            sortByTs();

            // 兜底：热池没攒够（刚升级 / 记录很少）时，用常驻最近快照列表补位
            if (!pinnedOfficial && picked.length < maxCount && Array.isArray(index.latestSnapshots)) {
                for (const snap of index.latestSnapshots) {
                    if (picked.length >= maxCount) break;
                    push(snap);
                }
                sortByTs();
            }
            return picked.slice(0, maxCount);
        },

        // 重建观看次数排序和最近快照列表，并按需安排索引保存。
        // hotHint：后台分批构建已经增量攒好的热池，直接沿用即可。
        _rebuild(itemsByKey, shouldSave = true, hotHint = null) {
            const items = Object.values(itemsByKey);
            // 索引固定按观看次数降序保存，它是列表的默认顺序；按最近观看时间排序的
            // 结果不落盘，由 keysByOrder('time') 在渲染时计算，避免索引多存一份键表。
            items.sort((a, b) => {
                const countDiff = Number(b.watchCount || 0) - Number(a.watchCount || 0);
                return countDiff || Number(b.lastTs || 0) - Number(a.lastTs || 0);
            });

            const latestSnapshots = this._collectLatestSnapshots(itemsByKey, CONFIG.RECENT_SNAPSHOT_COUNT);

            // 热池维护策略：
            //   1. 外部传入 hotHint（后台分批构建的成果）→ 直接沿用；
            //   2. 已有热池且本轮只有少量记录变更 → 剪枝后【只并入脏键】，代价恒定；
            //   3. 其余情况（首次构建 / 索引重建）→ 全量汇总一次。
            let hotSnapshots;
            const prevHot = this._index && this._index.hotSnapshots;
            const prevUsable = prevHot && Array.isArray(prevHot.player) && Array.isArray(prevHot.official);
            if (hotHint && Array.isArray(hotHint.player) && Array.isArray(hotHint.official)) {
                hotSnapshots = hotHint;
            } else if (prevUsable && this._dirtyKeys.size) {
                hotSnapshots = this._pruneHotPool({
                    player: prevHot.player.slice(),
                    official: prevHot.official.slice()
                }, itemsByKey, CONFIG.RECENT_SNAPSHOT_COUNT);
                this._mergeSnapshotsIntoHot(hotSnapshots, itemsByKey, Array.from(this._dirtyKeys), CONFIG.RECENT_SNAPSHOT_COUNT);
            } else {
                hotSnapshots = this._collectHotSnapshots(itemsByKey, CONFIG.RECENT_SNAPSHOT_COUNT);
            }
            this._dirtyKeys.clear();

            this._index = {
                version: HISTORY_VIEW_INDEX_VERSION,
                itemsByKey,
                sortedKeys: items.map(it => it.key),
                latestSnapshots,
                hotSnapshots,
                building: false
            };
            this._ready = true;
            // 卡片角标依赖本页内存索引；索引重建/增量刷新后通知角标重新查询并渲染。
            window.dispatchEvent(new CustomEvent('bvh-history-index-updated'));
            if (shouldSave) this._scheduleSave();
            return this._index;
        },

        // ── 列表顺序 ──
        // 两种顺序：'count' 按观看次数降序（索引里持久化的 sortedKeys，默认）；
        // 'time' 按最近一次观看时间降序，渲染时按需计算，不落盘。
        // 最近时间取该记录所有快照中的最大时间戳，没有快照才退回 lastTs：
        // 历史同步与导入带来的记录 lastTs 常为 0 或与快照不一致，单看它会算成最旧。
        latestTsOf(item) {
            if (!item) return 0;
            let latest = Number(item.lastTs) || 0;
            (Array.isArray(item.snapshots) ? item.snapshots : []).forEach(snapshot => {
                const ts = Number(snapshot && snapshot.ts) || 0;
                if (ts > latest) latest = ts;
            });
            return latest;
        },
        keysByOrder(order) {
            const index = this._index;
            if (!index) return [];
            const itemsByKey = index.itemsByKey || {};
            const base = Array.isArray(index.sortedKeys) && index.sortedKeys.length
                ? index.sortedKeys
                : Object.keys(itemsByKey);
            if (order !== 'time') return base;
            const latest = new Map();
            base.forEach(key => latest.set(key, this.latestTsOf(itemsByKey[key])));
            return base.slice().sort((a, b) => {
                const byTime = (latest.get(b) || 0) - (latest.get(a) || 0);
                if (byTime) return byTime;
                return (Number(itemsByKey[b] && itemsByKey[b].watchCount) || 0)
                    - (Number(itemsByKey[a] && itemsByKey[a].watchCount) || 0);
            });
        },

        // ── 平台元数据索引（6.1.4）──
        // 标签名与分区号到记录键的反查表。惰性构建：只有出现标签/分区条件时才建一次，
        // 普通搜索与不搜索都不受影响；数据版本变化后自动重建。
        // 不写入持久化缓存：一万条记录约六万个标签项，放进索引缓存会把油猴存储撑满。
        metaIndex() {
            const version = Number(this._version) || 0;
            if (this._metaIndex && this._metaIndexVersion === version) return this._metaIndex;
            const byTag = new Map();
            const byTid = new Map();
            const itemsByKey = this._index?.itemsByKey || {};
            const keys = this._index?.sortedKeys || Object.keys(itemsByKey);
            let tagged = 0;
            let located = 0;
            for (const key of keys) {
                const item = itemsByKey[key];
                if (!item) continue;
                const tags = Array.isArray(item.mediaTags) ? item.mediaTags : null;
                if (tags && tags.length) {
                    tagged += 1;
                    for (const raw of tags) {
                        const name = String(raw || '').trim().toLowerCase();
                        if (!name) continue;
                        const bucket = byTag.get(name);
                        if (bucket) bucket.push(key); else byTag.set(name, [key]);
                    }
                }
                const tid = Number(item.mediaTid) || 0;
                if (tid > 0) {
                    located += 1;
                    const bucket = byTid.get(tid);
                    if (bucket) bucket.push(key); else byTid.set(tid, [key]);
                }
            }
            this._metaIndex = {
                byTag, byTid,
                tagCount: byTag.size,
                regionCount: byTid.size,
                recordCount: keys.length,
                taggedCount: tagged,
                locatedCount: located
            };
            this._metaIndexVersion = version;
            return this._metaIndex;
        },

        // 按标签与分区条件先求出候选键集合，交给逐条判定复核。
        // 返回 null 表示没有这类条件，调用方照常全量遍历。
        metaCandidates(query) {
            const conds = Array.isArray(query?.conditions) ? query.conditions : [];
            const tagConds = conds.filter(c => c.type === 'tag');
            const regionConds = conds.filter(c => c.type === 'region');
            if (!tagConds.length && !regionConds.length) return null;
            const index = this.metaIndex();
            const buckets = [];
            for (const cond of tagConds) {
                const hit = new Set();
                for (const [name, keys] of index.byTag) {
                    if (!cond.needles.some(needle => name.includes(needle))) continue;
                    for (const key of keys) hit.add(key);
                }
                buckets.push(hit);
            }
            for (const cond of regionConds) buckets.push(new Set(index.byTid.get(cond.value) || []));
            let out = buckets[0];
            for (let i = 1; i < buckets.length; i += 1) {
                const next = new Set();
                for (const key of out) if (buckets[i].has(key)) next.add(key);
                out = next;
                if (!out.size) break;
            }
            return out;
        },

        // 延迟保存索引，合并短时间内的多次更新，减少存储写入。
        // 索引是单个几 MB 的巨键，一次落盘就要序列化这么大的对象，所以不再跟着
        // 每次记录变更走（播放中每 5 秒就存一次进度），改为 3 秒合并一次。
        _saveDelayMs: 3000,
        _scheduleSave() {
            if (!this._index) return;
            // 构建中的半成品不落盘：落盘后被 ensure() 读到会当成完整索引，
            // 于是只有部分记录可见。改为登记待保存，重建收尾再写一次。
            if (this._index.building) {
                this._savePending = true;
                return;
            }
            if (this._saveTimer) clearTimeout(this._saveTimer);
            this._saveTimer = setTimeout(() => {
                this._saveTimer = null;
                if (typeof window.requestIdleCallback === 'function') {
                    window.requestIdleCallback(() => this._writeNow(), { timeout: 1500 });
                } else {
                    this._writeNow();
                }
            }, this._saveDelayMs);
        },

        // 页面隐藏或关闭前补写一次：3 秒的合并窗口不能把最后一次变更丢掉。
        flushSave() {
            if (this._saveTimer) {
                clearTimeout(this._saveTimer);
                this._saveTimer = null;
            }
            if (this._index && this._index.building) {
                this._savePending = true;
                return;
            }
            this._writeNow();
        },

        // 真正落盘：写入前量一次体积，供存储统计直接使用，避免统计端再反序列化这个巨键。
        _writeNow() {
            const snapshot = this._index;
            if (!snapshot) return;
            if (snapshot.building) {
                this._savePending = true;
                return;
            }
            this._savePending = false;
            let saved = false;
            let lastError = null;
            let indexBytes = 0;
            for (let attempt = 0; attempt < 2 && !saved; attempt += 1) {
                try {
                    if (!indexBytes) indexBytes = new Blob([JSON.stringify(snapshot)]).size;
                    GM_setValue(HISTORY_VIEW_INDEX_KEY, snapshot);
                    saved = true;
                } catch (err) {
                    lastError = err;
                }
            }
            if (saved && indexBytes) ByteTool.setIndexBytes(indexBytes);
            if (!saved) {
                console.warn('[Bilibili History] 保存排序索引失败，将在下次打开时重建：', lastError);
                reportError('E3005', `历史索引写入失败：${lastError && lastError.message ? lastError.message : lastError}`, { where: 'historyViewIndex.save', silent: true });
            }
            const recentCache = this._makeRecentCache(snapshot);
            if (recentCache) {
                try {
                    GM_setValue(RECENT_SNAPSHOT_CACHE_KEY, recentCache);
                    this._recentCacheMemory = recentCache;
                    this._recentCacheLoaded = true;
                } catch (err) {
                    console.warn('[Bilibili History] 保存最近快照缓存失败：', err);
                }
            }
        },

        // 合并索引刷新请求，在空闲时重建排序并更新已打开的列表。
        _scheduleRefresh() {
            if (this._refreshTimer) clearTimeout(this._refreshTimer);
            this._refreshTimer = setTimeout(() => {
                this._refreshTimer = null;
                if (!this._index || this._building) return;
                // 批量任务期间不重建索引：几千条写入时每 700ms 重建一次排序同样会把界面顶住。
                // 结束时由 setHistoryListRefreshHold(false) 触发一次完整刷新。
                if (listRefreshHold) { listRefreshPending = true; return; }
                if (this._refreshIdleId && typeof window.cancelIdleCallback === 'function') {
                    window.cancelIdleCallback(this._refreshIdleId);
                }
                const refresh = () => {
                    this._refreshIdleId = null;
                    if (!this._index || this._building) return;
                    this._rebuild(this._index.itemsByKey, true);
                    // 后台索引重建完成：只点亮刷新按钮，不重画用户正在看的列表。
                    refreshOpenHistoryLists(true, { quiet: true });
                };
                if (typeof window.requestIdleCallback === 'function') {
                    this._refreshIdleId = window.requestIdleCallback(refresh, { timeout: 1800 });
                } else {
                    setTimeout(refresh, 100);
                }
            }, 700);
        },

        // 优先使用内存或持久化索引；索引缺失或版本过期时启动后台重建。
        ensure() {
            if (this._index && this._ready) return this._index;
            if (this._building && this._index) return this._index;

            let saved = null;
            try {
                saved = GM_getValue(HISTORY_VIEW_INDEX_KEY, null);
            } catch (err) {
                // 读取异常按“没有缓存”处理，走后台重建，不让整个索引入口抛错。
                console.warn('[Bilibili History] 读取历史索引失败，将重建：', err);
                saved = null;
            }
            // building=true 表示上次构建中途落过盘的半成品，只有部分记录，
            // 结构校验拦不住它，必须显式拒绝，否则残缺索引会被当成全集复用。
            const persistedOk = !saved || saved.building !== true;
            const hotOk = saved && saved.hotSnapshots
            && Array.isArray(saved.hotSnapshots.player) && Array.isArray(saved.hotSnapshots.official);
            if (saved && persistedOk && saved.version === HISTORY_VIEW_INDEX_VERSION
                && hotOk
                && saved.itemsByKey && typeof saved.itemsByKey === 'object'
                && Array.isArray(saved.sortedKeys) && Array.isArray(saved.latestSnapshots)) {
                const staleKeys = Object.keys(saved.itemsByKey).filter(key => !RecordKey.isRecordKey(key));
                if (staleKeys.length) {
                    const itemsByKey = { ...saved.itemsByKey };
                    staleKeys.forEach(key => delete itemsByKey[key]);
                    const validKeys = new Set(Object.keys(itemsByKey));
                    const keepSnapshots = entries => entries.filter(entry => validKeys.has(String(entry?.bvKey || '')));
                    this._index = {
                        ...saved,
                        itemsByKey,
                        sortedKeys: saved.sortedKeys.filter(key => validKeys.has(key)),
                        latestSnapshots: keepSnapshots(saved.latestSnapshots),
                        hotSnapshots: {
                            player: keepSnapshots(saved.hotSnapshots.player),
                            official: keepSnapshots(saved.hotSnapshots.official)
                        }
                    };
                    try {
                        GM_setValue(HISTORY_VIEW_INDEX_KEY, this._index);
                    } catch (err) {
                        console.warn('[Bilibili History] 清理历史索引中的内部键失败：', err);
                    }
                } else {
                    this._index = saved;
                }
                this._index.building = false;
                this._ready = true;
                return this._index;
            }

            this._index = {
                version: HISTORY_VIEW_INDEX_VERSION,
                itemsByKey: {},
                sortedKeys: [],
                latestSnapshots: [],
                hotSnapshots: this._emptyHotPool(),
                building: true
            };
            this._ready = false;
            this._rebuildAsync();
            return this._index;
        },

        // 分批读取本地记录并构建索引，控制单批执行时间，同时接收构建期间的变更。
        _rebuildAsync() {
            if (this._building) return;
            this._building = true;
            const generation = ++this._generation;

            let keys;
            try {
                keys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
            } catch (err) {
                this._building = false;
                console.warn('[Bilibili History] 获取记录键失败：', err);
                return;
            }

            const itemsByKey = {};
            const latestSnapshots = [];
            const hotSnapshots = this._emptyHotPool();
            let cursor = 0;
            const HARD_BATCH = 120;
            const TIME_BUDGET_MS = 8;

            let lastRefreshTs = 0;
            let refreshTimer = null;
            const doRefresh = (preserveScroll = false) => {
                if (generation !== this._generation) return;
                lastRefreshTs = Date.now();
                // 分批重建索引期间每 200ms 会走到这里：后台来源只标脏，不重画整表。
                refreshOpenHistoryLists(preserveScroll, { quiet: true });
            };
            const throttledRefresh = (force = false) => {
                if (force) {
                    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
                    doRefresh(true);
                    return;
                }
                const elapsed = Date.now() - lastRefreshTs;
                if (elapsed >= 200) { doRefresh(true); return; }
                if (refreshTimer) return;
                refreshTimer = setTimeout(() => {
                    refreshTimer = null;
                    doRefresh(true);
                }, 200 - elapsed);
            };

            const processBatch = () => {
                if (generation !== this._generation) return;

                const newKeys = [];
                let processed = 0;
                const startTime = nowHighRes();

                while (cursor < keys.length && processed < HARD_BATCH) {
                    if (processed > 0 && (nowHighRes() - startTime > TIME_BUDGET_MS)) break;
                    const key = keys[cursor++];
                    processed++;
                    try {
                        const items = RecordNormalizer.expandToIndexItems(key, GM_getValue(key));
                        for (const item of items) {
                            itemsByKey[item.key] = item;
                            newKeys.push(item.key);
                        }
                    } catch (err) {
                        // 单条损坏记录不阻断其余历史
                    }
                }

                if (newKeys.length) {
                    this._mergeSnapshotsIntoLatest(latestSnapshots, itemsByKey, newKeys, CONFIG.RECENT_SNAPSHOT_COUNT);
                    this._mergeSnapshotsIntoHot(hotSnapshots, itemsByKey, newKeys, CONFIG.RECENT_SNAPSHOT_COUNT);
                }

                if (cursor < keys.length) {
                    this._index = {
                        version: HISTORY_VIEW_INDEX_VERSION,
                        itemsByKey,
                        sortedKeys: Object.keys(itemsByKey),
                        latestSnapshots,
                        hotSnapshots,
                        building: true
                    };
                    this._ready = false;
                    // 后台分批构建时也通知角标；已有索引项可以先显示，后续批次再刷新。
                    window.dispatchEvent(new CustomEvent('bvh-history-index-updated'));
                    this._scheduleRecentCacheSave();
                    throttledRefresh();
                    runWhenIdle(processBatch, 1000);
                    return;
                }

                for (const [changedKey, change] of this._pendingChanges) {
                    for (const itKey of Object.keys(itemsByKey)) {
                        const it = itemsByKey[itKey];
                        if (itKey === changedKey || it?.collectionKey === changedKey || it?.containerKey === changedKey || it?.bvKey === changedKey) delete itemsByKey[itKey];
                    }
                    if (!change.deleted) {
                        const items = RecordNormalizer.expandToIndexItems(changedKey, change.value);
                        for (const item of items) itemsByKey[item.key] = item;
                    }
                }
                const hadPending = this._pendingChanges.size > 0;
                this._pendingChanges.clear();
                this._building = false;
                this._rebuild(itemsByKey, true, hotSnapshots);
                // 重建期间攒下的真实变更也算一次数据变化（只是重建本身不算）。
                if (hadPending) this._version = (this._version || 0) + 1;
                // 索引第一次建好：主动补画一次（不静默）。用户打开面板后看到的是
                // 独立快照缓存里的"最近几条"，这里把完整列表补上；位置停在顶部，符合首次加载。
                refreshOpenHistoryLists(true);
            };

            runWhenIdle(processBatch, 500);
        },

        // 把单条记录的新增、修改或删除同步到索引；构建期间则暂存变更。
        // silent：只更新索引、不触发本页列表重画（补封面这类只改显示字段的写入用，5.16.19）。
        updateKey(key, rawValue, deleted = false, silent = false) {
            if (!RecordKey.isRecordKey(key)) return;
            if (this._building) {
                this._pendingChanges.set(key, { value: rawValue, deleted });
                return;
            }
            if (!this._index) return;
            this._dirtyKeys.add(key);
            // 数据版本号（6.0.0）：只在"记录内容真的变了"时递增，
            // 用来判断前台列表要不要点亮"有新记录"，索引重建、空跑刷新都不算。
            this._version = (this._version || 0) + 1;
            // 先删除该 key 对应的全部索引条目（含容器展开的分集条目）。
            const removeMatching = () => {
                const ibk = this._index.itemsByKey;
                for (const itKey of Object.keys(ibk)) {
                    const it = ibk[itKey];
                    if (itKey === key || it?.collectionKey === key || it?.containerKey === key || it?.bvKey === key) delete ibk[itKey];
                }
            };
            removeMatching();
            if (!deleted) {
                const items = RecordNormalizer.expandToIndexItems(key, rawValue);
                for (const item of items) this._index.itemsByKey[item.key] = item;
            }
            if (!silent) this._scheduleRefresh();
        },

        // 清空内存状态和持久化索引，使下一次读取重新构建。
        reset() {
            this._index = null;
            this._ready = false;
            this._building = false;
            this._generation++;
            this._pendingChanges.clear();
            this._dirtyKeys.clear();
            if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
            if (this._refreshTimer) { clearTimeout(this._refreshTimer); this._refreshTimer = null; }
            if (this._recentCacheSaveTimer) { clearTimeout(this._recentCacheSaveTimer); this._recentCacheSaveTimer = null; }
            this._recentCacheMemory = null;
            this._recentCacheLoaded = false;
            this._ensureAfterPaintScheduled = false;
            this._savePending = false;
            GM_deleteValue(HISTORY_VIEW_INDEX_KEY);
        }
    };

    // 批量任务（补齐封面这类一条条写库的长任务）期间的列表刷新闸门。
    // 每条写入都会触发索引更新与整表重渲染，面板就会以固定节奏不停重绘 —— 观感就是"一直在闪"。
    // 期间只记一个待刷标志，任务结束时统一刷一次。
    let listRefreshHold = 0;
    let listRefreshPending = false;
    function setHistoryListRefreshHold(on) {
        listRefreshHold = Math.max(0, listRefreshHold + (on ? 1 : -1));
        if (listRefreshHold || !listRefreshPending) return;
        listRefreshPending = false;
        // 被压住的索引重建这时补一次；列表本身不自动重画，只点亮刷新按钮。
        try { HistoryViewIndex._scheduleRefresh(); } catch (_) {}
        refreshOpenHistoryLists(true, { quiet: true });
    }

    // 有新记录未展示（6.0.0）：面板打开后列表是"静态快照"，后台写进来的新记录只落在存储里，
    // 不在前台重画。要看到新数据，用户点工具栏的"刷新"，或者做搜索/筛选/导入这类主动操作。
    // 这样就不会出现"翻到第两千条、后台每 200ms 重画一次整表、位置被打回顶部"的死循环。
    let historyHasNewData = false;
    function syncRefreshNewBadge() {
        const btn = document.getElementById('hp-refresh');
        if (btn) {
            btn.classList.toggle('bvh-has-new', historyHasNewData);
            btn.title = historyHasNewData ? '有新的本地记录，点一下重新加载列表' : '重新读取本地记录并刷新列表';
        }
    }
    function setHistoryHasNewData(on) {
        historyHasNewData = !!on;
        syncRefreshNewBadge();
    }
    // UI 挂载/重建后补一次按钮状态（按钮是后加的，有新记录未展示可能先于它出现）。
    function refreshHistoryNewBadge() { syncRefreshNewBadge(); }

    // 列表当前展示的是"哪个数据版本"（6.0.0）。只有存储里的版本比它新，才值得点亮提示。
    // 索引重建、空跑刷新、重复的 quiet 通知都不会改变版本，所以不会再出现"数据没变却一直亮着点"。
    let historyShownVersion = 0;
    function currentDataVersion() {
        try { return Number(HistoryViewIndex._version) || 0; } catch (_) { return 0; }
    }
    // 列表刚画完（或即将按最新数据重画）：记为"已展示最新版本"，并清提示。
    function markHistoryListFresh() {
        historyShownVersion = currentDataVersion();
        setHistoryHasNewData(false);
    }
    // 后台来源：只有版本比已展示的新才点亮。
    function markHistoryHasNewDataIfChanged() {
        if (currentDataVersion() !== historyShownVersion) setHistoryHasNewData(true);
    }

    // 只刷新当前已经打开的历史列表，并保留用户正在输入的搜索条件。
    // 默认保留滚动位置：这类刷新的来源几乎都是"后台又写进来一条记录"，
    // 用户此刻正在往下翻，把列表拉回顶部等于打断浏览。要真正回到顶部（换筛选、清空搜索）
    // 请显式传 false。
    // 【模块 M13 · 索引层：刷新已打开的历史列表】
    // 当存储记录发生增删改或跨标签页同步时，通知当前页面中已打开的列表重新读取数据并渲染。
    // 根据参数决定是否尽量保留当前滚动位置，避免同步更新打断用户正在浏览的位置。
    // opts.quiet：后台自动来源（索引重建、批量补齐、跨标签页同步、冷库写入）。
    // 这类来源只置有新记录未展示、点亮刷新按钮，不重画列表 —— 重画权交给用户。
    function refreshOpenHistoryLists(preserveScroll = true, opts) {
        const quiet = !!(opts && opts.quiet);
        // 批量任务进行中：不重建列表，只记一笔，任务结束后统一刷。
        if (listRefreshHold) { listRefreshPending = true; markHistoryHasNewDataIfChanged(); return; }
        // 后台来源：数据版本没变就什么都不做（不亮提示、不重画）。
        if (quiet) { markHistoryHasNewDataIfChanged(); return; }
        markHistoryListFresh();
        const pagePanel = document.getElementById('bvh-history-page-panel');
        if (pagePanel && pagePanel.classList.contains('bvh-hp-show')) {
            const listDom = document.getElementById('bvh-hp-list');
            const searchInput = document.getElementById('bvh-hp-search');
            if (pagePanel.classList.contains('bvh-resizing')) {
                pagePanel.dataset.bvhRefreshPending = 'true';
            } else if (listDom) {
                HistoryListRenderer.renderInto(listDom, searchInput?.value || '', 'history-page', {
                    preserveScrollTop: preserveScroll ? listDom.scrollTop : null
                });
            }
        }
        const legacyPanel = document.getElementById('bvh-history-panel');
        if (legacyPanel && legacyPanel.style.display === 'block') {
            const listDom = document.getElementById('bvh-history-list');
            const searchInput = document.getElementById('bvh-history-search');
            if (legacyPanel.classList.contains('bvh-resizing')) {
                legacyPanel.dataset.bvhRefreshPending = 'true';
            } else if (listDom) {
                HistoryListRenderer.renderInto(listDom, searchInput?.value || '', 'playback', {
                    preserveScrollTop: preserveScroll ? listDom.scrollTop : null
                });
            }
        }
    }
    // ── 记录存取：GM_setValue/GM_getValue 的统一封装，负责索引维护与跨标签页广播 ──
    // 【模块 M14 · 存储层：原始记录存储与一致性维护】
    // 封装记录的读、写、删除、容器/分集合并、快速键索引维护，以及本地与其他标签页之间的变更通知。
    // 本地原始记录是唯一事实来源；键索引和视图索引只用于加速查找，必须能在必要时重建。
    // 涉及番剧 ep→ss、合集 parts[]、旧扁平记录兼容的操作，均应通过这里的统一入口保持一致。
