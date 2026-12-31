    const PageData = {
        // 当前播放页的封面地址（5.16.0）。只在“记录封面”开启时调用。
        //
        // 主来源是 og:image：普通视频页和番剧页都有，而且指向的正是当前这一集/这个视频的封面，
        // 不会像列表页那样指向别人。实测普通视频给 @1200w_630h、番剧给原图，
        // 统一交给 normalizeCoverUrl 剥掉后缀换小图。
        // 直播页没有 og:image，退回 DOM 里的封面图；实在拿不到就留空，后面由批量补齐兜。
        resolveCoverUrl() {
            const candidates = [];
            try {
                const og = document.querySelector('meta[property="og:image"]');
                if (og) candidates.push(og.getAttribute('content'));
            } catch (_) { /* 页面结构异常时忽略 */ }
            try {
                const s = window.__INITIAL_STATE__;
                candidates.push(s?.videoData?.pic, s?.epInfo?.cover, s?.seasonInfo?.cover);
            } catch (_) { /* 没有 SSR 数据时忽略 */ }
            try {
                const img = document.querySelector(
                    '.bpx-player-video-poster img, .room-cover img, .live-room-cover img, .bili-video-card__image img'
                );
                if (img) candidates.push(img.currentSrc || img.src);
            } catch (_) { /* 选择器失效时忽略 */ }
            for (const value of candidates) {
                const cover = normalizeCoverUrl(value);
                if (cover) return cover;
            }
            return '';
        },

        // 当前播放页的分区编号（tid）。普通稿件页的 SSR 数据里直接带 tid，
        // 读下来就不必再为分区单独请求接口：分区覆盖率与标签一样，看过一次即可长期有效。
        // 番剧页的 tid 不是分集自己的属性（整季同一个区），交给合集容器与接口补齐处理，这里返回 0。
        resolveRegionTid() {
            let state = null;
            try { state = window.__INITIAL_STATE__; } catch (_) { return 0; }
            if (!state) return 0;
            const candidates = [state?.videoData?.tid, state?.videoData?.tidV2];
            for (const value of candidates) {
                const tid = Number(value);
                if (Number.isSafeInteger(tid) && tid > 0) return tid;
            }
            return 0;
        },

        // DOM/SSR 无法精确确认当前 ep 所属季时，按 ep_id 查询官方剧集接口。
        // 缓存以 ep ID 为键，避免 SPA 切集时把上一集的 seasonId 套到当前集。
        _episodeSeasonIdCache: new Map(),
        _episodeSeasonIdRequests: new Map(),
        _episodeSeasonIdLastAttempt: new Map(),
        _requestEpisodeSeasonId(episodeId) {
            const id = String(episodeId || '').replace(/^ep/i, '').trim();
            if (!/^\d+$/.test(id)) return null;
            if (this._episodeSeasonIdCache.has(id)) return Promise.resolve(this._episodeSeasonIdCache.get(id));
            if (this._episodeSeasonIdRequests.has(id)) return this._episodeSeasonIdRequests.get(id);
            const lastAttempt = Number(this._episodeSeasonIdLastAttempt.get(id) || 0);
            if (Date.now() - lastAttempt < 30000) return null;
            this._episodeSeasonIdLastAttempt.set(id, Date.now());
            const request = fetch(`https://api.bilibili.com/pgc/view/web/season?ep_id=${encodeURIComponent(id)}`, {
                credentials: 'include',
                cache: 'no-store'
            }).then(response => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            }).then(json => {
                const result = json?.result || json?.data?.result || json?.data || null;
                const seasonId = Number(result?.season_id ?? result?.seasonId) || 0;
                if (Number(json?.code) !== 0 || !Number.isSafeInteger(seasonId) || seasonId < 1000) return 0;
                this._episodeSeasonIdCache.set(id, seasonId);
                // 如果此前暂停时因缺少季 ID 没写成功，通知播放记录模块重新尝试当前集。
                try {
                    window.dispatchEvent(new CustomEvent('bvh-bangumi-season-resolved', {
                        detail: { episodeKey: `ep${id}`, seasonId }
                    }));
                } catch (_) {}
                return seasonId;
            }).catch(error => {
                console.warn(`${TAG} [番剧季 ID 解析] 官方 ep_id 查询失败：ep${id}`, error);
                return 0;
            }).finally(() => {
                this._episodeSeasonIdRequests.delete(id);
            });
            this._episodeSeasonIdRequests.set(id, request);
            return request;
        },
        // 从 B 站页面初始化数据中有限深度地查找 seasonId，避免循环引用导致递归失控。
        resolveBangumiSeasonId() {
            try {
                const bangumiMatch = location.pathname.match(/\/bangumi\/play\/(ss|ep)(\d+)/i);
                if (!bangumiMatch) return null;
                // ss 地址本身就是明确的整季身份，优先级高于页面中可能同时存在的其他季数据。
                if (/^ss$/i.test(bangumiMatch[1])) {
                    const urlSeasonId = Number(bangumiMatch[2]);
                    return Number.isSafeInteger(urlSeasonId) && urlSeasonId >= 1000 ? urlSeasonId : null;
                }

                const episodeKey = `ep${bangumiMatch[2]}`.toLowerCase();
                const episodeId = String(bangumiMatch[2]);
                const cachedSeasonId = Number(this._episodeSeasonIdCache.get(episodeId) || 0);
                if (cachedSeasonId >= 1000) return cachedSeasonId;
                // ep 页面优先读取包含当前 ep 链接的分区面板，不读取其他隐藏分区的季标签。
                const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
                // 路由刚切换时，active 标记可能还停留在上一集；只接受 href 中 ep ID 完全一致的面板。
                // 不用 href*=ep181 这样的前缀选择器，否则它也会匹配 ep1810。
                const panelHasCurrentEpisode = panel => Array.from(panel.querySelectorAll('a[href*="/bangumi/play/ep"]')).some(link => {
                    const match = String(link.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                    return match && match[1].toLowerCase() === episodeKey;
                });
                const panel = panels.find(panelHasCurrentEpisode) || null;
                const panelSeasonId = Number(
                    panel?.querySelector('.SectionTabs_wrap__wxiTB[data-active-id]')?.getAttribute('data-active-id')
                    || panel?.querySelector('.SectionTabs_tab__gqNSD.SectionTabs_active__cms8S')?.getAttribute('data-item-id')
                    || panel?.querySelector('[data-active-id].SectionTabs_wrap__wxiTB')?.getAttribute('data-active-id')
                ) || 0;
                if (panelSeasonId >= 1000) return panelSeasonId;

                // 新版番剧页把 SSR 数据放在 __NEXT_DATA__；优先沿当前 ep 对应的数据节点向上找季信息。
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }

                const readSeasonId = value => {
                    const n = Number(value);
                    return Number.isSafeInteger(n) && n >= 1000 ? n : 0;
                };
                const directSeasonId = obj => {
                    if (!obj || typeof obj !== 'object') return 0;
                    for (const key of ['season_id', 'seasonId']) {
                        const id = readSeasonId(obj[key]);
                        if (id) return id;
                    }
                    for (const key of ['season_info', 'seasonInfo', 'ogv_season_info', 'ogvSeasonInfo', 'season']) {
                        const nested = obj[key];
                        if (nested && typeof nested === 'object') {
                            const id = directSeasonId(nested);
                            if (id) return id;
                        }
                    }
                    return 0;
                };
                const episodeFields = new Set(['ep_id', 'episode_id', 'epid', 'episodeId', 'epId']);
                const episodePaths = [];
                const visited = new Set();
                const walk = (obj, path, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 18 || visited.has(obj)) return;
                    visited.add(obj);
                    let matchesEpisode = false;
                    for (const [key, value] of Object.entries(obj)) {
                        if (episodeFields.has(key) && String(value) === episodeId) matchesEpisode = true;
                        if ((key === 'id' || key === 'ep') && String(value) === episodeId && /episode|ep|report|supplement/i.test(path.map(x => String(x)).join('.'))) matchesEpisode = true;
                    }
                    if (matchesEpisode) episodePaths.push(path.concat(obj));
                    for (const [key, value] of Object.entries(obj)) {
                        if (value && typeof value === 'object') walk(value, path.concat(obj, key), depth + 1);
                    }
                };
                for (const root of roots) walk(root, [], 0);

                for (const path of episodePaths) {
                    // 从当前 ep 数据节点向外逐层查找，优先取最近的 season_info/season_id。
                    for (let i = path.length - 1; i >= 0; i--) {
                        const node = path[i];
                        if (!node || typeof node !== 'object') continue;
                        const id = directSeasonId(node);
                        if (id) return id;
                    }
                }

                // 不用 SSR 中“唯一一个 seasonId”盲猜，防止 SPA 切集时把当前集写入上一季。
                // 改为按当前 URL 的 ep_id 查询官方接口；返回值按 ep 单独缓存，映射关系明确。
                this._requestEpisodeSeasonId(episodeId);
                return null;
            } catch (_) {
                return null;
            }
        },
        // 读取电视剧/番剧的系列级身份。media_id 是单季媒体身份，不能用于跨季归组。
        // 只接受明确的 series.series_id / series.series_title；缺失时不猜测系列 ID。
        resolveBangumiSeriesInfo(seasonId = 0) {
            try {
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }
                const wantedSeasonId = Number(seasonId) || 0;
                // 没有当前季的可靠 ID 时，不能从页面任意一个 series 对象猜系列；
                // 否则可能把另一个系列的 seasons 列表写进当前季容器，制造不存在的季。
                if (!Number.isSafeInteger(wantedSeasonId) || wantedSeasonId <= 0) return null;
                const visited = new Set();
                const walk = (obj, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 20 || visited.has(obj)) return null;
                    visited.add(obj);
                    const series = obj.series;
                    if (series && typeof series === 'object') {
                        const id = String(series.series_id ?? series.seriesId ?? '').trim();
                        const title = String(series.series_title ?? series.seriesTitle ?? '').trim();
                        if (/^\d+$/.test(id) && Number(id) > 0 && title) {
                            const seasons = Array.isArray(obj.seasons) ? obj.seasons : [];
                            const matchingSeason = seasons.find(item => Number(item?.season_id ?? item?.seasonId) === wantedSeasonId);
                            const currentId = Number(obj.season_id ?? obj.seasonId) || 0;
                            const belongsToCurrentSeries = currentId === wantedSeasonId || !!matchingSeason;
                            if (belongsToCurrentSeries) {
                                return {
                                    seriesId: id,
                                    seriesTitle: title,
                                    seasonTitle: String(matchingSeason?.season_title || matchingSeason?.seasonTitle || matchingSeason?.title || (currentId === wantedSeasonId ? (obj.season_title || obj.seasonTitle || '') : '')).trim(),
                                    seasons: seasons.filter(item => Number(item?.season_id ?? item?.seasonId) > 0).map(item => ({
                                        seasonId: Number(item.season_id ?? item.seasonId) || 0,
                                        seasonTitle: String(item.season_title || item.seasonTitle || item.title || '').trim()
                                    })).filter(item => item.seasonId)
                                };
                            }
                        }
                    }
                    for (const value of Object.values(obj)) {
                        if (value && typeof value === 'object') {
                            const found = walk(value, depth + 1);
                            if (found) return found;
                        }
                    }
                    return null;
                };
                for (const root of roots) {
                    const found = walk(root, 0);
                    if (found) return found;
                }
                // 不再返回 fallback：未证明当前季属于该 series 时，交由调用方按独立 ss 季处理。
                return null;
            } catch (_) { return null; }
        },
        // 兼容旧调用者；此值仅代表媒体 ID，不用于跨季度系列归组。
        resolveBangumiMediaId() {
            try {
                const visited = new Set();
                const search = (obj, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 9 || visited.has(obj)) return '';
                    visited.add(obj);
                    for (const k of Object.keys(obj)) {
                        if (/^(mediaId|media_id|mediaid)$/i.test(k)) {
                            const value = String(obj[k] == null ? '' : obj[k]).trim();
                            if (/^\d+$/.test(value) && Number(value) > 0) return value;
                        }
                    }
                    for (const k of Object.keys(obj)) {
                        const found = search(obj[k], depth + 1);
                        if (found) return found;
                    }
                    return '';
                };
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }
                for (const root of roots) {
                    const result = search(root, 0);
                    if (result) return result;
                }
                return '';
            } catch (_) { return ''; }
        },
        resolveBangumiMediaType() {
            const labels = [
                document.title,
                document.querySelector('.media-info, .media-detail, .media-info-title, .media-title, .season-title')?.textContent,
                document.querySelector('.media-info-tag, .media-tag, .media-info .tag')?.textContent
            ].filter(Boolean).map(value => String(value));
            // B站不同播放页版本把作品类型放在不同的初始化对象字段里；
            // 只读取类型相关字段，避免把简介、评论等任意文本误判成媒体类型。
            try {
                const visited = new Set();
                const collectTypeLabels = (obj, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 8 || visited.has(obj)) return;
                    visited.add(obj);
                    for (const [key, value] of Object.entries(obj)) {
                        if (typeof value === 'string' && /(?:mediaType|media_type|typeName|type_name|seasonTypeName|season_type_name|categoryName|category_name)$/i.test(key)) {
                            labels.push(value);
                        }
                    }
                    for (const value of Object.values(obj)) {
                        if (value && typeof value === 'object') collectTypeLabels(value, depth + 1);
                    }
                };
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }
                roots.forEach(root => collectTypeLabels(root, 0));
            } catch (_) {}
            const text = labels.join(' ');
            if (/电视剧|连续剧|TV剧/i.test(text)) return '电视剧';
            if (/纪录片/.test(text)) return '纪录片';
            if (/电影/.test(text)) return '电影';
            return '番剧';
        }
    };

    // ── 旧格式迁移：把 4.x 早期的数组格式 / 简单对象格式升级成当前快照结构 ──
    // 【模块 M08 · 身份层：旧格式记录兼容】
    // 把旧版本可能使用的数组、普通对象等记录形态转换为当前记录处理流程可接受的数据。
    // 这是兼容入口，不负责决定最终容器归属；规范化后的数据仍需交给统一的记录规范化/迁移逻辑。
    const LegacyMigration = {
        // 把旧版本数组记录转换成当前记录对象，并尽可能保留旧快照。
        fromArray(oldArr) {
            if (!Array.isArray(oldArr)) return null;
            const [_status, _oldField, lastProgress, _lastTime, title, lastTs, oldHistoryList] = oldArr;
            const snapshots = [];
            if (Array.isArray(oldHistoryList)) {
                oldHistoryList.forEach(h => {
                    if (!Array.isArray(h)) return;
                    const [posSec, progressPct, watchTimeStr, ts] = h;
                    snapshots.push({
                        ts: ts ?? 0,
                        pos: posSec ?? null,
                        progress: progressPct ?? '0%',
                        watchTimeStr: watchTimeStr ?? null,
                        // 旧数组格式的历史列表本就来自官方历史页，迁移时明确标注来源，
                        // 避免迁移快照因缺 source 变成 unknown
                        source: 'official'
                    });
                });
            }
            return {
                title: title ?? null,
                lastTs: lastTs ?? 0,
                lastProgress: lastProgress ?? '0%',
                watchCount: snapshots.length,
                snapshots,
                hasReachedWatchThreshold: oldArr.hasReachedWatchThreshold === true
            };
        },
        // 把旧版简单对象转换成当前记录结构，补出基础快照和时间信息。
        fromPlainObject(oldObj) {
            if (!oldObj || typeof oldObj !== 'object' || Array.isArray(oldObj)) return null;
            const title = oldObj.title || null;
            const lastProgress = oldObj.progress ?? '0%';
            const watchTimeStr = oldObj.watchDate || '';
            const savedTs = Number(oldObj.lastTs);
            const parsed = watchTimeStr ? TimeTool.parseWatchTime(watchTimeStr) : { ts: 0, valid: false };
            const ts = Number.isFinite(savedTs) && savedTs > 0 ? savedTs : (parsed.valid ? parsed.ts : 0);
            return {
                title,
                lastTs: ts,
                lastProgress,
                watchCount: Number.isFinite(Number(oldObj.watchCount)) && Number(oldObj.watchCount) > 0
                ? Math.floor(Number(oldObj.watchCount)) : 1,
                snapshots: [{ ts, pos: null, progress: lastProgress, watchTimeStr, source: 'official' }],
                hasReachedWatchThreshold: oldObj.hasReachedWatchThreshold === true
            };
        },
        // 识别旧记录格式并执行对应迁移；当前格式则原样交给后续归一化。
        migrateAny(raw) {
            if (Array.isArray(raw)) return this.fromArray(raw);
            if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.progress && !Array.isArray(raw.snapshots)) {
                return this.fromPlainObject(raw);
            }
            return raw;
        }
    };

    // ── 记录归一化：所有记录读写的统一入口（字段补全、按分钟去重、快照裁剪） ──
    // 【模块 M09 · 身份层：记录数据规范化】
    // 将历史版本或外部导入的数据整理成当前统一字段结构，处理时间、快照数量、容器及分集字段，
    // 并把容器记录展开为索引可使用的条目。规范化用于兼容不同来源的数据，不应凭空制造观看事实。
