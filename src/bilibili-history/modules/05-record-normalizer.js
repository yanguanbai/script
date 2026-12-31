    // 封面链接规范化（5.16.0）：只收 B 站图床的地址，统一 https，末尾挂统一尺寸后缀。
    // 任何不合法的输入都返回空串——调用方据此决定“不加这个字段”，
    // 这样没有封面的记录存出来的结构和 5.15.9 完全一样，不产生空字段。
    //
    // 为什么存带尺寸后缀的地址：列表里几十张图同时加载，原图动辄几百 KB；
    // @320w_180h_1c 拿到的就是 320×180 的 16:9 裁切图，单张只有几十 KB。
    // 报告端要更大的图时，把后缀换掉即可，不需要迁移存储。
    function normalizeCoverUrl(value) {
        if (typeof value !== 'string') return '';
        let url = value.trim();
        if (!url || url.length > CONFIG.COVER_MAX_URL_LENGTH) return '';
        if (url.startsWith('//')) url = `https:${url}`;
        if (!/^https?:\/\//i.test(url)) return '';
        if (!CONFIG.COVER_HOST_PATTERN.test(url)) return '';
        url = url.replace(/^http:\/\//i, 'https://');
        // 先剥掉原有的 @ 尺寸参数，否则会叠成 xxx.jpg@480w_270h@320w_180h_1c。
        url = url.split('@')[0];
        if (!url) return '';
        return `${url}${CONFIG.COVER_THUMB_SUFFIX}`;
    }

    // 分区号规范化（2.1）：只收正整数。缺失时不落字段，
    // 未补齐分区的记录存出来的结构与 5.16.x 完全一致，不产生空字段。
    function normalizeMediaTid(value) {
        const tid = Number(value);
        return Number.isFinite(tid) && tid > 0 ? Math.floor(tid) : 0;
    }

    const RecordNormalizer = {
        // 优先用有效时间戳生成标准时间文本；时间戳无效时保留原始文本。
        normalizeWatchTime(ts, original) {
            const n = Number(ts);
            if (Number.isFinite(n) && n > 0) {
                const formatted = TimeTool.formatTimestamp(n);
                if (formatted) return formatted;
            }
            return typeof original === 'string' ? original : '';
        },

        // 快照上限策略：
        //   1. 普通快照按"分钟"去重 —— 同一分钟只保留时间戳最新的一条。
        //      同一分钟内进度本来就会连续变化（轮询/拖条/卡片刷新），
        //      带进度去重会把一次观看拆成多条；播放页轮询、官方历史反复同步、
        //      ep→ss 合并产生的重复快照也都会按分钟收敛。
        //   2. completed 快照（100%看完凭据）固定占 1 个永久名额，绝不参与上面的裁剪。
        //   3. 普通快照保留最新 N-1 条（N = MAX_RECORD_COUNT）。
        keepSnapshotsWithinLimit(snapshots) {
            const list = Array.isArray(snapshots) ? snapshots.filter(s => s && typeof s === 'object') : [];
            const completed = list.filter(s => s.completed === true);
            const ordinary = list.filter(s => s.completed !== true);

            // 普通快照：【仅按分钟】去重，同一分钟只保留时间戳最大（最新）的一条。
            // 后写入的（同分钟则 ts 更大）覆盖先写入的。
            const dedupMap = new Map();
            ordinary
                .slice()
                .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
                .forEach(snap => {
                dedupMap.set(minuteKeyOf(snap.ts), snap);
            });
            const deduped = Array.from(dedupMap.values());

            // completed 永久占 1 个名额（最近的一条）
            const permanent = completed.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))[0] || null;
            const recent = deduped
            .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
            .slice(-Math.max(0, CONFIG.MAX_RECORD_COUNT - (permanent ? 1 : 0)));

            const result = permanent ? [...recent, permanent] : recent;
            return result.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
        },

        // 快照写入：官方同步、播放页轮询两条路径的统一实现。
        //   1. 作者等不随单次观看变化的固定数据只存在记录顶层，快照里不重复保存；
        //   2. 进度为 100% 时自动打 completed 标记（官方卡片可能不显式给 completed）；
        //   3. completed 快照顶掉旧的 completed（保持"永久名额"只留最近一条）；
        //   4. 统一走 keepSnapshotsWithinLimit，然后刷新 lastTs / lastProgress。
        appendSnapshot(record, snapshot) {
            if (!Array.isArray(record.snapshots)) record.snapshots = [];
            if (String(snapshot.progress || '') === '100%') snapshot.completed = true;
            if (snapshot.completed === true) {
                record.snapshots = record.snapshots.filter(s => s && s.completed !== true);
            }
            record.snapshots.push(snapshot);
            record.snapshots = this.keepSnapshotsWithinLimit(record.snapshots);
            record.lastTs = Number(snapshot.ts || TimeTool.now());
            record.lastProgress = snapshot.progress || record.lastProgress || '0%';
        },

        // 补齐记录字段、修复数据类型、迁移旧结构并规范快照，是读写记录的统一入口。
        normalize(raw) {
            let rec = LegacyMigration.migrateAny(raw);
            if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;

            // 5.3.0 容器分支：type==='collection' 或带 parts 数组的即合集容器。
            if (rec.type === 'collection' || Array.isArray(rec.parts)) {
                return this.normalizeCollection(rec);
            }

            // 普通视频不写入合集专用字段。只有存在明确的合集/分集结构证据时，才保留这些字段；
            // collectionTitle 单独出现不作为合集证据，避免把普通视频标题误存成“大标题”。
            const hasCollectionStructure = rec.isCollection === true
                || (Number.isFinite(Number(rec.partTotal)) && Number(rec.partTotal) > 1)
                || (Number.isFinite(Number(rec.partNumber)) && Number(rec.partNumber) > 1)
                || (typeof rec.collectionKey === 'string' && !!rec.collectionKey.trim())
                || (typeof rec.smallCollectionTitle === 'string' && !!rec.smallCollectionTitle.trim())
                || (Number.isFinite(Number(rec.collectionOrder)) && Number(rec.collectionOrder) > 0)
                || (Number.isFinite(Number(rec.seasonId)) && Number(rec.seasonId) > 0)
                // 5.15.0：标记过“合集名已确认”的记录本身也是合集证据，否则纠正后的 collectionTitle 会被规范化丢掉。
                || rec.collectionTitleVerified === true;
            const hasValidWatchCount = Number.isFinite(Number(rec.watchCount)) && Number(rec.watchCount) >= 0;
            const normalized = {
                title: typeof rec.title === 'string' ? rec.title : (rec.title == null ? null : String(rec.title)),
                titleSource: rec.titleSource === 'player' || rec.titleSource === 'official' ? rec.titleSource : '',
                lastTs: Number.isFinite(Number(rec.lastTs)) && Number(rec.lastTs) > 0 ? Number(rec.lastTs) : 0,
                lastProgress: typeof rec.lastProgress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(rec.lastProgress)
                ? rec.lastProgress : '0%',
                watchCount: hasValidWatchCount ? Math.floor(Number(rec.watchCount)) : 0,
                snapshots: [],
                hasReachedWatchThreshold: rec.hasReachedWatchThreshold === true,
                officialHistorySeen: rec.officialHistorySeen === true,
                // 空记录只做标记，不删除。以后有真实观看数据时会自动变回有效记录。
                emptyRecord: false,
                schemaVersion: 2,
                authorName: typeof rec.authorName === 'string'
                ? rec.authorName
                : (typeof rec.author === 'string' ? rec.author : ''),
                mediaType: typeof rec.mediaType === 'string' && rec.mediaType.trim() ? rec.mediaType.trim() : '视频',
                mediaSubtitle: typeof rec.mediaSubtitle === 'string' ? rec.mediaSubtitle : '',
                mediaTags: Array.isArray(rec.mediaTags)
                ? [...new Set(rec.mediaTags.map(v => String(v || '').trim()).filter(Boolean))]
                : [],
                ...(normalizeMediaTid(rec.mediaTid) ? { mediaTid: normalizeMediaTid(rec.mediaTid) } : {})
            };

            // 封面：只有拿到了合法地址才落字段，没封面时结构不变。
            const cover = normalizeCoverUrl(rec.pic);
            if (cover) normalized.pic = cover;

            // 合集字段按需保存；普通视频的存储对象不携带空的大标题/小标题/分集排序字段。
            if (hasCollectionStructure) {
                const collectionTitle = typeof rec.collectionTitle === 'string' ? rec.collectionTitle.trim() : '';
                const smallCollectionTitle = typeof rec.smallCollectionTitle === 'string' ? rec.smallCollectionTitle.trim() : '';
                const collectionKey = typeof rec.collectionKey === 'string' ? rec.collectionKey.trim() : '';
                const partTitle = typeof rec.partTitle === 'string' ? rec.partTitle.trim() : '';
                const partNumber = Number(rec.partNumber);
                const partTotal = Number(rec.partTotal);
                const collectionOrder = Number(rec.collectionOrder);
                if (collectionTitle) normalized.collectionTitle = collectionTitle;
                // 5.15.0：保留“合集名已确认”的标记，冷库纠错与后续合并都靠它判断要不要再覆盖。
                if (rec.collectionTitleVerified === true) normalized.collectionTitleVerified = true;
                if (smallCollectionTitle) normalized.smallCollectionTitle = smallCollectionTitle;
                if (collectionKey) normalized.collectionKey = collectionKey;
                if (partTitle) normalized.partTitle = partTitle;
                if (Number.isFinite(partNumber) && partNumber > 0) normalized.partNumber = Math.floor(partNumber);
                if (Number.isFinite(partTotal) && partTotal > 0) normalized.partTotal = Math.floor(partTotal);
                if (Number.isFinite(collectionOrder) && collectionOrder > 0) normalized.collectionOrder = Math.floor(collectionOrder);
            }

            // 保留 seasonId：mergeEpIntoSeason 里的 seasonId 匹配依赖它，之前丢失导致永远匹配不上
            const sid = Number(rec.seasonId);
            if (Number.isFinite(sid) && sid > 0) normalized.seasonId = sid;

            if (Array.isArray(rec.snapshots)) {
                normalized.snapshots = rec.snapshots
                    .filter(s => s && typeof s === 'object' && !Array.isArray(s))
                    .map(s => {
                    const tsNum = Number(s.ts);
                    const snapTs = Number.isFinite(tsNum) && tsNum > 0 ? tsNum : 0;
                    const posNum = s.pos === null || s.pos === undefined || s.pos === '' ? null : Number(s.pos);
                    const progress = typeof s.progress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(s.progress)
                    ? s.progress : '0%';
                    return {
                        ts: snapTs,
                        pos: posNum !== null && Number.isFinite(posNum) && posNum >= 0 ? posNum : null,
                        progress,
                        watchTimeStr: this.normalizeWatchTime(snapTs, s.watchTimeStr),
                        ...(s.source === 'official' || s.source === 'player' ? { source: s.source } : {}),
                        ...(s.completed === true || progress === '100%' ? { completed: true } : {})
                    };
                });
            }

            normalized.snapshots = this.keepSnapshotsWithinLimit(normalized.snapshots);

            if (!hasValidWatchCount && normalized.snapshots.length) {
                normalized.watchCount = normalized.snapshots.length;
            }
            if (normalized.lastTs <= 0 && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                if (Number(newest.ts) > 0) normalized.lastTs = Number(newest.ts);
            }
            if ((!rec.lastProgress || rec.lastProgress === '0%') && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                normalized.lastProgress = newest.progress || normalized.lastProgress;
            }
            if (!normalized.hasReachedWatchThreshold) {
                normalized.hasReachedWatchThreshold = normalized.snapshots.some(s =>
                                                                                Number.isFinite(s.pos) && s.pos >= CONFIG.SHORT_WATCH_MAX_POS_SEC);
            }
            // 只标记“没有任何观看事实”的旧记录，保留键、标题、作者及合集元数据供后续修复匹配。
            normalized.emptyRecord = normalized.snapshots.length === 0
                && normalized.watchCount <= 0
                && normalized.lastTs <= 0
                && normalized.officialHistorySeen !== true
                && normalized.hasReachedWatchThreshold !== true;
            return normalized;
        },

        // 规范化合集容器（5.3.0）：type==='collection'，parts[] 存分集。
        normalizeCollection(rec) {
            const parts = (Array.isArray(rec.parts) ? rec.parts : [])
                .filter(p => p && typeof p === 'object' && !Array.isArray(p))
                .map(p => this.normalizePart(p, rec));
            const rawTitle = typeof rec.title === 'string' ? rec.title : (typeof rec.collectionTitle === 'string' ? rec.collectionTitle : '');
            const safeTitle = /^(?:undefined|null)$/i.test(rawTitle.trim()) ? '' : rawTitle.trim();
            const container = {
                type: 'collection',
                key: typeof rec.key === 'string' ? rec.key : '',
                title: safeTitle,
                authorName: typeof rec.authorName === 'string' ? rec.authorName : (typeof rec.author === 'string' ? rec.author : ''),
                mediaType: typeof rec.mediaType === 'string' && rec.mediaType.trim() ? rec.mediaType.trim() : '视频',
                ...(normalizeMediaTid(rec.mediaTid) ? { mediaTid: normalizeMediaTid(rec.mediaTid) } : {}),
                collectionKey: typeof rec.collectionKey === 'string' ? rec.collectionKey : '',
                smallCollections: Array.isArray(rec.smallCollections)
                    ? rec.smallCollections.map(sc => ({ title: String(sc?.title || '').trim(), order: Number.isFinite(Number(sc?.order)) && Number(sc.order) >= 0 ? Math.floor(Number(sc.order)) : 0 })).filter(sc => sc.title)
                    : [],
                parts,
                ...(rec.legacyAggregate && typeof rec.legacyAggregate === 'object' ? { legacyAggregate: rec.legacyAggregate } : {}),
                ...(CONTAINER_TITLE_SOURCES.includes(rec.titleSource) ? { titleSource: rec.titleSource } : {}),
                schemaVersion: 4,
                updatedAt: Number.isFinite(Number(rec.updatedAt)) && Number(rec.updatedAt) > 0 ? Number(rec.updatedAt) : 0
            };
            // 容器级封面：季 / 合集在没有分集封面的情况下用它兜底。
            const containerCover = normalizeCoverUrl(rec.pic);
            if (containerCover) container.pic = containerCover;
            return container;
        },

        // 规范化合集容器内的单个分集（parts[] 元素）。
        normalizePart(part, container) {
            const snapshots = (Array.isArray(part.snapshots) ? part.snapshots : [])
                .filter(s => s && typeof s === 'object' && !Array.isArray(s))
                .map(s => {
                    const tsNum = Number(s.ts);
                    const snapTs = Number.isFinite(tsNum) && tsNum > 0 ? tsNum : 0;
                    const posNum = s.pos === null || s.pos === undefined || s.pos === '' ? null : Number(s.pos);
                    const progress = typeof s.progress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(s.progress) ? s.progress : '0%';
                    return {
                        ts: snapTs,
                        pos: posNum !== null && Number.isFinite(posNum) && posNum >= 0 ? posNum : null,
                        progress,
                        watchTimeStr: this.normalizeWatchTime(snapTs, s.watchTimeStr),
                        ...(s.source === 'official' || s.source === 'player' ? { source: s.source } : {}),
                        ...(s.completed === true || progress === '100%' ? { completed: true } : {})
                    };
                });
            // 旧格式的分集身份可能落在 episodeKey/key/bvid/bvKey，不能只看 bv；
            // 例如 bv=ssNN、episodeKey=ep181 时，必须以精确 ep 身份为准，避免读错或覆盖另一集。
            const canonicalEpKey = [part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey, part.bv]
                .map(value => String(value || '').trim().toLowerCase())
                .find(value => /^ep\d+$/i.test(value)) || '';
            const rawSmallCollectionTitle = typeof part.smallCollectionTitle === 'string' ? part.smallCollectionTitle.trim() : '';
            const hasValidWatchCount = Number.isFinite(Number(part.watchCount)) && Number(part.watchCount) >= 0;
            const normalized = {
                p: Number.isFinite(Number(part.p)) && Number(part.p) > 0 ? Math.floor(Number(part.p)) : (Number.isFinite(Number(part.partNumber)) && Number(part.partNumber) > 0 ? Math.floor(Number(part.partNumber)) : 0),
                // 与 5.4.5 的实际存储格式一致：番剧/电视剧分集的 bv、epKey 都保留完整 ep 标识；
                // epKey 是分集身份字段，不是独立存储键。整季唯一容器仍是 ssNN。
                bv: canonicalEpKey || (typeof part.bv === 'string' ? part.bv.trim() : ''),
                ...(canonicalEpKey ? { epKey: canonicalEpKey } : {}),
                ...(part.seasonTitleVerified === true ? { seasonTitleVerified: true } : {}),
                ...(Number.isFinite(Number(part.seasonId)) && Number(part.seasonId) > 0 ? { seasonId: Math.floor(Number(part.seasonId)) } : {}),
                ...(typeof part.sectionTitle === 'string' && part.sectionTitle.trim() ? { sectionTitle: part.sectionTitle.trim() } : {}),
                title: (() => { const value = typeof part.title === 'string' ? part.title : (typeof part.partTitle === 'string' ? part.partTitle : ''); return /^(?:undefined|null)$/i.test(value.trim()) ? '' : value; })(),
                partTotal: Number.isFinite(Number(part.partTotal)) && Number(part.partTotal) > 0 ? Math.floor(Number(part.partTotal)) : 0,
                ...(rawSmallCollectionTitle ? { smallCollectionTitle: rawSmallCollectionTitle } : {}),
                ...(Number.isFinite(Number(part.collectionOrder)) && Number(part.collectionOrder) > 0 ? { collectionOrder: Math.floor(Number(part.collectionOrder)) } : {}),
                lastTs: Number.isFinite(Number(part.lastTs)) && Number(part.lastTs) > 0 ? Number(part.lastTs) : 0,
                lastProgress: typeof part.lastProgress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(part.lastProgress) ? part.lastProgress : '0%',
                watchCount: hasValidWatchCount ? Math.floor(Number(part.watchCount)) : 0,
                snapshots,
                hasReachedWatchThreshold: part.hasReachedWatchThreshold === true,
                officialHistorySeen: part.officialHistorySeen === true,
                ...(normalizeMediaTid(part.mediaTid) ? { mediaTid: normalizeMediaTid(part.mediaTid) } : {}),
                emptyRecord: false
            };
            // 分集封面：番剧每一集封面不同，必须落在分集上，不能只存容器级。
            const partCover = normalizeCoverUrl(part.pic);
            if (partCover) normalized.pic = partCover;
            if (!hasValidWatchCount && normalized.snapshots.length) normalized.watchCount = normalized.snapshots.length;
            if (normalized.lastTs <= 0 && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                if (Number(newest.ts) > 0) normalized.lastTs = Number(newest.ts);
            }
            if ((!part.lastProgress || part.lastProgress === '0%') && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                normalized.lastProgress = newest.progress || normalized.lastProgress;
            }
            if (!normalized.hasReachedWatchThreshold) {
                normalized.hasReachedWatchThreshold = normalized.snapshots.some(s => Number.isFinite(s.pos) && s.pos >= CONFIG.SHORT_WATCH_MAX_POS_SEC);
            }
            normalized.emptyRecord = normalized.snapshots.length === 0
                && normalized.watchCount <= 0
                && normalized.lastTs <= 0
                && normalized.officialHistorySeen !== true
                && normalized.hasReachedWatchThreshold !== true;
            return normalized;
        },

        // 提取列表索引需要的字段，避免索引缓存携带无关数据。
        toIndexRecord(key, raw) {
            const rec = this.normalize(raw);
            if (!rec) return null;
            if (rec.type === 'collection') {
                const allSnapshots = [];
                let lastTs = 0, lastProgress = '0%', watchCount = 0, anyThreshold = false;
                if (rec.legacyAggregate && typeof rec.legacyAggregate === 'object') {
                    const legacy = rec.legacyAggregate;
                    lastTs = Number(legacy.lastTs) || 0;
                    lastProgress = legacy.lastProgress || '0%';
                    watchCount = Math.max(0, Number(legacy.watchCount) || 0);
                    anyThreshold = legacy.hasReachedWatchThreshold === true;
                    if (Array.isArray(legacy.snapshots)) allSnapshots.push(...legacy.snapshots);
                }
                for (const p of rec.parts) {
                    if (Number(p.lastTs) > lastTs) lastTs = Number(p.lastTs);
                    if (p.lastProgress) lastProgress = p.lastProgress;
                    watchCount += Math.max(0, Number(p.watchCount) || 0);
                    anyThreshold = anyThreshold || p.hasReachedWatchThreshold === true;
                    for (const s of p.snapshots) allSnapshots.push(s);
                }
                return {
                    key: rec.key || key,
                    isCollection: true,
                    collectionTitle: rec.title || '',
                    collectionKey: rec.collectionKey || rec.key || key,
                    title: rec.title || '',
                    collectionOrder: 0,
                    partTitle: '',
                    partNumber: 0,
                    partTotal: rec.parts.length,
                    lastProgress,
                    lastTs,
                    watchCount,
                    snapshots: allSnapshots,
                    authorName: rec.authorName,
                    mediaType: rec.mediaType,
                    mediaSubtitle: '',
                    mediaTags: [],
                    ...(normalizeMediaTid(rec.mediaTid) ? { mediaTid: normalizeMediaTid(rec.mediaTid) } : {}),
                    parts: rec.parts,
                    hasReachedWatchThreshold: anyThreshold,
                    ...(rec.pic ? { pic: rec.pic } : {})
                };
            }
            return {
                key,
                title: rec.title == null ? '' : String(rec.title),
                collectionTitle: rec.collectionTitle || '',
                smallCollectionTitle: rec.smallCollectionTitle || '',
                collectionOrder: rec.collectionOrder || 0,
                collectionKey: rec.collectionKey || '',
                partTitle: rec.partTitle || '',
                partNumber: rec.partNumber || 0,
                partTotal: rec.partTotal || 0,
                lastProgress: rec.lastProgress,
                lastTs: rec.lastTs,
                watchCount: rec.watchCount,
                snapshots: rec.snapshots,
                authorName: rec.authorName,
                mediaType: rec.mediaType,
                mediaSubtitle: rec.mediaSubtitle,
                mediaTags: rec.mediaTags,
                ...(normalizeMediaTid(rec.mediaTid) ? { mediaTid: normalizeMediaTid(rec.mediaTid) } : {}),
                ...(rec.pic ? { pic: rec.pic } : {})
            };
        },

        // 5.3.0：把存储转成索引条目数组。容器展开成分集条目（key=BV?p=N 或 BV），
        // 单视频返回单条；这样归组/渲染完全复用既有"分集条目 + collectionKey 归组"逻辑。
        expandToIndexItems(key, raw) {
            const rec = this.normalize(raw);
            if (!rec) return [];
            if (rec.type === 'collection') {
                const cKey = rec.key || key;
                const cTitle = rec.title || '';
                const cAuthor = rec.authorName || '';
                const cMedia = rec.mediaType || '视频';
                const cColKey = rec.collectionKey || cKey;
                const total = Math.max(1, rec.parts.length);
                return rec.parts.map(part => {
                    const isBangumiPart = /^ep\d+$/i.test(String(part.bv || part.epKey || ''));
                    const rawPartNumber = Number(part.p) || 0;
                    const p = isBangumiPart ? rawPartNumber : Math.max(1, rawPartNumber || 1);
                    const rawSmallTitle = String(part.smallCollectionTitle || '').trim();
                    // 番剧不应凭 seasonId 虚构季名；电视剧则需要用“第N季”作为 UI 分组名。
                    // 这里仅影响展开后的展示字段，不修改原始 parts 数据。
                    const isSyntheticSeasonTitle = isBangumiPart
                        && /^第\s*(?:\d+|[一二三四五六七八九十百]+)\s*季$/.test(rawSmallTitle);
                    const isTelevisionContainer = /电视剧|television|\btv\b/i.test(String(cMedia || ''));
                    const displaySmallTitle = isSyntheticSeasonTitle && !isTelevisionContainer ? '' : rawSmallTitle;
                    const storedBv = part.bv || cKey;
                    const parsedBv = String(storedBv).match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                    const baseBv = parsedBv ? parsedBv[1] : storedBv;
                    // 新数据直接从 bv 读取完整键；旧数据若仍是基础 BV，则兼容推导 ?p=N。
                    const isBvMultiPartContainer = /^BV[a-zA-Z0-9]+$/i.test(cKey)
                        && /^BV[a-zA-Z0-9]+$/i.test(baseBv)
                        && baseBv.toUpperCase() === cKey.toUpperCase();
                    const partKey = isBangumiPart ? storedBv : (parsedBv && parsedBv[2] ? storedBv : (isBvMultiPartContainer && p > 1 ? `${baseBv}?p=${p}` : storedBv));
                    return {
                        key: partKey,
                        containerKey: cKey,
                        bvKey: isBangumiPart ? storedBv : baseBv,
                        ...(isBangumiPart ? { isBangumiPart: true, seasonId: part.seasonId || Number(String(cKey).replace(/^ss/i, '')) || 0, sectionTitle: part.sectionTitle || '' } : {}),
                        isCollectionPart: true,
                        collectionKey: cColKey,
                        collectionTitle: cTitle,
                        title: part.title || '',
                        authorName: cAuthor || part.authorName || '',
                        mediaType: cMedia,
                        partTitle: part.title || '',
                        partNumber: p,
                        partTotal: part.partTotal || total,
                        smallCollectionTitle: displaySmallTitle,
                        seasonTitleVerified: part.seasonTitleVerified === true,
                        collectionOrder: part.collectionOrder || 0,
                        lastTs: part.lastTs || 0,
                        lastProgress: part.lastProgress || '0%',
                        watchCount: part.watchCount || 0,
                        snapshots: part.snapshots || [],
                        hasReachedWatchThreshold: part.hasReachedWatchThreshold === true,
                        // 分集自己的分区优先，没有就用容器的。
                        ...(normalizeMediaTid(part.mediaTid) || normalizeMediaTid(rec.mediaTid) ? { mediaTid: normalizeMediaTid(part.mediaTid) || normalizeMediaTid(rec.mediaTid) } : {}),
                        // 分集自己的封面优先，没有就用容器的（多 P 视频每一 P 共用主封面）。
                        ...(part.pic || rec.pic ? { pic: part.pic || rec.pic } : {})
                    };
                });
            }
            const it = this.toIndexRecord(key, raw);
            return it ? [it] : [];
        }
    };

    // ── 合集去重合并辅助（导入/归并时复用）──────────────────────────────
    // 分集优先按真实身份合并：番剧按 ep；非番剧保持原有按 p 合并行为。
    // 只要任一分集带有 ep 身份，就必须双方 ep 相同才合并，避免同 p 的不同番剧分集被吞并。
    // 快照按签名去重，观看次数取大、最近时间取新；非空元信息保留，不丢弃不同身份的分集。
    // 【模块 M10 · 存储层：合并两个容器记录】
    function mergeLegacyAggregates(...values) {
        const aggregates = values.filter(value => value && typeof value === 'object' && !Array.isArray(value));
        if (!aggregates.length) return null;

        const snapshots = new Map();
        aggregates.forEach(aggregate => {
            (Array.isArray(aggregate.snapshots) ? aggregate.snapshots : []).forEach(snap => {
                if (!snap || typeof snap !== 'object') return;
                const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                const previous = snapshots.get(sig);
                if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) {
                    snapshots.set(sig, { ...snap });
                }
            });
        });

        const allSnapshots = [...snapshots.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
        const latest = aggregates.reduce((best, aggregate) =>
            Number(aggregate.lastTs || 0) > Number(best?.lastTs || 0) ? aggregate : best, null);
        return {
            title: aggregates.find(aggregate => String(aggregate.title || '').trim())?.title || '',
            watchCount: Math.max(...aggregates.map(aggregate => Number(aggregate.watchCount) || 0), allSnapshots.length),
            lastTs: Math.max(...aggregates.map(aggregate => Number(aggregate.lastTs) || 0)),
            lastProgress: latest?.lastProgress || aggregates.find(aggregate => aggregate.lastProgress)?.lastProgress || '0%',
            snapshots: RecordNormalizer.keepSnapshotsWithinLimit(allSnapshots),
            hasReachedWatchThreshold: aggregates.some(aggregate => aggregate.hasReachedWatchThreshold === true)
        };
    }

    function seasonContainerFromFlatRecord(key, record) {
        const seasonId = Number(String(key).replace(/^ss/i, '')) || 0;
        const hasViewingFacts = (Array.isArray(record.snapshots) && record.snapshots.length > 0)
            || Number(record.watchCount) > 0 || Number(record.lastTs) > 0
            || record.hasReachedWatchThreshold === true || record.officialHistorySeen === true;
        const aggregate = hasViewingFacts ? mergeLegacyAggregates({
            title: record.title || '',
            watchCount: Number(record.watchCount) || 0,
            lastTs: Number(record.lastTs) || 0,
            lastProgress: record.lastProgress || '0%',
            snapshots: Array.isArray(record.snapshots) ? record.snapshots : [],
            hasReachedWatchThreshold: record.hasReachedWatchThreshold === true
        }) : null;
        return RecordNormalizer.normalize({
            type: 'collection',
            key,
            title: record.title || record.collectionTitle || '',
            authorName: record.authorName || '',
            mediaType: record.mediaType && record.mediaType !== '视频' ? record.mediaType : '番剧',
            ...(normalizeMediaTid(record.mediaTid) ? { mediaTid: normalizeMediaTid(record.mediaTid) } : {}),
            collectionKey: record.collectionKey || `season:${seasonId || key}`,
            parts: [],
            ...(aggregate ? { legacyAggregate: aggregate } : {}),
            schemaVersion: 4
        });
    }

    // 合集标题的来源等级（5.14.0 起）：只有更可信的来源才能改写已有标题。
    // video：分集名/视频名/官方历史标题，最低，只能填空；
    // official：官方接口给出的季名/系列名；collection：播放页合集框 title 属性、合集页扫描到的真合集名。
    const CONTAINER_TITLE_SOURCES = ['video', 'official', 'collection'];
    const CONTAINER_TITLE_RANK = { video: 1, official: 2, collection: 3 };
    // 已有非空标题但没有来源标记的老数据按 official 对待：分集标题压不过它，官方/合集名仍能纠正它。
    const containerTitleRank = container => !String(container?.title || '').trim()
        ? 0
        : (CONTAINER_TITLE_RANK[container?.titleSource] || CONTAINER_TITLE_RANK.official);
    function applyContainerTitle(container, title, source) {
        const incoming = String(title || '').replace(/\s+/g, ' ').trim();
        if (!container || !incoming) return false;
        const level = CONTAINER_TITLE_RANK[source] || CONTAINER_TITLE_RANK.video;
        if (level < containerTitleRank(container)) return false;
        if (String(container.title || '').trim() === incoming && CONTAINER_TITLE_SOURCES.includes(source)) {
            container.titleSource = source;
            return false;
        }
        container.title = incoming;
        container.titleSource = CONTAINER_TITLE_SOURCES.includes(source) ? source : 'video';
        return true;
    }

    // 合并两个容器时选标题：等级优先（高等级胜低等级），同级再按 updatedAt 取更晚写入的那条，
    // 都没有就保留 target。这样冷库→热层、主存迁移、导入合并都不会把合集名换成低等级的分集名。
    function pickContainerTitle(target, incoming) {
        const rankOf = container => !String(container?.title || '').trim() ? 0 : containerTitleRank(container);
        const tRank = rankOf(target);
        const iRank = rankOf(incoming);
        if (!iRank) return { title: target.title || '', titleSource: target.titleSource };
        if (!tRank) return { title: incoming.title || '', titleSource: incoming.titleSource };
        if (iRank > tRank) return { title: incoming.title || '', titleSource: incoming.titleSource };
        if (iRank < tRank) return { title: target.title || '', titleSource: target.titleSource };
        const tUpdated = Number(target.updatedAt) || 0;
        const iUpdated = Number(incoming.updatedAt) || 0;
        return iUpdated > tUpdated
            ? { title: incoming.title || '', titleSource: incoming.titleSource }
            : { title: target.title || '', titleSource: target.titleSource };
    }

    // 合集内分集标题自检（5.15.1 起）：某些写入路径把合集名塞进了分集的 title，
    // 面板展开就看到“第1集 / 同一个合集名”这样重复错名。判定与修复都很保守：
    // - 只有同时存在“和合集名不一样”的正常分集，才认为等于合集名的那几条是污染（单集合集不误伤）；
    // - 修复值优先分集自己的 smallCollectionTitle（小合集/分P名），否则用“第N集”；
    // - 拿不到 N 就跳过，绝不把空标题或合集名再写回去。
    function repairCollectionPartTitles(container) {
        if (!container || container.type !== 'collection') return false;
        const collectionName = String(container.title || '').replace(/\s+/g, ' ').trim();
        if (!collectionName) return false;
        const parts = Array.isArray(container.parts) ? container.parts : [];
        const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
        const isPolluted = part => clean(part?.title) === collectionName;
        const hasNormalSample = parts.some(part => clean(part?.title) && !isPolluted(part));
        if (!hasNormalSample) return false;
        let changed = false;
        for (const part of parts) {
            if (!isPolluted(part)) continue;
            const small = clean(part.smallCollectionTitle);
            const pageNumber = Number(part.p) > 0 ? Number(part.p) : 0;
            const replacement = small && small !== collectionName
                ? small
                : (pageNumber ? `第${pageNumber}集` : '');
            if (!replacement || clean(part.title) === replacement) continue;
            part.title = replacement;
            changed = true;
        }
        return changed;
    }

    // 同 collectionKey 下的容器标题对齐（5.15.2 起）：跨 BV 合集会被拆成多个容器（每个 BV 一个），
    // 靠 collectionKey 归组显示。若其中某个容器的标题其实是“它唯一分集的视频名”，而另一个容器的
    // 标题不是自己分集的标题（说明那才是合集级名称），就用后者统一前者。
    // 候选不止一个或同组没有“视频名型”容器时不猜，返回 null。
    // 容器标题等于它唯一分集的标题，说明这个标题其实是视频名，不是合集名。
    function isVideoLikeContainer(item) {
        const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
        const parts = Array.isArray(item?.parts) ? item.parts : [];
        const titles = parts.map(part => clean(part?.title)).filter(Boolean);
        if (titles.length !== 1) return false;
        return titles[0] === clean(item?.title);
    }

    function resolveSiblingCollectionTitle(containers) {
        const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
        const items = (Array.isArray(containers) ? containers : [])
            .filter(item => item && item.type === 'collection' && clean(item.title));
        if (items.length < 2) return null;
        const videoLike = items.filter(isVideoLikeContainer);
        const nameLike = items.filter(item => !videoLike.includes(item));
        if (!videoLike.length) return null;
        // 候选名：来自“非视频名型”容器的标题，以及记录里旧字段 collectionTitle（有些老数据标题被视频名覆盖、
        // 但 collectionTitle 仍留着合集名，normalize 只留 title 会把这条线索丢掉）。
        const candidates = new Set();
        for (const item of nameLike) candidates.add(clean(item.title));
        for (const item of items) {
            const alt = clean(item.altTitle);
            if (alt) candidates.add(alt);
        }
        // 兜底：整组都是“视频名型”，但其中有容器的标题短、且不像视频名（如“完整版”“第X季”），
        // 就把它当合集名候选。只认唯一一个，且必须与该容器自己的分集标题不同，避免拿视频名当合集名。
        if (!candidates.size) {
            for (const item of items) {
                const title = clean(item.title);
                const parts = Array.isArray(item.parts) ? item.parts : [];
                const partTitles = parts.map(part => clean(part?.title)).filter(Boolean);
                if (!title || title.length > 12) continue;
                if (/[《》【】\[\]！!?？|~～]/.test(title)) continue;
                if (partTitles.length === 1 && partTitles[0] === title) continue;
                candidates.add(title);
            }
        }
        if (candidates.size !== 1) return null;
        return { title: [...candidates][0], targets: videoLike.map(item => String(item.key || '')) };
    }

    // 按 collectionKey 把容器分组；冷库和热层的容器放在一起分，才能凑出“同一合集被拆到两层”的情况。
    function groupContainersByCollectionKey(containers) {
        const groups = new Map();
        for (const item of Array.isArray(containers) ? containers : []) {
            const key = String(item?.collectionKey || '').trim();
            if (!key) continue;
            const bucket = groups.get(key) || [];
            bucket.push(item);
            groups.set(key, bucket);
        }
        return groups;
    }

    function mergeContainers(target, incoming) {
        const picked = pickContainerTitle(target, incoming);
        const mergedTitle = picked.title;
        const mergedTitleSource = picked.titleSource;
        const out = {
            type: 'collection',
            key: target.key || incoming.key || '',
            title: mergedTitle,
            ...(CONTAINER_TITLE_SOURCES.includes(mergedTitleSource) ? { titleSource: mergedTitleSource } : {}),
            authorName: target.authorName || incoming.authorName || '',
            mediaType: target.mediaType && target.mediaType !== '视频' ? target.mediaType : (incoming.mediaType || '视频'),
            ...(normalizeMediaTid(target.mediaTid) || normalizeMediaTid(incoming.mediaTid) ? { mediaTid: normalizeMediaTid(target.mediaTid) || normalizeMediaTid(incoming.mediaTid) } : {}),
            collectionKey: target.collectionKey || incoming.collectionKey || '',
            smallCollections: [...(target.smallCollections || []), ...(incoming.smallCollections || [])],
            parts: (target.parts || []).map(p => ({ ...p, snapshots: [...(p.snapshots || [])] })),
            ...((target.legacyAggregate || incoming.legacyAggregate)
                ? { legacyAggregate: mergeLegacyAggregates(target.legacyAggregate, incoming.legacyAggregate) }
                : {}),
            schemaVersion: 4
        };
        const episodeIdentity = part => [part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey, part.bv]
            .map(value => String(value || '').trim().toLowerCase())
            .find(value => /^ep\d+$/i.test(value)) || '';
        const bvIdentity = part => {
            const value = [part.bv, part.bvid, part.bvKey, part.key]
                .map(candidate => String(candidate || '').trim())
                .find(candidate => /^BV[a-zA-Z0-9]+(?:\?p=\d+)?$/i.test(candidate));
            if (!value) return '';
            const match = value.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
            return `${match[1].toLowerCase()}?p=${Number(match[2]) || Number(part.p) || 1}`;
        };
        const findMatchingPart = candidate => {
            const candidateEpisode = episodeIdentity(candidate);
            const candidateBv = bvIdentity(candidate);
            return out.parts.find(part => {
                const existingEpisode = episodeIdentity(part);
                if (candidateEpisode || existingEpisode) return !!candidateEpisode && candidateEpisode === existingEpisode;
                const existingBv = bvIdentity(part);
                // 序号只是排序线索，不是跨 BV 合集的分集身份。
                if (candidateBv || existingBv) return !!candidateBv && candidateBv === existingBv;
                return Number(candidate.p) > 0 && Number(candidate.p) === Number(part.p);
            }) || null;
        };
        for (const incPart of (incoming.parts || [])) {
            const exist = findMatchingPart(incPart);
            if (!exist) {
                out.parts.push({ ...incPart, snapshots: [...(incPart.snapshots || [])] });
                continue;
            }
            const snapMap = new Map();
            for (const s of [...(exist.snapshots || []), ...(incPart.snapshots || [])]) {
                if (!s || typeof s !== 'object') continue;
                const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                const old = snapMap.get(sig);
                if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
            }
            exist.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
            exist.watchCount = Math.max(Number(exist.watchCount) || 0, Number(incPart.watchCount) || 0, exist.snapshots.length);
            if (incPart.title && !exist.title) exist.title = incPart.title;
            if (incPart.bv && /^ep\d+$/i.test(String(incPart.bv)) && !/^ep\d+$/i.test(String(exist.bv || ''))) exist.bv = incPart.bv;
            if (incPart.epKey && !exist.epKey) exist.epKey = incPart.epKey;
            if (incPart.seasonId && !exist.seasonId) exist.seasonId = incPart.seasonId;
            if (incPart.sectionTitle && !exist.sectionTitle) exist.sectionTitle = incPart.sectionTitle;
            if (Number(incPart.lastTs || 0) > Number(exist.lastTs || 0)) {
                exist.lastTs = Number(incPart.lastTs);
                exist.lastProgress = incPart.lastProgress || exist.lastProgress;
            }
            exist.partTotal = Math.max(Number(exist.partTotal) || 0, Number(incPart.partTotal) || 0);
            exist.hasReachedWatchThreshold = exist.hasReachedWatchThreshold === true || incPart.hasReachedWatchThreshold === true;
            exist.officialHistorySeen = exist.officialHistorySeen === true || incPart.officialHistorySeen === true;
            if (incPart.smallCollectionTitle && !exist.smallCollectionTitle) exist.smallCollectionTitle = incPart.smallCollectionTitle;
        }
        out.parts.sort((a, b) => (Number(a.p) || 0) - (Number(b.p) || 0));
        return out;
    }

    // 扁平合集分集只能凭完整 BV + 分 P 身份归并；序号 p 不能识别跨 BV 视频。
    function collectionPartIdentity(rawKey, part = {}) {
        const match = String(rawKey || '').trim().match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
        if (!match) return '';
        const page = Number(match[2]) || Number(part.p) || Number(part.partNumber) || 1;
        return `${match[1].toLowerCase()}?p=${page}`;
    }

    // 在本地已有容器里找可与 incoming 合并的目标：
    //  1) 去掉 ?p= 后 BV 相同 → 必为同一合集；
    //  2) 标题相同且作者相同 → 必为同一合集；
    // 都不满足返回 null（先当独立/扁平，等播放页读到合集信息再归并）。
    // 【模块 M11 · 存储层：为待合并记录寻找本地容器】
    // 根据 incoming 的身份信息，在本地已有记录中寻找可能承载该记录的容器。
    // 此处用于迁移/修复阶段的归属判断；不能仅凭标题相似就把不同视频或不同番剧季合并。
    function findLocalContainerToMerge(incoming, incomingKey = '') {
        const sourceKey = String(incomingKey || incoming.key || '');
        // 番剧每季都有独立 ss 身份；不得用系列标题/作者把不同季并到一起。
        if (RecordKey.isSeasonKey(sourceKey)) return null;
        const incomingBv = (incoming.key || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || '';
        const incomingTitle = String(incoming.title || '').trim();
        const incomingAuthor = String(incoming.authorName || '').trim();
        for (const k of GM_listValues()) {
            if (RecordKey.isSeasonKey(k)) continue;
            const rec = RecordNormalizer.normalize(GM_getValue(k, null));
            if (!rec || rec.type !== 'collection') continue;
            const incomingGroup = String(incoming.collectionKey || '').trim();
            const localGroup = String(rec.collectionKey || '').trim();
            if (incomingGroup && localGroup && incomingGroup === localGroup) return { key: k, container: rec };
            // 不同的稳定合集键不能仅靠同标题/作者或相同 BV 推断为同一容器。
            if (incomingGroup && localGroup && incomingGroup !== localGroup) continue;
            if (incomingBv) {
                const localBv = (rec.key || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || '';
                if (localBv && localBv.toLowerCase() === incomingBv.toLowerCase()) return { key: k, container: rec };
            }
            if (incomingTitle && incomingAuthor
                && String(rec.title || '').trim() === incomingTitle
                && String(rec.authorName || '').trim() === incomingAuthor) {
                return { key: k, container: rec };
            }
        }
        return null;
    }

    // ── 历史视图索引：全量记录的有序镜像，后台分批构建 + 防抖落盘，供面板快速渲染 ──
    // 【模块 M12 · 索引层：历史视图索引与最近快照缓存】
    // 原始记录存储是观看数据的事实来源；本模块维护可重建的排序/搜索索引，并另存容量受限的最近快照缓存。
    // 列表首屏可优先读取小缓存，完整索引则在需要时重建或刷新。索引与缓存都属于派生数据，
    // 即使丢失也应能从原始记录重新生成，不应反过来覆盖原始观看记录。
