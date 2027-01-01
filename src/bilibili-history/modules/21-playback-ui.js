    function buildPlaybackFloatHtml(history) {
        const snapshots = Array.isArray(history.snapshots) ? history.snapshots : [];
        const latest = snapshots.reduce((best, snap) => !best || Number(snap.ts || 0) > Number(best.ts || 0) ? snap : best, null);
        const lastWatchDate = latest?.watchTimeStr || '无记录';
        const mediaType = String(history.mediaType || '').trim();
        const collectionTitle = String(history.collectionTitle || '').trim();
        const partTitle = String(history.partTitle || history.title || '').trim();
        const partNumber = Number(history.partNumber || history.p) || 0;
        const contextTitle = collectionTitle && collectionTitle !== partTitle ? collectionTitle : '';
        const detailTitle = partTitle || (partNumber ? `第${partNumber}集` : '当前分集');
        return `
            ${mediaType ? `<div class="bvh-float-muted" style="font-size:11px;">${escapeHtml(mediaType)}</div>` : ''}
            ${contextTitle ? `<div class="bvh-float-muted" style="font-size:12px;">${escapeHtml(contextTitle)}</div>` : ''}
            <div class="bvh-float-record" style="font-size:12px;">${escapeHtml(detailTitle)}</div>
            <div class="bvh-float-accent" style="font-weight:bold;">上次进度: ${escapeHtml(history.lastProgress || '0%')}</div>
            <div class="bvh-float-accent-2" style="font-size:12px;">观看次数: ${Number(history.watchCount) || 0}</div>
            <div class="bvh-float-muted" style="font-size:12px;">UP：${escapeHtml(history.authorName || '作者未知')}</div>
            <div class="bvh-float-muted" style="font-size:12px;">上次观看：${escapeHtml(lastWatchDate)}</div>
        `;
    }

    // 根据当前真实播放地址解析悬浮窗记录。番剧必须以 ep 为单集身份，不能把 ss 的第 1 个 part 当成当前集。
    // 【模块 M28 · 界面层：解析当前播放视频对应的本地历史】
    // 根据当前 URL 解析结果，从统一存储中找到普通视频、合集分集或番剧分集的正确记录。
    // 重点是让悬浮窗读取身份与写入身份保持一致，避免因 ep/ss、BV 分 P 或合集键格式不同而误报无记录。
    function resolvePlaybackHistory(parsed) {
        if (!parsed) return null;
        const p = Math.max(1, Number(parsed.p) || 1);
        const asPlaybackRecord = (part, container = null) => {
            if (!part) return null;
            return {
                ...part,
                key: part.bv || part.key || '',
                title: part.title || part.partTitle || (Number(part.p) > 0 ? `第${Number(part.p)}集` : container?.title || ''),
                partTitle: part.title || part.partTitle || (Number(part.p) > 0 ? `第${Number(part.p)}集` : ''),
                partNumber: Number(part.p || part.partNumber || 0) || 0,
                collectionTitle: part.collectionTitle || container?.title || '',
                collectionKey: part.collectionKey || container?.collectionKey || '',
                authorName: part.authorName || container?.authorName || '',
                mediaType: part.mediaType || container?.mediaType || '视频'
            };
        };

        // ss 地址本身只代表整季，无法确定正在看的哪一集。
        // 只有选集面板明确标出当前集时，才从该集 ep 地址读取记录；并排除“预告”等其他面板。
        if (parsed.type === 'bangumi' && RecordKey.isSeasonKey(parsed.key)) {
            const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
            for (const panel of panels) {
                const heading = String(panel.querySelector('.SectionHeader_titleWrap__n0F38 h3')?.textContent || '').trim();
                if (/预告|预览|预热视频|PV/i.test(heading)) continue;
                const active = panel.querySelector(
                    '.EpisodeVirtualList_activeNumber__Sm49O, .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"], .EpisodeVirtualList_numberItem__GLWgO.active, .EpisodeVirtualList_listItem__QZXPZ.active'
                );
                const activeLink = active?.matches?.('a[href*="/bangumi/play/ep"]')
                    ? active
                    : active?.closest?.('a[href*="/bangumi/play/ep"]') || active?.querySelector?.('a[href*="/bangumi/play/ep"]');
                const epMatch = String(activeLink?.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                if (epMatch) {
                    const epKey = epMatch[1].toLowerCase();
                    return resolvePlaybackHistory({ ...parsed, key: epKey, bvid: epKey, isEpisode: true, isSeason: false });
                }
            }
            // 没有明确的当前集时不显示 ss 的浮窗，避免误把第一集记录显示成当前记录。
            return null;
        }

        const direct = RecordNormalizer.normalize(GM_getValue(parsed.key, null));
        if (parsed.type === 'bangumi' && RecordKey.isEpisodeKey(parsed.key)) {
            const wantedEp = String(parsed.key).trim().toLowerCase();

            // 悬浮窗必须实时读取当前 ep 的精确身份；不能在渲染阶段调用会按 p 回填并改写存储的 readSyncRecord。
            let exactStored = null;
            try { exactStored = RecordStore.readEpisodeExact(wantedEp); } catch (_) {}
            if (exactStored?.flat) {
                return asPlaybackRecord({
                    ...exactStored.flat,
                    key: wantedEp,
                    title: exactStored.flat.title || exactStored.part?.title || '',
                    collectionTitle: exactStored.container?.title || exactStored.container?.collectionTitle || '',
                    collectionKey: exactStored.container?.collectionKey || exactStored.flat.collectionKey || exactStored.seasonKey || ''
                }, exactStored.container || null);
            }

            // 兼容仅保存在 ep 顶层键中的旧扁平记录，不把 ss 或 p 序号猜成当前 ep。
            if (direct && direct.type !== 'collection' && (
                Number(direct.watchCount) > 0 || Number(direct.lastTs) > 0 ||
                (Array.isArray(direct.snapshots) && direct.snapshots.length > 0) ||
                direct.officialHistorySeen === true || direct.hasReachedWatchThreshold === true
            )) {
                return asPlaybackRecord({ ...direct, key: wantedEp });
            }
            return null;
        }
        if (direct && direct.type === 'collection') {
            const exact = direct.parts.find(part => Number(part.p) === p);
            if (exact) return asPlaybackRecord(exact, direct);
        } else if (direct) {
            return direct;
        }

        if (parsed.type === 'video' && parsed.bvid) {
            const base = RecordNormalizer.normalize(GM_getValue(parsed.bvid, null));
            if (base && base.type === 'collection') {
                const exact = base.parts.find(part => Number(part.p) === p && (!part.bv || String(part.bv).split('?')[0].toUpperCase() === parsed.bvid.toUpperCase()));
                if (exact) return asPlaybackRecord(exact, base);
            }

            // 跨BV合集的存储键可能是标题或合集标识，不能用 BV 正则反推出容器键。
            // 逐个检查容器的真实分集元数据，先匹配 BV+p，再在该 BV 只有一项时降级匹配 BV。
            for (const key of GM_listValues()) {
                if (!RecordKey.isRecordKey(key) || key === parsed.bvid) continue;
                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                if (!rec || rec.type !== 'collection') continue;
                const matching = rec.parts.filter(part => String(part.bv || '').trim().split('?')[0].toUpperCase() === String(parsed.bvid).toUpperCase());
                const exact = matching.find(part => Number(part.p) === p);
                if (exact) return asPlaybackRecord(exact, rec);
                if (matching.length === 1) return asPlaybackRecord(matching[0], rec);
            }
        }
        return null;
    }

    // 根据视口和锚点位置自动安排播放页历史面板；空间不足时压缩面板高度，由列表内部滚动。
    function autoPositionPlaybackPanel(panel, anchor) {
        if (!panel?.isConnected || panel.style.display === 'none' || !panel.style.display) return;
        // 用户拖动或调整过尺寸后保留用户位置，避免列表 MutationObserver/浮窗 ResizeObserver 再把面板推回左侧。
        if (panel.dataset.bvhUserPositioned === 'true') return;
        const margin = 8;
        const gap = 12;
        const viewportW = Math.max(1, window.innerWidth);
        const viewportH = Math.max(1, window.innerHeight);
        const maxWidth = Math.max(220, Math.min(480, viewportW - margin * 2));
        const desiredHeight = Math.max(160, Math.min(460, viewportH - margin * 2));
        const anchorRect = anchor?.getBoundingClientRect();
        const candidates = [];
        const blockers = [...document.querySelectorAll('[role="dialog"], .bpx-player-dialog, .bpx-player-popup, .bpx-player-toast-wrap')]
            .filter(el => el !== panel && !panel.contains(el) && !el.contains(panel))
            .map(el => {
                const style = getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
                    && rect.width > 0 && rect.height > 0 ? rect : null;
            }).filter(Boolean);

        // 左右位置可使用完整视口高度；上下位置受锚点与视口边缘之间的实际空间限制。
        if (anchorRect) {
            const rightSpace = viewportW - margin - (anchorRect.right + gap);
            const leftSpace = anchorRect.left - gap - margin;
            const aboveSpace = anchorRect.top - gap - margin;
            const belowSpace = viewportH - margin - (anchorRect.bottom + gap);
            if (rightSpace >= 220) candidates.push({ side: 'right', left: anchorRect.right + gap, top: margin, width: Math.min(maxWidth, rightSpace), maxHeight: viewportH - margin * 2, availableArea: rightSpace * (viewportH - margin * 2) });
            if (leftSpace >= 220) candidates.push({ side: 'left', left: anchorRect.left - gap - Math.min(maxWidth, leftSpace), top: margin, width: Math.min(maxWidth, leftSpace), maxHeight: viewportH - margin * 2, availableArea: leftSpace * (viewportH - margin * 2) });
            if (aboveSpace >= 160) candidates.push({ side: 'above', left: anchorRect.left, top: margin, width: maxWidth, maxHeight: aboveSpace, availableArea: maxWidth * aboveSpace });
            if (belowSpace >= 160) candidates.push({ side: 'below', left: anchorRect.left, top: anchorRect.bottom + gap, width: maxWidth, maxHeight: belowSpace, availableArea: maxWidth * belowSpace });
        }

        // 锚点周围没有足够空间时，回退到视口四角，避免面板被固定在狭小缝隙里。
        candidates.push(
            { side: 'top-left', left: margin, top: margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) },
            { side: 'top-right', left: viewportW - maxWidth - margin, top: margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) },
            { side: 'bottom-left', left: margin, top: viewportH - desiredHeight - margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) },
            { side: 'bottom-right', left: viewportW - maxWidth - margin, top: viewportH - desiredHeight - margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) }
        );

        const scoreCandidate = candidate => {
            const width = Math.max(220, Math.min(maxWidth, candidate.width));
            const availableHeight = Math.max(120, Math.min(viewportH - margin * 2, candidate.maxHeight));
            const height = Math.min(desiredHeight, availableHeight);
            const left = Math.max(margin, Math.min(viewportW - width - margin, candidate.left));
            const top = Math.max(margin, Math.min(viewportH - height - margin, candidate.top));
            const overlap = anchorRect
                ? Math.max(0, Math.min(left + width, anchorRect.right) - Math.max(left, anchorRect.left))
                    * Math.max(0, Math.min(top + height, anchorRect.bottom) - Math.max(top, anchorRect.top))
                : 0;
            const blockerOverlap = blockers.reduce((area, rect) => area
                + Math.max(0, Math.min(left + width, rect.right) - Math.max(left, rect.left))
                * Math.max(0, Math.min(top + height, rect.bottom) - Math.max(top, rect.top)), 0);
            const fitsDesiredHeight = availableHeight >= desiredHeight;
            const fitsDesiredWidth = width >= maxWidth - 1;
            const clipped = Math.max(0, desiredHeight - height);
            const score = (fitsDesiredHeight ? 1000000 : 0)
                + (fitsDesiredWidth ? 100000 : width * 100)
                + height * width
                - overlap * 20
                - blockerOverlap * 40
                - clipped * 1000;
            return { ...candidate, left, top, width, height, maxHeight: availableHeight, overlap, blockerOverlap, score };
        };
        const best = candidates.map(scoreCandidate).sort((a, b) => b.score - a.score)[0];
        if (!best) return;

        // 列表承担滚动，外层面板按候选位置的可用高度收缩；下次内容/视口变化时再重新计算。
        panel.style.width = `${best.width}px`;
        panel.style.height = `${best.height}px`;
        panel.style.maxHeight = `${best.maxHeight}px`;
        panel.style.left = `${best.left}px`;
        panel.style.top = `${best.top}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        panel.style.transition = 'left .32s cubic-bezier(.22,1,.36,1), top .32s cubic-bezier(.22,1,.36,1), width .25s ease, height .25s ease, max-height .25s ease';
    }

    // ── 播放页 UI：左下角悬浮窗（单击续播 / 右键菜单 / 历史面板） ──
    // 【模块 M29 · 界面层：播放页面悬浮窗 UI】
    // 负责在播放页面初始化、更新和显示历史悬浮窗，并把当前视频的历史查询结果交给内容构建函数。
    // UI 的显示状态与数据是否存在必须分开判断，不能用某次 DOM 文本状态替代存储查询结果。
    const PlaybackUI = {
        // 创建或更新播放页浮窗和相关菜单、历史面板，并绑定操作事件。
        render() {
            if (!window.location.href.includes('/video/') && !window.location.href.includes('/bangumi/play/')) return;
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed) return;
            const key = parsed.key;

            // 历史读取与 UI 创建解耦：旧数据读取异常时也必须先保留悬浮窗入口，不能让 render 整体中断。
            let history = null;
            try {
                history = resolvePlaybackHistory(parsed);
            } catch (error) {
                console.warn(`${TAG} [播放悬浮窗] 读取历史失败，先显示悬浮窗入口：${key}`, error);
            }

            const existingFloat = document.getElementById('bvh-status-float');
            if (existingFloat) {
                existingFloat.dataset.recordKey = key;
                existingFloat.dataset.hasRecord = history ? 'true' : 'false';
                existingFloat.innerHTML = history
                    ? buildPlaybackFloatHtml(history)
                    : `
                        <div class="bvh-float-accent" style="font-weight:bold;">当前视频暂无本地记录</div>
                        <div class="bvh-float-muted" style="font-size:12px;">${escapeHtml(key)}</div>
                    `;
                requestAnimationFrame(() => autoPositionPlaybackPanel(
                    document.getElementById('bvh-history-panel'), existingFloat
                ));
                return;
            }

            const menuPanel = document.createElement('div');
            menuPanel.id = 'bvh-menu-panel';
            const usedByte = ByteTool.calcStorageSize();
            const usedStr = ByteTool.format(usedByte);
            const freeStr = ByteTool.format(CONFIG.STORAGE_MAX_BYTE - usedByte);
            const recordCount = ByteTool._cache.recordCount;
            const warnHtml = usedByte > CONFIG.STORAGE_WARN_THRESHOLD ? `<div class="bvh-warn-text">⚠️ 存储快满</div>` : '';
            menuPanel.innerHTML = `
                <div class="bvh-playback-menu-head" title="按住这里可拖动面板"><strong>当前视频</strong><span class="bvh-menu-drag-hint">⠿ 拖动</span></div>
                <div class="bvh-playback-storage">
                    <div class="bvh-storage-info">${escapeHtml(ByteTool.storageSummary({ usedStr, freeStr, recordCount }))}</div>
                    <div class="bvh-storage-meter"><i style="width:${Math.min(100, usedByte / Math.max(1, CONFIG.STORAGE_MAX_BYTE) * 100)}%"></i></div>
                    ${warnHtml}
                </div>
                <div class="bvh-playback-actions">
                    <button id="bvh-show-history">查看本地历史</button>
                    <button id="bvh-del-current">删除本条记录</button>
                </div>
            `;
            document.body.appendChild(menuPanel);
            // 播放页精简菜单只允许从标题栏拖动，避免点击按钮时误触拖拽。
            makeDraggable(menuPanel, menuPanel.querySelector('.bvh-playback-menu-head'), {
                preventDefault: true,
                easing: 0.24,
                animateOnEnd: true,
                suppressClickAfterDrag: true
            });

            const historyPanel = document.createElement('div');
            historyPanel.id = 'bvh-history-panel';
            historyPanel.innerHTML = `
                <div class="bvh-playback-history-dragbar"><strong>本地观看历史</strong></div>
                <button id="bvh-history-close" type="button" title="关闭历史记录" aria-label="关闭历史记录">×</button>
                <div class="bvh-search-row">
                    <input id="bvh-history-search" placeholder="搜索标题、作者、BV号或条件…" aria-label="搜索本地观看历史">
                    <button class="bvh-search-help-btn" type="button" aria-label="查看搜索规则" aria-expanded="false">!</button>
                    <button id="bvh-history-sort" type="button" aria-label="切换列表排序方式" style="flex:0 0 auto;font-size:12px;padding:2px 8px;cursor:pointer;">按次数排序</button>
                        <div class="bvh-search-help" hidden><div class="bvh-search-help-head"><span>搜索规则</span><button type="button" aria-label="关闭搜索说明">×</button></div><section class="bvh-search-help-section"><strong>关键词</strong><p>标题、作者、BV号、标签、分集都可搜；空格分隔的关键词需全部命中。</p></section><section class="bvh-search-help-section"><strong>标签与分区</strong><p>标签 汽车 —— 标签含该词即命中，多个词任一命中；分区 183 —— 分区编号相等即命中，未补全分区的记录不命中。均用空格，不写冒号。</p></section><section class="bvh-search-help-section"><strong>次数与进度</strong><p>次数 3、次数 大于 3、总观看 至少 10、进度 大于 50。比较词可写 大于/小于/至少/至多/等于/不等于，也可写 &gt;、&lt;、&gt;=、&lt;=。</p></section><section class="bvh-search-help-section"><strong>时间与快照</strong><p>时间 2024-05，可连写多个（时间 2024 2025）；快照 45%、快照 已看完。无法识别的写法按普通关键词处理。</p></section></div>
                </div>
                <ul id="bvh-history-list"></ul>
            `;
            document.body.appendChild(historyPanel);
            const playbackSearchHelp = historyPanel.querySelector('.bvh-search-help');
            document.body.appendChild(playbackSearchHelp);
            setupPersistentResize(historyPanel, 'BVH_PANEL_SIZE_PLAYBACK_V1', { minWidth: 300, minHeight: 220, maxWidth: 760, maxHeight: 900 });
            historyPanel.addEventListener('bvh-resize-start', () => {
                historyPanel.dataset.bvhUserPositioned = 'true';
            });
            historyPanel.addEventListener('bvh-resize-end', () => {
                historyPanel.dataset.bvhUserPositioned = 'true';
                requestAnimationFrame(() => {
                    if (historyPanel.dataset.bvhRefreshPending === 'true') {
                        delete historyPanel.dataset.bvhRefreshPending;
                        const list = historyPanel.querySelector('#bvh-history-list');
                        const search = historyPanel.querySelector('#bvh-history-search');
                        if (list) HistoryListRenderer.renderInto(list, search?.value || '', 'playback', { preserveScrollTop: list.scrollTop });
                    }
                });
            });

            // 搜索规则放在输入框旁边，点“!”展开说明；点击面板其他位置时不额外干扰搜索。
            const playbackSearch = historyPanel.querySelector('#bvh-history-search');
            const renderPlaybackSearch = debounce(() => {
                HistoryListRenderer.renderInto(document.getElementById('bvh-history-list'), playbackSearch.value, 'playback');
                requestAnimationFrame(() => autoPositionPlaybackPanel(historyPanel, document.getElementById('bvh-status-float')));
            }, 120);
            playbackSearch.addEventListener('input', renderPlaybackSearch);
            // 列表顺序切换：按观看次数（默认）或按最近一次观看时间，两个面板共用同一设置。
            const playbackSortButton = historyPanel.querySelector('#bvh-history-sort');
            const syncPlaybackSortButton = () => {
                playbackSortButton.textContent = HistoryListRenderer.listSortLabel();
                playbackSortButton.title = HistoryListRenderer.listSortTitle();
            };
            syncPlaybackSortButton();
            playbackSortButton.addEventListener('click', () => {
                HistoryListRenderer.setListSortMode(HistoryListRenderer.listSortMode() === 'time' ? 'count' : 'time');
                syncPlaybackSortButton();
                const list = document.getElementById('bvh-history-list');
                if (list) HistoryListRenderer.renderInto(list, playbackSearch.value, 'playback', { preserveScrollTop: 0 });
            });
            historyPanel.querySelector('.bvh-search-help-btn').addEventListener('click', e => {
                const button = e.currentTarget;
                const help = playbackSearchHelp;
                help.hidden = !help.hidden;
                if (!help.hidden) positionSearchHelp(help, button);
                button.setAttribute('aria-expanded', String(!help.hidden));
            });
            playbackSearchHelp.querySelector('button').addEventListener('click', () => {
                playbackSearchHelp.hidden = true;
                historyPanel.querySelector('.bvh-search-help-btn').setAttribute('aria-expanded', 'false');
            });

            historyPanel.querySelector('#bvh-history-close').addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                historyPanel.style.display = 'none';
                const floatBox = document.getElementById('bvh-status-float');
                if (floatBox) {
                    const menu = document.getElementById('bvh-menu-panel');
                    const menuOpen = !!(menu && menu.style.display && menu.style.display !== 'none');
                    floatBox.dataset.bvhPanelOpen = menuOpen ? 'true' : 'false';
                    if (menuOpen) floatBox._bvhCancelDock?.();
                    else floatBox._bvhResumeDock?.(900);
                }
            });

            // 播放页搜索窗口复用历史页的 makeDraggable：标题栏直接跟手，松手不补间。
            // 仍只允许拖动窗口顶部 38px 的空白区域，搜索框、按钮和结果列表不触发拖拽。
            let playbackPanelDragging = false;
            let playbackPanelLayoutTimer = null;
            let playbackPanelJustDragged = false;
            let playbackPanelClickGuardTimer = null;
            const schedulePlaybackPanelLayout = () => {
                if (playbackPanelDragging) return;
                clearTimeout(playbackPanelLayoutTimer);
                playbackPanelLayoutTimer = setTimeout(() => {
                    if (!playbackPanelDragging) autoPositionPlaybackPanel(historyPanel, document.getElementById('bvh-status-float'));
                }, 80);
            };
            makeDraggable(historyPanel, historyPanel.querySelector('.bvh-playback-history-dragbar'), {
                preventDefault: true,
                easing: 1,
                animateOnEnd: false,
                transformDuringDrag: true,
                canStart: (e, el) => el.dataset.bvhResizeActive !== 'true',
                onStart: () => { playbackPanelDragging = true; },
                onEnd: didMove => {
                    playbackPanelDragging = false;
                    if (didMove) {
                        historyPanel.dataset.bvhUserPositioned = 'true';
                        playbackPanelJustDragged = true;
                        clearTimeout(playbackPanelClickGuardTimer);
                        playbackPanelClickGuardTimer = setTimeout(() => { playbackPanelJustDragged = false; }, 350);
                    }
                    historyPanel.style.transition = '';
                    schedulePlaybackPanelLayout();
                }
            });
            window.addEventListener('resize', schedulePlaybackPanelLayout);
            const playbackListObserver = new MutationObserver(schedulePlaybackPanelLayout);
            playbackListObserver.observe(historyPanel.querySelector('#bvh-history-list'), { childList: true, subtree: true });
            document.addEventListener('click', e => {
                if (historyPanel.contains(e.target) || playbackSearchHelp.contains(e.target) || document.getElementById('bvh-menu-panel')?.contains(e.target)) return;
                schedulePlaybackPanelLayout();
            }, true);
            document.addEventListener('keydown', schedulePlaybackPanelLayout, true);

            document.addEventListener('click', function globalClosePanels(e) {
                if (playbackPanelJustDragged) {
                    playbackPanelJustDragged = false;
                    clearTimeout(playbackPanelClickGuardTimer);
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    return;
                }
                if (e.button === 2) return;
                const menu = document.getElementById('bvh-menu-panel');
                const hist = document.getElementById('bvh-history-panel');
                const floatBox = document.getElementById('bvh-status-float');
                if (!floatBox || !menu || !hist) return;
                if (floatBox.contains(e.target) || menu.contains(e.target) || hist.contains(e.target) || playbackSearchHelp.contains(e.target)) return;
                menu.style.display = 'none';
                hist.style.display = 'none';
                floatBox.dataset.bvhPanelOpen = 'false';
                floatBox._bvhResumeDock?.(900);
            });

            {
                // 悬浮窗始终创建；无记录时显示明确提示，避免首次打开 ep 页面时因为 history=null 而完全没有入口。
                const floatBox = document.createElement('div');
                floatBox.id = 'bvh-status-float';
                floatBox.dataset.hasRecord = history ? 'true' : 'false';
                floatBox.innerHTML = history
                    ? buildPlaybackFloatHtml(history)
                    : `<div class="bvh-float-accent" style="font-weight:bold;">当前视频暂无本地记录</div><div class="bvh-float-muted" style="font-size:12px;">${escapeHtml(key)}</div>`;

                let isClick = false;
                let downX = 0, downY = 0;
                // 位移超过该阈值才算拖拽；轻微抖动不取消单击，避免点一下被误判成拖动而不续播。
                const DRAG_THRESHOLD = 4;
                floatBox.addEventListener('mousedown', e => {
                    if (e.button !== 0) return;
                    isClick = true;
                    downX = e.clientX;
                    downY = e.clientY;
                });
                floatBox.addEventListener('mousemove', e => {
                    if (!isClick) return;
                    if (Math.hypot(e.clientX - downX, e.clientY - downY) > DRAG_THRESHOLD) isClick = false;
                });
                floatBox.dataset.recordKey = key;
                floatBox.addEventListener('mouseup', e => {
                    if (e.button !== 0 || !isClick) return;
                    // 优先复用本次渲染已读到的记录。
                    let currentHistory = history;
                    if (!currentHistory) {
                        const current = RecordKey.parse(window.location.href);
                        currentHistory = current ? resolvePlaybackHistory(current) : null;
                    }
                    const video = document.querySelector('video');
                    const snaps = Array.isArray(currentHistory?.snapshots) ? currentHistory.snapshots : [];
                    const lastSnap = snaps.reduce((best, snap) => !best || Number(snap.ts || 0) > Number(best.ts || 0) ? snap : best, null);
                    if (video && lastSnap && lastSnap.pos != null && Number.isFinite(Number(lastSnap.pos))) {
                        video.currentTime = Number(lastSnap.pos);
                        video.play();
                    }
                });

                floatBox.oncontextmenu = e => {
                    e.preventDefault();
                    const panel = document.getElementById('bvh-menu-panel');
                    const hp = document.getElementById('bvh-history-panel');
                    const ub = ByteTool.calcStorageSize();
                    const us = ByteTool.format(ub);
                    const fs = ByteTool.format(CONFIG.STORAGE_MAX_BYTE - ub);
                    const recordCount = ByteTool._cache.recordCount;
                    const warn = ub > CONFIG.STORAGE_WARN_THRESHOLD ? `<div class="bvh-warn-text">⚠️ 存储快满</div>` : '';
                    panel.querySelector('.bvh-storage-info').innerText = ByteTool.storageSummary({ usedStr: us, freeStr: fs, recordCount });
                    const meterFill = panel.querySelector('.bvh-storage-meter > i');
                    if (meterFill) meterFill.style.width = `${Math.min(100, ub / Math.max(1, CONFIG.STORAGE_MAX_BYTE) * 100)}%`;
                    panel.querySelector('.bvh-warn-text')?.remove();
                    if (warn) panel.querySelector('.bvh-playback-storage')?.insertAdjacentHTML('beforeend', warn);
                    hp.style.display = 'none';
                    panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
                    syncPlaybackDockLock();
                };

                document.body.appendChild(floatBox);
                if (typeof ResizeObserver === 'function') {
                    const playbackFloatResizeObserver = new ResizeObserver(() => {
                        requestAnimationFrame(() => autoPositionPlaybackPanel(
                            document.getElementById('bvh-history-panel'), floatBox
                        ));
                    });
                    playbackFloatResizeObserver.observe(floatBox);
                }
                makeDockableFloat(floatBox);
                floatBox.classList.remove('bvh-docked', 'bvh-docked-right');
                // 播放页入口也必须锁定停靠计时；此前只有历史页入口接入了这个状态，
                // 导致播放页的 mouseleave 定时器仍会在面板打开后改写入口位置。
                const syncPlaybackDockLock = () => {
                    const hp = document.getElementById('bvh-history-panel');
                    const menu = document.getElementById('bvh-menu-panel');
                    const opened = !!((hp && hp.style.display && hp.style.display !== 'none')
                        || (menu && menu.style.display && menu.style.display !== 'none'));
                    floatBox.dataset.bvhPanelOpen = opened ? 'true' : 'false';
                    if (opened) floatBox._bvhCancelDock?.();
                    else floatBox._bvhResumeDock?.(900);
                };

                document.getElementById('bvh-show-history').onclick = () => {
                    const hp = document.getElementById('bvh-history-panel');
                    const menu = document.getElementById('bvh-menu-panel');
                    menu.style.display = 'none';
                    hp.style.display = hp.style.display !== 'none' && hp.style.display ? 'none' : 'flex';
                    syncPlaybackDockLock();
                    if (hp.style.display !== 'none') {
                        autoPositionPlaybackPanel(hp, document.getElementById('bvh-status-float'));
                        requestAnimationFrame(() => autoPositionPlaybackPanel(hp, document.getElementById('bvh-status-float')));
                    }
                    HistoryListRenderer.renderInto(document.getElementById('bvh-history-list'), document.getElementById('bvh-history-search')?.value || '', 'playback');
                    if (hp.style.display !== 'none') requestAnimationFrame(() => autoPositionPlaybackPanel(hp, document.getElementById('bvh-status-float')));
                };
                document.getElementById('bvh-del-current').onclick = StorageApi.deleteCurrentRecord;
            }
        }
    };

    // ── 官方历史页 UI：左下角入口 + 可拖拽大面板（同步/导出/导入/清理/重置按钮） ──
    // 【模块 M30 · 界面层：历史记录页面 UI】
    // 初始化历史记录页面的脚本面板，连接列表渲染、搜索、记录管理和最近快照展示。
    // 具体记录筛选与分组复用 HistoryListRenderer，存储变化时通过统一刷新机制更新视图。
