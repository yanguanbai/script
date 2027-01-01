    function startPlaybackRecorder({ skipInitialCycle = false } = {}) {
        let disposed = false;
        const recorderUrl = Router.currentRoute();
        const requests = new AbortController();
        const isActive = () => !disposed && Router.currentRoute() === recorderUrl;
        let recordTimer = null;
        let activeRecordKey = null;
        let hasSavedSnapshotThisSession = false;
        let endingWasVisible = false;
        let lastEndingSavedKey = null;
        let lastVideoElement = null;
        let warnedMissingMedia = false;
        // 每个视频首次成功写入记录后最多刷新一次浮窗，不能在 timeupdate 高频循环中反复 render。
        let playbackFloatRefreshedAfterSave = false;

        let sessionId = 0;
        const resetForVideo = key => {
            sessionId++;
            activeRecordKey = key;
            playbackFloatRefreshedAfterSave = false;
            hasSavedSnapshotThisSession = false;
            endingWasVisible = false;
            lastEndingSavedKey = null;
        };

        // 只返回真正具有 HTMLMediaElement 播放属性的对象。
        // 部分新版播放器把 video 放在 bwp-video 的 shadowRoot 中；直接把 bwp-video
        // 自定义元素当 video 使用时，duration/currentTime 可能是 undefined，记录循环会提前退出。
        const getPlayableMediaElement = () => {
            const candidates = [
                document.querySelector('.bpx-player-video-wrap video'),
                document.querySelector('.bpx-player-container video'),
                document.querySelector('.bilibili-player-video video'),
                document.querySelector('video')
            ];
            for (const player of document.querySelectorAll('bwp-video')) {
                candidates.push(
                    player.shadowRoot?.querySelector('video'),
                    player.querySelector?.('video'),
                    player.video,
                    player.$refs?.video
                );
                if (typeof player.currentTime === 'number'
                    && typeof player.duration === 'number'
                    && typeof player.addEventListener === 'function') {
                    candidates.push(player);
                }
            }
            return candidates.find(candidate =>
                candidate
                && typeof candidate.currentTime === 'number'
                && typeof candidate.duration === 'number'
                && typeof candidate.addEventListener === 'function'
            ) || null;
        };

        const getCurrentContext = () => {
            const parsed = RecordKey.parse(window.location.href);
            const isVideoPage = window.location.pathname.includes('/video/');
            const isBangumiPage = window.location.pathname.includes('/bangumi/play/');
            if (!parsed || (!isVideoPage && !isBangumiPage)) return null;
            const video = getPlayableMediaElement();
            if (!video) {
                // 只在视频/番剧播放页提示一次，避免静默跳过导致“完全没有记录”却无从定位。
                if (!warnedMissingMedia) {
                    warnedMissingMedia = true;
                    console.warn(`${TAG} [播放记录诊断] 未找到可读取 currentTime/duration 的 video 元素，当前页面暂时无法记录观看进度。`, {
                        url: window.location.href,
                        videoCount: document.querySelectorAll('video').length,
                        bwpVideoCount: document.querySelectorAll('bwp-video').length,
                        bpxVideoCount: document.querySelectorAll('.bpx-player-video-wrap video, .bpx-player-container video').length
                    });
                }
                return null;
            }
            warnedMissingMedia = false;

            let key = parsed.key;
            let seasonId = null;
            let seasonKey = '';
            let episodeKey = RecordKey.isEpisodeKey(parsed.key) ? parsed.key.toLowerCase() : '';
            if (isBangumiPage) {
                // ss 地址是整季身份的最终来源；ep 地址则必须由当前分集面板或对应 SSR 数据确认归属。
                const sid = RecordKey.isSeasonKey(parsed.key)
                    ? Number(parsed.key.replace(/^ss/i, '')) || 0
                    : PageData.resolveBangumiSeasonId();
                if (sid >= 1000) {
                    seasonId = sid;
                    seasonKey = `ss${sid}`;
                }

                // ss 是整季入口，不是正在观看的分集身份。只有能从当前选中项明确解析出 ep，
                // 才把播放记录写到 ep 对应的 ss.parts[]；无法确认当前集时不写 ss 记录。
                if (RecordKey.isSeasonKey(parsed.key)) {
                    const episodeLinks = Array.from(document.querySelectorAll(
                        '.SectionPanel_panel__rImmk a[href*="/bangumi/play/ep"], a[href*="/bangumi/play/ep"]'
                    ));
                    const isActiveEpisodeLink = link => {
                        const item = link.closest(
                            '.EpisodeVirtualList_listItem__QZXPZ, .EpisodeVirtualList_numberItem__GLWgO, [aria-current="page"], [data-state="active"]'
                        ) || link.parentElement;
                        if (!item) return false;
                        if (link.getAttribute('aria-current') === 'page' || item.getAttribute('aria-current') === 'page') return true;
                        if (item.getAttribute('data-state') === 'active') return true;
                        if (item.classList.contains('active') || item.classList.contains('EpisodeVirtualList_activeNumber__Sm49O')) return true;
                        return !!item.querySelector('.EpisodeVirtualList_activeNumber__Sm49O, [aria-current="page"], [data-state="active"]');
                    };
                    const activeLink = episodeLinks.find(isActiveEpisodeLink);
                    const activeHref = activeLink?.getAttribute('href') || '';
                    const activeEpMatch = activeHref.match(/\/bangumi\/play\/(ep\d+)/i);
                    episodeKey = activeEpMatch ? activeEpMatch[1].toLowerCase() : '';
                    if (!episodeKey) {
                        // 部分页面将“当前集”标记放在集数节点而不是链接自身，沿当前标记的父节点找真实 ep 链接。
                        const activeMarker = document.querySelector(
                            '.SectionPanel_panel__rImmk .EpisodeVirtualList_activeNumber__Sm49O, .SectionPanel_panel__rImmk .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .SectionPanel_panel__rImmk .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"]'
                        );
                        const markerItem = activeMarker?.closest(
                            '.EpisodeVirtualList_listItem__QZXPZ, .EpisodeVirtualList_numberItem__GLWgO, li, a'
                        ) || activeMarker?.parentElement;
                        const markerHref = markerItem?.matches?.('a[href*="/bangumi/play/ep"]')
                            ? markerItem.getAttribute('href')
                            : markerItem?.querySelector?.('a[href*="/bangumi/play/ep"]')?.getAttribute('href') || '';
                        const markerMatch = markerHref.match(/\/bangumi\/play\/(ep\d+)/i);
                        episodeKey = markerMatch ? markerMatch[1].toLowerCase() : '';
                    }
                    if (!episodeKey) {
                        console.warn(`${TAG} [播放记录诊断] 当前地址为整季 ss，但无法明确识别当前 ep，跳过写入，避免把整季当成一集记录。`, { url: location.href });
                        return null;
                    }
                    key = episodeKey;
                }
            }
            return { ...parsed, key, seasonId, seasonKey, episodeKey, isBangumi: isBangumiPage, video };
        };

        // B站新版合集列表的 .video-pod__item 常常只有 data-key="数字aid"，没有 BV 链接。
        // 旧代码把这个数字当成 BV 读取，结果所有非当前视频的分集都没有 BV，
        // 后续本地记录匹配自然一个都找不到。这是此前“扫描了但没合并”的核心原因。
        const collectionAidBvidCache = new Map();
        const collectionAidResolveTried = new Set();
        let collectionAidResolvePromise = null;
        // 仅在官方 view.pages 明确证明当前 BV 是多P时，才把数字 data-key 行视为同 BV 的分P。
        // 否则数字 key 只是一条列表内部标识，不能把整张跨BV合集错误地映射到当前 BV。
        let videoPagesCacheBv = '';
        let videoPagesCache = null;
        const resolveCollectionAids = () => {
            if (collectionAidResolvePromise) return collectionAidResolvePromise;
            collectionAidResolvePromise = (async () => {
                // 数字 data-key 既非 aid 也非 BV（实测拿它调 view?aid 会查到无关视频造成错配），
                // 不再反查；只直接读取 href 里的 BV，以及当前播放项用地址栏 BV 建立对照。全集以 ugc_season 为准。
                for (const row of document.querySelectorAll('.video-pod .video-pod__item')) {
                    const rawKey = String(row.getAttribute('data-key') || '').trim();
                    const rowHref = row.querySelector('a[href*="/video/BV"]')?.getAttribute('href') || '';
                    const hrefBv = (rowHref.match(/(BV[a-zA-Z0-9]+)/i) || [])[1] || '';
                    if (hrefBv) { collectionAidBvidCache.set(rawKey, hrefBv); continue; }
                    const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
                    if (currentBv && (row.classList.contains('active') || row.getAttribute('data-scrolled') === 'true')) {
                        collectionAidBvidCache.set(rawKey, currentBv);
                    }
                }
                return collectionAidBvidCache;
            })().finally(() => { collectionAidResolvePromise = null; });
            return collectionAidResolvePromise;
        };

        // 5.3.0：用当前页 BV 调官方 view 接口读取 ugc_season 合集全集（每集真实 bvid + 集名）。
        // 新版选集 DOM 只给内部数字 data-key（既非 aid 也非 BV），拿它调 view?aid 会查到无关视频造成错配，
        // 因此合集全集一律以官方 ugc_season 为准，数字 data-key 只作列表顺序参考。
        const fetchUgcSeasonEpisodes = async () => {
            const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
            if (!currentBv) return null;
            try {
                const response = await fetch(`${location.origin}/x/web-interface/view?bvid=${encodeURIComponent(currentBv)}`, { credentials: 'include', signal: requests.signal });
                if (!response.ok) return null;
                const json = await response.json();
                if (!isActive()) return null;
                const season = json?.data?.ugc_season;
                if (!season || !Array.isArray(season.sections)) return null;
                const episodes = [];
                season.sections.forEach(section => {
                    (section.episodes || []).forEach(ep => {
                        const bvid = String(ep?.bvid || '').trim();
                        if (!/^BV[a-zA-Z0-9]+$/i.test(bvid)) return;
                        episodes.push({
                            bvid,
                            aid: String(ep?.aid || ''),
                            title: String(ep?.title || '').trim(),
                            sectionTitle: String(section?.title || '').trim()
                        });
                    });
                });
                if (!episodes.length) return null;
                return {
                    seasonTitle: String(season.title || '').trim(),
                    seasonId: String(season.season_id || '').trim(),
                    episodes
                };
            } catch (error) {
                if (isActive()) console.warn(`${TAG} [合集扫描] ugc_season 读取失败：`, error);
                return null;
            }
        };

        // 5.3.0：单 BV 多 P 场景——用 view 接口的 pages[]（分P号 + cid + 分P标题），按分P号匹配本地 BV?p=N 记录并回填集名。
        // 这种页面右侧选集/播放器菜单只给数字 cid（既非 aid 也非 BV），DOM 里拿不到 BV，只能靠接口 pages 与顺序号。
        const fetchVideoPages = async () => {
            const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
            if (!currentBv) return null;
            try {
                const response = await fetch(`${location.origin}/x/web-interface/view?bvid=${encodeURIComponent(currentBv)}`, { credentials: 'include', signal: requests.signal });
                if (!response.ok) return null;
                const json = await response.json();
                if (!isActive()) return null;
                const pages = json?.data?.pages;
                if (!Array.isArray(pages) || pages.length < 2) return null;
                const result = {
                    bv: currentBv,
                    title: String(json?.data?.title || '').trim(),
                    pages: pages.map(p => ({
                        page: Number(p.page) || 1,
                        cid: String(p.cid || ''),
                        part: String(p.part || '').trim()
                    }))
                };
                videoPagesCacheBv = currentBv;
                videoPagesCache = result;
                return result;
            } catch (error) {
                if (isActive()) console.warn(`${TAG} [合集扫描] video pages 读取失败：`, error);
                return null;
            }
        };

        // 合集元数据只从合集框本身读取；具体视频标题始终按 BV/分 P 读取。
        // 兼容新版列表仅提供数字 aid 的结构：先把 aid 解析为 BV，再与本地记录逐条匹配。
        const getCurrentCollectionInfo = () => {
            const clean = value => { const text = String(value || '').replace(/_哔哩哔哩_bilibili$/, '').replace(/\s+/g, ' ').trim(); return /^(?:undefined|null)$/i.test(text) ? '' : text; };
            const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
            const urlPart = Math.max(1, Number(new URLSearchParams(location.search).get('p')) || 1);
            const pods = Array.from(document.querySelectorAll('.video-pod'));
            if (!pods.length) {
                const bangumiMatch = location.pathname.match(/\/bangumi\/play\/(ss|ep)(\d+)/i);
                if (!bangumiMatch) return null;
                const epKey = /^ep/i.test(bangumiMatch[1]) ? `ep${bangumiMatch[2]}` : '';
                // ss 地址优先确定整季；ep 地址由统一解析器读取当前分集所属季，后续再用当前面板作兜底。
                const urlSeasonId = /^ss$/i.test(bangumiMatch[1]) ? Number(bangumiMatch[2]) || 0 : 0;
                const resolvedSeasonId = urlSeasonId || Number(PageData.resolveBangumiSeasonId()) || 0;
                // 所有分集/季/分区信息都限定在当前 ep 所属的 SectionPanel 内，避免跨面板串数据。
                const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
                const episodeAnchor = epKey
                    ? panels.map(panel => Array.from(panel.querySelectorAll('a[href*="/bangumi/play/ep"]')).find(link => {
                        const match = String(link.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                        return match && match[1].toLowerCase() === epKey;
                    })).find(Boolean) || null
                    : null;
                const activeEpisode = episodeAnchor?.closest('.SectionPanel_panel__rImmk')?.querySelector('.EpisodeVirtualList_activeNumber__Sm49O, .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"]')
                    || panels.map(panel => panel.querySelector('.EpisodeVirtualList_activeNumber__Sm49O, .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"]')).find(Boolean)
                    || null;
                // ep 地址是当前集身份的唯一依据。虚拟列表可能暂时还把旧集标成 active，禁止用它给新 ep 取集号。
                const currentEpisode = epKey ? episodeAnchor : activeEpisode;
                const section = currentEpisode?.closest('.SectionPanel_panel__rImmk') || null;
                const sectionTitle = clean(section?.querySelector(':scope > .SectionHeader_header__g7gEL .SectionHeader_titleWrap__n0F38 h3, .SectionHeader_titleWrap__n0F38 h3')?.textContent || '');
                const pageTitle = clean(document.querySelector('.media-title, .media-info-title, .season-title, .media-info .title, h1')?.getAttribute('title') || document.querySelector('.media-title, .media-info-title, .season-title, .media-info .title, h1')?.textContent || document.querySelector('meta[property="og:title"]')?.getAttribute('content') || document.title);
                const episodeTitle = clean(currentEpisode?.querySelector('.EpisodeVirtualList_numberTitle__6SOS6, .EpisodeVirtualList_copy__KYrCH strong + span')?.textContent || currentEpisode?.getAttribute('title') || '');
                const seasonTabs = section ? Array.from(section.querySelectorAll('.SectionTabs_scroller__3Lyhy [data-item-id], .SectionTabs_wrap__wxiTB [data-item-id].SectionTabs_tab__gqNSD')) : [];
                const activeSeasonTab = seasonTabs.find(tab => tab.classList.contains('SectionTabs_active__cms8S') || tab.getAttribute('aria-current') === 'page') || null;
                const activeSeasonId = Number(section?.querySelector('.SectionTabs_wrap__wxiTB[data-active-id]')?.getAttribute('data-active-id') || activeSeasonTab?.getAttribute('data-item-id')) || 0;
                const sid = resolvedSeasonId || activeSeasonId;
                const resolvedSeasonTab = (sid ? seasonTabs.find(tab => Number(tab.getAttribute('data-item-id')) === sid) : null) || activeSeasonTab;
                const seasonTitle = clean(resolvedSeasonTab?.textContent || (sid ? section?.querySelector(`.SectionTabs_wrap__wxiTB [data-item-id="${sid}"]`)?.textContent : '') || '');
                const seasonOrder = resolvedSeasonTab ? seasonTabs.indexOf(resolvedSeasonTab) : 0;
                const seriesInfo = PageData.resolveBangumiSeriesInfo(sid);
                const seriesId = String(seriesInfo?.seriesId || '').trim();
                const seriesTitle = clean(seriesInfo?.seriesTitle || '');
                const resolvedSeasonTitle = clean(seriesInfo?.seasonTitle || '');
                // 番剧没有明确季名时保持为空，不能仅凭 seasonId 显示虚构的“第1季”。
                // 电视剧仍需要在同一系列下按季分组；季名缺失时，先按 SSR 系列 seasons 的真实顺序，
                // 再按当前页面的季标签顺序兜底。旧 ss 容器已明确是电视剧时，也保留电视剧分季显示。
                const seriesSeasonOrder = Array.isArray(seriesInfo?.seasons)
                    ? seriesInfo.seasons.findIndex(item => Number(item?.seasonId) === Number(sid))
                    : -1;
                let savedSeasonMediaType = '';
                if (sid > 0) {
                    try {
                        const savedSeason = RecordNormalizer.normalize(GM_getValue(`ss${sid}`, null));
                        savedSeasonMediaType = String(savedSeason?.mediaType || '').trim();
                    } catch (_) {}
                }
                const currentMediaType = PageData.resolveBangumiMediaType();
                const isTelevisionSeries = currentMediaType === '电视剧' || savedSeasonMediaType === '电视剧';
                const seasonDisplayOrder = seriesSeasonOrder >= 0
                    ? seriesSeasonOrder
                    : Math.max(0, seasonOrder);
                const inferredTelevisionSeasonTitle = isTelevisionSeries && sid > 0
                    ? `第${seasonDisplayOrder + 1}季`
                    : '';
                const displaySeasonTitle = seasonTitle || resolvedSeasonTitle || inferredTelevisionSeasonTitle;
                // 生成的电视剧季名仅用于 UI 分组，不把它标记成 B 站明确提供的原始季名。
                const seasonTitleVerified = !!(seasonTitle || resolvedSeasonTitle);
                const isEpisodeNumber = /^\d+(?:\.\d+)?$/.test(episodeTitle);
                const episodeLabel = episodeTitle ? (isEpisodeNumber ? `第${episodeTitle}集` : episodeTitle) : '';
                // 有明确系列 ID 时跨季归入同一逻辑大合集；没有 ID 时保守地按季归组，绝不靠标题猜测合并。
                const knownSeasonId = sid || activeSeasonId || (/^ss$/i.test(bangumiMatch[1]) ? Number(bangumiMatch[2]) : 0) || 0;
                const seriesCollectionKey = seriesId ? `series:${seriesId}` : (knownSeasonId ? `season:${knownSeasonId}` : '');
                return {
                    collectionTitle: seriesTitle || (episodeAnchor || !epKey ? pageTitle : ''),
                    // 只有官方 series 级名字才算真合集名；episodeAnchor / pageTitle 只是当前分集/季标题。
                    collectionTitleVerified: !!seriesTitle,
                    collectionKey: seriesCollectionKey,
                    smallCollectionTitle: displaySeasonTitle,
                    seasonTitleVerified,
                    // href 精确命中只证明节点属于当前 ep；只有该节点同时给出明确集序号，才允许旧数据按 p 归并。
                    episodeNumberVerified: !!episodeAnchor && Number(episodeTitle) > 0,
                    partTitle: episodeLabel ? (sectionTitle && !/^正片$/i.test(sectionTitle) ? `${sectionTitle} · ${episodeLabel}` : episodeLabel) : '',
                    partNumber: Number(episodeTitle) || 0,
                    partTotal: Number(section?.querySelector('.SectionHeader_titleWrap__n0F38 span')?.textContent?.match(/\/\s*(\d+)/)?.[1]) || 0,
                    collectionOrder: seasonOrder * 10000 + (Number(episodeTitle) || 0),
                    seasonId: sid || 0,
                    seriesId: seriesId || '',
                    seriesSeasons: Array.isArray(seriesInfo?.seasons) ? seriesInfo.seasons : [],
                    sectionTitle,
                    episodeKey: epKey,
                    isBangumi: true
                };
            }

            const parsePod = pod => {
                const list = pod.querySelector(':scope > .video-pod__body .video-pod__list')
                || pod.querySelector('.video-pod__list');
                if (!list) return null;
                // 只取当前列表直属的视频项，避免父合集把子合集的 BV 重复收进去。
                const rows = Array.from(list.children).filter(node => node.matches?.('.video-pod__item'));
                if (!rows.length) return null;

                const headerLink = pod.querySelector(':scope > .video-pod__header .title.jumpable')
                || pod.querySelector('.video-pod__header .title.jumpable');
                // 这个节点的可见文本常常是进度（如 4.0/16.1h），只能把 title 属性当合集名称。
                // 合集框没有明确标题时留空；播放页主标题属于当前视频/分集，不能冒充合集名。
                const officialCollectionTitle = clean(headerLink?.getAttribute('title'));
                const collectionTitle = officialCollectionTitle;
                const href = String(headerLink?.getAttribute('href') || '');
                const sid = (href.match(/[?&]sid=(\d+)/i) || [])[1] || '';
                const seasonId = (href.match(/[?&]season_id=(\d+)/i) || [])[1] || '';

                const videos = rows.map((row, rowIndex) => {
                    const rowHref = row.querySelector('a[href*="/video/BV"]')?.getAttribute('href') || row.getAttribute('data-href') || '';
                    const rawDataKey = clean(row.getAttribute('data-key') || '');
                    const hrefBv = (rowHref.match(/(BV[a-zA-Z0-9]+)/i) || [])[1] || '';
                    const currentBvFallback = (row.classList.contains('active') || row.getAttribute('data-scrolled') === 'true')
                        ? currentBv : '';
                    let bvId = clean(row.getAttribute('data-bvid') || hrefBv
                        || (/^\d+$/.test(rawDataKey) ? (collectionAidBvidCache.get(rawDataKey) || currentBvFallback) : rawDataKey));
                    const multiPod = row.querySelector(':scope > .multi-p');
                    const head = row.querySelector('.multi-p > .head, .simple-base-item.head');
                    const headTitle = clean(head?.querySelector('.title')?.getAttribute('title')
                                            || head?.querySelector('.title-txt')?.textContent
                                            || head?.getAttribute('title'));
                    // 关键兼容：用户提供的真实 DOM 中，单集标题 .title 就是 .video-pod__item 的直接子节点，
                    // 并不存在嵌套的 .simple-base-item.normal 或 .single-p。旧选择器因此读不到任何分集标题，
                    // pages 变成空数组，后续扫描即使解析出了 BV 也没有 part 可迁移。
                    const rowTitleNode = row.querySelector(':scope > .title') || row.querySelector('.title');
                    const rowTitle = clean(rowTitleNode?.getAttribute('title')
                        || rowTitleNode?.querySelector('.title-txt')?.textContent
                        || rowTitleNode?.textContent);
                    // multi-p 的 head 是大合集内的“小合集/课程”名称；普通 video-pod item 自身的标题才是具体视频名。
                    const smallCollectionTitle = multiPod ? (headTitle || rowTitle) : '';
                    const videoTitle = multiPod ? '' : (headTitle || rowTitle
                        || clean(row.querySelector(':scope .single-p .title')?.getAttribute('title')
                            || row.querySelector(':scope .single-p .title-txt')?.textContent));
                    const pageNodes = Array.from(row.querySelectorAll('.page-list .page-item.sub'));
                    const pages = pageNodes.map((node, index) => {
                        const pageHref = node.querySelector('a[href]')?.getAttribute('href') || node.getAttribute('href') || '';
                        const explicitPage = node.getAttribute('data-page') || node.getAttribute('data-p')
                            || node.querySelector('[data-page]')?.getAttribute('data-page')
                            || node.querySelector('[data-p]')?.getAttribute('data-p')
                            || (pageHref.match(/[?&]p=(\d+)/i) || [])[1];
                        return {
                            title: clean(node.querySelector('.title')?.getAttribute('title')
                                         || node.querySelector('.title-txt')?.textContent
                                         || node.getAttribute('title')),
                            pageNumber: Math.max(1, Number(explicitPage) || index + 1),
                            active: node.classList.contains('active')
                            || !!node.querySelector('.simple-base-item.active')
                        };
                    }).filter(page => page.title);

                    // 单 P 视频没有 page-list：它本身就是该 BV 的具体视频标题。
                    if (!pages.length && (videoTitle || headTitle)) {
                        pages.push({
                            title: videoTitle || headTitle,
                            pageNumber: 1,
                            active: row.classList.contains('active')
                            || row.getAttribute('data-scrolled') === 'true'
                            || !!row.querySelector('.simple-base-item.active')
                        });
                    }

                    // 只有官方接口确认当前 BV 存在多个 pages 时，数字 data-key 行才按同 BV 分P处理。
                    // 跨BV合集的数字 key 不能一律映射到当前 BV；否则每集都会被错当成当前视频的分P。
                    // 注意：这里必须是 /^\d+$/。此前多写了一层反斜杠，导致数字 data-key
                    // 永远无法通过判断，单 BV 多 P 的分集映射分支实际不会执行。
                    const isNumericCidRow = /^\d+$/.test(rawDataKey) && !hrefBv && !row.getAttribute('data-bvid');
                    const rowIsCurrent = row.getAttribute('data-scrolled') === 'true'
                        || row.classList.contains('active')
                        || !!row.querySelector('.simple-base-item.active');
                    const confirmedSameBvMultiPage = videoPagesCacheBv === currentBv
                        && Array.isArray(videoPagesCache?.pages)
                        && videoPagesCache.pages.length > 1;
                    // 接口缓存尚未返回时，如果地址栏已有 p>1 且该行被标记为当前项，
                    // 也能立即把当前分集标题与 URL 的 p 对齐；不把其他数字 data-key 猜成 BV。
                    if (isNumericCidRow && currentBv && (confirmedSameBvMultiPage || (rowIsCurrent && urlPart > 1))) {
                        bvId = clean(currentBv);
                        pages.length = 0;
                        pages.push({
                            title: rowTitle,
                            pageNumber: rowIsCurrent && urlPart > 1 ? urlPart : rowIndex + 1,
                            active: rowIsCurrent
                        });
                    }
                    return {
                        bvId,
                        videoTitle,
                        smallCollectionTitle,
                        collectionOrder: rowIndex,
                        pages,
                        active: row.classList.contains('active')
                        || row.getAttribute('data-scrolled') === 'true'
                        || !!row.querySelector('.simple-base-item.active')
                    };
                }).filter(video => video.bvId || video.pages.length);

                if (!videos.length) return null;
                // 不要把分集标题和 DOM 顺序放进合集指纹：标题加载/修正、列表顺序变化会
                // 让同一合集得到不同 key，历史界面就会把它拆成多个合集。优先用官方 ID，
                // 没有官方 ID 时使用当前合集内去重后的 BV 集合，标题仅用于完全没有 BV 的兜底。
                const bvIdentity = [...new Set(videos.map(video => String(video.bvId || '')).filter(Boolean))].sort().join('|');
                const fallbackIdentity = videos.map(video => video.videoTitle || video.pages.map(page => page.title).join('|')).filter(Boolean).sort().join('|');
                const identity = sid ? `sid:${sid}` : seasonId ? `season:${seasonId}` :
                (bvIdentity ? `bvs:${bvIdentity}` : `titles:${fallbackIdentity}`);
                let hash = 2166136261;
                for (let i = 0; i < identity.length; i++) {
                    hash ^= identity.charCodeAt(i);
                    hash = Math.imul(hash, 16777619);
                }
                const collectionKey = `pod-${(hash >>> 0).toString(36)}`;
                const allParts = videos.flatMap(video => video.pages.map(page => ({
                    title: page.title,
                    bvId: video.bvId,
                    smallCollectionTitle: video.smallCollectionTitle || '',
                    collectionOrder: video.collectionOrder,
                    index: page.pageNumber,
                    partTotal: video.pages.length
                })));
                return { pod, collectionTitle, officialCollectionTitle, hasStableId: !!(sid || seasonId), collectionKey, videos, allParts };
            };

            const parsedPods = pods.map(parsePod).filter(Boolean);
            if (!parsedPods.length) return null;

            let currentPod = currentBv
            ? parsedPods.find(info => info.videos.some(video => video.bvId === currentBv))
            : null;
            if (!currentPod) {
                currentPod = parsedPods.find(info => info.videos.some(video => video.active)) || null;
            }
            if (!currentPod) return null;

            // 先按 BV 重叠关系建立 pod 连通组：只要两个 pod 共享一个 BV，就属于同一合集组；
            // 反过来，一个合集也可以包含多个完全不同的 BV。没有标题/ID 的并列 pod 仍作为同一大合集兜底合并。
            const podHasBv = (podInfo, bv) => podInfo.videos.some(video => String(video.bvId || '') === String(bv || ''));
            const relatedPods = new Set([currentPod]);
            let expanded = true;
            while (expanded) {
                expanded = false;
                for (const candidate of parsedPods) {
                    if (relatedPods.has(candidate)) continue;
                    const sharesBv = [...relatedPods].some(existing => existing.videos.some(video => video.bvId && podHasBv(candidate, video.bvId)));
                    if (sharesBv) { relatedPods.add(candidate); expanded = true; }
                }
            }
            if (!currentPod.hasStableId && !currentPod.officialCollectionTitle) {
                for (const candidate of parsedPods) {
                    if (!candidate.hasStableId && !candidate.officialCollectionTitle) relatedPods.add(candidate);
                }
            }
            if (relatedPods.size > 1) {
                const podGroup = [...relatedPods];
                const mergedVideoMap = new Map();
                const allBvs = new Set();
                const mergedPartMap = new Map();
                for (const info of podGroup) {
                    for (const video of info.videos) {
                        const id = String(video.bvId || '');
                        if (id) allBvs.add(id);
                        const videoKey = id || `title:${String(video.videoTitle || '').toLowerCase()}`;
                        const existing = mergedVideoMap.get(videoKey);
                        if (!existing) {
                            mergedVideoMap.set(videoKey, { ...video, pages: [...(video.pages || [])] });
                        } else {
                            const pageMap = new Map((existing.pages || []).map(page => [Number(page.pageNumber) || 1, page]));
                            for (const page of (video.pages || [])) {
                                const pn = Number(page.pageNumber) || 1;
                                const oldPage = pageMap.get(pn);
                                if (!oldPage || (!oldPage.title && page.title)) pageMap.set(pn, page);
                            }
                            existing.pages = [...pageMap.values()].sort((a, b) => (Number(a.pageNumber) || 1) - (Number(b.pageNumber) || 1));
                            if (!existing.videoTitle && video.videoTitle) existing.videoTitle = video.videoTitle;
                            if (!existing.smallCollectionTitle && video.smallCollectionTitle) existing.smallCollectionTitle = video.smallCollectionTitle;
                        }
                    }
                    for (const part of info.allParts) {
                        const partId = `${String(part.bvId || '')}:p${Number(part.index) || 1}`;
                        const old = mergedPartMap.get(partId);
                        if (!old || (!old.title && part.title)) mergedPartMap.set(partId, part);
                    }
                }
                // 同一组中若所有 pod 共用同一个官方 ID，优先官方 ID；否则使用组内完整 BV 集合，避免从不同入口算出不同 key。
                const sidSet = new Set(podGroup.map(info => (info.pod.querySelector('.video-pod__header .title.jumpable')?.getAttribute('href')?.match(/[?&]sid=(\d+)/i) || [])[1] || ''));
                const seasonSet = new Set(podGroup.map(info => (info.pod.querySelector('.video-pod__header .title.jumpable')?.getAttribute('href')?.match(/[?&]season_id=(\d+)/i) || [])[1] || ''));
                const sharedSid = sidSet.size === 1 ? [...sidSet][0] : '';
                const sharedSeason = seasonSet.size === 1 ? [...seasonSet][0] : '';
                const identity = sharedSid ? `sid:${sharedSid}` : sharedSeason ? `season:${sharedSeason}` : `bvs:${[...allBvs].sort().join('|')}`;
                let hash = 2166136261;
                for (let i = 0; i < identity.length; i++) { hash ^= identity.charCodeAt(i); hash = Math.imul(hash, 16777619); }
                currentPod = {
                    ...currentPod,
                    collectionKey: `pod-${(hash >>> 0).toString(36)}`,
                    videos: [...mergedVideoMap.values()],
                    allParts: [...mergedPartMap.values()]
                };
            }
            // 优先选中当前 BV 对应的 active 行。多P列表多条行的 bvId 相同时，也不能误取第一集。
            let currentVideo = currentBv
            ? currentPod.videos.find(video => video.bvId === currentBv && video.active)
                || currentPod.videos.find(video => video.bvId === currentBv)
            : null;
            if (!currentVideo) currentVideo = currentPod.videos.find(video => video.active) || null;
            if (!currentVideo) return null;

            let currentPage = currentVideo.pages.find(page => page.active) || null;
            if (!currentPage) currentPage = currentVideo.pages.find(page => page.pageNumber === urlPart) || null;
            if (!currentPage && currentVideo.pages.length === 1) currentPage = currentVideo.pages[0];

            return {
                collectionKey: currentPod.collectionKey,
                collectionTitle: currentPod.collectionTitle || '',
                // 只有合集框 headerLink 的 title 属性才算“真合集名”；其余来源都只能当视频名补空。
                collectionTitleVerified: !!String(currentPod.officialCollectionTitle || '').trim() && currentPod.collectionTitle === currentPod.officialCollectionTitle,
                partTitle: currentPage?.title || '',
                smallCollectionTitle: currentVideo.smallCollectionTitle || '',
                collectionOrder: currentVideo.collectionOrder || 0,
                partNumber: currentPage?.pageNumber || 0,
                partTotal: currentVideo.pages.length || 0,
                parts: currentPod.allParts,
                videos: currentPod.videos
            };
        };

        // 标题来源分级：合集 DOM 中匹配到的当前 BV/分 P > 播放页标题节点 > 页面标题。
        // document.title 只作为低可信兜底，绝不写入 collectionTitle。
        const getCurrentPlayerTitle = (knownCollectionInfo = null) => {
            const collectionInfo = knownCollectionInfo || getCurrentCollectionInfo();
            if (collectionInfo?.isBangumi) {
                if (collectionInfo.episodeNumberVerified && collectionInfo.partTitle) {
                    return { title: collectionInfo.partTitle, trusted: true, specific: true };
                }
                // 当前 ep 尚未出现在可见选集节点时，页面 H1 可能仍是上一集；宁可不覆盖标题，也不串写。
                return { title: '', trusted: false, specific: false };
            }
            if (collectionInfo?.partTitle) {
                return { title: collectionInfo.partTitle, trusted: true, specific: true };
            }
            const clean = value => String(value || '').replace(/_哔哩哔哩_bilibili$/, '').replace(/\s+/g, ' ').trim();
            const selectors = [
                'h1.video-title',
                '.video-info-title',
                '.video-title-container h1',
                'h1[title].video-title',
                'meta[property="og:title"]'
            ];
            for (const selector of selectors) {
                const node = document.querySelector(selector);
                const value = selector.startsWith('meta[') ? node?.getAttribute('content')
                : (node?.getAttribute('title') || node?.textContent);
                const title = clean(value);
                if (title) return { title, trusted: true, specific: false };
            }
            const pageTitle = clean(document.title);
            if (pageTitle) return { title: pageTitle, trusted: !document.querySelector('.video-pod'), specific: false };
            return { title: '', trusted: false, specific: false };
        };

        // 选集列表中的 active 标题是具体集名，可修复旧版本误写入的合集名。
        // 其他标题来源仅在缺失时补全，或替换明确标记为官方来源的标题。
        const applyPlayerTitle = (record, titleInfo) => {
            const title = String(titleInfo?.title || '').trim();
            if (!title) return;
            const oldTitle = String(record.title || '').trim();
            if (titleInfo.specific) {
                // 具体视频标题只写入记录 title/partTitle；绝不把旧 title 猜成合集主名称。
                record.title = title;
                record.partTitle = title;
                record.titleSource = 'player';
                return;
            }
            if (!oldTitle) {
                record.title = title;
                record.titleSource = titleInfo.trusted ? 'player' : (record.titleSource || 'official');
                return;
            }
            if (title === oldTitle) {
                if (titleInfo.trusted) record.titleSource = 'player';
                return;
            }
            if (titleInfo.trusted && record.titleSource === 'official') {
                // 替换官方历史中的不可靠标题，但绝不把旧标题挪入合集主名称字段。
                record.title = title;
                record.titleSource = 'player';
            }
        };

        // 用当前页面明确的系列关系修复已存在的季度容器；只更新归属元数据，不创建空容器、不改观看事实。
        // 每季仍以 ssNN 为原始存储键，系列通过共同 collectionKey 关联，避免大规模改写旧存储格式。
        const syncKnownSeriesSeasonMetadata = info => {
            if (!info || !String(info.collectionKey || '').startsWith('series:') || !info.collectionTitle) return;
            // seasons 的 ID 本身就是归属依据；标题缺失不代表该季无效。
            const seasonNames = new Map((Array.isArray(info.seriesSeasons) ? info.seriesSeasons : [])
                .filter(item => Number(item?.seasonId) > 0)
                .map(item => [Number(item.seasonId), String(item?.seasonTitle || '').trim()]));
            if (Number(info.seasonId) > 0) {
                const currentSeasonTitle = String(info.smallCollectionTitle || '').trim();
                if (!seasonNames.has(Number(info.seasonId)) || currentSeasonTitle) {
                    seasonNames.set(Number(info.seasonId), currentSeasonTitle || seasonNames.get(Number(info.seasonId)) || '');
                }
            }
            for (const key of GM_listValues()) {
                if (!RecordKey.isSeasonKey(key)) continue;
                const sid = Number(String(key).replace(/^ss/i, '')) || 0;
                const raw = GM_getValue(key, null);
                const container = RecordNormalizer.normalize(raw);
                if (!container || container.type !== 'collection') continue;
                let changed = false;
                const isVerifiedSeason = seasonNames.has(sid);

                // 旧版本若曾把无关 ss 季错误归进当前 series，不能继续显示成这个系列的季。
                // 只拆分归属元数据，不删除容器、分集、观看次数或快照。
                if (!isVerifiedSeason) {
                    if (container.collectionKey !== info.collectionKey) continue;
                    const knownSeasonTitle = (container.parts || [])
                        .map(part => String(part?.smallCollectionTitle || part?.seasonTitle || '').trim())
                        .find(Boolean);
                    container.collectionKey = `season:${sid}`;
                    applyContainerTitle(container, knownSeasonTitle || `ss${sid}`, 'official');
                    RecordStore.set(key, RecordNormalizer.normalize(container));
                    continue;
                }

                if (applyContainerTitle(container, info.collectionTitle, 'collection')) changed = true;
                if (container.collectionKey !== info.collectionKey) { container.collectionKey = info.collectionKey; changed = true; }
                const seasonTitle = seasonNames.get(sid);
                for (const part of container.parts || []) {
                    if (!/^ep\d+$/i.test(String(part.bv || part.epKey || ''))) continue;
                    if (seasonTitle && part.smallCollectionTitle !== seasonTitle) {
                        part.smallCollectionTitle = seasonTitle;
                        part.seasonTitleVerified = true;
                        changed = true;
                    } else if (seasonTitle && part.seasonTitleVerified !== true) {
                        part.seasonTitleVerified = true;
                        changed = true;
                    }
                }
                if (changed) RecordStore.set(key, RecordNormalizer.normalize(container));
            }
        };

        // 每次本地播放记录写入时同步保存合集指纹和集序号；这只增加元数据，不改变 key/快照/次数。
        const applyCollectionInfo = (record, info = getCurrentCollectionInfo(), context = null) => {
            if (!info) return;
            syncKnownSeriesSeasonMetadata(info);
            if (info.collectionKey) record.collectionKey = info.collectionKey;
            if (info.seasonId) record.seasonId = Number(info.seasonId);
            if (info.sectionTitle) record.sectionTitle = String(info.sectionTitle);
            // 播放页 UP 主作为合集及分集共同的作者元数据来源。
            // 番剧/国创/电影/电视剧页面没有“UP 主”，而且整页到处是 space.bilibili.com 链接
            // （右栏推荐、评论区头像、追番列表），旧的全页选择器会抓到路人 UP 写进整季容器，
            // 之后整季所有分集都显示这个错名字。所以番剧一律不取，普通视频也只认明确的视频信息区。
            if (context?.isBangumi !== true) {
                const ownerBlock = document.querySelector('#v_upinfo, .up-panel-container, .up-info-container, .video-owner');
                const authorNode = ownerBlock?.querySelector('.up-name, .username, .name') || null;
                const pageAuthor = String(authorNode?.getAttribute('title') || authorNode?.textContent || '').trim();
                if (pageAuthor && record.authorName !== pageAuthor) record.authorName = pageAuthor;
            }
            record.partTitle = info.partTitle || record.partTitle || '';
            record.smallCollectionTitle = info.smallCollectionTitle || '';
            record.collectionOrder = Number(info.collectionOrder) || 0;
            record.partNumber = info.partNumber || record.partNumber || 0;
            record.partTotal = info.partTotal || record.partTotal || 0;
            // 页面尚未提供合集名时保留已有值，不能把加载中的空结果写回历史。
            if (String(info.collectionTitle || '').trim()) {
                record.collectionTitle = info.collectionTitle;
                record.collectionTitleVerified = info.collectionTitleVerified === true;
            }
        };

        // 扫描到的合集是修复本地数据的依据：按 BV+P 精确匹配；缺 BV 时才用“分集标题+UP 主”唯一匹配。
        // 同一 BV/P 的别名键（BV 与 BV?p=1）合并成一条原始记录；不同 BV/P 的观看记录绝不互相吞并。
        const repairKnownPlaylistPartTitles = async (currentKey, info) => {
            if (!info || !Array.isArray(info.parts) || !info.parts.length) return { changed: 0, merged: 0, matched: 0 };

            const normalizeBv = value => String(value || '').trim();
            const cleanText = value => String(value || '').replace(/\s+/g, ' ').trim();
            const normalizeTitle = value => cleanText(value).toLocaleLowerCase();
            const parseLocalVideoKey = key => {
                const match = String(key || '').match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                if (!match) return null;
                return { original: String(key), bv: normalizeBv(match[1]), page: Math.max(1, Number(match[2]) || 1) };
            };
            const authorNode = document.querySelector('.up-name, .username, .up-info .name, .video-owner .name, a[href*="space.bilibili.com/"] .name, .up-info-container .username');
            const scannedAuthor = cleanText(authorNode?.getAttribute('title') || authorNode?.textContent || '');
            const containerTitle = cleanText(info.collectionTitle || '');

            // 优先以 BV+P 建立唯一分集表。重复出现在不同 pod 的条目只保留信息更完整的版本。
            const partByIdentity = new Map();
            const noBvParts = [];
            for (const part of info.parts) {
                const bv = normalizeBv(part.bvId);
                const page = Math.max(1, Number(part.index) || 1);
                if (!/^BV[a-zA-Z0-9]+$/.test(bv)) {
                    if (part.title) noBvParts.push(part);
                    continue;
                }
                const id = `${bv}:p${page}`;
                const existing = partByIdentity.get(id);
                if (!existing || (!existing.title && part.title) || ((Number(part.partTotal) || 0) > (Number(existing.partTotal) || 0))) {
                    partByIdentity.set(id, part);
                }
            }

            // 收集本地记录：5.3.0 容器(type=collection)与旧扁平(BV / BV?p=N)。
            const containers = new Map(); // bv -> { key, container }
            const containersByPart = new Map(); // BV+P -> 明确包含该分集的容器；歧义时不自动改写。
            const flatRecords = []; // { key, bv, page, record }
            for (const key of GM_listValues()) {
                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                if (!rec) continue;
                if (rec.type === 'collection') {
                    const bv = normalizeBv(rec.key || key);
                    if (/^BV[a-zA-Z0-9]+$/.test(bv)) containers.set(bv, { key, container: rec });
                    for (const part of rec.parts) {
                        const identity = collectionPartIdentity(part.bv || part.bvid || bv, part);
                        if (!identity) continue;
                        const candidates = containersByPart.get(identity) || [];
                        candidates.push({ key, container: rec });
                        containersByPart.set(identity, candidates);
                    }
                } else {
                    const parsed = parseLocalVideoKey(key);
                    if (parsed) flatRecords.push({ key, bv: parsed.bv, page: parsed.page, record: rec });
                }
            }

            const matches = new Map();
            for (const [identity, part] of partByIdentity) {
                const bv = normalizeBv(part.bvId);
                const page = Math.max(1, Number(part.index) || 1);
                const flatKeys = flatRecords.filter(item => item.bv === bv && item.page === page).map(item => item.key);
                const candidates = containersByPart.get(collectionPartIdentity(bv, { p: page })) || [];
                if (candidates.length > 1) {
                    console.warn(`${TAG} [合集扫描迁移] 分集存在多个来源容器，保留原数据：${bv}?p=${page}`);
                    continue;
                }
                const container = candidates[0] || containers.get(bv);
                if (container || flatKeys.length) {
                    matches.set(identity, { part, bv, page, flatKeys, containerKey: container?.key || bv });
                }
            }

            // 部分新版选集 DOM 只给 aid。若 aid 转 BV 失败，用标题和当前 UP 主找本地记录；只有唯一命中才修改，避免误认同名视频。
            const usedFallbackKeys = new Set();
            for (const part of noBvParts) {
                const title = normalizeTitle(part.title);
                if (!title) continue;
                const candidates = flatRecords.filter(item => {
                    if (usedFallbackKeys.has(item.key)) return false;
                    const localTitle = normalizeTitle(item.record.partTitle || item.record.title);
                    if (localTitle !== title) return false;
                    const localAuthor = cleanText(item.record.authorName || '');
                    // 无 BV 时只能用“分集标题 + 同一 UP 主”兜底；作者缺失或不一致都不冒险合并，避免同名视频串记录。
                    if (!scannedAuthor || !localAuthor || localAuthor.toLocaleLowerCase() !== scannedAuthor.toLocaleLowerCase()) return false;
                    return true;
                });
                if (candidates.length !== 1) continue;
                const candidate = candidates[0];
                usedFallbackKeys.add(candidate.key);
                const identity = `local:${candidate.key}`;
                matches.set(identity, { part, bv: candidate.bv, page: candidate.page, flatKeys: [candidate.key], fallback: true });
            }

            if (!matches.size) {
                console.warn(`${TAG} [合集扫描迁移] 没有匹配到本地记录：分集=${info.parts.length}，已解析BV=${partByIdentity.size}，无BV待标题匹配=${noBvParts.length}`);
                return { changed: 0, merged: 0, matched: 0 };
            }

            const mergeRecords = async (match) => {
                const { bv, page, part, flatKeys } = match;
                const storageKey = match.containerKey || bv;
                // 读/建同BV容器。
                let container = RecordNormalizer.normalize(GM_getValue(storageKey, null));
                if (!container || container.type !== 'collection') {
                    // 扁平记录的 collectionTitle 才是合集名，title 是视频名。
                    // 多个来源名称冲突时不猜测；来源读取仍受下方提交前的原值核验保护。
                    const localTitles = new Set([container, ...flatKeys.map(key => RecordNormalizer.normalize(GM_getValue(key, null)))]
                        .map(record => cleanText(record?.collectionTitle || '')).filter(Boolean));
                    if (info.collectionTitleFillOnly === true && localTitles.size > 1) {
                        throw new Error('本地合集名称冲突，视频标题不足以确定名称，保留来源记录');
                    }
                    const localTitle = localTitles.size === 1 ? [...localTitles][0] : '';
                    container = { type: 'collection', key: bv, title: localTitle, authorName: scannedAuthor || '', mediaType: '视频', parts: [], schemaVersion: 4 };
                }
                const beforeContainer = JSON.stringify(container);
                // 官方多P接口的 data.title 是视频名，只能补空（按 video 级）；合集页扫描到的是真合集名。
                if (containerTitle) {
                    applyContainerTitle(container, containerTitle,
                        info.collectionTitleFillOnly === true ? 'video' : 'collection');
                }
                // 稳定归属键（sid/season/指纹）：扫描到的合集按它归组，已有值不被空覆盖。
                if (info.collectionKey && container.collectionKey !== info.collectionKey) container.collectionKey = info.collectionKey;
                if (!container.authorName && scannedAuthor) container.authorName = scannedAuthor;
                const incomingTitle = cleanText(part?.title || '');
                const smallTitle = cleanText(part?.smallCollectionTitle || '');
                const order = Number.isFinite(Number(part?.collectionOrder)) ? Math.floor(Number(part?.collectionOrder)) : 0;
                const partTotal = Math.max(1, Number(part?.partTotal) || 1);
                const completePartBv = `${bv}${page > 1 ? `?p=${page}` : ''}`;

                let targetPart = RecordStore.findCollectionPart(container, completePartBv, page);
                // 汇总 flatKeys（旧扁平记录）的快照/次数/时间。
                const allSnap = [];
                let wc = 0, lt = 0, lp = '0%', thr = false;
                const originalSources = new Map();
                for (const fk of flatKeys) {
                    const original = GM_getValue(fk, null);
                    const rec = RecordNormalizer.normalize(original);
                    if (!rec) continue;
                    if (rec.type === 'collection') throw new Error(`源记录已变为容器，保留原键：${fk}`);
                    if (fk !== storageKey) originalSources.set(fk, JSON.stringify(original));
                    wc += Math.max(0, Number(rec.watchCount) || 0);
                    for (const s of (Array.isArray(rec.snapshots) ? rec.snapshots : [])) allSnap.push(s);
                    if (Number(rec.lastTs || 0) > lt) { lt = Number(rec.lastTs || 0); lp = rec.lastProgress || '0%'; }
                    thr = thr || rec.hasReachedWatchThreshold === true;
                }
                if (!targetPart) {
                    targetPart = {
                        p: page, bv: completePartBv,
                        title: incomingTitle || '',
                        partTotal,
                        smallCollectionTitle: smallTitle,
                        collectionOrder: order,
                        lastTs: lt, lastProgress: lp,
                        watchCount: Math.max(1, wc, allSnap.length),
                        snapshots: RecordNormalizer.keepSnapshotsWithinLimit(allSnap),
                        hasReachedWatchThreshold: thr, officialHistorySeen: true, emptyRecord: false
                    };
                    container.parts.push(targetPart);
                } else {
                    targetPart.bv = completePartBv;
                    const snapMap = new Map();
                    for (const s of [...(targetPart.snapshots || []), ...allSnap]) {
                        if (!s || typeof s !== 'object') continue;
                        const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                        const old = snapMap.get(sig);
                        if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
                    }
                    targetPart.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
                    targetPart.watchCount = Math.max(Number(targetPart.watchCount) || 0, wc, targetPart.snapshots.length);
                    if (incomingTitle) targetPart.title = incomingTitle;
                    if (Number(lt) > Number(targetPart.lastTs || 0)) { targetPart.lastTs = lt; targetPart.lastProgress = lp; }
                    targetPart.partTotal = Math.max(Number(targetPart.partTotal) || 0, partTotal);
                    if (smallTitle) targetPart.smallCollectionTitle = smallTitle;
                    targetPart.collectionOrder = order;
                    targetPart.hasReachedWatchThreshold = targetPart.hasReachedWatchThreshold || thr;
                    targetPart.officialHistorySeen = true;
                }
                container.parts.sort((a, b) => a.p - b.p);
                const expectedSources = [...originalSources].map(([key, serialized]) => ({ key, serialized }));
                const committed = await RecordStore.updateCommitted(storageKey, latest => {
                    if (latest?.type === 'collection' && latest.collectionKey && info.collectionKey
                        && latest.collectionKey !== info.collectionKey) {
                        throw new Error('目标合集身份已变化，保留来源记录');
                    }
                    const next = latest?.type === 'collection'
                        ? mergeContainers(latest, container)
                        : container;
                    // 在锁内以最新值为准；扫描期间另一个标签补上的合集名也不能被视频名覆盖。
                    if (info.collectionTitleFillOnly === true) {
                        const latestTitle = cleanText(latest?.type === 'collection' ? latest.title : latest?.collectionTitle);
                        if (latestTitle) {
                            // 保持锁内最新的标题与它的来源等级，只按 video 级补空。
                            next.title = latestTitle;
                            if (latest?.type === 'collection' && CONTAINER_TITLE_SOURCES.includes(latest.titleSource)) {
                                next.titleSource = latest.titleSource;
                            } else {
                                delete next.titleSource;
                            }
                        } else if (containerTitle) {
                            applyContainerTitle(next, containerTitle, 'video');
                        }
                    } else if (containerTitle) {
                        applyContainerTitle(next, containerTitle, 'collection');
                    }
                    if (info.collectionKey) next.collectionKey = info.collectionKey;
                    if (!next.authorName && scannedAuthor) next.authorName = scannedAuthor;
                    const committedPart = RecordStore.findCollectionPart(next, completePartBv, page);
                    if (!committedPart) throw new Error('提交时分集身份不再匹配，保留来源记录');
                    committedPart.bv = completePartBv;
                    if (incomingTitle) committedPart.title = incomingTitle;
                    committedPart.partTotal = Math.max(Number(committedPart.partTotal) || 0, partTotal);
                    if (smallTitle) committedPart.smallCollectionTitle = smallTitle;
                    committedPart.collectionOrder = order;
                    committedPart.hasReachedWatchThreshold = committedPart.hasReachedWatchThreshold === true || thr;
                    committedPart.officialHistorySeen = true;
                    next.parts.sort((a, b) => (Number(a.p) || 0) - (Number(b.p) || 0));
                    // 顺手修掉“分集标题被写成合集名”的老数据（只在同容器存在正常分集时才动）。
                    repairCollectionPartTitles(next);
                    return RecordNormalizer.normalize(next);
                }, expectedSources);
                if (!committed) throw new Error('合集写入未返回已核验记录，来源记录已保留');
                return { changed: JSON.stringify(committed) !== beforeContainer ? 1 : 0, merged: expectedSources.length };
            };

            let changedCount = 0;
            let mergedCount = 0;
            let failedCount = 0;
            for (const match of matches.values()) {
                if (!isActive()) break;
                try {
                    const result = await mergeRecords(match);
                    changedCount += result.changed;
                    mergedCount += result.merged;
                } catch (error) {
                    failedCount++;
                    console.warn(`${TAG} [合集扫描迁移] 此分集整理未完成，其余继续：${match.bv}?p=${match.page}`, error);
                }
            }
            // 冷库通道：只有页面读到“确认过的真合集名”（collectionTitleVerified）时才动手，
            // 且只改当前视频这条记录、它所属的 BV 容器与旧版 #legacy 容器，不逐集扫库（那是体检入口的事）。
            // 不再跳过“热层也有该键”的情况：热层写入删掉的是同键冷库副本，旧版容器键并不受影响。
            let coldChangedCount = 0;
            if (info.collectionTitleVerified === true && containerTitle && isActive()) {
                const currentParsed = parseLocalVideoKey(currentKey);
                const coldKeys = new Set();
                if (currentParsed) {
                    coldKeys.add(currentParsed.page > 1 ? `${currentParsed.bv}?p=${currentParsed.page}` : currentParsed.bv);
                    coldKeys.add(currentParsed.bv);
                    coldKeys.add(`${currentParsed.bv}#legacy`);
                }
                for (const key of coldKeys) {
                    if (!isActive()) break;
                    try {
                        const result = await ColdArchiveStore.applyCollectionTitleToArchived(key, {
                            title: containerTitle,
                            collectionKey: info.collectionKey || '',
                            authorName: scannedAuthor || ''
                        });
                        if (result.changed) coldChangedCount++;
                    } catch (error) {
                        failedCount++;
                        console.warn(`${TAG} [合集冷库纠错] 未完成，保留原值：${key}`, error);
                        reportError('E4002', `冷库合集标题纠错失败：${error?.message || error}`, { where: 'repairCollectionTitle' });
                    }
                }
            }
            if (changedCount || mergedCount || coldChangedCount) {
                HistoryViewIndex.reset();
                RecordStore.clearIndex();
                console.info(`${TAG} [合集扫描迁移] ${containerTitle || '无标题合集'}：扫描分集=${info.parts.length}，匹配本地=${matches.size}，更新=${changedCount}，合并重复原始键=${mergedCount}，冷库纠正=${coldChangedCount}，容器=${containerTitle || '按BV'}`);
            }
            return { changed: changedCount, merged: mergedCount, matched: matches.size, failed: failedCount, coldChanged: coldChangedCount };
        };

        // 独立于播放计数循环：播放页首次打开或选集 DOM 发生变化时才扫描并迁移本地数据，不随进度轮询反复遍历全部记录。
        let collectionRepairTimer = null;
        const scheduleCollectionRepair = (delay = 700) => {
            if (!isActive() || collectionRepairTimer !== null) return;
            collectionRepairTimer = setTimeout(async () => {
                collectionRepairTimer = null;
                if (!isActive()) return;
                try {
                    // 三级来源，按可靠度优先：
                    // 1) ugc_season 独立BV合集全集（每集带真实 bvid+集名）；
                    // 2) 单BV多P的 view.pages（按分P号匹配本地 BV?p=N）；
                    // 3) DOM 解析兜底（data-key=BV 的形态）。
                    const seasonData = await fetchUgcSeasonEpisodes();
                    if (!isActive()) return;
                    let info = null;
                    let sourceLabel = 'DOM';
                    if (seasonData) {
                        sourceLabel = 'ugc_season';
                        const bvIdentity = [...new Set(seasonData.episodes.map(ep => ep.bvid))].sort().join('|');
                        info = {
                            collectionTitle: seasonData.seasonTitle,
                            collectionKey: seasonData.seasonId ? `season:${seasonData.seasonId}` : `bvs:${bvIdentity}`,
                            parts: seasonData.episodes.map((ep, order) => ({
                                bvId: ep.bvid,
                                title: ep.title,
                                index: 1,
                                partTotal: seasonData.episodes.length,
                                smallCollectionTitle: ep.sectionTitle || '',
                                collectionOrder: order
                            }))
                        };
                    } else {
                        const videoPages = await fetchVideoPages();
                        if (!isActive()) return;
                        if (videoPages) {
                            sourceLabel = 'video-pages';
                            info = {
                                collectionTitle: videoPages.title,
                                collectionTitleFillOnly: true,
                                collectionKey: `bvs:${videoPages.bv}`,
                                parts: videoPages.pages.map(ep => ({
                                    bvId: videoPages.bv,
                                    title: ep.part,
                                    index: ep.page,
                                    partTotal: videoPages.pages.length,
                                    smallCollectionTitle: '',
                                    collectionOrder: ep.page
                                }))
                            };
                        } else {
                            await resolveCollectionAids();
                            if (!isActive()) return;
                            info = getCurrentCollectionInfo();
                        }
                    }
                    if (!info) {
                        console.warn(`${TAG} [合集扫描迁移] 暂未识别到当前合集：pods=${document.querySelectorAll('.video-pod').length}, items=${document.querySelectorAll('.video-pod .video-pod__item').length}`);
                        return;
                    }
                    const parsed = RecordKey.parse(window.location.href);
                    const result = await repairKnownPlaylistPartTitles(parsed?.key || location.pathname, info);
                    console.info(`${TAG} [合集扫描诊断] ${info.collectionTitle || '无标题合集'}：来源=${sourceLabel}，扫描分集=${info.parts.length}，已解析BV=${info.parts.filter(part => /^BV/i.test(String(part.bvId || ''))).length}，更新=${result.changed}，合并重复键=${result.merged}`);
                } catch (error) {
                    console.warn(`${TAG} [合集扫描迁移] 扫描失败：`, error);
                }
            }, delay);
        };

        const readRecord = key => {
            // ep 播放写入前只读取当前 ep 的精确原始记录，不能按旧 DOM 上的 p 把另一集当成本集。
            // 普通视频/合集仍走统一 readSyncRecord，兼容原有分P读取行为。
            const sr = RecordKey.isEpisodeKey(String(key || ''))
                ? RecordStore.readEpisodeExact(key)
                : RecordStore.readSyncRecord(key);
            const rec = sr && sr.flat;
            if (!rec || typeof rec !== 'object') {
                return { title: null, lastTs: 0, lastProgress: '0%', watchCount: 0, snapshots: [], hasReachedWatchThreshold: false };
            }
            if (!Array.isArray(rec.snapshots)) rec.snapshots = [];
            if (!Number.isFinite(Number(rec.watchCount))) rec.watchCount = rec.snapshots.length;
            return rec;
        };

        // 只在暂停、切换视频、结束播放或离开页面时保存检查点。
        // 播放中的 timeupdate / DOM 变化 / 定时轮询只用于识别当前视频，不写入记录。
        let lastActiveContext = null;
        let lastSavedCheckpoint = null;
        let isSavingCheckpoint = false;
        const pendingCheckpointSignatures = new Set();
        // 检查点写入失败会在暂停/切换时反复出现；同键同因 60 秒内只记一条，
        // 避免把只有 50 条的运行日志环刷满，把真正需要保留的失败挤掉。
        const checkpointFailureReportedAt = new Map();
        const reportCheckpointFailure = (key, reason) => {
            const bucket = `${key}|${reason}`;
            const now = Date.now();
            const last = checkpointFailureReportedAt.get(bucket) || 0;
            if (last && now - last < 60000) return;
            checkpointFailureReportedAt.set(bucket, now);
            if (checkpointFailureReportedAt.size > 200) {
                for (const [bucketKey, seenAt] of checkpointFailureReportedAt) {
                    if (now - seenAt > 300000) checkpointFailureReportedAt.delete(bucketKey);
                }
            }
            reportError('E6003', `${key}｜${reason}`, { where: 'playbackCheckpoint', silent: true });
        };
        let contextMetadataKey = '';
        let contextMetadataAt = 0;
        let contextCollectionInfo = null;
        let contextTitleInfo = null;

        const savePlaybackCheckpoint = (context, reason = 'pause') => {
            if (!context || isSavingCheckpoint) return false;
            const { key, video } = context;
            if (!key || !video) return false;
            // 切换事件到来时，video DOM 常已被 B 站复用于新集；使用上一轮为旧集缓存的标量位置，不能读新集的 currentTime。
            const useCapturedSample = reason === 'switch'
                && Number.isFinite(Number(context.sampledPos))
                && Number.isFinite(Number(context.sampledDuration))
                && Number(context.sampledDuration) > 0;
            const pos = useCapturedSample ? Number(context.sampledPos) : Number(video.currentTime);
            const duration = useCapturedSample ? Number(context.sampledDuration) : Number(video.duration);
            if (!Number.isFinite(pos) || pos < 0 || !Number.isFinite(duration) || duration <= 0) return false;
            // 刚打开视频但尚未实际播放时不创建记录；退出/暂停时才落盘。
            if (pos <= 0 && reason !== 'ended') return false;

            const completed = reason === 'ended' || (!useCapturedSample && video.ended === true);
            const progress = completed ? '100%' : `${Math.min(99, Math.max(0, Math.floor((pos / duration) * 100)))}%`;
            const checkpointSessionId = sessionId;
            const signature = JSON.stringify([checkpointSessionId, key, Math.round(pos), progress, completed]);
            // pause、ended、beforeunload 可能在同一位置连续触发。相同会话同一进度只保存一次。
            if (lastSavedCheckpoint && lastSavedCheckpoint.key === key
                && lastSavedCheckpoint.sessionId === sessionId
                && Math.abs(lastSavedCheckpoint.pos - pos) < 1
                && lastSavedCheckpoint.progress === progress
                && lastSavedCheckpoint.completed === completed) {
                return false;
            }
            if (pendingCheckpointSignatures.has(signature)) return false;

            isSavingCheckpoint = true;
            try {
                const nowTs = TimeTool.now();
                const liveParsed = RecordKey.parse(window.location.href);
                const isSameRoute = reason !== 'switch' && !!liveParsed && liveParsed.key === key;
                // 当前集保存用当前页面的新鲜节点；切换上一集只用上一轮已采集的元数据，绝不混读新 URL 的 DOM。
                const collectionInfo = isSameRoute
                    ? getCurrentCollectionInfo()
                    : (context.collectionInfo || null);
                const titleInfo = isSameRoute
                    ? getCurrentPlayerTitle(collectionInfo)
                    : (context.titleInfo || { title: '', trusted: false, specific: false });
                const record = readRecord(key);
                if (context.seasonId) record.seasonId = context.seasonId;
                if (context.isBangumi) record.mediaType = (record.mediaType && record.mediaType !== '视频') ? record.mediaType : PageData.resolveBangumiMediaType();

                const snapshots = Array.isArray(record.snapshots) ? record.snapshots : (record.snapshots = []);
                const latestSnapshot = snapshots.reduce((best, snap) =>
                    (!best || Number(snap.ts || 0) > Number(best.ts || 0)) ? snap : best, null);
                const duplicateWatch = !!latestSnapshot
                    && isDuplicateWatchBySettings(latestSnapshot, nowTs, parseFloat(progress) || 0);
                const snapshotData = {
                    ts: nowTs,
                    pos: completed ? duration : pos,
                    progress,
                    watchTimeStr: TimeTool.formatTimestamp(nowTs),
                    ...(completed ? { completed: true } : {}),
                    source: 'player'
                };
                if (duplicateWatch) {
                    // 刷新/重新进入同一视频时，更新最近一次观看快照，不重复追加快照和次数。
                    Object.assign(latestSnapshot, snapshotData);
                } else {
                    record.watchCount = Math.max(0, Number(record.watchCount) || 0) + 1;
                    RecordNormalizer.appendSnapshot(record, snapshotData);
                }
                if (pos >= CONFIG.SHORT_WATCH_MAX_POS_SEC || completed) record.hasReachedWatchThreshold = true;
                applyPlayerTitle(record, titleInfo);
                applyCollectionInfo(record, collectionInfo, context);
                CardDom.mergeAuthorMetadata(record, CardDom.extractAuthorFromVideoPage(context.isBangumi ? 'bangumi' : ''));
                record.lastTs = nowTs;
                record.lastProgress = progress;
                // 封面（5.16.0）：只在“记录封面”开启、且确实是当前这条路由时取。
                // 切换上一集（isSameRoute=false）时不读新页面的 DOM，避免把这一集的封面贴到上一集上。
                if (CONFIG.COVER_RECORD && isSameRoute && !record.pic) {
                    const cover = PageData.resolveCoverUrl();
                    if (cover) record.pic = cover;
                }
                // 平台标签：播放页正文下方就有，读下来直接写进记录。
                // 只在确实是当前这条路由时读，切换上一集时不能把新页面的标签贴到上一集上。
                // 已有标签取并集而不是覆盖：同一条视频在不同页面版本上读到的标签可能有多有少。
                if (isSameRoute && !context.isBangumi) {
                    const pageTags = CardDom.readPageTags();
                    if (pageTags.length) {
                        const merged = Array.isArray(record.mediaTags) ? record.mediaTags.slice() : [];
                        for (const tag of pageTags) {
                            if (!merged.includes(tag)) merged.push(tag);
                        }
                        record.mediaTags = merged;
                    }
                }

                // 分区号：与标签同源同规则，页面里已经有就直接写，只补空不覆盖。
                if (isSameRoute && !context.isBangumi && !(Number(record.mediaTid) > 0)) {
                    const pageTid = PageData.resolveRegionTid();
                    if (pageTid > 0) record.mediaTid = pageTid;
                }

                let commitCompletion;
                const writeSucceeded = RecordStore.upsertRecord(key, record, {
                    onCommitted: completion => { commitCompletion = completion; },
                    ...(context.episodeKey ? {
                        episodeKey: context.episodeKey,
                        seasonKey: context.seasonKey || (Number(collectionInfo?.seasonId) > 0 ? `ss${Number(collectionInfo.seasonId)}` : ''),
                        seasonId: Number(context.seasonId) || Number(collectionInfo?.seasonId) || 0,
                        sectionTitle: collectionInfo?.sectionTitle || ''
                    } : {}),
                    partTitle: collectionInfo?.partTitle || '',
                    partNumber: collectionInfo?.partNumber || 0,
                    partTotal: collectionInfo?.partTotal || 0,
                    containerTitle: collectionInfo?.collectionTitle || '',
                    containerTitleVerified: collectionInfo?.collectionTitleVerified === true,
                    collectionKey: collectionInfo?.collectionKey || '',
                    smallCollectionTitle: collectionInfo?.smallCollectionTitle || '',
                    seasonTitleVerified: collectionInfo?.seasonTitleVerified === true,
                    collectionOrder: collectionInfo?.collectionOrder || 0,
                    ...(context.isBangumi && collectionInfo?.episodeNumberVerified !== true ? { disallowLegacyPartFallback: true } : {})
                });
                if (writeSucceeded !== true) {
                    // 写入被拒会让这次观看在面板上“看不见”，必须留在运行日志里。
                    reportCheckpointFailure(key, `检查点未提交（触发=${reason}）`);
                    console.warn(`${TAG} [播放记录] 本次检查点未写入，保留重试机会：${key}`, {
                        episodeKey: context.episodeKey || '',
                        seasonId: Number(context.seasonId) || Number(collectionInfo?.seasonId) || 0,
                        reason
                    });
                    return false;
                }
                pendingCheckpointSignatures.add(signature);
                commitCompletion.then(() => {
                    if (!disposed && activeRecordKey === key && sessionId === checkpointSessionId) {
                        if (!duplicateWatch) StorageApi.checkStorageWarn();
                        lastSavedCheckpoint = { key, pos, progress, completed, sessionId };
                        const playbackFloat = document.getElementById('bvh-status-float');
                        if ((!playbackFloat || playbackFloat.dataset.hasRecord !== 'true') && !playbackFloatRefreshedAfterSave) {
                            playbackFloatRefreshedAfterSave = true;
                            PlaybackUI.render();
                        }
                        if (completed) lastEndingSavedKey = key;
                    }
                }).catch(error => {
                    reportCheckpointFailure(key, `检查点落盘失败：${error?.message || String(error || '未知异常')}`);
                    console.warn(`${TAG} [播放记录] 检查点未完成落盘，保留重试机会：${key}`, error);
                })
                    .finally(() => pendingCheckpointSignatures.delete(signature));
                return true;
            } catch (error) {
                reportCheckpointFailure(String(context?.key || '未知键'), `保存检查点异常：${error?.message || String(error || '未知异常')}`);
                console.warn(`${TAG} [播放记录] 保存检查点失败：`, error);
                return false;
            } finally {
                isSavingCheckpoint = false;
            }
        };

        // 只识别当前视频及切换，不在这里写记录；同时把上一集的元数据和播放位置留在内存快照中。
        // 快照只是切换保护，不替代 GM 原始记录；真正保存时 readRecord 仍直接读当前 GM 存储。
        const loop = (refreshMetadata = false) => {
            if (!isActive()) return;
            if (skipInitialCycle) { skipInitialCycle = false; return; }
            const context = getCurrentContext();
            if (!context) {
                if (lastActiveContext) savePlaybackCheckpoint(lastActiveContext, 'switch');
                lastActiveContext = null;
                activeRecordKey = null;
                hasSavedSnapshotThisSession = false;
                lastSavedCheckpoint = null;
                endingWasVisible = false;
                contextMetadataKey = '';
                contextMetadataAt = 0;
                contextCollectionInfo = null;
                contextTitleInfo = null;
                return;
            }

            const keyChanged = activeRecordKey !== context.key;
            if (keyChanged) {
                if (lastActiveContext && lastActiveContext.key !== context.key) {
                    savePlaybackCheckpoint(lastActiveContext, 'switch');
                }
                resetForVideo(context.key);
                lastSavedCheckpoint = null;
                contextMetadataKey = '';
                contextMetadataAt = 0;
                contextCollectionInfo = null;
                contextTitleInfo = null;
            }

            const now = Date.now();
            if (contextMetadataKey !== context.key || refreshMetadata || now - contextMetadataAt >= Math.max(1000, Number(CONFIG.RECORD_INTERVAL) || 5000)) {
                const routeParsed = RecordKey.parse(window.location.href);
                if (routeParsed && routeParsed.key === context.key) {
                    const currentInfo = getCurrentCollectionInfo();
                    if (!context.episodeKey || currentInfo?.episodeKey === context.episodeKey) {
                        contextCollectionInfo = currentInfo;
                        contextTitleInfo = getCurrentPlayerTitle(currentInfo);
                    } else {
                        contextCollectionInfo = null;
                        contextTitleInfo = null;
                    }
                }
                contextMetadataKey = context.key;
                contextMetadataAt = now;
            }

            // 仅采集数值快照，不进行存储写入；即使 B 站复用同一个 video 节点，切换保存也不会读到新集的 currentTime。
            lastActiveContext = {
                ...context,
                collectionInfo: contextCollectionInfo,
                titleInfo: contextTitleInfo,
                sampledPos: Number(context.video.currentTime),
                sampledDuration: Number(context.video.duration),
                sampledAt: now
            };
            lastVideoElement = context.video;
        };

        const onSeasonResolved = event => {
            if (!isActive()) return;
            const detail = event?.detail || {};
            const episodeKey = String(detail.episodeKey || '').toLowerCase();
            const seasonId = Number(detail.seasonId) || 0;
            if (!RecordKey.isEpisodeKey(episodeKey) || seasonId < 1000) return;
            const active = lastActiveContext;
            if (!active || active.episodeKey !== episodeKey || !active.video?.paused) return;
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed || parsed.key !== episodeKey) return;
            const freshContext = getCurrentContext();
            if (!freshContext || freshContext.episodeKey !== episodeKey) return;
            // 事件到达时 URL 仍指向同一集，使用新鲜季 ID 和播放器状态重试此前失败的暂停保存。
            freshContext.seasonId = seasonId;
            freshContext.seasonKey = `ss${seasonId}`;
            savePlaybackCheckpoint(freshContext, 'pause');
        };
        window.addEventListener('bvh-bangumi-season-resolved', onSeasonResolved);

        let attachedVideo = null;
        const videoHandlers = {
            playing: () => loop(true),
            timeupdate: () => loop(),
            pause: () => {
                if (!isActive()) return;
                const context = getCurrentContext();
                if (context && context.video === attachedVideo && context.key === activeRecordKey) savePlaybackCheckpoint(context, 'pause');
            },
            ended: () => {
                if (!isActive()) return;
                const context = getCurrentContext();
                if (context && context.video === attachedVideo) savePlaybackCheckpoint(context, 'ended');
            }
        };
        const detachVideoEvents = () => {
            if (!attachedVideo) return;
            for (const [event, handler] of Object.entries(videoHandlers)) {
                attachedVideo.removeEventListener(event, handler);
            }
            attachedVideo = null;
        };
        const attachVideoEvents = () => {
            if (!isActive()) return;
            const video = getPlayableMediaElement();
            if (attachedVideo !== video) {
                if (lastActiveContext) savePlaybackCheckpoint(lastActiveContext, 'switch');
                detachVideoEvents();
                if (!video) return;
                attachedVideo = video;
                for (const [event, handler] of Object.entries(videoHandlers)) {
                    video.addEventListener(event, handler);
                }
                lastVideoElement = video;
            }
            if (!video) return;
            loop();
        };

        let mutationFrame = 0;
        let collectionRepairQueued = false;
        const observer = new MutationObserver(mutations => {
            if (!isActive()) return;
            // B 站播放器会连续改写 DOM；同一帧只处理一次，避免每个小节点变化都读播放器元数据。
            const childMutations = mutations.filter(mutation => mutation.type === 'childList');
            if (!childMutations.length) return;
            const collectionChanged = childMutations.some(mutation => {
                const target = mutation.target?.nodeType === 1 ? mutation.target : mutation.target?.parentElement;
                if (target?.closest?.('.video-pod__list, .video-pod__body')) return true;
                return [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])].some(node =>
                    node.nodeType === 1 && (node.matches?.('.video-pod') || node.querySelector?.('.video-pod'))
                );
            });
            collectionRepairQueued = collectionRepairQueued || collectionChanged;
            if (mutationFrame) return;
            mutationFrame = requestAnimationFrame(() => {
                mutationFrame = 0;
                if (!isActive()) return;
                attachVideoEvents();
                loop();
                if (collectionRepairQueued) {
                    collectionRepairQueued = false;
                    scheduleCollectionRepair(500);
                }
            });
        });
        if (document.body) observer.observe(document.body, { childList: true, subtree: true });

        recordTimer = setInterval(() => {
            if (!isActive()) return;
            attachVideoEvents();
            loop(true);
        }, CONFIG.RECORD_INTERVAL);

        const onBeforeUnload = () => {
            if (!disposed && lastActiveContext) savePlaybackCheckpoint(lastActiveContext, 'exit');
            HistoryViewIndex.flushSave();
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        // 切到后台标签页也可能直接关闭或断网，此时同样需要把合并窗口里的索引变更落盘。
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') HistoryViewIndex.flushSave();
        };
        document.addEventListener('visibilitychange', onVisibilityChange);

        const cleanup = (reason = 'switch') => {
            if (disposed) return;
            if (lastActiveContext) savePlaybackCheckpoint(lastActiveContext, reason);
            disposed = true;
            requests.abort();
            clearInterval(recordTimer);
            if (collectionRepairTimer !== null) clearTimeout(collectionRepairTimer);
            if (mutationFrame) cancelAnimationFrame(mutationFrame);
            observer.disconnect();
            detachVideoEvents();
            window.removeEventListener('bvh-bangumi-season-resolved', onSeasonResolved);
            window.removeEventListener('beforeunload', onBeforeUnload);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            lastActiveContext = null;
            lastVideoElement = null;
        };
        try {
            attachVideoEvents();
            loop();
            scheduleCollectionRepair(1600);
        } catch (error) {
            cleanup();
            throw error;
        }
        return cleanup;
    }

    // ── 直播记录器：路由变化时记一条进入直播间的快照（直播没有进度概念） ──
