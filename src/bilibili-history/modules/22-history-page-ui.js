    const HistoryPageUI = {
        // 创建官方历史页入口和面板，绑定搜索、拖动、同步及数据管理操作。
        init() {
            if (document.getElementById('bvh-history-page-entry')) return;

            const entry = document.createElement('div');
            entry.id = 'bvh-history-page-entry';
            entry.innerHTML = `
                <div id="bvh-status-float" style="cursor:pointer;">
                    <div class="bvh-page-entry-content">
                        <span class="bvh-page-entry-icon" aria-hidden="true">📂</span>
                        <span class="bvh-page-entry-copy"><strong class="bvh-page-entry-title">本地记录</strong><small class="bvh-page-entry-subtitle">点击打开历史面板</small></span>
                    </div>
                </div>
            `;
            document.body.appendChild(entry);

            const panel = document.createElement('div');
            panel.id = 'bvh-history-page-panel';
            panel.innerHTML = `
                <div id="bvh-hp-drag-bar">
                    <span>本地观看记录</span>
                    <button id="bvh-hp-close-btn" title="关闭">✕</button>
                </div>
                <div id="bvh-hp-inner">
                    <div id="bvh-hp-storage" class="bvh-storage-info">存储：计算中...</div>
                    <div class="bvh-search-row">
                        <input id="bvh-hp-search" placeholder="搜索标题、作者、BV号或条件…" aria-label="搜索本地观看历史">
                        <button class="bvh-search-help-btn" type="button" aria-label="查看搜索规则" aria-expanded="false">!</button>
                        <div class="bvh-search-help" hidden><div class="bvh-search-help-head"><span>搜索规则</span><button type="button" aria-label="关闭搜索说明">×</button></div><section class="bvh-search-help-section"><strong>关键词</strong><p>标题、作者、BV号、标签、分集都可搜；空格分隔的关键词需全部命中。</p></section><section class="bvh-search-help-section"><strong>标签与分区</strong><p>标签 汽车 —— 标签含该词即命中，多个词任一命中；分区 183 —— 分区编号相等即命中，未补全分区的记录不命中。均用空格，不写冒号。</p></section><section class="bvh-search-help-section"><strong>次数与进度</strong><p>次数 3、次数 大于 3、总观看 至少 10、进度 大于 50。比较词可写 大于/小于/至少/至多/等于/不等于，也可写 &gt;、&lt;、&gt;=、&lt;=。</p></section><section class="bvh-search-help-section"><strong>时间与快照</strong><p>时间 2024-05，可连写多个（时间 2024 2025）；快照 45%、快照 已看完。无法识别的写法按普通关键词处理。</p></section></div>
                    </div>
                    <div class="bvh-hp-actions">
                        <button id="hp-sort" title="">按次数排序</button>
                        <button id="hp-refresh" title="重新读取本地记录并刷新列表">刷新</button>
                        <button id="hp-sync">同步官方历史</button>
                        <button id="hp-settings" title="调整观看去重和记录管理参数">设置</button>
                        <button id="hp-export">导出JSON</button>
                        <button id="hp-export-csv">导出CSV</button>
                        <button id="hp-import">导入JSON</button>
                    </div>
                    <ul id="bvh-hp-list"></ul>
                </div>
            `;
            document.body.appendChild(panel);
            const historyPageSearchHelp = panel.querySelector('.bvh-search-help');
            document.body.appendChild(historyPageSearchHelp);
            setupPersistentResize(panel, 'BVH_PANEL_SIZE_HISTORY_PAGE_V1', { minWidth: 320, minHeight: 240, maxWidth: 900, maxHeight: 1000 });
            panel.addEventListener('bvh-resize-end', () => {
                requestAnimationFrame(() => {
                    if (panel.dataset.bvhRefreshPending === 'true') {
                        delete panel.dataset.bvhRefreshPending;
                        const list = panel.querySelector('#bvh-hp-list');
                        const search = panel.querySelector('#bvh-hp-search');
                        if (list) HistoryListRenderer.renderInto(list, search?.value || '', 'history-page', { preserveScrollTop: list.scrollTop });
                    }
                });
            });

            // 官方历史页和播放页共用同一套搜索语法；帮助内容仅在用户主动点击时展开。
            panel.querySelector('.bvh-search-help-btn').addEventListener('click', e => {
                const button = e.currentTarget;
                const help = historyPageSearchHelp;
                help.hidden = !help.hidden;
                if (!help.hidden) positionSearchHelp(help, button);
                button.setAttribute('aria-expanded', String(!help.hidden));
            });
            historyPageSearchHelp.querySelector('button').addEventListener('click', () => {
                historyPageSearchHelp.hidden = true;
                panel.querySelector('.bvh-search-help-btn').setAttribute('aria-expanded', 'false');
            });

            const pageFloat = entry.querySelector('#bvh-status-float');
            makeDockableFloat(pageFloat);
            const setHistoryPanelOpen = open => {
                pageFloat.dataset.bvhPanelOpen = open ? 'true' : 'false';
                if (open) {
                    // 打开面板时保留入口原有停靠状态和坐标，不移除 bvh-docked，也不重设 left/top/bottom。
                    pageFloat._bvhCancelDock?.();
                } else {
                    // 面板关闭后再恢复自动停靠计时；位置只在正常停靠时校验一次。
                    pageFloat._bvhResumeDock?.(900);
                }
            };
            pageFloat.onclick = () => {
                const isOpen = !panel.classList.contains('bvh-hp-show');
                panel.classList.toggle('bvh-hp-show', isOpen);
                setHistoryPanelOpen(isOpen);
                if (isOpen) {
                    HistoryListRenderer.renderInto(document.getElementById('bvh-hp-list'), document.getElementById('bvh-hp-search')?.value || '', 'history-page');
                }
            };

            document.getElementById('bvh-hp-close-btn').onclick = e => {
                e.stopPropagation();
                panel.classList.remove('bvh-hp-show');
                setHistoryPanelOpen(false);
            };

            // 补齐封面期间挡掉会批量写记录或改配置的入口：两条写库路径叠在一起，
            // 索引刷新与写入互相触发，表现就是列表一直跳、界面卡住。
            // 导出是只读的，照常放行。
            const guardWhileCoverFilling = fn => function (...args) {
                if (typeof CoverService !== 'undefined' && CoverService.isBusy && CoverService.isBusy()) {
                    alert('正在补齐封面，先到补全面板点「停止」再做这一步。');
                    return undefined;
                }
                return fn.apply(this, args);
            };
            document.getElementById('hp-settings').onclick = guardWhileCoverFilling(openSettingsWindow);
            document.getElementById('hp-export').onclick = () => StorageApi.exportAllRecords();
            document.getElementById('hp-export-csv').onclick = StorageApi.exportCSVRecords;
            document.getElementById('hp-import').onclick = guardWhileCoverFilling(StorageApi.importRecords);
            // 刷新（6.0.0）：列表默认是静态快照，后台写进来的记录只落存储、不自动重画。
            // 用户点这里才真正重读一遍；重画后滚动位置按当前行保住。
            document.getElementById('hp-refresh').onclick = () => {
                try { refreshOpenHistoryLists(true); } catch (_) { /* 列表没打开时忽略 */ }
            };
            // “清理已备份过期记录”和“清空全部”只在设置页保留：它们不可恢复，
            // 而历史页面板是随手打开就能点的入口，容易误触，因此这里不再放按钮。
            document.getElementById('hp-sync').onclick = guardWhileCoverFilling(() => OfficialHistorySync.sync(false));

            // 列表顺序切换：按观看次数（默认）或按最近一次观看时间。顺序整体变化，
            // 重画后回到顶部，避免按旧位置停在中间看不出变化。
            const sortButton = document.getElementById('hp-sort');
            const syncSortButton = () => {
                sortButton.textContent = HistoryListRenderer.listSortLabel();
                sortButton.title = HistoryListRenderer.listSortTitle();
            };
            syncSortButton();
            sortButton.onclick = () => {
                HistoryListRenderer.setListSortMode(HistoryListRenderer.listSortMode() === 'time' ? 'count' : 'time');
                syncSortButton();
                const list = document.getElementById('bvh-hp-list');
                if (list) HistoryListRenderer.renderInto(list, document.getElementById('bvh-hp-search')?.value || '', 'history-page', { preserveScrollTop: 0 });
            };

            const renderHistoryPageSearch = debounce(value => {
                HistoryListRenderer.renderInto(document.getElementById('bvh-hp-list'), value, 'history-page');
            }, 120);
            document.getElementById('bvh-hp-search').oninput = e => renderHistoryPageSearch(e.target.value);

            document.addEventListener('keydown', e => {
                if (e.key !== 'Escape' || !panel.classList.contains('bvh-hp-show')) return;
                panel.classList.remove('bvh-hp-show');
                setHistoryPanelOpen(false);
            });

            makeDraggable(panel, document.getElementById('bvh-hp-drag-bar'), { preventDefault: true, easing: 1, animateOnEnd: false, transformDuringDrag: true });
            // 从设置页“面板按钮条”点“显示面板对照调整”跳过来时（地址带 #bvh-panel-actions），
            // 自动把面板打开，省得用户再点一次浮标。
            if (/bvh-panel-actions/.test(location.hash)) document.getElementById('bvh-status-float')?.click();
            // 刷新按钮可能比有新记录未展示晚挂出来，挂好之后补一次状态。
            try { refreshHistoryNewBadge(); } catch (_) { /* 忽略 */ }
        }
    };

    // 在官方历史页监听卡片变化，延迟合并同步，避免每次 DOM 更新都立即扫描。
    // 【模块 M31 · 采集层：官方历史自动同步调度】
    // 在适当的页面条件下触发官方历史同步，并使用防抖/状态保护避免短时间重复启动。
    // 自动同步与手动同步共用同步核心逻辑，避免两套路径产生不同的去重和写入结果。
