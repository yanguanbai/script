    const OfficialHistorySync = {
        _syncing: false,

        // 防止重复启动同步任务，并根据静默模式决定是否显示操作反馈。
        async sync(silent = false) {
            if (this._syncing) {
                console.warn('[BVH] 上一次同步仍在进行，跳过本次');
                return { skipped: true };
            }
            this._syncing = true;
            try {
                return await this._runSync(silent);
            } catch (err) {
                console.error('[BVH] 同步整体失败：', err);
                return { error: String(err && err.message || err) };
            } finally {
                this._syncing = false;
            }
        },

        // 读取官方历史卡片，解析时间、进度和元数据，再与本地记录对账合并。
        async _runSync(silent) {
            const MAX_SCROLL_PAGES = CONFIG.HISTORY_SYNC_PAGES;
            const SCROLL_WAIT_MS = 1500;

            const extractCardData = card => {
                try {
                    // 新版 history-card 把封面（.bili-video-card）和信息栏分成左右兄弟节点；
                    // 链接/进度仍从封面读，标题/作者/时间必须从外层整行读取。
                    const row = card.closest('.history-card') || card;
                    const href = CardDom.extractCardHref(card);
                    let ident = CardDom.extractIdentity(href);
                    if (!ident) return null;

                    let seasonId = 0;
                    if (ident.type === 'bangumi' && RecordKey.isEpisodeKey(ident.key)) {
                        const ssLink = row.querySelector('a[href*="/bangumi/play/ss"]');
                        const ssMatch = ssLink && String(ssLink.getAttribute('href') || '').match(/\/bangumi\/play\/(ss\d+)/i);
                        if (ssMatch) seasonId = Number(ssMatch[1].replace(/^ss/i, '')) || 0;
                    }

                    const titleEl = row.querySelector('.bili-video-card__title a, .info__top a.title')
                        || card.querySelector('.bili-video-card__title a');
                    const cardTags = CardDom.extractRawCardTags(card);
                    const mediaTags = [...new Set(cardTags)];
                    const subtitle = row.querySelector('.bili-video-card__subtitle .bili-video-card__text span, .info__bottom a.subtitle .text')?.textContent?.trim() || '';
                    // 卡片给不出类型时留空，不在这里兜「视频」：普通视频的历史卡片大多不带类型，
                    // 兜底值会把播放页或合集容器写入的具体类型（番剧、电影、纪录片等）覆盖掉。
                    const cardType = cardTags[0] || (ident.type === 'live' ? '直播' : ident.type === 'bangumi' ? '番剧' : '');
                    const progressEl = card.querySelector('.bili-cover-card__progress');
                    const dateEl = row.querySelector('.bili-video-card__corner span, .info__bottom .meta.corner');
                    const durationEl = card.querySelector('.bili-cover-card__stat span');

                    const title = titleEl?.getAttribute('title') || titleEl?.textContent?.trim() || null;
                    const authorName = ident.type === 'bangumi' ? '' : CardDom.extractAuthorFromCard(row);

                    // 封面（5.16.0）：官方历史卡片本来就带封面图，顺手取下来，不必再请求接口。
                    // 读不到就是空串，写入时不会给记录加这个字段。
                    let pic = '';
                    if (CONFIG.COVER_RECORD) {
                        try {
                            const coverImg = card.querySelector('.bili-cover-card__image img, .bili-video-card__image img, img');
                            if (coverImg) pic = normalizeCoverUrl(coverImg.currentSrc || coverImg.src);
                        } catch (_) { /* 卡片结构异常时留空 */ }
                    }

                    let progress = '0%';
                    if (progressEl) {
                        const style = progressEl.getAttribute('style') || '';
                        const pMatch = style.match(/(?:--bili-cover-card-)?progress-value:\s*([\d.]+%)/i);
                        if (pMatch) progress = pMatch[1];
                        else {
                            const computedProgress = getComputedStyle(progressEl).getPropertyValue('--bili-cover-card-progress-value').trim();
                            if (/^[\d.]+%$/.test(computedProgress)) progress = computedProgress;
                        }
                    }

                    let posSec = null;
                    if (durationEl) {
                        const durationText = durationEl.textContent.trim();
                        const timeToSeconds = value => {
                            const raw = String(value || '').trim();
                            if (!raw) return null;
                            const parts = raw.split(':').map(Number);
                            if (!parts.length || parts.some(n => !Number.isFinite(n))) return null;
                            if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
                            if (parts.length === 2) return parts[0] * 60 + parts[1];
                            return parts[0];
                        };
                        const timeParts = durationText.split('/');
                        if (timeParts.length === 2) {
                            const currentSec = timeToSeconds(timeParts[0]);
                            const durationSec = timeToSeconds(timeParts[1]);
                            if (currentSec !== null && durationSec !== null && durationSec >= 0) {
                                posSec = currentSec;
                                if (currentSec === 0 && parseFloat(progress) > 0 && durationSec > 0) {
                                    posSec = Math.floor(durationSec * parseFloat(progress) / 100);
                                }
                            }
                        }
                    }

                    const dateText = dateEl?.textContent?.trim() || '';
                    return { ident, title, mediaTags, subtitle, cardType, progress, posSec, dateText, authorName, seasonId, pic };
                } catch (e) {
                    console.warn(TAG, 'extractCardData 单卡失败：', e);
                    return null;
                }
            };

            const collectAllCardData = async () => {
                const seen = new Map();

                const collectCurrent = (label) => {
                    const cards = Array.from(document.querySelectorAll('.history-card__main .bili-video-card'));
                    let added = 0;
                    cards.forEach(card => {
                        const data = extractCardData(card);
                        if (!data) return;
                        // 同一 key + 同一 dateText 视为同一张卡片（避免 DOM 抖动重复）
                        const cardId = `${data.ident.key}|${data.dateText}`;
                        if (!seen.has(cardId)) {
                            seen.set(cardId, data);
                            added++;
                        }
                    });
                    console.log(`${TAG} [采集] ${label}：DOM 卡片 ${cards.length}，本轮新增 ${added}，累计 ${seen.size}`);
                    return cards.length;
                };

                if (silent) {
                    collectCurrent('自动同步-仅当前DOM');
                    return Array.from(seen.values());
                }

                let lastCardCount = 0;
                let lastScrollHeight = 0;
                let page = 0;
                let stableRounds = 0;

                while (page < MAX_SCROLL_PAGES) {
                    const cardCount = collectCurrent(`第 ${page + 1} 轮`);

                    const scrollHeight = document.documentElement.scrollHeight;
                    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
                    const clientHeight = window.innerHeight;
                    const atBottom = scrollTop + clientHeight >= scrollHeight - 10;

                    console.log(`${TAG} [滚动状态] scrollH=${scrollHeight} clientH=${clientHeight} scrollTop=${scrollTop} atBottom=${atBottom} cards=${cardCount} 累计=${seen.size}`);

                    const noChange = cardCount === lastCardCount && scrollHeight === lastScrollHeight;
                    if (noChange && atBottom) {
                        stableRounds++;
                        if (stableRounds >= 2) {
                            console.log(`${TAG} [停止] 连续两轮无变化且到底，退出滚动`);
                            break;
                        }
                    } else {
                        stableRounds = 0;
                    }
                    lastCardCount = cardCount;
                    lastScrollHeight = scrollHeight;
                    page++;

                    // 从当前视口分段向下滚动，而不是每轮直接跳到页面底部。
                    // 本次结束后保留实际滚动位置；再次手动同步时从当前位置继续。
                    const step = Math.max(400, Math.floor(clientHeight * 0.8));
                    const nextTop = Math.min(scrollTop + step, Math.max(0, scrollHeight - clientHeight));
                    if (nextTop > scrollTop) window.scrollTo(0, nextTop);
                    await new Promise(resolve => setTimeout(resolve, SCROLL_WAIT_MS));
                }

                collectCurrent('滚动结束');
                const list = Array.from(seen.values());
                console.log(`${TAG} [采集完成] 共 ${list.length} 条`);
                return list;
            };

            const cardDataList = await collectAllCardData();
            if (cardDataList.length === 0) {
                console.warn(`${TAG} 采集结果为空，不写 GM`);
                if (!silent) alert('未找到可同步的历史卡片，请确保页面已加载');
                return { scanned: 0, added: 0, updated: 0, skipped: 0 };
            }

            let addCount = 0;
            let updateCount = 0;
            let skipCount = 0;
            // 跳过按原因拆开计数：后面两类属于真问题，必须能和“本来就没变化”区分开。
            let skipNoChange = 0;
            let skipTimeParse = 0;
            let skipWriteFailed = 0;
            // 整季卡片本地没有对应季容器：设计上主动跳过（不新建空季），不是故障，
            // 单独计数、不写 E6002，避免把 50 条运行日志环刷满并掩盖真问题。
            let skipSeasonNoContainer = 0;
            let errorCount = 0;
            let bangumiTouched = false;
            // 每条失败的明细（键 + 原因 + 阶段），既进运行日志也带回给调用方显示。
            const failures = [];
            // 本次同步“新增 + 更新”的明细：只写 sessionStorage，刷新页面即消失。
            // 更新按原因分三类，方便看出这条到底是真新看、还是只补了元数据。
            const syncChanges = [];
            const recordSyncChange = (key, kind, detail = '') => {
                syncChanges.push({
                    key: String(key || ''),
                    kind: String(kind || ''),
                    detail: String(detail || ''),
                    at: TimeTool.now()
                });
            };
            // 一次同步可能有几十条同类失败；日志环只有 50 条，逐条写会把别的诊断记录挤掉，
            // 所以只逐条记前 12 条，其余在结束时写一条汇总。
            const SYNC_FAILURE_LOG_LIMIT = 12;
            const recordSyncFailure = (key, reason, stage = '') => {
                const text = String(reason || '未知原因');
                failures.push({ key: String(key || ''), reason: text, stage: String(stage || '') });
                if (failures.length > SYNC_FAILURE_LOG_LIMIT) return;
                reportError('E6002', `${key || '未知键'}｜${text}${stage ? `｜${stage}` : ''}`, {
                    where: 'syncOfficial',
                    silent: true
                });
            };
            // 官方卡片的进度条偶尔会吐出越界值（整季卡片把“已看集数/总集数”也写进同一条进度样式，
            // 能算出 1893% 这种数）。历史页会照原样显示，所以统一截到 0–100 再用。
            const clampProgressText = value => {
                const num = Number(String(value || '').replace(/[%％]/g, ''));
                if (!Number.isFinite(num)) return '0%';
                const clamped = Math.min(100, Math.max(0, num));
                return `${Math.round(clamped * 100) / 100}%`;
            };
            const nowTs = TimeTool.now();

            for (const data of cardDataList) {
                let bvid = data.ident.key;
                try {
                    const { ident, title, mediaTags, subtitle, cardType, progress: rawProgress, posSec, dateText, authorName, seasonId: detectedSeasonId, pic: cardPic } = data;
                    const progress = clampProgressText(rawProgress);
                    const key = ident.key;
                    bvid = key;
                    const existingSyncEntry = RecordStore.readSyncRecord(key);
                    // readSyncRecord 对 ep 返回的 bv 是 ep 本身；整季容器键实际在 seasonKey。
                    let seasonId = Number(detectedSeasonId)
                        || (RecordKey.isSeasonKey(existingSyncEntry?.seasonKey) ? Number(String(existingSyncEntry.seasonKey).replace(/^ss/i, '')) : 0)
                        || (RecordKey.isSeasonKey(existingSyncEntry?.bv) ? Number(String(existingSyncEntry.bv).replace(/^ss/i, '')) : 0);
                    // 官方历史页不在当前 ep 播放页，DOM 无法直接解析所属季时按该 ep 单独查官方接口。
                    if (ident.type === 'bangumi' && RecordKey.isEpisodeKey(key) && seasonId < 1000) {
                        seasonId = Number(await PageData._requestEpisodeSeasonId(key)) || 0;
                    }

                    const parsedOfficialTime = TimeTool.parseWatchTime(dateText, nowTs);
                    if (!parsedOfficialTime.valid || !parsedOfficialTime.ts) {
                        skipCount++;
                        skipTimeParse++;
                        recordSyncFailure(key, '观看时间无法解析', `原文="${dateText}"`);
                        console.warn(`${TAG} [写入] 时间解析失败跳过：${key} 原文="${dateText}"`);
                        continue;
                    }
                    const officialTs = parsedOfficialTime.ts;
                    const watchTimeStr = TimeTool.formatTimestamp(officialTs);
                    const isCompleted = progress === '100%';

                    // ── 整季（ss）卡片：官方只给了“看了这一季”，没有 ep 身份 ──
                    // 这类事实不能进 parts（会占用第 1 集或造出一条假分集），
                    // 也不能拿分集字段做变更比对（分集根本没存 mediaSubtitle/mediaTags，
                    // 逐次比对永远不相等，会每轮都报“仅元数据变化”并白写一次盘）。
                    // 处理方式：先在整季已有快照里找同一次观看，命中即跳过；没命中才并进整季聚合。
                    if (ident.type === 'bangumi' && RecordKey.isSeasonKey(key)) {
                        const seasonAgg = RecordStore.readSeasonAggregate(key);
                        if (!seasonAgg) {
                            skipCount++;
                            skipSeasonNoContainer++;
                            console.info(`${TAG} [写入] 整季卡片 ${key} 本地无季容器，按设计跳过；title=${title || ''}`);
                            continue;
                        }
                        const withinMinute = seasonAgg.snapshots
                            .filter(snap => minuteKeyOf(snap.ts) === minuteKeyOf(officialTs))
                            .sort((a, b) => Math.abs(Number(a.ts || 0) - officialTs) - Math.abs(Number(b.ts || 0) - officialTs));
                        if (withinMinute.length) {
                            // 这一季的某集已经记过同一分钟的观看，整季卡片只是同一件事的另一种表达。
                            skipCount++;
                            skipNoChange++;
                            continue;
                        }
                        const seasonRecord = {
                            title: title || seasonAgg.container.title || '',
                            ...(cardPic && !seasonAgg.container.pic ? { pic: cardPic } : {}),
                            lastTs: officialTs,
                            lastProgress: progress,
                            watchCount: 1,
                            hasReachedWatchThreshold: isCompleted || (Number.isFinite(posSec) && posSec !== null && posSec >= CONFIG.SHORT_WATCH_MAX_POS_SEC),
                            officialHistorySeen: true,
                            mediaType: cardType || '视频',
                            snapshots: [{
                                ts: officialTs,
                                pos: posSec,
                                progress,
                                watchTimeStr,
                                source: 'official',
                                ...(isCompleted ? { completed: true } : {})
                            }]
                        };
                        const plan = RecordStore.upsertSeasonAggregate(key, seasonRecord);
                        if (!plan || !plan.changed) {
                            skipCount++;
                            skipNoChange++;
                            continue;
                        }
                        try {
                            const saved = await RecordStore.setCommitted(plan.key, plan.container);
                            if (saved === null || saved === undefined) {
                                skipCount++;
                                skipWriteFailed++;
                                recordSyncFailure(key, '整季聚合写入未提交（回读校验未通过）', 'seasonAggregate');
                                continue;
                            }
                        } catch (e) {
                            skipCount++;
                            skipWriteFailed++;
                            recordSyncFailure(key, e?.message || String(e || '整季聚合写入异常'), 'seasonAggregate');
                            continue;
                        }
                        addCount++;
                        recordSyncChange(key, '整季新观看', `${watchTimeStr} · ${progress}（整季卡片，无分集信息）`);
                        console.log(`${TAG} [写入] 整季聚合新增观看 ${key} | ${watchTimeStr} | ${progress}`);
                        bangumiTouched = true;
                        continue;
                    }

                    let localRecord = existingSyncEntry?.flat || null;
                    if (localRecord && !Array.isArray(localRecord.snapshots)) localRecord.snapshots = [];
                    if (localRecord && !Number.isFinite(Number(localRecord.watchCount))) localRecord.watchCount = localRecord.snapshots.length;

                    if (!localRecord || typeof localRecord !== 'object') {
                        // 首次创建：直接用官方卡片信息，watchCount=1；分P键经 upsertRecord 归入合集容器。
                        const writeSucceeded = await RecordStore.upsertRecordCommitted(key, {
                            title,
                            collectionTitle: '',
                            titleSource: 'official',
                            lastTs: officialTs,
                            lastProgress: progress,
                            watchCount: 1,
                            snapshots: [{
                                ts: officialTs,
                                pos: posSec,
                                progress,
                                watchTimeStr,
                                source: 'official',
                                ...(isCompleted ? { completed: true } : {})
                            }],
                            hasReachedWatchThreshold: isCompleted || (Number.isFinite(posSec) && posSec !== null && posSec >= CONFIG.SHORT_WATCH_MAX_POS_SEC),
                            officialHistorySeen: true,
                            authorName,
                            mediaType: cardType || '视频',
                            mediaSubtitle: subtitle,
                            mediaTags,
                            schemaVersion: 2,
                            ...(cardPic ? { pic: cardPic } : {})
                        }, ident.type === 'bangumi' && RecordKey.isEpisodeKey(ident.key) && seasonId
                            ? { episodeKey: ident.key, seasonKey: `ss${seasonId}`, seasonId, partTitle: title || '' }
                            : {});
                        if (writeSucceeded !== true) {
                            skipCount++;
                            skipWriteFailed++;
                            recordSyncFailure(key, '新增记录写入未提交（回读校验未通过）', `seasonId=${seasonId || 0}`);
                            console.warn(`${TAG} [写入] 新增记录未实际写入，已计入跳过：${key}，seasonId=${seasonId || 0}`);
                            continue;
                        }
                        addCount++;
                        recordSyncChange(key, '新增', `${watchTimeStr} · ${progress}`);
                        console.log(`${TAG} [写入] 新增 ${key} | ${watchTimeStr} | ${progress}`);
                        if (ident.type === 'bangumi') bangumiTouched = true;
                    } else {
                        // ── 更新已有记录是否为同一次观看的判 ──
                        //
                        // 用户反馈的 bug：一个视频挂着持续播放时，B 站官方历史卡片的
                        // "观看时间 + 进度"会随播放一直往前变，每次同步都被当成新一次观看，
                        // watchCount 不断 +1，产生大量重复计数。
                        // 根因：旧规则"同分钟 + 同进度才算同一次观看"有两个漏洞——
                        //   ① 同一分钟内进度本来就会变（5 秒轮询、拖动进度条），
                        //      同分钟不同进度被误判成新观看；
                        //   ② 跨分钟但仍在同一次播放中（挂着刷剧），
                        //      分钟变了、进度涨了，也被误判成新观看。
                        // 新规则（按优先级）：
                        //   A. 本地已有【同一分钟】的快照 → 同一次观看：覆盖更新，不累加；
                        //   B. 最新快照与本次构成【连续播放】（见 _isContinuousView：
                        //      时间间隔在阈值内、且进度向前推进）→ 同一次观看：
                        //      只把最新快照的时间/进度往前滚，不累加；
                        //   C. 其他 → 才是真正的新一次观看：新建快照，watchCount++。
                        const officialMinute = minuteKeyOf(officialTs);
                        const officialProgressNum = parseFloat(progress) || 0;
                        const latestSnap = localRecord.snapshots.reduce(
                            (best, s) => (!best || Number(s.ts || 0) > Number(best.ts || 0)) ? s : best,
                            null
                        );
                        const sameMinuteSnap = CONFIG.CONTINUOUS_DEDUP_MODE !== 'progress'
                            ? localRecord.snapshots.find(snap =>
                                Number(snap.ts) > 0 && minuteKeyOf(snap.ts) === officialMinute
                                && this._isContinuousView(snap, officialTs, officialProgressNum))
                            : null;
                        // 本地快照精确到秒，官方历史时间精度较低；只有当前判定模式允许时间条件，
                        // 且进度差也满足当前模式时，才使用 ±60 秒精度窗口避免跨来源重复。
                        const nearbyLocalSnap = CONFIG.CONTINUOUS_DEDUP_MODE !== 'progress'
                            ? localRecord.snapshots.find(snap => {
                                const localTs = Number(snap && snap.ts || 0);
                                return localTs > 0 && Math.abs(localTs - officialTs) <= 60 * 1000
                                    && this._isContinuousView(snap, officialTs, officialProgressNum);
                            })
                            : null;

                        let snapshotChanged = false;
                        let isNewView = false;
                        const matchedByTimePrecision = !!nearbyLocalSnap;

                        if (matchedByTimePrecision) {
                            // 精确本地记录优先：跳过官方快照写入，继续沿用原有元数据判断。
                        } else if (sameMinuteSnap) {
                            // A. 同一次观看（同一分钟）：用官方卡片的最新内容覆盖
                            sameMinuteSnap.ts = officialTs;
                            sameMinuteSnap.pos = posSec;
                            sameMinuteSnap.progress = progress;
                            sameMinuteSnap.watchTimeStr = watchTimeStr;
                            sameMinuteSnap.source = 'official';
                            if (isCompleted) sameMinuteSnap.completed = true;
                            snapshotChanged = true;
                        } else if (latestSnap && this._isContinuousView(latestSnap, officialTs, officialProgressNum)) {
                            // B. 同一次观看（挂着持续播放，分钟已跨但播放未中断）：
                            //    只把最新快照往前滚，不新增快照、不累加次数
                            latestSnap.ts = officialTs;
                            latestSnap.pos = posSec;
                            latestSnap.progress = progress;
                            latestSnap.watchTimeStr = watchTimeStr;
                            latestSnap.source = 'official';
                            if (isCompleted) latestSnap.completed = true;
                            snapshotChanged = true;
                        } else {
                            // C. 真正的新一次观看
                            RecordNormalizer.appendSnapshot(localRecord, {
                                ts: officialTs, pos: posSec, progress, watchTimeStr,
                                source: 'official',
                                ...(isCompleted ? { completed: true } : {})
                            });
                            localRecord.watchCount = Math.max(1, (Number(localRecord.watchCount) || 0) + 1);
                            snapshotChanged = true;
                            isNewView = true;
                        }

                        localRecord.officialHistorySeen = true;
                        if (isCompleted) localRecord.hasReachedWatchThreshold = true;
                        if (Number.isFinite(posSec) && posSec !== null && posSec >= CONFIG.SHORT_WATCH_MAX_POS_SEC) {
                            localRecord.hasReachedWatchThreshold = true;
                        }
                        // 命中 ±60 秒的本地精确快照时，官方时间不再覆盖记录级时间/进度。
                        if (!matchedByTimePrecision && officialTs >= Number(localRecord.lastTs || 0)) {
                            localRecord.lastTs = officialTs;
                            localRecord.lastProgress = progress;
                        }
                        const incomingAuthor = String(authorName || '').trim();
                        const authorChanged = !!incomingAuthor && incomingAuthor !== String(localRecord.authorName || '').trim();
                        let titleMetadataChanged = false;
                        if (title) {
                            if (!String(localRecord.title || '').trim()) {
                                // 记录没有标题时，官方标题只作为暂时补全，并标记来源。
                                localRecord.title = title;
                                localRecord.titleSource = 'official';
                                titleMetadataChanged = true;
                            } else if (title !== localRecord.title) {
                                // 官方历史标题来源不稳定，可能是合集名也可能是视频名；不据此覆盖具体标题或合集主名称。
                                // 合集主名称只由播放页合集框的 title 属性写入。
                            }
                        }
                        // 分集记录的 flat 只来自 ss 容器里的 part，part 不保存 mediaType/mediaSubtitle/mediaTags，
                        // 拿官方卡片这三项跟它比永远不相等（每次同步都会判成“仅元数据变化”并白写盘）。
                        // 所以分集记录只把“标题补全”和“作者变化”算作变更。
                        const isEpisodeRecord = ident.type === 'bangumi' && RecordKey.isEpisodeKey(key);
                        // 卡片标签为空时不得覆盖本地：历史页卡片多数不带标签，而播放页读到的是
                        // 该视频的完整标签，批量补齐写回的也是同一份事实。直接赋值会让每次同步
                        // 都把已采到的标签清空，表现为“标签一直采不到”。
                        const localTags = Array.isArray(localRecord.mediaTags) ? localRecord.mediaTags : [];
                        const tagsChanged = mediaTags.length > 0
                            && JSON.stringify(mediaTags) !== JSON.stringify(localTags);
                        // 类型只在卡片确实给出类型时才写；卡片没有类型、本地也没有时才落「视频」。
                        // 无条件赋值会让每次同步都把更具体的类型改回「视频」，报告端的媒体类型优先判类随之失效。
                        const localType = String(localRecord.mediaType || '');
                        const typeChanged = !!cardType && cardType !== localType;
                        const metadataChanged = titleMetadataChanged || authorChanged
                        || (!isEpisodeRecord && (
                            typeChanged
                            || subtitle !== (localRecord.mediaSubtitle || '')
                            || tagsChanged
                        ));
                        if (typeChanged) localRecord.mediaType = cardType;
                        else if (!localType) localRecord.mediaType = '视频';
                        localRecord.mediaSubtitle = subtitle;
                        if (mediaTags.length) {
                            const mergedTags = localTags.slice();
                            for (const tag of mediaTags) if (!mergedTags.includes(tag)) mergedTags.push(tag);
                            localRecord.mediaTags = mergedTags;
                        } else if (!Array.isArray(localRecord.mediaTags)) {
                            localRecord.mediaTags = [];
                        }
                        CardDom.mergeAuthorMetadata(localRecord, authorName);

                        if (!snapshotChanged && !metadataChanged && !isNewView) {
                            skipCount++;
                            skipNoChange++;
                            continue;
                        }

                        // 写入前统一走一次去重，防止历史遗留的重复快照继续存在
                        localRecord.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(localRecord.snapshots);
                        // 封面：只在还没有封面时补，避免每次同步都判定成“元数据变化”而白写一次盘。
                        if (cardPic && !localRecord.pic) localRecord.pic = cardPic;

                        const writeSucceeded = await RecordStore.upsertRecordCommitted(key, localRecord, ident.type === 'bangumi' && RecordKey.isEpisodeKey(ident.key) && seasonId
                            ? { episodeKey: ident.key, seasonKey: `ss${seasonId}`, seasonId, partTitle: title || '' }
                            : {});
                        if (writeSucceeded !== true) {
                            skipCount++;
                            skipWriteFailed++;
                            recordSyncFailure(key, '更新记录写入未提交（回读校验未通过）', `seasonId=${seasonId || 0}`);
                            console.warn(`${TAG} [写入] 更新记录未实际写入，已计入跳过：${key}，seasonId=${seasonId || 0}`);
                            continue;
                        }
                        updateCount++;
                        // 更新原因写进临时明细：新观看 / 同一次观看覆盖 / 仅元数据变化。
                        recordSyncChange(key, isNewView
                            ? '新观看'
                            : (matchedByTimePrecision ? '仅元数据变化' : '同一次观看覆盖'),
                        `${watchTimeStr} · ${progress}`);
                        console.log(`${TAG} [写入] ${isNewView ? '计为新观看' : '更新已有官方记录'} ${key} | ${watchTimeStr} | ${progress}`);
                        if (ident.type === 'bangumi') bangumiTouched = true;
                    }
                } catch (e) {
                    errorCount++;
                    recordSyncFailure(bvid, e?.message || String(e || '未知异常'), '写入异常');
                    console.error(`${TAG} [写入] 单条失败 ${bvid}：`, e);
                }
            }

            const summary = {
                scanned: cardDataList.length,
                added: addCount,
                updated: updateCount,
                skipped: skipCount,
                errors: errorCount,
                // 跳过按原因拆开，失败带明细：调用方（历史页 alert / 设置页提示）都能直接显示，
                // 完整清单另有 reportError 写进运行日志，事后可查。
                skip: { noChange: skipNoChange, timeParse: skipTimeParse, writeFailed: skipWriteFailed, seasonNoContainer: skipSeasonNoContainer },
                failures,
                changes: syncChanges
            };
            // 新增/更新明细只留一份临时副本：页面刷新即消失，不进油猴存储、不参与任何判定。
            SyncChangeTrace.write({
                scanned: cardDataList.length,
                added: addCount,
                updated: updateCount,
                items: syncChanges
            });
            if (failures.length > SYNC_FAILURE_LOG_LIMIT) {
                reportError('E6002', `本次同步共 ${failures.length} 条失败，这里只保留前 ${SYNC_FAILURE_LOG_LIMIT} 条明细；其余请在历史页同步提示里查看`, {
                    where: 'syncOfficial',
                    silent: true
                });
            }
            console.log(`${TAG} ===== 同步汇总 =====`, summary);
            console.log(`${TAG} 实际写入 GM：${addCount + updateCount} 条`);

            HistoryViewIndex.reset();
            RecordStore.clearIndex();

            if (!silent) {
                const syncTimes = cardDataList
                .map(item => TimeTool.parseWatchTime(item.dateText, nowTs))
                .filter(item => item && item.valid && Number(item.ts) > 0)
                .map(item => Number(item.ts));
                const minSyncTs = syncTimes.length ? Math.min(...syncTimes) : 0;
                const maxSyncTs = syncTimes.length ? Math.max(...syncTimes) : 0;
                const rangeText = minSyncTs && maxSyncTs
                ? `${TimeTool.formatTimestamp(minSyncTs)} 至 ${TimeTool.formatTimestamp(maxSyncTs)}`
                : '无法从本次历史卡片中解析';
                // 失败与跳过都要能看到“是哪几条、为什么”，不能只有一个数字。
                const detailLines = failures.slice(0, 10)
                    .map(item => `${item.key}｜${item.reason}${item.stage ? `（${item.stage}）` : ''}`);
                const detailText = detailLines.length
                    ? `\n\n失败明细（前 ${detailLines.length} 条${failures.length > detailLines.length ? `，共 ${failures.length} 条` : ''}）：\n${detailLines.join('\n')}` +
                        (failures.length > detailLines.length
                            ? `\n另有 ${failures.length - detailLines.length} 条，完整清单见 设置 → 运行日志（可一键复制）`
                            : '\n完整清单已写入 设置 → 运行日志')
                    : '';
                alert(
                    `同步完成\n\n` +
                    `扫描：${cardDataList.length} 条\n` +
                    `新增：${addCount} 条\n` +
                    `更新：${updateCount} 条\n` +
                    `跳过：${skipCount} 条（无变化 ${skipNoChange}，时间无法解析 ${skipTimeParse}，写入未提交 ${skipWriteFailed}，无对应季容器 ${skipSeasonNoContainer}）\n` +
                    `失败：${errorCount} 条\n\n` +
                    `本次内容时间范围：${rangeText}\n` +
                    `索引更新时间：${TimeTool.formatTimestamp(TimeTool.now())}` +
                    detailText
                );
            }
            if (bangumiTouched) {
                try {
                    await StorageApi.mergeEpIntoSeason({ silent: true });
                } catch (err) {
                    // 归并失败会让番剧分集留在独立 ep 记录里（表现为“番剧没进合集”），必须可事后定位。
                    reportError('E1102', String(err && err.message || err), { where: 'mergeEpIntoSeason', silent: true });
                    console.warn(`${TAG} 自动归并 ep 到 ss 失败：`, err);
                }
            }

            // 首次读到官方历史页前 N 张卡片后固定 official 候选；之后仍照常扫描并写本地历史，
            // 但页面未整页刷新前不再用后续 DOM 扫描结果替换这批 official 候选。
            HistoryViewIndex.pinOfficialSnapshotsFromHistoryCards(cardDataList, nowTs);

            // 同步结束不重画列表（6.0.0）：在官方历史页翻页会反复触发自动同步，
            // 每同步完就整表重画一次，用户正看的列表就被顶掉一次。
            // 记录已落库；只有"这次同步真的改了数据（版本变了）"才点亮刷新提示（6.0.0），
            // 空跑一次同步不会亮红点。
            try { markHistoryHasNewDataIfChanged(); } catch (_) { /* 忽略 */ }

            // 标签补缺（6.1.7）：同步只带卡片的媒体类型，没有平台标签。
            // 本轮新增里仍无标签的记录在这里补一次，已有标签、已判定失效的不再请求；
            // 不等待结果——补缺是后台任务，同步本身应立即返回，限额与冷却由 SyncTagBackfill 控制。
            try {
                SyncTagBackfill.afterSync(syncChanges).catch(error => {
                    console.warn(`${TAG} [标签补缺] 本轮未完成，可在设置里手动补齐：`, error);
                });
            } catch (error) {
                console.warn(`${TAG} [标签补缺] 未能启动：`, error);
            }

            return summary;
        },
        // 时间/进度差值的统一判定；播放页写入也调用同一规则，避免不同入口各算各的。
        _isContinuousView(lastSnap, newTs, newProgressNum) {
            return isDuplicateWatchBySettings(lastSnap, newTs, newProgressNum);
        }
    };

    try {
        window.__BVH_SYNC__ = OfficialHistorySync;
    } catch (e) { /* 忽略 */ }

    // ── 播放记录器：播放器事件 + MutationObserver + 5 秒轮询，持续写入当前观看快照 ──
    // 【模块 M21 · 采集层：普通视频与番剧播放页自动采集】
    // 在播放页面识别当前视频/分集，按配置间隔采集播放位置、进度和观看时间，并在完成播放时记录完成快照。
    // 采集结果写入统一记录存储；页面切换、播放器重建及番剧身份变化时，需要避免把旧播放器状态写给新视频。
