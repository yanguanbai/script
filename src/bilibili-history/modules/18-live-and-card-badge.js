    function startLiveRecorder() {
        if (!/^https:\/\/live\.bilibili\.com\//.test(location.href)) return;

        let disposed = false;
        const recorderUrl = location.href;
        let lastKey = null;
        let lastRoute = '';

        const recordOnce = () => {
            if (disposed || location.href !== recorderUrl) return;
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed || !parsed.isLive) return;
            const key = parsed.key;
            const route = location.pathname + location.search;
            if (key === lastKey && route === lastRoute) return;
            lastKey = key;
            lastRoute = route;

            const nowTs = TimeTool.now();
            const record = RecordNormalizer.normalize(GM_getValue(key)) || {
                title: null,
                lastTs: 0,
                lastProgress: '0%',
                watchCount: 0,
                snapshots: [],
                hasReachedWatchThreshold: false
            };
            record.title = document.title.replace('_哔哩哔哩_bilibili', '') || record.title;
            record.mediaType = '直播';
            record.watchCount = Math.max(0, Number(record.watchCount) || 0) + 1;
            record.lastTs = nowTs;
            record.lastProgress = '0%';
            record.hasReachedWatchThreshold = true;

            if (!Array.isArray(record.snapshots)) record.snapshots = [];
            record.snapshots.push({
                ts: nowTs,
                pos: null,
                progress: '0%',
                watchTimeStr: TimeTool.formatTimestamp(nowTs),
                // 直播页与播放页同属"自动获取"，显式标注，不再依赖缺省推断
                source: 'player'
            });
            record.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(record.snapshots);
            // 封面（5.16.0）：直播页没有 og:image，靠 PageData 里的 .room-cover 兜底；
            // 拿不到就留空，等用户点“补齐封面”时走 room_id 接口补。
            if (CONFIG.COVER_RECORD && !record.pic) {
                const cover = PageData.resolveCoverUrl();
                if (cover) record.pic = cover;
            }
            RecordStore.set(key, record);
        };

        const recordTimer = setTimeout(recordOnce, 800);
        return () => {
            if (disposed) return;
            disposed = true;
            clearTimeout(recordTimer);
        };
    }

    // ── 卡片角标：IntersectionObserver 给已看过的视频卡片盖『已观看 ×N』章 ──
    // 【模块 M22 · 采集层：视频卡片观看记录标记】
    // 扫描已适配页面中的视频卡片，匹配本地记录并在卡片上显示相应标记/信息。
    // 页面内容常由前端动态加载，因此需要处理后续新增的卡片；标记操作只改变展示层，不改观看记录。
    function startCardBadgeRenderer() {
        const observerOptions = { root: null, rootMargin: '100px', threshold: 0.1 };
        const cardSelector = '.bili-video-card';
        // 角标只查现有 HistoryViewIndex，不再在主页面/搜索页反复读取全部 GM 存储。
        // 索引每次重建/增量更新都会替换 _index；按索引对象缓存 BV、单集、整季映射。
        // 当前索引里没有对应条目时直接跳过，不为角标查询触发全量读取或扫描。
        const badgeIndexCache = { source: null, byBv: new Map(), byKey: new Map(), bySeason: new Map() };
        const invalidateBadgeIndex = () => { badgeIndexCache.source = null; };
        window.addEventListener(RECORD_CHANGE_EVENT, invalidateBadgeIndex);
        // 每个网页标签都有独立的脚本运行环境，不能假设历史面板已替本页初始化索引。
        // ensure() 优先读取已保存索引；缺失时只启动一次现有的后台分批重建，不在每张卡片查询时重建。
        HistoryViewIndex.ensure();

        const getBadgeIndex = () => {
            const index = HistoryViewIndex._index;
            if (!index || !index.itemsByKey || typeof index.itemsByKey !== 'object') return null;
            if (badgeIndexCache.source === index) return badgeIndexCache;

            const byBv = new Map();
            const byKey = new Map();
            const bySeason = new Map();
            const add = (map, id, item) => {
                if (!id) return;
                const normalizedId = String(id).toLowerCase();
                if (!map.has(normalizedId)) map.set(normalizedId, []);
                map.get(normalizedId).push(item);
            };
            const toBadgeRecord = item => ({
                key: item.key || '',
                title: item.partTitle || item.title || '',
                authorName: item.authorName || '',
                watchCount: Math.max(0, Number(item.watchCount) || 0),
                lastTs: Number(item.lastTs) || 0,
                // 角标必须从索引项读取真实进度；此前漏传 lastProgress，导致所有普通视频都回退成 0%。
                // 兼容旧索引项：若顶层进度缺失，再从最新快照取值。
                lastProgress: item.lastProgress || (Array.isArray(item.snapshots)
                    ? item.snapshots.slice().sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0))[0]?.progress
                    : '') || '0%',
                collectionTitle: item.collectionTitle || '',
                collectionKey: item.collectionKey || item.containerKey || item.key || '',
                snapshots: Array.isArray(item.snapshots) ? item.snapshots : [],
                mediaType: item.mediaType || '',
                seasonId: Number(item.seasonId) || 0
            });

            Object.values(index.itemsByKey).forEach(item => {
                if (!item || typeof item !== 'object') return;
                const key = String(item.key || '').toLowerCase();
                if (key) add(byKey, key, toBadgeRecord(item));

                const rawBv = String(item.bvKey || item.key || '').match(/^(BV[a-zA-Z0-9]+)/i);
                if (rawBv) add(byBv, rawBv[1], toBadgeRecord(item));

                const seasonKey = String(item.containerKey || '').match(/^ss\d+$/i)?.[0]
                    || (Number(item.seasonId) > 0 ? `ss${Number(item.seasonId)}` : '');
                if (seasonKey) add(bySeason, seasonKey, toBadgeRecord(item));
            });
            const sortRecords = map => map.forEach(items => items.sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0)));
            sortRecords(byBv);
            sortRecords(byKey);
            sortRecords(bySeason);
            badgeIndexCache.source = index;
            badgeIndexCache.byBv = byBv;
            badgeIndexCache.byKey = byKey;
            badgeIndexCache.bySeason = bySeason;
            return badgeIndexCache;
        };

        const getBadgeRecordsForBv = bvid => {
            if (!bvid) return [];
            const index = getBadgeIndex();
            return index ? (index.byBv.get(String(bvid).toLowerCase()) || []).slice() : [];
        };
        const videoLinkSelector = 'a[href*="/video/BV"], a[href*="/bangumi/play/ss"], a[href*="/bangumi/play/ep"], a[href*="live.bilibili.com/"]';

        const getVideoLink = target => {
            if (target.matches?.(videoLinkSelector)) return target;
            return target.querySelector(
                '.bili-video-card__image--link[href*="/video/BV"], a[href*="/video/BV"], a[href*="/bangumi/play/ss"], a[href*="/bangumi/play/ep"], a[href*="live.bilibili.com/"]'
            );
        };

        const getCover = target => {
            if (target.matches?.('.bili-video-card__image, .pic, .cover')) return target;
            return target.querySelector('.bili-video-card__image, .pic, .cover');
        };

        const getBadgeRecordsForEpisode = epKey => {
            const index = getBadgeIndex();
            return index ? (index.byKey.get(String(epKey || '').toLowerCase()) || []).slice() : [];
        };

        const getBadgeRecordsForSeason = seasonKey => {
            const index = getBadgeIndex();
            if (!index) return [];
            const wanted = String(seasonKey || '').toLowerCase();
            const parts = (index.bySeason.get(wanted) || []).slice();
            // 兼容旧索引中整季记录本身没有展开为分集条目的情况；只读取该季的直接索引项。
            if (!parts.length) return (index.byKey.get(wanted) || []).slice();
            return parts;
        };

        const renderOneCard = target => {
            const link = getVideoLink(target);
            const parsed = link && RecordKey.parse(link.href);
            const container = getCover(target);
            if (!parsed || !container) return;

            let lookupKey = parsed.isBangumi ? parsed.key : parsed.bvid;
            let displayId = parsed.isBangumi ? parsed.key : parsed.bvid;
            let records = parsed.isBangumi
                ? (parsed.isEpisode ? getBadgeRecordsForEpisode(parsed.key) : parsed.isSeason ? getBadgeRecordsForSeason(parsed.key) : (getBadgeIndex()?.byKey.get(String(lookupKey).toLowerCase()) || []).slice())
                : getBadgeRecordsForBv(parsed.bvid);

            if (!records.length) {
                container.querySelectorAll('.bvh-tag, .bvh-progress-container').forEach(node => node.remove());
                delete target.dataset.bvhRenderSignature;
                return;
            }

            const bestRec = records[0];
            // 普通视频维持“观看次数 + 上次进度 + 封面底部进度条”；
            // 只有同 BV 的 ?p=N 分P、番剧/电视剧条目才仅显示总观看次数。
            const totalWatchCount = records.reduce((sum, item) => sum + Math.max(0, Number(item.watchCount) || 0), 0);
            const isPagedPart = /[?&]p=\d+/i.test(String(link.href || '')) || /\?p=\d+$/i.test(String(parsed.key || ''));
            const isSeriesMedia = records.some(item => /番剧|电视剧/.test(String(item.mediaType || '')))
                || records.some(item => Number(item.seasonId) > 0);
            const totalOnly = !!parsed.isBangumi || isPagedPart || isSeriesMedia;
            const progressText = bestRec.lastProgress || '0%';
            const signature = `${displayId}|${records.map(item => `${item.key}:${item.watchCount}:${item.lastTs || 0}:${item.lastProgress || '0%'}`).join(',')}|${totalWatchCount}|${totalOnly}`;
            if (target.dataset.bvhRenderSignature === signature
                && container.querySelector('.bvh-tag')
                && (totalOnly ? !container.querySelector('.bvh-progress-container') : !!container.querySelector('.bvh-progress-container'))) return;

            container.querySelectorAll('.bvh-tag, .bvh-progress-container').forEach(node => node.remove());
            container.style.position = 'relative';

            const tag = document.createElement('div');
            tag.className = 'bvh-tag';
            tag.textContent = totalOnly ? `总观看 ${totalWatchCount} 次` : `已观看 ×${Math.max(0, Number(bestRec.watchCount) || 0)} ${progressText}`;
            tag.title = totalOnly
                ? `记录：${displayId}，观看总次数：${totalWatchCount} 次${bestRec.authorName ? `，作者：${bestRec.authorName}` : ''}`
                : `记录：${displayId}，作者：${bestRec.authorName || '作者未知'}，观看次数：${Math.max(0, Number(bestRec.watchCount) || 0)}，上次进度：${progressText}`;

            container.append(tag);
            if (!totalOnly) {
                const progress = document.createElement('div');
                progress.className = 'bvh-progress-container';
                const bar = document.createElement('div');
                bar.className = 'bvh-progress-bar';
                bar.style.width = progressText;
                progress.appendChild(bar);
                container.appendChild(progress);
            }
            target.dataset.bvhRenderSignature = signature;
        };

        const refreshAllBadges = () => {
            badgeIndexCache.source = null;
            document.querySelectorAll(cardSelector).forEach(card => renderOneCard(card));
            // 兼容不在 .bili-video-card 容器内、由其他已适配页面单独识别的链接。
            document.querySelectorAll(videoLinkSelector).forEach(link => {
                if (!link.closest(cardSelector)) renderOneCard(link);
            });
        };
        window.addEventListener('bvh-history-index-updated', refreshAllBadges);

        const cardObserver = new IntersectionObserver(entries => {
            entries.forEach(({ target, isIntersecting }) => {
                if (isIntersecting) renderOneCard(target);
            });
        }, observerOptions);

        const observeCards = (root = document) => {
            if (!(root instanceof Element) && root !== document) return;
            const targets = new Set();
            if (root instanceof Element && root.matches(cardSelector)) targets.add(root);
            root.querySelectorAll?.(cardSelector).forEach(card => targets.add(card));
            const anchors = [];
            if (root instanceof Element && root.matches(videoLinkSelector)) anchors.push(root);
            root.querySelectorAll?.(videoLinkSelector).forEach(link => anchors.push(link));
            anchors.forEach(link => { if (!link.closest(cardSelector)) targets.add(link); });

            targets.forEach(target => {
                if (target.dataset.bvhObserved === 'true') return;
                target.dataset.bvhObserved = 'true';
                cardObserver.observe(target);
            });
        };

        observeCards();
        let cardObserveFrame = 0;
        const cardObserveRoots = new Set();
        const cardMutationObserver = new MutationObserver(mutations => {
            mutations.forEach(mutation => mutation.addedNodes.forEach(node => {
                if (node.nodeType === Node.ELEMENT_NODE) cardObserveRoots.add(node);
            }));
            if (cardObserveFrame || !cardObserveRoots.size) return;
            cardObserveFrame = requestAnimationFrame(() => {
                cardObserveFrame = 0;
                const roots = [...cardObserveRoots];
                cardObserveRoots.clear();
                roots.forEach(observeCards);
            });
        });
        cardMutationObserver.observe(document.body, { childList: true, subtree: true });

        const getSeasonKeyFromCard = (card, fallbackKey) => {
            const ssLink = card?.querySelector?.('a[href*="/bangumi/play/ss"]');
            if (ssLink) {
                const m = String(ssLink.getAttribute('href') || '').match(/\/bangumi\/play\/(ss\d+)/i);
                if (m) return m[1].toLowerCase();
            }
            return RecordKey.isSeasonKey(fallbackKey || '') ? String(fallbackKey).toLowerCase() : null;
        };
        const resolveSeasonKeyForChanged = changedKey => {
            if (RecordKey.isSeasonKey(changedKey)) return changedKey.toLowerCase();
            if (!RecordKey.isEpisodeKey(changedKey)) return null;
            const rec = RecordNormalizer.normalize(GM_getValue(changedKey));
            const sid = Number(rec?.seasonId);
            return Number.isFinite(sid) && sid > 0 ? `ss${sid}` : null;
        };
        const cardMatchesChangedKey = (target, link, changedKey) => {
            const parsed = link && RecordKey.parse(link.href);
            if (!parsed) return false;
            const cardKey = String(parsed.key || '').toLowerCase();
            const changed = String(changedKey || '').toLowerCase();
            if (cardKey === changed) return true;
            if (RecordKey.isBangumiKey(cardKey) && RecordKey.isBangumiKey(changed)) {
                const cardSeason = getSeasonKeyFromCard(target.closest?.(cardSelector) || target, parsed.key);
                const changedSeason = resolveSeasonKeyForChanged(changed);
                if (cardSeason && changedSeason && cardSeason === changedSeason) return true;
            }
            return false;
        };

        const onRecordChanged = event => {
            const changedKey = event.detail?.key || event.detail?.bvid;
            if (!changedKey) return;
            document.querySelectorAll(`${cardSelector}, ${videoLinkSelector}`).forEach(target => {
                const link = getVideoLink(target);
                if (link && cardMatchesChangedKey(target, link, changedKey)) renderOneCard(target);
            });
        };
        window.addEventListener(RECORD_CHANGE_EVENT, onRecordChanged);

        window.addEventListener('beforeunload', () => {
            cardMutationObserver.disconnect();
            if (cardObserveFrame) cancelAnimationFrame(cardObserveFrame);
            cardObserver.disconnect();
            window.removeEventListener(RECORD_CHANGE_EVENT, onRecordChanged);
            window.removeEventListener(RECORD_CHANGE_EVENT, invalidateBadgeIndex);
            window.removeEventListener('bvh-history-index-updated', refreshAllBadges);
        }, { once: true });
    }

    // ── 通用拖拽：RAF 缓动 + pointer 事件 + 边界钳制，统一 makeDockableFloat 和 dragBar 的实现。
    //     options:
    //       - margin          边界留白（默认 8）
    //       - easing          缓动系数（默认 0.22）
    //       - threshold       停止缓动的距离阈值（默认 0.45）
    //       - preventDefault  是否在 pointerdown 时 preventDefault（dragBar 用 true）
    //       - animateOnEnd    pointerup 后是否缓动到目标；false 表示吸附（Dock 浮窗用 false）
    //       - suppressClickAfterDrag  拖拽后是否吞掉 click（Dock 浮窗用 true）
    //       - canStart(event, el)  自定义判断是否允许开始拖拽
    //       - onStart(callback)  pointerdown 且未命中按钮时触发
    //       - onEnd(didMove, target, el) pointerup/pointercancel 时触发
    //     返回 { isDragging, getDidMove }
    // 【模块 M23 · 交互层：通用拖动交互】
    // 让指定浮层通过 handle 拖动，并按 options 处理边界、移动状态等交互细节。
    // 拖动起点与点击/跳转行为需要区分，避免用户只是点击悬浮窗时被误判为拖拽。
