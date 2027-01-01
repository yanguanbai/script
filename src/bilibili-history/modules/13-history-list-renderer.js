    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[ch]);
    }

    // 悬停详情浮层（5.16.1）。全脚本共用一个节点：列表可能有几百条，每条各带一份浮层
    // DOM 既浪费内存也没必要，跟着鼠标所指的那条临时挂一个就行。
    // 500ms 是"确实想停下来看"的门槛——滑过列表不会触发，浮层不会一路闪。
    let itemDetailTimer = null;
    // 这个计时是给哪一条挂的。鼠标从 A 滑到 B 时，A 的 mouseleave 与 B 的 mouseenter
    // 谁先到并不固定；只有"自己这一条"的离开才该撤自己的计时，否则会把 B 刚设的计时清掉，
    // 表现就是"第一条能弹出，换到第二条再等半秒什么也不出"。
    let itemDetailTimerLi = null;
    // 封面地址 → 'ok' / 'fail'：这张图在当前会话里到底能不能出来。
    // 列表每次重画都会重新建 <img>，没有这张表就会每条都把"加载中→加载失败→撤图位"
    // 重放一遍，视觉上就是列表一直在有图/无图之间跳。只活在内存里，刷新即重置。
    const coverStatusCache = new Map();
    // 索引未就绪时为 true：这时"最近快照"的 pic 还借不到（pic 挂在 itemsByKey 上），
    // 但版式必须先按"有图"排出来 —— 否则索引好了重画一次就从紧凑行变成多行，行高跳变。
    // 所以这段窗口里输出的是"待定图位"（占位扫光、不发请求），重画时只换 src 不换版式。
    let indexPendingCovers = false;
    const COVER_STATUS_CACHE_MAX = 4000;
    function rememberCoverStatus(url, status) {
        // 统一按规范化后的地址做 key：渲染侧查表用的是 normalizeCoverUrl 的结果，
        // 记录侧若存原始地址（有的带 @尺寸、有的不带）就会对不上，导致失败结论命中不了、反复重试。
        const key = normalizeCoverUrl(url) || url;
        if (!key) return;
        if (coverStatusCache.size >= COVER_STATUS_CACHE_MAX) coverStatusCache.clear();
        coverStatusCache.set(key, status);
    }

    // ── 封面网络探测（5.16.17 / 5.16.18）──
    // 先确认能不能连上 B 站图床，再决定列表按"有图"还是"无图"画。
    // 5.16.17：没确认之前先把列表画成无图、探测完再整体重画成有图，
    //          于是每次翻页/刷新都"先无图、后有图"闪一下。
    // 5.16.18：结论落 GM 并改为"没确认断网就按有图排版"——图位先出骨架占位（不带 src，
    //          不发请求），探测出能连才补 src；只有明确判定断网才输出无图排版。
    //          这样首帧就是有图排版，翻页重画不再来回跳。
    let coverNetworkState = 'unknown'; // unknown | online | offline
    let coverNetworkCheckedAt = 0;
    let coverNetworkProbe = null;
    const COVER_NET_RETRY_MS = 60000;
    // offline 结论的保鲜期：网络随时可能恢复，超过这个时长就重新探。
    const COVER_NET_TTL_MS = 10 * 60 * 1000;
    const COVER_PROBE_URL = 'https://i0.hdslb.com/favicon.ico';

    // 启动时接上次的结论：只认"明确断网且还在保鲜期内"，其余一律当未知按有图排版——
    // 宁可多一次占位，也不要每次都先画无图。
    (function restoreCoverNetworkState() {
        try {
            const saved = GM_getValue(COVER_NET_KEY, null);
            if (!saved || saved.state !== 'offline') return;
            const at = Number(saved.at) || 0;
            if (at > 0 && Date.now() - at < COVER_NET_TTL_MS) {
                coverNetworkState = 'offline';
                coverNetworkCheckedAt = at;
            }
        } catch (_) { /* 忽略 */ }
    })();

    function persistCoverNetworkState() {
        try { GM_setValue(COVER_NET_KEY, { state: coverNetworkState, at: coverNetworkCheckedAt }); } catch (_) { /* 忽略 */ }
    }

    function coverNetworkStale() {
        return coverNetworkState !== 'offline' || (Date.now() - coverNetworkCheckedAt) > COVER_NET_RETRY_MS;
    }

    // 返回 Promise<'online' | 'offline'>。用 no-cors 的 fetch：跨域读不到内容，但网络层通不通是准的；
    // navigator.onLine 为 false 时直接判定离线，省一次等待。
    function probeCoverNetwork() {
        if (coverNetworkState === 'online') return Promise.resolve('online');
        if (coverNetworkState === 'offline' && !coverNetworkStale()) return Promise.resolve('offline');
        if (coverNetworkProbe) return coverNetworkProbe;
        const settle = state => {
            coverNetworkState = state;
            coverNetworkCheckedAt = Date.now();
            coverNetworkProbe = null;
            persistCoverNetworkState();
            return state;
        };
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(settle('offline'));
        if (typeof fetch !== 'function') return Promise.resolve(settle('offline'));
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = setTimeout(() => { try { controller?.abort(); } catch (_) { /* 忽略 */ } }, 3000);
        coverNetworkProbe = fetch(COVER_PROBE_URL, {
            method: 'HEAD', mode: 'no-cors', cache: 'no-store',
            signal: controller ? controller.signal : undefined
        }).then(() => 'online', () => 'offline')
            .then(state => { clearTimeout(timer); return settle(state); });
        return coverNetworkProbe;
    }

    // 封面的「看到才加载」（6.0.0）：图位在渲染时就摆好（几何固定、带 data-src），
    // 但一个字节都不请求；只有它真的滚进可视区附近，才换上 src 去取。
    // 之前是一开面板就把整页几百张图全推出去，既卡又多占图床限流配额。
    let coverLazyObserver = null;
    const coverLazySeen = new WeakSet();

    function ensureCoverLazyObserver() {
        if (coverLazyObserver) return coverLazyObserver;
        if (typeof IntersectionObserver !== 'function') return null;
        coverLazyObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                coverLazyObserver.unobserve(entry.target);
                HistoryListRenderer._loadCover(entry.target);
            });
        }, { root: null, rootMargin: '240px 0px', threshold: 0 });
        return coverLazyObserver;
    }

    // 给列表里还没开始取图的图位挂上观察器。反复调用无副作用（WeakSet 去重）。
    function observeCovers(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        const observer = ensureCoverLazyObserver();
        root.querySelectorAll('img.bvh-cover[data-src]').forEach(img => {
            if (coverLazySeen.has(img)) return;
            coverLazySeen.add(img);
            if (observer) observer.observe(img);
            else HistoryListRenderer._loadCover(img);
        });
    }

    // 探测出"能连"之后：不再整页补 src（那正是全量请求的来源），
    // 只把已有图位纳入观察，谁进可视区谁取图。
    function upgradeDeferredCovers(root) {
        observeCovers(root);
    }


    let itemDetailHideTimer = null;
    let itemDetailNode = null;
    let itemDetailLi = null;
    // 浮层可被"钉住"（点组头打开）：钉住后鼠标移开不自动收起，只能点浮层外或再点组头关闭。
    let itemDetailPinned = false;
    let itemDetailOutsideHandler = null;
    // 列表任意一层容器滚动都会让浮层跟条目脱开，收到滚动就直接收起（scroll 不冒泡，走捕获）。
    // 但浮层自己是可以滚的：里面的 scroll 不算"条目移开了"，否则往里一滚浮层就自己关掉。
    function hideItemDetailOnShift(event) {
        const node = itemDetailNode;
        if (node && event && event.target && (event.target === node || node.contains(event.target))) return;
        HistoryListRenderer._hideItemDetail();
    }

    const HistoryListRenderer = {
        _states: new WeakMap(),
        _storageUpdateScheduled: false,
        _expandedGroups: new Set(),
        _groupSortMode: 'watch', // 'watch' = 按观看时间；'collection' = 按合集原始顺序


        // 存储统计会遍历并序列化全部 GM 数据，不能放在最近快照首屏的同步路径上。
        // 延后到首屏绘制之后更新，并用较长缓存窗口避免每次输入搜索都重复扫描。
        _scheduleStorageLabelUpdate() {
            const label = document.getElementById('bvh-hp-storage');
            if (!label || this._storageUpdateScheduled) return;
            this._storageUpdateScheduled = true;
            setTimeout(() => {
                this._storageUpdateScheduled = false;
                if (!label.isConnected) return;
                const info = ByteTool.getStorageInfo();
                label.textContent = ByteTool.storageSummary(info);
            }, 300);
        },
        // 开发者模式专用：把整条记录摊成 JSON，改完整条覆盖。只有 DevMode 打开时才会被右键菜单调用。
        // 读写都走现有通道：热层用 RecordStore/StorageRouter，冷库用多库合并读 + updateMergedRecord 覆盖。
        async _openDevEditDialog(containerKey, coldDatabaseIds = []) {
            const key = String(containerKey || '');
            if (!key) return;
            const dbIds = [...new Set((Array.isArray(coldDatabaseIds) ? coldDatabaseIds : [coldDatabaseIds]).filter(Boolean))];
            let data = null;
            let sourceLabel = '热层';
            try {
                if (dbIds.length) {
                    sourceLabel = `冷库 · ${dbIds.length} 个库合并读取`;
                    for (const id of dbIds) {
                        const row = await ColdArchiveStore.getRecord(id, key);
                        if (row?.data) data = data ? StorageRouter._mergeRecords(key, data, row.data) : row.data;
                    }
                } else {
                    data = StorageRouter.getValue(key, null);
                    if (!data) {
                        const episode = RecordKey.isEpisodeKey(key) ? RecordStore.readEpisodeExact(key) : null;
                        data = episode?.container || null;
                    }
                }
            } catch (error) {
                alert(`读取本地记录失败：${error.message}`);
                return;
            }
            if (!data) {
                alert('这条记录已不存在。');
                refreshOpenHistoryLists();
                return;
            }
            const original = RecordNormalizer.normalize(data) || data;
            const overlay = document.createElement('div');
            overlay.id = 'bvh-dev-edit-dialog';
            overlay.className = 'bvh-record-dialog-overlay';
            overlay.innerHTML = `
                <section class="bvh-record-dialog bvh-dev-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="bvh-dev-edit-title">
                    <div class="bvh-record-dialog-title" id="bvh-dev-edit-title">☠ 开发者 · 写回原始数据</div>
                    <div class="bvh-record-dialog-desc">${this._escapeHtml(key)}（${this._escapeHtml(sourceLabel)}）。保存会<b>整条覆盖</b>这份记录：不合并、不校验业务含义，仅检查能不能解析成 JSON 与结构类型是否被改掉。</div>
                    <div class="bvh-dev-edit-note">⚠ 写回前会自动留一份原值（最近 10 份）；改坏了到 设置 → 开发者模式 → 撤销最近一次写回 还原。</div>
                    <textarea class="bvh-dev-edit-json" spellcheck="false"></textarea>
                    <div class="bvh-dev-edit-hint" aria-live="polite"></div>
                    <div class="bvh-record-dialog-actions">
                        <button type="button" class="bvh-record-dialog-btn" data-action="reset">恢复原值</button>
                        <button type="button" class="bvh-record-dialog-btn" data-action="cancel">取消</button>
                        <button type="button" class="bvh-record-dialog-btn is-danger" data-action="save">☠ 保存并覆盖</button>
                    </div>
                </section>`;
            document.body.appendChild(overlay);
            const textarea = overlay.querySelector('.bvh-dev-edit-json');
            const hint = overlay.querySelector('.bvh-dev-edit-hint');
            const renderText = value => { textarea.value = JSON.stringify(value, null, 2); };
            renderText(original);
            const closeDialog = () => {
                overlay.remove();
                document.removeEventListener('keydown', onEscape, true);
            };
            const onEscape = e => { if (e.key === 'Escape') closeDialog(); };
            overlay.addEventListener('click', e => { if (e.target === overlay) closeDialog(); });
            overlay.querySelector('[data-action="cancel"]').addEventListener('click', closeDialog);
            overlay.querySelector('[data-action="reset"]').addEventListener('click', () => {
                renderText(original);
                hint.textContent = '已恢复为读取到的原值（尚未保存）。';
            });
            overlay.querySelector('[data-action="save"]').addEventListener('click', async () => {
                let parsed;
                try {
                    parsed = JSON.parse(textarea.value);
                } catch (error) {
                    hint.textContent = `JSON 解析失败：${error.message}`;
                    return;
                }
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    hint.textContent = '顶层必须是一个 JSON 对象。';
                    return;
                }
                if ((parsed.type === 'collection') !== (original.type === 'collection')) {
                    hint.textContent = '结构类型不能改：合集容器与普通记录不能互相顶替。';
                    return;
                }
                // 键就是这条记录的身份：写回时按打开窗口时的键落盘，所以强制对齐，避免改键后索引对不上。
                parsed.key = key;
                // 原值留档先落盘，写回失败也还能撤销。
                DevMode.pushBackup({ key, coldDatabaseIds: dbIds.slice(), data: JSON.parse(JSON.stringify(original)) });
                hint.textContent = '正在写回…';
                try {
                    if (dbIds.length) {
                        await ColdArchiveStore.updateMergedRecord(dbIds, key, () => parsed);
                    } else {
                        const normalized = RecordNormalizer.normalize(parsed);
                        if (!normalized) {
                            hint.textContent = '这个对象不像一条观看记录（缺少可识别字段），已中止。';
                            return;
                        }
                        await RecordStore.setCommitted(key, normalized);
                    }
                    closeDialog();
                    refreshOpenHistoryLists(true);
                } catch (error) {
                    hint.textContent = `写回失败：${error.message}`;
                    reportError('E5004', `开发者写回失败：${key}｜${error?.message || String(error)}`, { where: 'devEdit', silent: true });
                }
            });
            document.addEventListener('keydown', onEscape, true);
            requestAnimationFrame(() => textarea.focus());
        },

        // 在查询结果上右键，使用与脚本其他面板一致的粉色玻璃拟态菜单。
        _bindRecordContextMenu(li, key, collectionContext = null, coldDatabaseId = '', resumeSecond = null) {
            const coldDatabaseIds = [...new Set((Array.isArray(coldDatabaseId) ? coldDatabaseId : [coldDatabaseId]).filter(Boolean))];
            li.addEventListener('contextmenu', event => {
                if (!RecordKey.isRecordKey(key)) return;
                event.preventDefault();
                event.stopPropagation();
                document.getElementById('bvh-record-context-menu')?.remove();
                document.getElementById('bvh-record-count-dialog')?.remove();

                const menu = document.createElement('div');
                menu.id = 'bvh-record-context-menu';
                menu.className = 'bvh-record-context-menu';
                menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - 210))}px`;
                menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - 170))}px`;

                const title = document.createElement('div');
                title.className = 'bvh-record-context-title';
                title.textContent = '记录操作';
                menu.appendChild(title);

                const closeMenu = () => {
                    menu.remove();
                    document.removeEventListener('pointerdown', closeOutside, true);
                    document.removeEventListener('keydown', closeEscape, true);
                };
                const closeOutside = e => {
                    if (!menu.contains(e.target)) closeMenu();
                };
                const closeEscape = e => { if (e.key === 'Escape') closeMenu(); };
                const makeButton = (label, action, danger = false) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = `bvh-record-context-action${danger ? ' is-danger' : ''}`;
                    button.textContent = label;
                    button.addEventListener('click', () => { closeMenu(); action(); });
                    menu.appendChild(button);
                };
                // 默认点击是续播；想从头看就走这一项，免得被强制跳转。
                if (Number(resumeSecond) > 0) {
                    makeButton('从头播放', () => {
                        const url = RecordKey.buildUrl(key);
                        if (url) window.open(url, '_blank');
                    });
                }
                makeButton('调整观看次数', async () => {
                    let rec;
                    if (coldDatabaseIds.length) {
                        try {
                            let data = null;
                            for (const id of coldDatabaseIds) {
                                const row = await ColdArchiveStore.getRecord(id, collectionContext?.containerKey || key);
                                if (row?.data) data = data ? StorageRouter._mergeRecords(collectionContext?.containerKey || key, data, row.data) : row.data;
                            }
                            rec = collectionContext?.containerKey
                                ? RecordStore.findCollectionPart(data, collectionContext.partKey || key, collectionContext.partNumber)
                                : data;
                        } catch (error) {
                            alert(`读取冷库记录失败：${error.message}`);
                            return;
                        }
                    } else {
                        const collectionPart = collectionContext?.containerKey
                            ? RecordStore.readCollectionPart(collectionContext.containerKey, collectionContext.partKey || key, collectionContext.partNumber)
                            : null;
                        const episode = !collectionContext?.containerKey && RecordKey.isEpisodeKey(key) ? RecordStore.readEpisodeExact(key) : null;
                        rec = collectionContext?.containerKey ? collectionPart?.part : (episode?.flat || RecordNormalizer.normalize(GM_getValue(key)));
                    }
                    if (!rec) {
                        alert('这条观看记录已不存在。');
                        refreshOpenHistoryLists();
                        return;
                    }
                    const overlay = document.createElement('div');
                    overlay.id = 'bvh-record-count-dialog';
                    overlay.className = 'bvh-record-dialog-overlay';
                    overlay.innerHTML = `<section class="bvh-record-dialog" role="dialog" aria-modal="true" aria-labelledby="bvh-record-dialog-title"><div class="bvh-record-dialog-title" id="bvh-record-dialog-title">调整观看次数</div><div class="bvh-record-dialog-desc">修改次数会保留该视频的快照、标题、作者和进度信息。</div><label class="bvh-record-count-label" for="bvh-record-count-input">观看次数（0–10000）</label><input id="bvh-record-count-input" class="bvh-record-count-input" type="number" min="0" max="10000" step="1" value="${Math.max(0, Math.floor(Number(rec.watchCount) || 0))}"><div class="bvh-record-dialog-actions"><button type="button" class="bvh-record-dialog-btn" data-action="cancel">取消</button><button type="button" class="bvh-record-dialog-btn is-primary" data-action="save">保存</button></div></section>`;
                    document.body.appendChild(overlay);
                    recordDialogWheelLocked = true;
                    if (recordDialogWheelUnlockTimer) { clearTimeout(recordDialogWheelUnlockTimer); recordDialogWheelUnlockTimer = null; }
                    const input = overlay.querySelector('#bvh-record-count-input');
                    const closeDialog = () => {
                        overlay.remove();
                        if (recordDialogWheelUnlockTimer) clearTimeout(recordDialogWheelUnlockTimer);
                        recordDialogWheelUnlockTimer = setTimeout(() => { recordDialogWheelLocked = false; recordDialogWheelUnlockTimer = null; }, 200);
                        document.removeEventListener('keydown', dialogEscape, true);
                    };
                    const dialogEscape = e => { if (e.key === 'Escape') closeDialog(); };
                    overlay.addEventListener('click', e => { if (e.target === overlay) closeDialog(); });
                    overlay.querySelector('[data-action="cancel"]').addEventListener('click', closeDialog);
                    const save = () => {
                        const raw = input.value.trim();
                        if (!/^\d+$/.test(raw) || Number(raw) > 10000) { input.setCustomValidity('请输入 0 到 10000 之间的整数。'); input.reportValidity(); return; }
                        closeDialog();
                        if (!coldDatabaseIds.length) { StorageApi.setWatchCount(key, Number(raw), collectionContext); return; }
                        const coldKey = collectionContext?.containerKey || key;
                        ColdArchiveStore.updateMergedRecord(coldDatabaseIds, coldKey, data => {
                            const target = collectionContext?.containerKey ? RecordStore.findCollectionPart(data, collectionContext.partKey || key, collectionContext.partNumber) : data;
                            if (!target) return null;
                            target.watchCount = Number(raw);
                            return data;
                        }).then(changed => { if (!changed) alert('冷库记录已不存在，或没有完成修改。'); refreshOpenHistoryLists(true); })
                            .catch(error => alert(`冷库记录修改失败：${error.message}`));
                    };
                    overlay.querySelector('[data-action="save"]').addEventListener('click', save);
                    input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
                    input.addEventListener('input', () => input.setCustomValidity(''));
                    document.addEventListener('keydown', dialogEscape, true);
                    requestAnimationFrame(() => { input.focus(); input.select(); });
                });
                if (DevMode.isOn()) {
                    makeButton('☠ 开发者：写回原始数据', () => {
                        this._openDevEditDialog(collectionContext?.containerKey || key, coldDatabaseIds);
                    }, true);
                }
                makeButton('删除整条记录', () => {
                    if (!coldDatabaseIds.length) return StorageApi.deleteSingleRecord(key);
                    if (!confirm(`⚠ 确定删除这条归档记录？\n${key}\n\n删除后无法恢复。`)) return;
                    const coldKey = collectionContext?.containerKey || key;
                    const update = collectionContext?.containerKey ? data => {
                        const target = RecordStore.findCollectionPart(data, collectionContext.partKey || key, collectionContext.partNumber);
                        if (!target) return data;
                        data.parts = data.parts.filter(part => part !== target);
                        return data.parts.length || data.legacyAggregate ? data : null;
                    } : null;
                    if (update) {
                        ColdArchiveStore.updateMergedRecord(coldDatabaseIds, coldKey, data => update(data))
                            .then(changed => { if (!changed) alert('冷库记录已不存在。'); refreshOpenHistoryLists(true); })
                            .catch(error => alert(`删除冷库记录失败：${error.message}`));
                        return;
                    }
                    ColdArchiveStore.deleteMergedRecord(coldDatabaseIds, coldKey)
                        .then(changed => { if (!changed) alert('冷库记录已不存在。'); refreshOpenHistoryLists(true); })
                        .catch(error => alert(`删除冷库记录失败：${error.message}`));
                }, true);
                document.body.appendChild(menu);
                setTimeout(() => {
                    document.addEventListener('pointerdown', closeOutside, true);
                    document.addEventListener('keydown', closeEscape, true);
                }, 0);
            });
        },

        // 分批推进列表任务。与旧版的关键差别：旧版只把【建 DOM】分批，
        // tasks 在进入本函数前已经全量筛选完毕；现在任务源是一个可暂停的取数器，
        // 每帧同时受两个预算约束 —— 最多推进多少条筛选、最多插入多少节点，
        // 因此搜索时的数据整理也是分批的。
        // generation 令牌：新搜索（或任何一次重新渲染）会让旧任务立即停止，
        // 旧搜索剩下没扫完的记录不会被继续处理，结果也不会混进新列表。
        renderTasks(listDom, tasks, options = {}) {
            listDom._bvhRendering = true;
            // 分批渲染（5.16.17）：先画一屏多一点就停手，剩下的等用户滚到底再续。
            // 上万条一次性铺成 DOM 会把内存吃穿（每张封面解码后都是真位图，光图就几百 MB），
            // 所以"翻到才画、画了才有图"是这里的基本节奏。
            if (listDom._bvhMoreObserver) { listDom._bvhMoreObserver.disconnect(); listDom._bvhMoreObserver = null; }
            listDom._bvhResume = null;
            // 释放渲染锁，并把排队的最新一次请求补画出来（滚动位置按当前实际位置保住）。
            const release = () => {
                listDom._bvhRendering = false;
                if (listDom._bvhMoreObserver) { listDom._bvhMoreObserver.disconnect(); listDom._bvhMoreObserver = null; }
                const pending = listDom._bvhPendingRender;
                listDom._bvhPendingRender = null;
                if (!pending) return;
                const nextOptions = pending.args[3];
                nextOptions.preserveScrollTop = listDom.scrollTop;
                try {
                    this.renderInto(...pending.args);
                } catch (err) {
                    console.warn('[Bilibili History] 补画历史列表失败：', err);
                }
            };
            let state = this._states.get(listDom);
            if (!state) {
                state = { generation: 0 };
                this._states.set(listDom, state);
            }
            state.generation++;
            const generation = state.generation;

            // 任务源：数组（快照区那几条固定任务）或取数器（全部记录的流式筛选）
            const next = Array.isArray(tasks)
                ? (() => {
                    let i = 0;
                    return () => (i < tasks.length ? tasks[i++] : null);
                })()
                : tasks;

            // preserveScrollTop：渲染期间用遮罩挡住"列表清空后滚动条归零"的过程，
            // 渲染完成后先滚回目标位置、再移除遮罩，避免用户看到"先回顶部再滑回来"。
            const preserveScrollTop = Number.isFinite(options.preserveScrollTop)
                ? options.preserveScrollTop
                : null;
            const useMask = preserveScrollTop != null;
            // 本次渲染读到的是"哪个数据版本"，画完时按它标记已展示（6.0.0）。
            // 必须在这里取值：flush 在 rAF 里跑，晚于本函数实际执行位置声明会踩 TDZ。
            const startDataVersion = (typeof currentDataVersion === 'function') ? currentDataVersion() : 0;

            if (useMask) listDom.classList.add('bvh-list-rendering');
            listDom.replaceChildren();

            const PULL_BUDGET = 240;  // 每帧最多推进多少条筛选
            const APPEND_BUDGET = 80; // 每帧最多插入多少个节点
            const FIRST_BATCH = 120;  // 首屏先画多少条
            const NEXT_BATCH = 120;   // 滚到底每次再补多少条
            // 上一轮已经画到多少条：重画时至少补回同样的规模，否则刷新一下列表就"变短"，
            // 用户正看的那些条目会凭空消失（滚动位置也就没意义了）。
            const previousCount = Number(listDom._bvhRenderedCount) || 0;
            let batchLimit = Math.max(Number.isFinite(options.firstBatch) ? options.firstBatch : FIRST_BATCH, previousCount);
            let appendedTotal = 0;
            let pauseNode = null;

            // 滚动锚（5.16.19）：光记 scrollTop 不够——重画是从第 1 条重新铺，翻到第两千条时
            // 那时列表还没那么长，scrollTop 设不回去，位置就被"顶"到上面去了。
            // 所以记下"视口顶部是哪一条、它离视口顶多远"，画回来以后按这条校正。
            const scrollAnchor = (() => {
                if (preserveScrollTop == null) return null;
                try {
                    const listTop = listDom.getBoundingClientRect().top;
                    for (const li of listDom.querySelectorAll('li[data-record-key]')) {
                        const rect = li.getBoundingClientRect();
                        if (rect.bottom > listTop + 1) {
                            return { key: String(li.dataset.recordKey || ''), offset: rect.top - listTop };
                        }
                    }
                } catch (_) { /* 取不到锚点就退回纯数值恢复 */ }
                return null;
            })();
            const findAnchorNode = key => {
                if (!key) return null;
                const target = key.toLowerCase();
                const bare = target.split('?')[0];
                try {
                    for (const li of listDom.querySelectorAll('li[data-record-key]')) {
                        const k = String(li.dataset.recordKey || '').toLowerCase();
                        if (k && (k === target || k.split('?')[0] === bare)) return li;
                    }
                } catch (_) { /* 忽略 */ }
                return null;
            };
            // 画到哪就把锚点校正到哪：锚点还没画出来（在更后面）就只按数值滚，继续画再校。
            // 只校一次（6.0.0）：锚点一旦找到并校正成功，本次渲染的位置就定住了。
            // 之后滚到底续画走的是 appendChild 追加，内容只往下长、上方一条不动，
            // 再校一次等于把用户从底部硬拽回当初那条 —— 用户看到的就是"拖到底自动弹回顶部"。
            let scrollRestored = false;
            const restoreScroll = () => {
                if (preserveScrollTop == null) return;
                if (scrollRestored) return;
                const node = scrollAnchor ? findAnchorNode(scrollAnchor.key) : null;
                if (node) {
                    try {
                        const delta = node.getBoundingClientRect().top - listDom.getBoundingClientRect().top;
                        listDom.scrollTop += delta - scrollAnchor.offset;
                        scrollRestored = true;
                        return;
                    } catch (_) { /* 落到下面按数值恢复 */ }
                }
                // 锚点还没画出来：按数值恢复，但这次不算"已恢复"，后面画到了再校。
                // 到位（浏览器没有把它钳回更小的值）才算恢复成功，之后不再干扰。
                listDom.scrollTop = preserveScrollTop;
                if (Math.abs(listDom.scrollTop - preserveScrollTop) < 2) scrollRestored = true;
            };
            // 原位置比当前这批更靠下时，最多自动追画几批去把它画出来（再多就交回哨兵，
            // 不能为了对齐位置把上万条一口气铺出来，那就是 OOM 的老路）。
            const CATCHUP_BATCH_MAX = 5;
            let catchupBatches = 0;

            // 画满这一批就停：尾部挂一个"继续往下"的哨兵，滚到它附近（或点它）再把这一批续上。
            const pauseAtBatch = () => {
                if (useMask) {
                    restoreScroll();
                    listDom.classList.remove('bvh-list-rendering');
                }
                if (scrollAnchor && catchupBatches < CATCHUP_BATCH_MAX && !findAnchorNode(scrollAnchor.key)
                    && state.generation === generation) {
                    catchupBatches++;
                    batchLimit += NEXT_BATCH;
                    listDom._bvhRendering = true;
                    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
                    else setTimeout(flush, 16);
                    return;
                }
                if (typeof options.onBatch === 'function') options.onBatch();
                observeCovers(listDom);
                // 暂停期间不算"正在渲染"：这期间来的刷新可以立刻接管（renderTasks 开头会
                // 断开下面这个观察器并清掉 resume，旧批次不会再抢着往下画）。
                listDom._bvhRendering = false;
                pauseNode = document.createElement('li');
                pauseNode.className = 'bvh-history-loading bvh-list-more';
                pauseNode.textContent = `继续往下加载（已显示 ${appendedTotal} 条）`;
                listDom.appendChild(pauseNode);
                let observer = null;
                const resume = () => {
                    if (!pauseNode || !pauseNode.isConnected) return;
                    // 续画是用户自己滚到底触发的：位置从此以用户为准，
                    // 后面任何一批都不许再把 scrollTop 校正回"渲染开始时的锚点"。
                    scrollRestored = true;
                    if (observer) { observer.disconnect(); observer = null; }
                    listDom._bvhMoreObserver = null;
                    pauseNode.remove();
                    pauseNode = null;
                    listDom._bvhResume = null;
                    listDom._bvhRendering = true;
                    batchLimit += NEXT_BATCH;
                    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
                    else setTimeout(flush, 16);
                };
                listDom._bvhResume = resume;
                pauseNode.addEventListener('click', resume);
                if (typeof IntersectionObserver === 'function') {
                    observer = new IntersectionObserver(entries => {
                        if (entries.some(entry => entry.isIntersecting)) resume();
                    }, { root: listDom, rootMargin: '800px 0px' });
                    observer.observe(pauseNode);
                    listDom._bvhMoreObserver = observer;
                }
            };

            const flush = () => {
                if (state.generation !== generation) {
                    if (useMask) listDom.classList.remove('bvh-list-rendering');
                    release();
                    return; // 已被新渲染取消
                }
                let pulls = 0;
                let appended = 0;
                let finished = false;
                while (pulls < PULL_BUDGET && appended < APPEND_BUDGET) {
                    if (appendedTotal >= batchLimit) break; // 这一批画够了，留到滚动时再续
                    let makeNode;
                    try {
                        makeNode = next();
                    } catch (err) {
                        // 取数器出错也必须收尾，否则渲染锁会一直挂着，后面所有刷新都被排队丢弃。
                        console.warn('[Bilibili History] 历史列表取数失败：', err);
                        finished = true;
                        break;
                    }
                    pulls++;
                    if (makeNode === null) {
                        finished = true;
                        break;
                    }
                    if (typeof makeNode !== 'function') continue; // 该条未命中，不占插入预算
                    try {
                        const node = makeNode();
                        if (node) {
                            listDom.appendChild(node);
                            appended++;
                            appendedTotal++;
                        }
                    } catch (err) {
                        console.warn('[Bilibili History] 创建历史列表行失败：', err);
                    }
                }
                if (finished) {
                    listDom._bvhRenderedCount = appendedTotal;
                    if (useMask) {
                        restoreScroll();
                        listDom.classList.remove('bvh-list-rendering');
                    }
                    if (typeof options.onBatch === 'function') options.onBatch();
                    observeCovers(listDom);
                    // 这批画的是 startDataVersion 时的数据：把它记为"已展示"，
                    // 期间后台又写进来的（版本更大）才会继续点亮刷新提示。
                    try {
                        historyShownVersion = startDataVersion;
                        markHistoryHasNewDataIfChanged();
                    } catch (_) { /* 忽略 */ }
                    if (typeof options.onFinish === 'function') options.onFinish();
                    release();
                    return;
                }
                if (appendedTotal >= batchLimit) {
                    listDom._bvhRenderedCount = appendedTotal;
                    pauseAtBatch();
                    return;
                }
                if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
                else setTimeout(flush, 16);
            };
            if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
            else setTimeout(flush, 0);
        },

        // 把一次搜索的条件按类型分好，供逐条判定时跳过不相关的检查，
        // 避免每条记录都把 conditions 重新过滤一遍。
        _splitConditions(query) {
            const parts = { count: [], totalcount: [], progress: [], time: [], snapshot: [], tag: [], region: [] };
            for (const cond of (query.conditions || [])) {
                if (parts[cond.type]) parts[cond.type].push(cond);
            }
            return parts;
        },

        // 列表整体顺序：count 按观看次数（默认），time 按最近一次观看时间。
        // 存在油猴存储里，历史页与播放页两个面板共用同一设置。
        listSortMode() {
            try {
                return GM_getValue(LIST_SORT_MODE_KEY, 'count') === 'time' ? 'time' : 'count';
            } catch (_) { return 'count'; }
        },
        setListSortMode(mode) {
            try { GM_setValue(LIST_SORT_MODE_KEY, mode === 'time' ? 'time' : 'count'); } catch (_) { /* 存不上只在本次生效 */ }
        },
        listSortLabel() {
            return this.listSortMode() === 'time' ? '按时间排序' : '按次数排序';
        },
        listSortTitle() {
            return this.listSortMode() === 'time'
                ? '当前按最近一次观看时间排序，点击改为按观看次数'
                : '当前按观看次数排序，点击改为按最近一次观看时间';
        },

        // 快照行的判定器。没有关键词时完全跳过 _buildHaystack（那是逐条最贵的一步）。
        _buildSnapMatcher(query, index) {
            const parts = this._splitConditions(query);
            const keywords = (query.keywords || []).length > 0;
            // 标签与分区条件先用索引收敛候选键，再对候选逐条复核（索引缺失时退回全量判定）。
            const allowed = index && typeof index.metaCandidates === 'function' ? index.metaCandidates(query) : null;
            const groupTotals = new Map();
            if (parts.totalcount.length && index?.itemsByKey) {
                for (const key of index.sortedKeys || Object.keys(index.itemsByKey)) {
                    const item = index.itemsByKey[key];
                    if (!item) continue;
                    const bv = String(item.key || key).match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(key);
                    const group = item.collectionKey ? `collection:${item.collectionKey}` : `bv:${bv}`;
                    groupTotals.set(group, (groupTotals.get(group) || 0) + Math.max(0, Number(item.watchCount) || 0));
                }
            }
            return snap => {
                if (allowed && !allowed.has(snap.bvKey)) return false;
                if (keywords && !SearchQuery.matchKeywords(query, this._buildHaystack(snap))) return false;
                if (parts.count.length && !SearchQuery.matchCount(query, snap.watchCount)) return false;
                if (parts.totalcount.length && index?.itemsByKey) {
                    const item = index.itemsByKey[snap.bvKey];
                    const bv = String(snap.bvKey || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(snap.bvKey || '');
                    const group = item?.collectionKey ? `collection:${item.collectionKey}` : `bv:${bv}`;
                    if (!parts.totalcount.every(c => SearchQuery.compare(c.op, groupTotals.get(group) || 0, c.value))) return false;
                }
                if (parts.progress.length && !SearchQuery.matchProgress(query, snap.progress)) return false;
                if (parts.time.length && !SearchQuery.matchTime(query, snap.watchTimeStr, snap.ts)) return false;
                // 标签与分区挂在整条记录上：按快照展开时从对应整记录取，取不到按“无此事实”处理。
                if (parts.tag.length || parts.region.length) {
                    const owner = index?.itemsByKey ? index.itemsByKey[snap.bvKey] : null;
                    const tags = Array.isArray(snap.mediaTags) ? snap.mediaTags : owner?.mediaTags;
                    const tid = Number(snap.mediaTid || owner?.mediaTid) || 0;
                    if (!SearchQuery.matchTags(query, tags)) return false;
                    if (!SearchQuery.matchRegion(query, tid)) return false;
                }
                return true;
            };
        },

        // 整记录行的判定器。时间条件不存在时不做 formatTimestamp，
        // 快照条件不存在时不拼接快照文本 —— 两者原本每次输入都对全部记录各跑一遍。
        _buildRecordMatcher(query, index) {
            const parts = this._splitConditions(query);
            const keywords = (query.keywords || []).length > 0;
            const allowed = index && typeof index.metaCandidates === 'function' ? index.metaCandidates(query) : null;
            // 总观看按显示层的合集分组口径统计：同 collectionKey 的记录求和；
            // 没有合集元数据时退回同 BV 的各 P，避免把不同视频混在一起。
            const groupTotals = new Map();
            if (parts.totalcount.length && index?.itemsByKey) {
                for (const key of index.sortedKeys || Object.keys(index.itemsByKey)) {
                    const item = index.itemsByKey[key];
                    if (!item) continue;
                    const bv = String(item.key || key).match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(key);
                    const group = item.collectionKey ? `collection:${item.collectionKey}` : `bv:${bv}`;
                    groupTotals.set(group, (groupTotals.get(group) || 0) + Math.max(0, Number(item.watchCount) || 0));
                }
            }
            return it => {
                if (allowed && !allowed.has(it.key)) return false;
                if (keywords && !SearchQuery.matchKeywords(query, this._buildHaystack(it))) return false;
                if (parts.count.length && !SearchQuery.matchCount(query, it.watchCount)) return false;
                if (parts.totalcount.length) {
                    const bv = String(it.key || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(it.key || '');
                    const group = it.collectionKey ? `collection:${it.collectionKey}` : `bv:${bv}`;
                    if (!parts.totalcount.every(c => SearchQuery.compare(c.op, groupTotals.get(group) || 0, c.value))) return false;
                }
                if (parts.progress.length && !SearchQuery.matchProgress(query, it.lastProgress)) return false;
                if (parts.time.length) {
                    const times = (it.snapshots || []).map(s => s.watchTimeStr || TimeTool.formatTimestamp(s.ts));
                    if (it.lastTs) times.push(TimeTool.formatTimestamp(it.lastTs));
                    if (!SearchQuery.matchTime(query, times, it.lastTs)) return false;
                }
                if (parts.snapshot.length && !SearchQuery.matchSnapshot(query, it.snapshots)) return false;
                if (parts.tag.length && !SearchQuery.matchTags(query, it.mediaTags)) return false;
                if (parts.region.length && !SearchQuery.matchRegion(query, it.mediaTid)) return false;
                return true;
            };
        },

        // 全部记录流：普通视频若有多个已记录分 P，则在显示层归为一个可展开主项；
        // 原始记录和索引仍按每个 P 独立保存，展开项继续使用各自的 key、次数与快照。
        _recordStream(index, matcher, exportedMap, nowTs) {
            const keys = HistoryViewIndex.keysByOrder(this.listSortMode());
            const itemsByKey = index.itemsByKey;
            const groups = new Map();
            const collectionByBv = new Map();
            for (const key of keys) {
                const item = itemsByKey[key];
                const bv = String(key || '').match(/^(BV[a-zA-Z0-9]+)(?:\?p=\d+)?$/i);
                if (item?.collectionKey && bv) collectionByBv.set(bv[1], item.collectionKey);
            }
            const groupIdFor = item => {
                if (!item) return null;
                // 先按合集指纹归组，不能先要求 key 是 BV；番剧/电视剧分集键是 ep123...。
                if (item.collectionKey) return `collection:${item.collectionKey}`;
                const bv = String(item.key || '').match(/^(BV[a-zA-Z0-9]+)(?:\?p=\d+)?$/i);
                if (!bv) return null;
                const collectionKey = collectionByBv.get(bv[1]);
                if (collectionKey) return `collection:${collectionKey}`;
                return `bv:${bv[1]}`;
            };
            for (const key of keys) {
                const source = itemsByKey[key];
                if (!source) continue;
                const groupId = groupIdFor(source);
                if (!groupId) continue;
                if (!groups.has(groupId)) groups.set(groupId, []);
                groups.get(groupId).push(key);
            }
            const multiGroups = new Map();
            for (const [groupId, groupKeys] of groups) {
                if (groupKeys.length > 1 || groupKeys.some(groupKey => !!itemsByKey[groupKey]?.collectionKey)) {
                    multiGroups.set(groupId, groupKeys);
                }
            }

            let cursor = 0;
            const emittedGroups = new Set();
            return () => {
                while (cursor < keys.length) {
                    const key = keys[cursor++];
                    const source = itemsByKey[key];
                    if (!source) continue;
                    const groupId = groupIdFor(source);
                    const groupKeys = groupId && multiGroups.get(groupId);
                    if (groupKeys) {
                        if (emittedGroups.has(groupId)) continue;
                        emittedGroups.add(groupId);
                        const allParts = groupKeys
                        .map(partKey => itemsByKey[partKey])
                        .filter(Boolean);

                        const smallKeyOf = item => {
                            const t = String(item.smallCollectionTitle || '').trim();
                            return t ? `small:${t}` : `item:${item.key}`;
                        };

                        if (this._groupSortMode === 'watch') {
                            // 小合集整体成组，组间按组内最新观看时间降序，组内也按观看时间降序。
                            // 普通 item 各自成组，不会打断小合集的连续性。
                            const groupMaxTs = new Map();
                            allParts.forEach(item => {
                                const g = smallKeyOf(item);
                                const ts = Number(item.lastTs) || 0;
                                if (!groupMaxTs.has(g) || ts > groupMaxTs.get(g)) groupMaxTs.set(g, ts);
                            });
                            allParts.sort((a, b) => {
                                const ga = smallKeyOf(a), gb = smallKeyOf(b);
                                if (ga !== gb) {
                                    const ta = groupMaxTs.get(ga) || 0, tb = groupMaxTs.get(gb) || 0;
                                    if (ta !== tb) return tb - ta;
                                    const oa = Number(a.collectionOrder) || 0, ob = Number(b.collectionOrder) || 0;
                                    if (oa !== ob) return oa - ob;
                                    return 0;
                                }
                                const ta = Number(a.lastTs) || 0, tb = Number(b.lastTs) || 0;
                                if (ta !== tb) return tb - ta;
                                const na = Number(a.partNumber) || 0, nb = Number(b.partNumber) || 0;
                                if (na !== nb) return na - nb;
                                return 0;
                            });
                        } else {
                            allParts.sort((a, b) => {
                                if (a.collectionKey && a.collectionKey === b.collectionKey) {
                                    const orderA = Number(a.collectionOrder) || 0;
                                    const orderB = Number(b.collectionOrder) || 0;
                                    if (orderA !== orderB) return orderA - orderB;
                                    const na = Number(a.partNumber) || 0;
                                    const nb = Number(b.partNumber) || 0;
                                    if (na && nb && na !== nb) return na - nb;
                                }
                                const getP = item => {
                                    const m = String(item.key).match(/\?p=(\d+)/i);
                                    return m ? Number(m[1]) : 1;
                                };
                                return getP(a) - getP(b);
                            });
                        }
                        const matchedParts = allParts.filter(matcher);
                        if (!matchedParts.length) continue;
                        return () => this._renderRecordGroup(allParts, matchedParts, exportedMap, nowTs);
                    }
                    if (!matcher(source)) continue;
                    return () => this._renderRecordItem(decorateEntry(source, exportedMap, nowTs));
                }
                return null;
            };
        },

        // 分 P 标签统一用小尺寸圆角胶囊，沿用历史面板的粉色/浅色视觉语言。
        _partLabel(itemOrKey) {
            let pn = 0;
            if (itemOrKey && typeof itemOrKey === 'object') {
                if (Number(itemOrKey.partNumber) > 0) pn = Number(itemOrKey.partNumber);
                if (!pn && itemOrKey.key) {
                    const m = String(itemOrKey.key).match(/\?p=(\d+)/i);
                    if (m) pn = Number(m[1]);
                }
                if (pn) return `第${pn}集`;
                itemOrKey = itemOrKey.key;
            }
            const match = String(itemOrKey || '').match(/\?p=(\d+)/i);
            return match ? `第${Number(match[1])}集` : '视频';
        },

        // 创建同一 BV 多分 P 的汇总项。总次数只用于外层展示；每个子项仍绑定原始记录 key。
        _renderRecordGroup(allParts, matchedParts, exportedMap, nowTs) {
            const li = document.createElement('li');
            li.className = 'bvh-history-item bvh-history-group-item';
            if (allParts[0]?._coldDatabaseId) li.classList.add('bvh-cold-history-item');
            const totalCount = allParts.reduce((sum, item) => sum + Math.max(0, Number(item.watchCount) || 0), 0);
            const snapshotCandidates = allParts.flatMap(item =>
                                                        (Array.isArray(item.snapshots) ? item.snapshots : [])
                                                        .filter(snap => Number(snap.ts || 0) > 0)
                                                        .map(snap => ({ item, snap, ts: Number(snap.ts) }))
                                                       );
            let latest = snapshotCandidates.reduce((best, candidate) =>
                                                   !best || candidate.ts > best.ts ? candidate : best, null);
            // 兼容没有快照但仍有记录时间的旧数据；有真实快照时绝不以记录级时间冒充快照时间。
            if (!latest) {
                const latestRecord = allParts.reduce((best, item) =>
                                                     !best || Number(item.lastTs || 0) > Number(best.lastTs || 0) ? item : best, null);
                if (latestRecord) latest = { item: latestRecord, snap: null, ts: Number(latestRecord.lastTs) || 0 };
            }
            const isCollectionGroup = allParts.some(item => !!item.collectionKey);
            const latestPart = latest
            ? this._partLabel(latest.item)
            : '';
            const collectionVideoCount = isCollectionGroup
            ? new Set(allParts.map(item => {
                const key = String(item.key || '');
                return (key.match(/^(BV[a-zA-Z0-9]+)/i) || key.match(/^(ep\d+)/i) || [])[1] || key;
            }).filter(Boolean)).size
            : 0;
            const latestTime = latest?.snap?.watchTimeStr || (latest?.ts ? TimeTool.formatTimestamp(latest.ts) : '无记录');
            const latestProgress = latest?.snap?.progress || latest?.item?.lastProgress || '0%';
            const title = isCollectionGroup
            ? (allParts.find(item => String(item.collectionTitle || '').trim())?.collectionTitle || '未命名合集')
            : (latest?.item?.title || allParts.find(item => item.title)?.title || '无标题');
            const groupAuthor = allParts.find(item => String(item.authorName || '').trim())?.authorName || '作者未知';
            const stableGroupKey = isCollectionGroup ? `collection:${allParts.find(item => item.collectionKey)?.collectionKey}` : `bv:${RecordKey.getGroupKey(allParts[0].key)}`;
            const expanded = this._expandedGroups.has(stableGroupKey);

            const head = document.createElement('div');
            // 组头封面：用组内第一个拿得到封面的分集，展开后每一行还有自己的封面。
            const groupCoverTag = this._coverTag(allParts.find(item => item.pic)?.pic);
            // 组头有封面时加 bvh-group-cover：CSS 据此把图改成 flex 子项（54px 高、16:9）、
            // 标题限两行。图加载失败只撤 bvh-has-cover，不会把布局改回旧的绝对定位版本。
            head.className = 'bvh-group-head' + (groupCoverTag ? ' bvh-group-cover' : '');
            const sortLabel = this._groupSortMode === 'watch' ? '按观看' : '按合集';
            const isBangumiGroup = allParts.some(item => item.isBangumiPart || /^ep\d+$/i.test(String(item.key || '')));
            // 有封面时组头走和普通条目一样的紧凑形态：面上只留标题（两行封顶）+ 一行次数/数量，
            // 作者、最新快照、第几集、进度都挪进悬停 500ms 的浮层。组头高度因此恒定，
            // 不会因为文字长短把整块撑开，横向空间也让给封面。
            const compactGroup = !!groupCoverTag;
            const countLine = isCollectionGroup
            ? `${collectionVideoCount} 个${isBangumiGroup ? '分集' : '视频'}有记录`
            : `${allParts.length} 个分 P`;
            const actionsHtml = `
    <div class="bvh-group-actions">
        <button type="button" class="bvh-group-toggle bvh-group-sort" title="当前排序：${this._groupSortMode === 'watch' ? '按观看时间' : '按合集顺序'}，点击切换">${sortLabel}</button>
        <button type="button" class="bvh-group-toggle bvh-group-expand" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? (isCollectionGroup ? '收起合集 ▲' : '收起分 P ▲') : (isCollectionGroup ? '展开合集 ▼' : '展开分 P ▼')}</button>
    </div>
`;
            head.innerHTML = compactGroup
            ? `
    ${groupCoverTag}
    <div class="bvh-group-main">
        <div class="bvh-group-title">${this._escapeHtml(title)}</div>
        <div class="bvh-group-meta"><span class="bvh-count-mark">[总观看${totalCount}次]</span> · ${countLine}</div>
    </div>
`
            : `
    ${groupCoverTag}
    <div class="bvh-group-main">
        <div class="bvh-group-title-line">
            <span class="bvh-count-mark">[总观看${totalCount}次]</span>
            <span class="bvh-part-label">${countLine}</span>
        </div>
        <div class="bvh-group-title">${this._escapeHtml(title)}</div>
        <div class="bvh-group-author">UP：${this._escapeHtml(groupAuthor)}</div>
        <div class="bvh-group-latest">最新快照：${this._escapeHtml(latestTime)} · ${escapeHtml(latestPart)} · ${this._escapeHtml(latestProgress)}</div>
    </div>
    ${actionsHtml}
`;
            li.appendChild(head);
            if (groupCoverTag) this._bindCoverFallback(head, head.querySelector('.bvh-cover'));
            if (compactGroup) {
                // 组头面上只有封面、标题、数量：两个按钮（按观看、展开合集）全部收进浮层。
                // 浮层里直接列出分集（前 6 条），点「展开全部」就在右边把全部分集铺开，
                // 不再回头撑开左侧列表，所以组头永远是一行高度。
                this._bindHoverDetail(head, {
                    title,
                    rows: [
                        ['UP', groupAuthor],
                        ['总观看', `${totalCount} 次`],
                        [isCollectionGroup ? '有记录' : '分 P 数', countLine],
                        ['最新快照', `${latestTime} · ${latestPart || '—'} · ${latestProgress}`]
                    ],
                    entries: matchedParts.map(part => {
                        const decision = RecordKey.describeResume(part.snapshots);
                        return {
                            // 每集带自己的封面，排布与列表里展开合集的分集行一致。
                            pic: CONFIG.COVER_SHOW ? normalizeCoverUrl(part.pic) : '',
                            label: `${this._partLabel(part)} ${part.title || '无标题'}`,
                            meta: `进度 ${part.lastProgress || '0%'} · 观看 ${Number(part.watchCount) || 0} 次`,
                            onPick: () => {
                                const url = RecordKey.buildUrl(String(part.key || ''), { startSeconds: decision.second });
                                if (url) window.open(url, '_blank');
                            }
                        };
                    }),
                    actions: [{
                        lazyLabel: () => this._groupSortMode === 'watch' ? '排序改成按合集' : '排序改成按观看',
                        run: () => {
                            this._groupSortMode = this._groupSortMode === 'watch' ? 'collection' : 'watch';
                            refreshOpenHistoryLists(true);
                        }
                    }],
                    // 点组头把浮层钉住：展开、看全部分集、排序都在右边完成。
                    pinOnClick: true,
                    hint: '点组头钉住这个小窗，点外面收起'
                });
            }

            const children = document.createElement('div');
            children.className = 'bvh-group-children';
            children.hidden = !expanded;
            let activeSmallCollectionKey = null;
            let activeSmallCollectionBox = null;
            let activeSmallCollectionTitle = '';
            for (const rawPart of matchedParts) {
                const part = decorateEntry(rawPart, exportedMap, nowTs);
                const smallTitle = String(part.smallCollectionTitle || '').trim();
                // 同一个大合集内，小合集按标题连续成组；不再按 BV 分组，否则一个小合集跨多个 BV 时会被拆散。
                const smallGroupKey = smallTitle ? `small:${smallTitle}` : '';
                let rowParent = children;
                if (smallGroupKey) {
                    if (smallGroupKey !== activeSmallCollectionKey) {
                        activeSmallCollectionKey = smallGroupKey;
                        activeSmallCollectionTitle = smallTitle;
                        activeSmallCollectionBox = document.createElement('section');
                        activeSmallCollectionBox.className = 'bvh-small-collection-box is-collapsed';
                        const smallCount = matchedParts.filter(item => String(item.smallCollectionTitle || '').trim() === smallTitle).length;
                        const subHead = document.createElement('div');
                        subHead.className = 'bvh-small-collection-head';
                        subHead.innerHTML = `
                            <span class="bvh-small-collection-mark" aria-hidden="true"></span>
                            <span class="bvh-small-collection-name">${this._escapeHtml(smallTitle)}</span>
                            <span class="bvh-small-collection-count">${smallCount} 条记录</span>
                            <span class="bvh-small-collection-chevron" aria-hidden="true">⌄</span>
                        `;
                        const smallBody = document.createElement('div');
                        smallBody.className = 'bvh-small-collection-body';
                        activeSmallCollectionBox.append(subHead, smallBody);
                        children.appendChild(activeSmallCollectionBox);
                        subHead.addEventListener('click', event => {
                            event.stopPropagation();
                            const collapsed = subHead.parentElement.classList.toggle('is-collapsed');
                            subHead.setAttribute('aria-expanded', String(!collapsed));
                        });
                    }
                    rowParent = activeSmallCollectionBox.querySelector('.bvh-small-collection-body');
                } else {
                    activeSmallCollectionKey = null;
                    activeSmallCollectionBox = null;
                    activeSmallCollectionTitle = '';
                }

                const row = document.createElement('div');
                row.className = 'bvh-part-row';
                const snapshots = (part.snapshots || []).slice().sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
                const snapshotMarkup = snapshots.length
                ? snapshots.map(snap => `<div class="bvh-snapshot-item"><span class="bvh-snapshot-time">${this._escapeHtml(snap.watchTimeStr || TimeTool.formatTimestamp(snap.ts))}</span><span class="bvh-snapshot-progress">${this._escapeHtml(snap.progress || '0%')}</span></div>`).join('')
                : '<div class="bvh-snapshot-empty">暂无快照</div>';
                const recentTime = part.lastTs ? TimeTool.formatTimestamp(part.lastTs) : '无记录';
                const rawPartKey = String(part.key || '');
                const partBv = (rawPartKey.match(/^(BV[a-zA-Z0-9]+)/i) || [])[1] || '';
                // 跳转/显示一律用记录的原始键（原始 BV、原始 ?p 原样保留），
                // 绝不在此按分集号强制重拼 ?p：重拼容易落到错误分集，导致点开找不到视频。
                // 容器展开时已按 part.p 拼好键，这里直接使用即可。
                const displayPartKey = rawPartKey;
                const partCoverTag = this._coverTag(part.pic);
                // 分集行同样两套形态：有图时把内容收进 bvh-part-body（图 + 正文 flex 横排，
                // 标题与快速信息各自单行省略，完整信息仍可用「详情⌄」展开）；没图时保持原结构。
                const partCompact = !!partCoverTag;
                row.className = 'bvh-part-row' + (partCompact ? ' bvh-part-cover' : '');
                const partMainLineHtml = `
                        <div class="bvh-part-main-line">
                            <span class="bvh-part-label">${escapeHtml(this._partLabel(part))}</span>
                            <span class="bvh-part-title">${this._escapeHtml(part.title || '无标题')}</span>
                            <button type="button" class="bvh-part-detail-toggle" aria-expanded="false" title="查看观看详情">详情⌄</button>
                        </div>
                        <div class="bvh-part-quick-meta">
                            <span class="bvh-part-bv">${this._escapeHtml(displayPartKey)}</span>
                            <span>UP：${this._escapeHtml(part.authorName || groupAuthor || '作者未知')}</span>
                            <span>观看 <strong>${Number(part.watchCount) || 0}</strong> 次</span>
                            <span>进度 <strong>${this._escapeHtml(part.lastProgress || '0%')}</strong></span>
                            <span class="bvh-part-quick-time">${this._escapeHtml(recentTime)}</span>
                        </div>
                        <div class="bvh-part-details" hidden>
                            <div class="bvh-part-detail-line"><span>最近观看</span><span>${this._escapeHtml(recentTime)}</span></div>
                            <div class="bvh-part-snapshots"><div class="bvh-part-section-title">观看快照</div>${snapshotMarkup}</div>
                        </div>`;
                row.innerHTML = partCompact
                ? `${partCoverTag}<div class="bvh-part-body">${partMainLineHtml}</div>`
                : partMainLineHtml;
                // 续播秒数取自该分集自己的快照；拿不到就是 null，退回从头播。
                const partDecision = RecordKey.describeResume(part.snapshots);
                const partResumeSecond = partDecision.second;
                if (!partResumeSecond && devModeCached()) {
                    try {
                        console.debug(`${TAG} 续播跳过 ${displayPartKey}：${partDecision.reason}（快照 ${(part.snapshots || []).length} 条）`);
                    } catch (_) { /* 控制台不可用时忽略 */ }
                }
                row.addEventListener('click', event => {
                    if (event.target.closest('.bvh-part-detail-toggle, .bvh-part-details')) return;
                    event.stopPropagation();
                    const url = RecordKey.buildUrl(displayPartKey, { startSeconds: partResumeSecond });
                    if (url) window.open(url, '_blank');
                });
                const detailToggle = row.querySelector('.bvh-part-detail-toggle');
                const detailBox = row.querySelector('.bvh-part-details');
                detailToggle.addEventListener('click', event => {
                    event.stopPropagation();
                    detailBox.hidden = !detailBox.hidden;
                    detailToggle.setAttribute('aria-expanded', String(!detailBox.hidden));
                    detailToggle.textContent = detailBox.hidden ? '详情⌄' : '收起⌃';
                    row.classList.toggle('is-detail-open', !detailBox.hidden);
                });
                        this._bindRecordContextMenu(row, part.key, {
                    containerKey: part.containerKey,
                    partKey: part.key,
                    partNumber: part.partNumber
                }, part._coldDatabaseIds || part._coldDatabaseId || '', partResumeSecond);
                rowParent.appendChild(row);
                if (partCoverTag) this._bindCoverFallback(row, row.querySelector('.bvh-cover'));
                if (!part.pic && CONFIG.COVER_RECORD && CONFIG.COVER_SHOW && part.key) {
                    // 连同冷库 id 一起排队：归档过的记录不在热层，补的时候要走冷库那条路。
                    (this._pendingCoverKeys || (this._pendingCoverKeys = [])).push({
                        key: part.key,
                        coldIds: part._coldDatabaseIds || (part._coldDatabaseId ? [part._coldDatabaseId] : [])
                    });
                }
            }
            li.appendChild(children);

            const groupKey = stableGroupKey;
            // 紧凑组头（有封面）没有按钮，展开/收起完全靠点组头或浮层里的按钮。
            const expandBtn = head.querySelector('.bvh-group-expand');
            const toggle = () => {
                const nextExpanded = children.hidden;
                children.hidden = !nextExpanded;
                if (expandBtn) {
                    expandBtn.textContent = nextExpanded ? (isCollectionGroup ? '收起合集 ▲' : '收起分 P ▲') : (isCollectionGroup ? '展开合集 ▼' : '展开分 P ▼');
                    expandBtn.setAttribute('aria-expanded', String(nextExpanded));
                }
                if (nextExpanded) this._expandedGroups.add(groupKey);
                else this._expandedGroups.delete(groupKey);
            };
            const sortBtn = head.querySelector('.bvh-group-sort');
            if (sortBtn) sortBtn.addEventListener('click', event => {
                event.stopPropagation();
                this._groupSortMode = this._groupSortMode === 'watch' ? 'collection' : 'watch';
                refreshOpenHistoryLists(true);
            });
            // 紧凑组头（有封面）点一下是钉住浮层，展开分集在浮层里做，左侧列表不展开。
            if (!compactGroup) head.addEventListener('click', toggle);
            return li;
        },

        _escapeHtml(value) {
            return escapeHtml(value);
        },

        // 根据内容类型或记录键生成列表使用的类型标签。
        _mediaLabel(mediaType, key) {
            if (mediaType) return `[${mediaType}]`;
            if (RecordKey.isLiveKey(key)) return '[直播]';
            if (RecordKey.isBangumiKey(key)) return '[番剧/电影]';
            return '';
        },

        // 生成记录状态标记，例如备份、过期或可清理状态。
        _stateMark(entry) {
            if (entry.canClean) return '<span class="bvh-exp-mark">[可清理]</span>';
            if (entry.isExported) return '<span class="bvh-exp-mark">[已备份]</span>';
            if (entry.isUnknownTime) return '<span class="bvh-exp-mark">[时间不明]</span>';
            return '';
        },

        // 关键词搜索的统一来源：把能拿到的字段都拼进同一个字符串，
        // 快照行（有 bvKey/watchTimeStr）和整记录行（有 key/snapshots）都走这里。
        _buildHaystack(entity) {
            const parts = [
                entity.key, entity.bvKey,
                entity.title, entity.authorName, entity.collectionTitle, entity.smallCollectionTitle,
                entity.watchTimeStr,
                entity.mediaType, entity.mediaSubtitle, entity.partTitle, entity.partNumber, entity.partTotal,
                entity.collectionOrder, entity.totalWatchCount, entity.bvId, entity.watchCount, entity.lastProgress, entity.collectionKey,
                entity.mediaTid
            ];
            if (entity.collectionKey) parts.push('总观看 总观看次数 总次数 totalcount groupcount 合集');
            if (Array.isArray(entity.mediaTags)) parts.push(entity.mediaTags.join(' '));
            if (Array.isArray(entity.snapshots)) {
                entity.snapshots.forEach(s => parts.push(s.watchTimeStr, s.progress, s.pos, s.completed ? '已看完 完播' : ''));
            }
            return parts.filter(v => v != null && v !== '').join(' ').toLowerCase();
        },

        // 创建一条快照列表项，展示该次观看的时间和进度等信息。
        // 缩略图标签（5.16.0）。只在“显示封面”开启、且地址合法时才输出，
        // 否则返回空串——没有封面的条目渲染出来的 HTML 与 5.15.9 一字不差。
        // 5.16.16：图在下载完成之前先是骨架动画（.bvh-cover-loading），不再是一块灰白空白；
        // 并且同一地址上一次的结论会被记住（coverStatusCache）：确认过能出图的直接用，
        // 确认过出不来的直接按无图排版输出，不再每轮渲染都重演一遍“有图排版→撤位”。
        _coverTag(pic, pending) {
            if (!CONFIG.COVER_SHOW) return '';
            // 已确认连不上图床：整条按无图输出，不产生 <img>、不发请求、不留图位。
            if (coverNetworkState === 'offline') return '';
            const url = normalizeCoverUrl(pic);
            if (!url) {
                // 封面待定（索引未就绪，pic 还没借到）：先占住图位、走扫光骨架，
                // 不发请求。等索引就绪重画时换成真图位，版式不变。
                if (pending) return `<img class="bvh-cover bvh-cover-loading" alt="" decoding="async">`;
                return '';
            }
            // 这张图在本会话里已经确认出不来：图位照留（否则同一列里有的有图位、有的没有，
            // 行高不一致，一滚动整列表就在窜），但不发请求、也不再重试。
            if (coverStatusCache.get(url) === 'fail') {
                return `<img class="bvh-cover bvh-cover-miss" alt="" decoding="async">`;
            }
            // 一律只摆图位 + data-src，真正取图交给可视区观察器（6.0.0）：
            // 首屏只有可见的那几条会发请求，往下滚到哪再取哪。
            return `<img class="bvh-cover bvh-cover-loading" data-src="${escapeHtml(url)}" alt="" decoding="async">`;
        },

        // 索引构建期等待的上限：超过这个时间连骨架都不摆了，直接按能拿到的东西画。
        _historyIdxWaitExpired(listDom) {
            const now = TimeTool.now();
            const since = Number(listDom._bvhIdxWaitSince) || 0;
            if (!since) { listDom._bvhIdxWaitSince = now; return false; }
            return (now - since) > 9000;
        },

        // 列表骨架：一行文案 + 几条带扫光的占位行，比孤零零一行字更像"在干活"。
        // 只在"连最近快照缓存都没有"的真冷启动时用；有缓存就直接画真条目。
        _listSkeleton(text) {
            const li = document.createElement('li');
            li.className = 'bvh-history-loading bvh-list-skeleton';
            const rows = Array.from({ length: 5 }, () =>
                '<div class="bvh-skel-row"><span class="bvh-skel-thumb"></span><span class="bvh-skel-lines"><i></i><i></i></span></div>'
            ).join('');
            li.innerHTML = `<div class="bvh-skel-note"><span class="bvh-loading-spinner" aria-hidden="true"></span><span>${escapeHtml(text)}</span></div>${rows}`;
            return li;
        },

        // 补封面成功后把命中那一行就地换成有图排版（5.16.19）。
        // 只处理"当前就是无图排版、且数据里有这一条"的情况；已经出图或已撤位的行不再动。
        applyCoverUpdate(key, cover) {
            if (!CONFIG.COVER_SHOW) return;
            const target = String(key || '').toLowerCase();
            const targetBare = target.split('?')[0];
            ['bvh-history-list', 'bvh-hp-list'].forEach(id => {
                const list = document.getElementById(id);
                if (!list) return;
                let hit = null;
                list.querySelectorAll('li[data-record-key]').forEach(li => {
                    if (hit || li.classList.contains('bvh-list-more')) return;
                    const k = String(li.dataset.recordKey || '').toLowerCase();
                    if (!k) return;
                    if (k === target || k.split('?')[0] === targetBare) hit = li;
                });
                if (!hit || hit.querySelector('.bvh-cover')) return;
                const payload = hit._bvhPayload;
                if (!payload) return;
                try {
                    const fresh = hit._bvhKind === 'record'
                        ? this._renderRecordItem({ ...payload, pic: cover })
                        : this._renderSnapItem({ ...payload, pic: cover });
                    hit.replaceWith(fresh);
                } catch (_) { /* 单行重画失败不影响其余条目 */ }
            });
            // 就地重画出来的新图位同样要交给观察器，否则补回来的这条要等下次整表重画才出图。
            observeCovers(list);
        },

        // 图位存在与否决定排版；取图成败只影响图位里显示什么，不再改动排版（6.0.0）。
        // 以前失败就 img.remove() + 去掉 bvh-has-cover，整行从"有图排版"塌成"完整多行排版"，
        // 行高一变，滚到一半的列表就被顶走 —— 这正是用户说的"位置被顶回上面"。
        _bindCoverFallback(li, img) {
            if (!img) return;
            li.classList.add('bvh-has-cover');
        },

        // 图位真正开始取图：data-src 换 src，接上 load/error。由可视区观察器调用。
        _loadCover(img) {
            if (!img || !img.isConnected) return;
            const url = img.getAttribute('data-src');
            if (!url) return;
            img.removeAttribute('data-src');
            img.setAttribute('src', url);
            const settle = ok => {
                img.classList.remove('bvh-cover-loading');
                if (!ok) {
                    // 出不来就定格成一块"无封面"占位，图位保留、不再重试，排版不动。
                    img.removeAttribute('src');
                    img.classList.add('bvh-cover-miss');
                }
                rememberCoverStatus(url, ok ? 'ok' : 'fail');
            };
            // 命中缓存时图可能已经下完，load 不会再补发，先看一眼 complete。
            if (img.complete && img.naturalWidth > 0) { settle(true); return; }
            img.addEventListener('load', () => settle(true), { once: true });
            img.addEventListener('error', () => settle(false), { once: true });
        },

        // 条目主行只留「标题（两行封顶）+ 观看次数 · 作者」，其余信息（编号、进度、标签、
        // 快照、操作入口）悬停 500ms 后在浮层里展开。这样条目高度被标题两行钉死，
        // 不会因为文字长短把整行撑开，横向空间也让给封面图。
        _bindHoverDetail(li, payload) {
            if (!payload) return;
            li._bvhDetailPayload = payload;
            li.addEventListener('mouseenter', () => this._scheduleItemDetail(li));
            li.addEventListener('mouseleave', () => this._cancelItemDetail(li));
            if (payload.pinOnClick) {
                // 点它就把浮层钉在右边：合集组头的分集全在浮层里展开，左侧列表保持原高度。
                // 再点一次（或点浮层外面）收起。
                li.addEventListener('click', event => {
                    event.stopPropagation();
                    if (itemDetailNode && itemDetailLi === li && itemDetailPinned) {
                        this._hideItemDetail();
                        return;
                    }
                    this._hideItemDetail();
                    this._showItemDetail(li, true);
                });
                li.addEventListener('contextmenu', () => this._hideItemDetail());
                return;
            }
            // 点开后浮层就没有继续停留的意义了，顺手收掉。
            li.addEventListener('click', () => this._hideItemDetail());
            li.addEventListener('contextmenu', () => this._hideItemDetail());
        },

        _scheduleItemDetail(li) {
            // 这个条目的浮层已经钉住了：鼠标再放回来不该重新建一个（重建会把 pin 状态冲掉）。
            if (itemDetailPinned && itemDetailLi === li && itemDetailNode) return;
            if (itemDetailTimer) { clearTimeout(itemDetailTimer); itemDetailTimer = null; }
            itemDetailTimerLi = li;
            itemDetailTimer = setTimeout(() => {
                itemDetailTimer = null;
                itemDetailTimerLi = null;
                this._showItemDetail(li);
            }, 500);
        },

        // 鼠标离开条目：撤销还没到点的定时器；如果浮层正挂在这条上，留 180ms 缓冲，
        // 让用户能把鼠标挪进浮层里点按钮，而不是一离开条目浮层就消失。
        // 只撤"挂在这一条上"的计时 —— 相邻两条的 leave/enter 顺序不保证，
        // 无条件清会误杀刚换到的那一条。
        _cancelItemDetail(li) {
            if (itemDetailTimer && itemDetailTimerLi === li) {
                clearTimeout(itemDetailTimer);
                itemDetailTimer = null;
                itemDetailTimerLi = null;
            }
            // 钉住的浮层不会因为鼠标离开条目而收起。
            if (itemDetailPinned) return;
            if (itemDetailLi && itemDetailLi === li) this._scheduleItemDetailHide();
        },

        _scheduleItemDetailHide() {
            if (itemDetailHideTimer) clearTimeout(itemDetailHideTimer);
            itemDetailHideTimer = setTimeout(() => {
                itemDetailHideTimer = null;
                // 缓冲关闭只收当前这个浮层，不动别的条目已经排上的悬停计时：
                // 鼠标这时很可能已经停在相邻一条上，正在等它自己的 500ms。
                this._hideItemDetail(false);
            }, 180);
        },

        // clearPending：是否连"别的条目排着的悬停计时"一起撤掉。显式关闭（点条目、滚走、
        // 点浮层外面、点组头收起）要撤；只是缓冲超时收窗则不该撤。
        _hideItemDetail(clearPending = true) {
            if (itemDetailHideTimer) { clearTimeout(itemDetailHideTimer); itemDetailHideTimer = null; }
            if (clearPending && itemDetailTimer) {
                clearTimeout(itemDetailTimer);
                itemDetailTimer = null;
                itemDetailTimerLi = null;
            }
            if (itemDetailNode) itemDetailNode.remove();
            itemDetailNode = null;
            itemDetailLi = null;
            itemDetailPinned = false;
            if (itemDetailOutsideHandler) {
                document.removeEventListener('pointerdown', itemDetailOutsideHandler, true);
                itemDetailOutsideHandler = null;
            }
            window.removeEventListener('scroll', hideItemDetailOnShift, true);
            window.removeEventListener('resize', hideItemDetailOnShift, true);
        },

        // 把分集封面在后台先拉一遍，结论记在 entry 上（_coverChecked / _coverUrl）：
        // 能出图就记地址，出不来就记空。单张 3 秒不出结果按失败算，免得一直转圈；
        // 同一份 payload 只拉一次，第二次悬停直接用结论。
        _preloadEntryCovers(entries) {
            const targets = entries.filter(entry => entry.pic && entry._coverChecked !== true);
            if (!targets.length) return Promise.resolve();
            const TIMEOUT = 3000;
            return Promise.all(targets.map(entry => new Promise(resolve => {
                let done = false;
                const finish = ok => {
                    if (done) return;
                    done = true;
                    entry._coverChecked = true;
                    entry._coverUrl = ok ? entry.pic : '';
                    resolve();
                };
                const probe = new Image();
                probe.onload = () => finish(true);
                probe.onerror = () => finish(false);
                setTimeout(() => finish(false), TIMEOUT);
                probe.src = entry.pic;
            })));
        },

        // pin 为 true 时浮层钉住：鼠标移开不收起，换成点浮层外或再点触发元素关闭。
        _showItemDetail(li, pin = false) {
            const payload = li && li._bvhDetailPayload;
            if (!payload || !li.isConnected) return;
            // 已经钉在这条上：保留下来的浮层不动它（尤其它可能正在加载封面或已展开全部分集）。
            if (!pin && itemDetailPinned && itemDetailLi === li && itemDetailNode) return;
            this._hideItemDetail(false);

            const node = document.createElement('div');
            node.id = 'bvh-item-detail';
            node.setAttribute('role', 'tooltip');

            const title = document.createElement('div');
            title.className = 'bvh-item-detail-title';
            title.textContent = payload.title || '无标题';
            node.appendChild(title);

            (payload.rows || []).forEach(pair => {
                const [label, value] = pair;
                if (value == null || value === '') return;
                const row = document.createElement('div');
                row.className = 'bvh-item-detail-row';
                const key = document.createElement('span');
                key.className = 'bvh-item-detail-key';
                key.textContent = label;
                const val = document.createElement('span');
                val.className = 'bvh-item-detail-val';
                val.textContent = String(value);
                row.append(key, val);
                node.appendChild(row);
            });

            // entries：浮层里可直接点开的分集行（合集组头用）。每条是一行按钮，
            // 左侧标题单行省略、右侧带上进度，点一下就走原来的打开逻辑（含续播秒数）。
            // 合集超过 6 条时先在浮层里列前 6 条，下面的展开按钮把全部条目直接在浮层里铺开，
            // 不再回头去撑开左侧列表。
            const entries = payload.entries || [];
            let entriesExpanded = false;
            const entriesBox = document.createElement('div');
            entriesBox.className = 'bvh-item-detail-entries';
            if (entries.length) node.appendChild(entriesBox);

            const fillEntries = () => {
                entriesBox.replaceChildren();
                const shown = entriesExpanded ? entries : entries.slice(0, 6);
                shown.forEach(entry => {
                    const row = document.createElement('button');
                    row.type = 'button';
                    row.className = 'bvh-item-detail-entry';
                    // 行里的标题是单行省略的，把完整名称挂到 title 上：鼠标停一下就能看到全名。
                    const fullName = [entry.label, entry.meta].filter(Boolean).join(' · ');
                    if (fullName) row.title = fullName;
                    // 小窗里的分集和列表里展开合集的分集行一个样子：左边自己的封面，
                    // 右边第一行是「第几集 + 标题」，第二行是进度与观看次数。
                    // 用 _coverUrl（预加载结果）而不是 pic：图能不能出来在开窗时就定了，
                    // 不会先冒出无图行、等图到了再变成有图行。
                    const coverUrl = entry._coverUrl || '';
                    if (coverUrl) {
                        row.classList.add('has-cover');
                        const cover = document.createElement('img');
                        cover.className = 'bvh-item-detail-entry-cover';
                        cover.src = entry.pic;
                        cover.alt = '';
                        cover.loading = 'lazy';
                        cover.decoding = 'async';
                        // 预加载已经确认过能出图，这里只是兜底：真挂了就退回纯文字那一套。
                        cover.addEventListener('error', () => {
                            cover.remove();
                            row.classList.remove('has-cover');
                        });
                        row.appendChild(cover);
                    }
                    const body = document.createElement('span');
                    body.className = 'bvh-item-detail-entry-body';
                    const label = document.createElement('span');
                    label.className = 'bvh-item-detail-entry-label';
                    label.textContent = entry.label || '';
                    body.appendChild(label);
                    if (entry.meta) {
                        const meta = document.createElement('span');
                        meta.className = 'bvh-item-detail-entry-meta';
                        meta.textContent = entry.meta;
                        body.appendChild(meta);
                    }
                    row.appendChild(body);
                    row.addEventListener('click', event => {
                        event.preventDefault();
                        event.stopPropagation();
                        this._hideItemDetail();
                        if (typeof entry.onPick === 'function') entry.onPick();
                    });
                    entriesBox.appendChild(row);
                });
                if (entries.length > 6) {
                    const more = document.createElement('button');
                    more.type = 'button';
                    more.className = 'bvh-item-detail-entry bvh-item-detail-more';
                    const moreLabel = document.createElement('span');
                    moreLabel.className = 'bvh-item-detail-entry-label';
                    moreLabel.textContent = entriesExpanded
                    ? `收起，只看前 6 条`
                    : `展开全部 ${entries.length} 条`;
                    more.appendChild(moreLabel);
                    more.addEventListener('click', event => {
                        event.preventDefault();
                        event.stopPropagation();
                        entriesExpanded = !entriesExpanded;
                        fillEntries();
                        reposition();
                    });
                    entriesBox.appendChild(more);
                }
            };

            if ((payload.actions || []).length) {
                const bar = document.createElement('div');
                bar.className = 'bvh-item-detail-actions';
                payload.actions.forEach(action => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.textContent = typeof action.lazyLabel === 'function' ? action.lazyLabel() : action.label;
                    button.addEventListener('click', event => {
                        event.preventDefault();
                        event.stopPropagation();
                        this._hideItemDetail();
                        action.run();
                    });
                    bar.appendChild(button);
                });
                node.appendChild(bar);
            }

            if (payload.hint) {
                const hint = document.createElement('div');
                hint.className = 'bvh-item-detail-hint';
                hint.textContent = payload.hint;
                node.appendChild(hint);
            }

            document.body.appendChild(node);
            itemDetailNode = node;
            itemDetailLi = li;
            itemDetailPinned = !!pin;

            // 先量尺寸再定位：优先贴条目右侧，右边放不下就翻到左侧，纵向不越出视口。
            // 浮层内容变高（展开全部分集）后要再定位一次，否则底下会被视口切掉。
            const reposition = () => {
                const rect = li.getBoundingClientRect();
                const size = node.getBoundingClientRect();
                const gap = 10;
                let left = rect.right + gap;
                if (left + size.width > window.innerWidth - 8) left = rect.left - size.width - gap;
                left = Math.max(8, Math.min(left, window.innerWidth - size.width - 8));
                let top = Math.max(8, Math.min(rect.top, window.innerHeight - size.height - 8));
                node.style.left = `${Math.round(left)}px`;
                node.style.top = `${Math.round(top)}px`;
            };
            if (entries.length) {
                // 封面预加载：先把图在后台拉一遍，等有结果再一次性画出分集行。
                // 这样不会出现"先是一排无图行、图到了再弹成有图行"；没网就全按纯文字一次性画。
                const needLoad = entries.some(entry => entry.pic && entry._coverChecked !== true);
                if (needLoad) {
                    const loading = document.createElement('div');
                    loading.className = 'bvh-item-detail-loading';
                    const spinner = document.createElement('span');
                    spinner.className = 'bvh-loading-spinner bvh-item-detail-loading-spinner';
                    spinner.setAttribute('aria-hidden', 'true');
                    const text = document.createElement('span');
                    text.textContent = '加载封面…';
                    loading.append(spinner, text);
                    entriesBox.appendChild(loading);
                    this._preloadEntryCovers(entries).then(() => {
                        // 浮层已经关掉或被换成别的条目了，就别再往里画。
                        if (itemDetailNode !== node) return;
                        fillEntries();
                        reposition();
                    });
                } else {
                    fillEntries();
                }
            }
            reposition();

            node.addEventListener('mouseenter', () => {
                if (itemDetailHideTimer) {
                    clearTimeout(itemDetailHideTimer);
                    itemDetailHideTimer = null;
                }
            });
            node.addEventListener('mouseleave', () => {
                if (itemDetailPinned) return;
                this._scheduleItemDetailHide();
            });
            window.addEventListener('scroll', hideItemDetailOnShift, true);
            window.addEventListener('resize', hideItemDetailOnShift, true);

            if (itemDetailPinned) {
                // 钉住的浮层：点浮层外面才关。留一拍再挂监听，避免这次点击直接把它关掉。
                itemDetailOutsideHandler = event => {
                    if (!itemDetailNode) return;
                    const target = event.target;
                    if (itemDetailNode.contains(target) || (li.isConnected && li.contains(target))) return;
                    this._hideItemDetail();
                };
                setTimeout(() => {
                    if (itemDetailPinned && itemDetailOutsideHandler) {
                        document.addEventListener('pointerdown', itemDetailOutsideHandler, true);
                    }
                }, 0);
            }
        },

        _renderSnapItem(snap) {
            const li = document.createElement('li');
            // 记住这条的键与原始数据：补封面回来时就靠它把这一行原样换成有图排版（5.16.19）。
            li.dataset.recordKey = snap.bvKey || '';
            li._bvhPayload = snap;
            li._bvhKind = 'snap';
            const mediaLabel = this._mediaLabel(snap.mediaType, snap.bvKey);
            const stateMark = this._stateMark(snap);
            // 索引未就绪时快照借不到 pic：按"待定图位"排成紧凑形态，索引好了只换图不换版式。
            const coverTag = this._coverTag(snap.pic, indexPendingCovers);
            // 两种形态：这条有图就走紧凑三行（标题两行 + 次数·作者），没图就保持原来的
            // 多行排版，信息照旧全在面上。判据只看这条有没有封面地址，和两个开关无关。
            const compact = !!coverTag;
            li.className = 'bvh-history-item' + (compact ? ' bvh-compact' : '');
            if (compact) {
                li.innerHTML = `
                    ${coverTag}
                    <div class="bvh-item-body">
                        <div class="bvh-item-title">${escapeHtml(snap.title || '无标题')}</div>
                        <div class="bvh-item-meta">${stateMark}<span class="bvh-count-mark">[观看${escapeHtml(snap.watchCount)}次]</span>${snap.authorName ? ` · ${escapeHtml(snap.authorName)}` : ''}</div>
                    </div>
                `;
            } else {
                li.innerHTML = `
                    ${stateMark}
                    <span class="bvh-count-mark">[观看${escapeHtml(snap.watchCount)}次]</span>
                    ${escapeHtml(mediaLabel)} ${escapeHtml(snap.bvKey)} | ${escapeHtml(snap.progress)}
                    <br/>${escapeHtml(snap.title || '无标题')}
                    ${snap.mediaSubtitle ? `<br/><small style="color:#888;">${escapeHtml(snap.mediaSubtitle)}</small>` : ''}
                    ${(snap.mediaTags || []).length ? `<br/><small style="color:#888;">标签：${escapeHtml(snap.mediaTags.join('、'))}</small>` : ''}
                    <br/><small>UP：${escapeHtml(snap.authorName || '作者未知')}</small>
                    <br/><small>观看时间：${escapeHtml(snap.watchTimeStr)}</small>
                `;
            }
            const resumeSecond = RecordKey.pickResumeSecond([snap]);
            li.onclick = () => {
                const url = RecordKey.buildUrl(snap.bvKey, { startSeconds: resumeSecond });
                if (url) window.open(url, '_blank');
            };
            this._bindRecordContextMenu(li, snap.bvKey, null, '', resumeSecond);
            if (coverTag) this._bindCoverFallback(li, li.querySelector('.bvh-cover'));
            // 详情浮层只服务紧凑形态：没图的条目已经把编号、进度、UP、时间都排在面上了，
            // 再叠一层浮层属于重复信息。
            if (compact) {
                this._bindHoverDetail(li, {
                    title: snap.title || '无标题',
                    rows: [
                        ['类型', mediaLabel.replace(/[\[\]]/g, '') || '视频'],
                        ['编号', snap.bvKey],
                        ['进度', snap.progress],
                        ['UP', snap.authorName || '作者未知'],
                        ['观看时间', snap.watchTimeStr],
                        ['标签', (snap.mediaTags || []).join('、')],
                        ['副标题', snap.mediaSubtitle]
                    ],
                    actions: [
                        {
                            label: Number(resumeSecond) > 0 ? '续播打开' : '打开',
                            run: () => {
                                const url = RecordKey.buildUrl(snap.bvKey, { startSeconds: resumeSecond });
                                if (url) window.open(url, '_blank');
                            }
                        },
                        {
                            label: '从头播放',
                            run: () => {
                                const url = RecordKey.buildUrl(snap.bvKey);
                                if (url) window.open(url, '_blank');
                            }
                        }
                    ],
                    hint: '右键可调出完整记录操作菜单'
                });
            }
            return li;
        },

        // 创建一条视频记录列表项，并附上观看次数及状态信息。
        _renderRecordItem(it) {
            const li = document.createElement('li');
            li.dataset.recordKey = it.key || '';
            li._bvhPayload = it;
            li._bvhKind = 'record';
            const snapshotText = it.snapshots.map(s => `${s.watchTimeStr} ${s.progress}`).join(' | ');
            const mediaLabel = this._mediaLabel(it.mediaType, it.key);
            const stateMark = this._stateMark(it);
            const coverTag = this._coverTag(it.pic, indexPendingCovers && !it.pic);
            // 与快照条目同一套规则：有图走紧凑三行，没图保持原来的多行完整排版。
            const compact = !!coverTag;
            li.className = 'bvh-history-item' + (compact ? ' bvh-compact' : '') + (it._coldDatabaseId ? ' bvh-cold-history-item' : '');
            if (compact) {
                li.innerHTML = `
                    ${coverTag}
                    <div class="bvh-item-body">
                        <div class="bvh-item-title">${escapeHtml(it.title || '无标题')}</div>
                        <div class="bvh-item-meta">${stateMark}${it._coldDatabaseId ? '<span class="bvh-cold-origin">冷库</span>' : ''}<span class="bvh-count-mark">[观看${escapeHtml(it.watchCount)}次]</span> · ${escapeHtml(it.authorName || '作者未知')}</div>
                    </div>
                `;
            } else {
                li.innerHTML = `
                    ${stateMark}
                    ${it._coldDatabaseId ? '<span class="bvh-cold-origin">冷库</span> ' : ''}<span class="bvh-count-mark">[观看${escapeHtml(it.watchCount)}次]</span>
                    ${escapeHtml(mediaLabel)} ${escapeHtml(it.key)} | ${escapeHtml(it.lastProgress)}
                    <br/>${escapeHtml(it.title || '无标题')}
                    ${(it.mediaTags || []).length ? `<br/><small style="color:#888;">标签：${escapeHtml(it.mediaTags.join('、'))}</small>` : ''}
                    <br/><small>UP：${escapeHtml(it.authorName || '作者未知')}</small>
                    <br/><small>最近${escapeHtml(CONFIG.MAX_RECORD_COUNT)}次快照：${escapeHtml(snapshotText || '暂无快照')}</small>
                `;
            }
            const resumeDecision = RecordKey.describeResume(it.snapshots);
            const resumeSecond = resumeDecision.second;
            // 开发者模式：把"为什么这条不续播"打到控制台，排查点了没跳时不用再猜。
            if (!resumeSecond && devModeCached()) {
                try {
                    console.debug(`${TAG} 续播跳过 ${it.key}：${resumeDecision.reason}（快照 ${(it.snapshots || []).length} 条）`);
                } catch (_) { /* 控制台不可用时忽略 */ }
            }
            li.onclick = () => {
                const url = RecordKey.buildUrl(it.key, { startSeconds: resumeSecond });
                if (url) window.open(url, '_blank');
            };
            this._bindRecordContextMenu(li, it.key, null, it._coldDatabaseIds || it._coldDatabaseId || '', resumeSecond);
            if (coverTag) this._bindCoverFallback(li, li.querySelector('.bvh-cover'));
            if (compact) {
                this._bindHoverDetail(li, {
                    title: it.title || '无标题',
                    rows: [
                        ['类型', mediaLabel.replace(/[\[\]]/g, '') || '视频'],
                        ['编号', it.key],
                        ['进度', it.lastProgress],
                        ['UP', it.authorName || '作者未知'],
                        ['快照', snapshotText || '暂无快照'],
                        ['标签', (it.mediaTags || []).join('、')],
                        ['来源', it._coldDatabaseId ? '冷库归档' : '本地记录']
                    ],
                    actions: [
                        {
                            label: Number(resumeSecond) > 0 ? '续播打开' : '打开',
                            run: () => {
                                const url = RecordKey.buildUrl(it.key, { startSeconds: resumeSecond });
                                if (url) window.open(url, '_blank');
                            }
                        },
                        {
                            label: '从头播放',
                            run: () => {
                                const url = RecordKey.buildUrl(it.key);
                                if (url) window.open(url, '_blank');
                            }
                        }
                    ],
                    hint: '右键可调整观看次数或删除整条记录'
                });
            }
            // 按需补齐（5.16.0）：这条没有封面、两个开关都开着，就把键记进本轮队列，
            // 等整批渲染结束再统一补，避免一边渲染一边发请求。
            if (!it.pic && CONFIG.COVER_RECORD && CONFIG.COVER_SHOW) {
                (this._pendingCoverKeys || (this._pendingCoverKeys = [])).push({
                    key: it.key,
                    coldIds: it._coldDatabaseIds || (it._coldDatabaseId ? [it._coldDatabaseId] : [])
                });
            }
            return li;
        },

        // 创建列表分组标题，并按需使用绿色样式。
        _header(text, green = false) {
            const li = document.createElement('li');
            li.className = 'bvh-history-header' + (green ? ' bvh-history-header-green' : '');
            li.innerText = text;
            return li;
        },

        // 创建分组之间的视觉分隔线。
        _divider() {
            const li = document.createElement('li');
            li.className = 'bvh-history-divider';
            return li;
        },

        // 渲染列表。最近快照区直接从热池取数（与记录总量无关，永不等待全量整理）；
        // 全部记录区改为流式筛选 + 分批推进，新的搜索输入会立即取消上一次还没跑完的任务。
        renderInto(listDom, filterTxt, variant = 'playback', options = {}) {
            if (!listDom) return;

            // 上一轮还在逐帧追加时又被要求重画：打断就会把已画好的部分清空从头再来，
            // 长列表永远画不完，观感就是"一直在刷新、图一会儿有一会儿没有、位置一直往上跳"。
            // 这里只记一笔最新请求，等这一轮画完立刻补画一次。
            if (listDom._bvhRendering) {
                const pending = listDom._bvhPendingRender;
                const args = [listDom, filterTxt, variant, { ...options }];
                if (pending && Number.isFinite(pending.args[3].preserveScrollTop)) {
                    args[3].preserveScrollTop = pending.args[3].preserveScrollTop;
                }
                listDom._bvhPendingRender = { args };
                return;
            }

            // 封面网络结论（5.16.18）：渲染不再等探测。
            // 之前是"先画一行检测网络 → 探完再整体重画"，翻页重画时就是"先无图后有图"的跳动。
            // 现在一律立刻按有图排版（图位是骨架占位、不带 src），后台并行探一次：
            //   探出能连 → 给占位图补 src，不重画；
            //   探出断网 → 才把这一轮改画成无图（只在没网时发生一次）。
            if (CONFIG.COVER_SHOW && coverNetworkState !== 'online') {
                const wasOffline = coverNetworkState === 'offline';
                const netStale = !wasOffline || coverNetworkStale();
                if (netStale) {
                    const repaint = preserveScrollTop => this.renderInto(listDom, filterTxt, variant, {
                        ...options,
                        preserveScrollTop: Number.isFinite(preserveScrollTop) ? preserveScrollTop : 0
                    });
                    probeCoverNetwork().then(state => {
                        if (!listDom.isConnected || !CONFIG.COVER_SHOW) return;
                        // 这一轮是按"有图"画的：能连就给占位补 src，连不上才改画无图。
                        if (!wasOffline) {
                            if (state === 'online') upgradeDeferredCovers(listDom);
                            else repaint(options.preserveScrollTop);
                            return;
                        }
                        // 这一轮本来就是无图：只有网络恢复才值得重画一次。
                        if (state === 'online') repaint(options.preserveScrollTop);
                    });
                }
            }

            // 本轮渲染里缺封面的键，渲染结束统一交给封面服务按需补（5.16.0）。
            this._pendingCoverKeys = [];
            const flushCovers = () => {
                const keys = this._pendingCoverKeys || [];
                this._pendingCoverKeys = [];
                if (keys.length) CoverService.backfillFromList(keys, 6);
            };

            this._scheduleStorageLabelUpdate();

            const nowTs = TimeTool.now();
            // 先判断完整索引是否已在内存中；没有就只读独立最近快照缓存，暂不碰大索引。
            const index = HistoryViewIndex._index && HistoryViewIndex._ready
            ? HistoryViewIndex._index : null;
            const recentSource = index || HistoryViewIndex._readRecentCache();
            const query = SearchQuery.parse(filterTxt);
            const exportedMap = RecordStore._exportedMap();

            const isBuilding = !index || HistoryViewIndex._building === true || index.building === true;
            const latestHeaderText = variant === 'playback'
            ? `【最近${CONFIG.RECENT_SNAPSHOT_COUNT}次观看记录（快照）】`
            : `最近${CONFIG.RECENT_SNAPSHOT_COUNT}次快照`;
            const allHeaderText = variant === 'playback' ? '【全部内容 · 按观看次数排名】' : '全部内容 · 按观看次数';

            // 索引还在建、这里又是历史页：只要独立快照缓存拿得到，就先把"最近几条"画出来，
            // 不能一进来就摆骨架干等索引（等一下午就是"一进面板转半天"）。
            // 骨架只留给"连快照缓存都没有"的真首次，避免一片空白。
            // 索引就绪后由 _rebuildAsync 收尾自动补画一次，不需要用户手动点刷新。
            indexPendingCovers = isBuilding;
            if (isBuilding && variant === 'history-page' && !recentSource && !this._historyIdxWaitExpired(listDom)) {
                this.renderTasks(listDom, [() => this._listSkeleton('正在读取本地记录，完成后自动显示…')], {
                    ...options,
                    onFinish: () => { options.onFinish?.(); flushCovers(); }
                });
                HistoryViewIndex._ensureAfterRecentPaint(listDom, variant);
                return;
            }
            if (!isBuilding && listDom && listDom._bvhIdxWaitSince) delete listDom._bvhIdxWaitSince;

            // ── 最近 N 次快照：候选恒为 2N，读热池即可，不扫描全部记录 ──
            const snapMatcher = this._buildSnapMatcher(query, index || recentSource);
            const headTasks = [() => this._header(latestHeaderText)];
            for (const snap of HistoryViewIndex.recentDisplaySnapshots(CONFIG.RECENT_SNAPSHOT_COUNT, recentSource)) {
                const item = index?.itemsByKey?.[snap.bvKey];
                const decorated = decorateEntry({
                    ...snap,
                    mediaType: item?.mediaType || snap.mediaType || '',
                    mediaSubtitle: item?.mediaSubtitle || snap.mediaSubtitle || '',
                    mediaTags: item?.mediaTags || snap.mediaTags || [],
                    // 快照本身不存封面（一次观看不需要重复一张图），从对应记录条目上借。
                    pic: item?.pic || '',
                    // 快照自身时间比记录时间新时以快照为准，保证过期判定不偏移
                    lastTs: Math.max(Number(item?.lastTs) || 0, Number(snap.ts) || 0)
                }, exportedMap, nowTs);
                if (!snapMatcher(decorated)) continue;
                headTasks.push(() => this._renderSnapItem(decorated));
            }

            if (isBuilding) {
                headTasks.push(() => {
                    const li = document.createElement('li');
                    li.className = 'bvh-history-loading bvh-history-loading-inline';
                    li.innerHTML = '<span class="bvh-loading-spinner" aria-hidden="true"></span><span>正在后台整理全部记录，完成后自动显示…</span>';
                    return li;
                });
                this.renderTasks(listDom, headTasks, variant === 'history-page'
                    ? { ...options, onFinish: () => { options.onFinish?.(); this._appendSyncChangesCard(listDom); flushCovers(); } }
                    : { ...options, onFinish: () => { options.onFinish?.(); flushCovers(); } });
                HistoryViewIndex._ensureAfterRecentPaint(listDom, variant);
                return;
            }

            // ── 全部记录：流式筛选，不复制整份中间数组 ──
            headTasks.push(() => this._divider());
            headTasks.push(() => this._header(allHeaderText, true));

            const head = headTasks;
            let headCursor = 0;
            let stream = null;
            const source = () => {
                if (headCursor < head.length) return head[headCursor++];
                if (!stream) {
                    stream = this._recordStream(index, this._buildRecordMatcher(query, index), exportedMap, nowTs);
                }
                return stream();
            };
            const onFinish = options.onFinish;
            const renderOptions = variant === 'history-page'
                ? {
                    ...options,
                    // 每画完一批就补一批封面：一次把上万条的封面请求全推出去会立刻撞限流，
                    // 分批之后每批只有一百来条，既好排队也能跟着滚动逐步到位。
                    onBatch: flushCovers,
                    onFinish: () => {
                        onFinish?.();
                        this._appendSyncChangesCard(listDom);
                        this._appendColdSearchCard(listDom, filterTxt, index);
                        flushCovers();
                    }
                }
                : { ...options, onBatch: flushCovers, onFinish: () => { onFinish?.(); flushCovers(); } };
            this.renderTasks(listDom, source, renderOptions);
        },

        _shouldAutoSearchCold(queryText, hotIndex) {
            if (!String(queryText || '').trim()) return false;
            const matcher = this._buildRecordMatcher(SearchQuery.parse(queryText), hotIndex);
            return !(hotIndex?.sortedKeys || []).some(key => {
                const item = hotIndex.itemsByKey[key];
                return item && matcher(item);
            });
        },

        // 本次同步的“新增 + 更新”明细卡片：默认收起，可展开、可复制、可关闭。
        // 数据只来自 sessionStorage（SyncChangeTrace），刷新页面即消失，不写任何油猴存储。
        _appendSyncChangesCard(listDom) {
            if (!listDom?.isConnected) return;
            if (location.pathname !== '/history' && !location.pathname.startsWith('/history/')) return;
            // 开关关着就整张卡不出现（设置 → 历史页展示 → 本次同步明细，默认关）。
            if (CONFIG.SYNC_CHANGES_CARD !== true) {
                listDom.querySelector('[data-sync-changes-card]')?.remove();
                return;
            }
            listDom.querySelector('[data-sync-changes-card]')?.remove();
            const trace = SyncChangeTrace.read();
            if (!trace) return;
            const items = Array.isArray(trace.items) ? trace.items : [];
            const added = Number(trace.added) || 0;
            const updated = Number(trace.updated) || 0;

            const card = document.createElement('li');
            card.className = 'bvh-history-item bvh-sync-changes-card';
            card.dataset.syncChangesCard = 'true';
            const rows = items.map(item =>
                `<li class="bvh-sync-change-row"><span class="bvh-sync-change-kind">${this._escapeHtml(item.kind)}</span><span class="bvh-sync-change-key">${this._escapeHtml(item.key)}</span><span class="bvh-sync-change-detail">${this._escapeHtml(item.detail)}</span></li>`
            ).join('');
            const emptyText = items.length === 0
                ? '<li class="bvh-sync-change-empty">本次同步没有新增或更新，全部跳过。</li>'
                : '';
            card.innerHTML = `
                <div class="bvh-sync-changes-head">
                    <span class="bvh-sync-changes-title">本次同步明细</span>
                    <span class="bvh-sync-changes-count">新增 ${added} · 更新 ${updated}</span>
                    <button type="button" class="bvh-sync-changes-toggle" aria-expanded="false">展开 ▾</button>
                </div>
                <div class="bvh-sync-changes-note">仅本次会话可见，刷新页面即消失；完整失败记录见 设置 → 运行日志。</div>
                <div class="bvh-sync-changes-body" hidden>
                    <ul class="bvh-sync-changes-list">${rows}${emptyText}</ul>
                    <div class="bvh-sync-changes-actions">
                        <button type="button" data-action="copy">复制明细</button>
                        <button type="button" data-action="close">不再显示</button>
                    </div>
                </div>
            `;
            const toggle = card.querySelector('.bvh-sync-changes-toggle');
            const body = card.querySelector('.bvh-sync-changes-body');
            const setExpanded = expanded => {
                body.hidden = !expanded;
                toggle.setAttribute('aria-expanded', String(expanded));
                toggle.textContent = expanded ? '收起 ▴' : '展开 ▾';
            };
            card.querySelector('.bvh-sync-changes-head').addEventListener('click', event => {
                if (event.target === toggle) return;
                setExpanded(body.hidden);
            });
            toggle.addEventListener('click', event => {
                event.stopPropagation();
                setExpanded(body.hidden);
            });
            card.querySelector('[data-action="copy"]').addEventListener('click', async event => {
                event.stopPropagation();
                const text = items.length
                    ? items.map(item => `${item.kind}｜${item.key}｜${item.detail}`).join('\n')
                    : '本次同步没有新增或更新，全部跳过。';
                try {
                    await navigator.clipboard.writeText(text);
                    toggle.textContent = '已复制';
                    setTimeout(() => setExpanded(body.hidden), 1200);
                } catch (_) {
                    toggle.textContent = '复制失败';
                }
            });
            card.querySelector('[data-action="close"]').addEventListener('click', event => {
                event.stopPropagation();
                SyncChangeTrace.clear();
                card.remove();
            });
            // 放在列表最上方，压在“最近 N 次快照”之上：这是刚发生的事，比快照更需要先看到。
            listDom.insertBefore(card, listDom.firstChild || null);
        },

        _appendColdSearchCard(listDom, filterText, hotIndex) {
            if (StorageRouter.isPrimaryMode()) return;
            if (!listDom?.isConnected || (location.pathname !== '/history' && !location.pathname.startsWith('/history/'))) return;
            listDom.querySelector('[data-cold-search-card]')?.remove();
            const card = document.createElement('li');
            card.className = 'bvh-history-item bvh-cold-search-card';
            card.dataset.coldSearchCard = 'true';
            card.innerHTML = '<strong>深度搜索归档记录</strong><br><small>搜索本地 IndexedDB 冷库。</small><br><button type="button">搜索旧记录</button>';
            const button = card.querySelector('button');
            const generation = this._states.get(listDom)?.generation;
            const queryText = document.getElementById('bvh-hp-search')?.value ?? filterText ?? '';
            const isCurrent = () => card.isConnected && this._states.get(listDom)?.generation === generation
                && document.getElementById('bvh-hp-search')?.value === queryText
                && document.getElementById('bvh-history-page-panel')?.classList.contains('bvh-hp-show');
            const search = async () => {
                if (button.disabled || !isCurrent()) return;
                button.disabled = true;
                button.textContent = '正在搜索冷库…';
                try {
                    const hotKeys = new Set([...(hotIndex?.sortedKeys || []), ...GM_listValues().filter(RecordKey.isRecordKey)]);
                    const { index, matcher, matchedCount } = await ColdArchiveStore.search(SearchQuery.parse(queryText), hotKeys);
                    if (!isCurrent()) return;
                    if (!matchedCount) { button.textContent = '没有匹配的归档记录'; return; }
                    const stream = this._recordStream(index, matcher, {}, Date.now());
                    let shown = 0;
                    let exhausted = false;
                    const appendNextBatch = () => {
                        if (!isCurrent() || button.disabled && button.textContent !== '正在搜索冷库…') return;
                        button.disabled = true;
                        const fragment = document.createDocumentFragment();
                        let pulled = 0;
                        while (!exhausted && pulled < 240 && fragment.childNodes.length < 50) {
                            const task = stream();
                            pulled++;
                            if (task === null) { exhausted = true; break; }
                            const row = task();
                            if (row) { fragment.appendChild(row); shown++; }
                        }
                        card.before(fragment);
                        if (exhausted) {
                            button.textContent = `归档搜索完成：${shown} 组/条`;
                            return;
                        }
                        button.disabled = false;
                        button.textContent = `继续加载归档记录（${shown} 组/条，命中 ${matchedCount} 条）`;
                    };
                    button.removeEventListener('click', search);
                    button.addEventListener('click', appendNextBatch);
                    appendNextBatch();
                } catch (error) {
                    if (!isCurrent()) return;
                    button.disabled = false;
                    button.textContent = '搜索失败，点击重试';
                    button.title = error.message;
                }
            };
            button.addEventListener('click', search);
            listDom.appendChild(card);
            if (CONFIG.COLD_SEARCH_AUTO && this._shouldAutoSearchCold(queryText, hotIndex)) search();
        }
    };

    // 补封面后只换命中那一行（5.16.19）。
    // 补封面的写入现在是静默的（不广播记录变更），整表重画没有了；这里把"这条有封面了"
    // 落到界面上：找到对应 li，用同一份数据带新封面重画这一行，别的地方一动不动。
    window.addEventListener('bvh-cover-filled', event => {
        const key = String(event?.detail?.key || '').trim();
        const cover = String(event?.detail?.cover || '').trim();
        if (!key || !cover) return;
        try { HistoryListRenderer.applyCoverUpdate(key, cover); } catch (_) { /* 忽略 */ }
    });


    // 从首页、搜索、动态、个人空间等页面的卡片中提取标签、链接、BV/分集身份和作者信息，
    // 并把可识别的卡片与本地观看记录对应起来。优先依据稳定的链接/数据标记判断身份，
    // 不应仅依赖容易变化的标题文本或页面样式类名。
