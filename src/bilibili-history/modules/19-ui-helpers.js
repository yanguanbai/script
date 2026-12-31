    function makeDraggable(el, handle, options = {}) {
        const {
            margin = 8,
            allowFlushLeft = false,
            easing = 0.22,
            threshold = 0.45,
            preventDefault = false,
            animateOnEnd = true,
            suppressClickAfterDrag = false,
            transformDuringDrag = false,
            canStart = null,
            onStart = null,
            onEnd = null
        } = options;

        let drag = null;
        let didMove = false;
        let raf = 0;
        let current = null;
        let target = null;

        const clampLeft = (v, width = el.offsetWidth) => Math.max(allowFlushLeft ? 0 : margin, Math.min(window.innerWidth - width - margin, v));
        const clampTop = (v, height = el.offsetHeight) => Math.max(margin, Math.min(window.innerHeight - height - margin, v));

        const animate = () => {
            raf = 0;
            if (!current || !target) return;
            current.left += (target.left - current.left) * easing;
            current.top += (target.top - current.top) * easing;
            if (transformDuringDrag && drag) {
                const original = drag.originalTransform && drag.originalTransform !== 'none' ? `${drag.originalTransform} ` : '';
                el.style.transform = `${original}translate3d(${current.left - drag.left}px, ${current.top - drag.top}px, 0)`;
            } else {
                el.style.left = `${current.left}px`;
                el.style.top = `${current.top}px`;
            }
            const remaining = Math.abs(target.left - current.left) + Math.abs(target.top - current.top);
            if (remaining > threshold) {
                raf = requestAnimationFrame(animate);
            } else {
                current = { ...target };
                if (!(transformDuringDrag && drag)) {
                    el.style.left = `${target.left}px`;
                    el.style.top = `${target.top}px`;
                }
                if (!drag) {
                    current = null;
                    target = null;
                    el.style.transition = '';
                }
            }
        };

        handle.addEventListener('pointerdown', e => {
            if (el.dataset.bvhResizeActive === 'true') return;
            if (e.button !== 0) return;
            if (e.target.closest('button, input, textarea, select, a')) return;
            if (canStart && !canStart(e, el)) return;
            const rect = el.getBoundingClientRect();
            drag = {
                pointerId: e.pointerId,
                x: e.clientX, y: e.clientY,
                left: rect.left, top: rect.top,
                width: rect.width, height: rect.height,
                originalTransform: el.style.transform
            };
            current = { left: rect.left, top: rect.top };
            target = { left: rect.left, top: rect.top };
            didMove = false;
            if (raf) { cancelAnimationFrame(raf); raf = 0; }
            // 先把当前屏幕坐标写回 left/top，再解除 bottom 约束；否则初次拖动时浏览器会重新计算位置，面板会闪跳。
            el.style.transition = 'none';
            el.style.left = `${rect.left}px`;
            el.style.top = `${rect.top}px`;
            el.style.bottom = 'auto';
            // Window-level move/up listeners track the pointer without changing its event target.
            if (preventDefault) e.preventDefault();
            if (onStart) onStart(el);
        });

        const move = e => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!didMove && Math.abs(dx) + Math.abs(dy) > 4) {
                didMove = true;
                el.classList.add(transformDuringDrag ? 'bvh-compositor-dragging' : 'bvh-dragging');
            }
            if (!didMove) return;
            target.left = clampLeft(drag.left + dx, drag.width);
            target.top = clampTop(drag.top + dy, drag.height);
            if (!raf) raf = requestAnimationFrame(animate);
        };

        const end = e => {
            if (!drag || (e?.pointerId != null && e.pointerId !== drag.pointerId)) return;
            const finishedDrag = drag;
            const completedTarget = target ? { ...target } : null;
            drag = null;
            el.classList.remove('bvh-dragging', 'bvh-compositor-dragging');
            if (transformDuringDrag && target) {
                if (raf) { cancelAnimationFrame(raf); raf = 0; }
                target.left = clampLeft(target.left, finishedDrag.width);
                target.top = clampTop(target.top, finishedDrag.height);
                el.style.left = `${target.left}px`;
                el.style.top = `${target.top}px`;
                el.style.transform = finishedDrag.originalTransform;
                current = null;
                target = null;
                el.style.transition = '';
            } else if (animateOnEnd && target) {
                target.left = clampLeft(target.left);
                target.top = clampTop(target.top);
                if (!raf) raf = requestAnimationFrame(animate);
            } else {
                el.style.transition = 'none';
                if (target) {
                    target.left = clampLeft(target.left);
                    target.top = clampTop(target.top);
                }
            }
            if (onEnd) onEnd(didMove, completedTarget, el);
        };
        // Window-level listeners keep the interaction alive if pointer capture is rejected or lost.
        window.addEventListener('pointermove', move, { passive: !preventDefault });
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        handle.addEventListener('lostpointercapture', end);
        window.addEventListener('blur', () => end());

        if (suppressClickAfterDrag) {
            el.addEventListener('click', e => {
                if (didMove) {
                    e.preventDefault();
                    e.stopPropagation();
                    didMove = false;
                }
            }, true);
        }

        return {
            isDragging: () => !!drag,
            getDidMove: () => didMove
        };
    }

    function positionSearchHelp(help, button) {
        const rect = button.getBoundingClientRect();
        const margin = 16;
        const left = Math.max(margin, Math.min(window.innerWidth - help.offsetWidth - margin, rect.right - help.offsetWidth));
        const below = rect.bottom + 8;
        const top = below + help.offsetHeight <= window.innerHeight - margin
            ? below : Math.max(margin, rect.top - help.offsetHeight - 8);
        help.style.left = `${left}px`;
        help.style.top = `${top}px`;
    }

    // 为指定卡片提供原生尺寸调整，并把用户最后一次调整的宽高保存到脚本本地设置。
    // 【模块 M24 · 交互层：浮窗尺寸记忆】
    // 小入口卡片与两个历史搜索面板分别保存尺寸，避免不同页面相互覆盖。
    // 仅在用户拖动右下角调整尺寸后写入设置，普通内容变化不会覆盖用户偏好。
    function setupPersistentResize(el, storageKey, options = {}) {
        if (!el) return;
        const {
            minWidth = 240, minHeight = 180,
            maxWidth = Math.max(minWidth, window.innerWidth - 16),
            maxHeight = Math.max(minHeight, window.innerHeight - 16),
            skipWhenDocked = false
        } = options;
        // 不再使用浏览器原生 resize：原生抓手会让超长列表在每一帧跟着重排，且不同浏览器事件表现不一致。
        // 改用独立的轻量抓手；拖动期间隐藏内容树，只更新面板宽高，结束后一次性保存。
        el.style.resize = 'none';
        el.style.overflow = 'hidden';
        el.style.boxSizing = 'border-box';
        el.style.minWidth = `${minWidth}px`;
        el.style.minHeight = `${minHeight}px`;
        el.style.maxWidth = `${Math.max(minWidth, Math.min(maxWidth, window.innerWidth - 16))}px`;
        el.style.maxHeight = `${Math.max(minHeight, Math.min(maxHeight, window.innerHeight - 16))}px`;
        el.dataset.bvhResizable = 'true';

        const clampSize = (width, height) => ({
            width: Math.max(minWidth, Math.min(Number(width) || minWidth, window.innerWidth - 16, maxWidth)),
            height: Math.max(minHeight, Math.min(Number(height) || minHeight, window.innerHeight - 16, maxHeight))
        });
        try {
            const saved = GM_getValue(storageKey, null);
            if (saved && Number(saved.width) > 0 && Number(saved.height) > 0) {
                const size = clampSize(saved.width, saved.height);
                el.style.width = `${size.width}px`;
                el.style.height = `${size.height}px`;
            }
        } catch (_) { /* 读取尺寸设置失败时使用默认尺寸 */ }

        let resizeStarted = false;
        let startX = 0, startY = 0, startWidth = 0, startHeight = 0;
        let startLeft = 0, startTop = 0;
        let resizeRaf = 0;
        let pendingWidth = 0, pendingHeight = 0;
        let resizePointerId = null;
        let resizePreview = null;
        let originalVisibility = '';

        let handle = el.querySelector(':scope > .bvh-resize-handle');
        if (!handle) {
            handle = document.createElement('div');
            handle.className = 'bvh-resize-handle';
            handle.setAttribute('aria-hidden', 'true');
            el.appendChild(handle);
        }

        // 拖动期间只更新独立预览框，不逐帧改变真实面板尺寸；真正宽高只在松开时应用一次。
        const applyPendingSize = () => {
            resizeRaf = 0;
            if (!resizeStarted || !el.isConnected || !resizePreview) return;
            const size = clampSize(pendingWidth, pendingHeight);
            resizePreview.style.width = `${size.width}px`;
            resizePreview.style.height = `${size.height}px`;
            const label = resizePreview.firstElementChild;
            if (label) label.textContent = `${Math.round(size.width)} × ${Math.round(size.height)}`;
        };
        const finishResize = event => {
            if (!resizeStarted || (event?.pointerId != null && resizePointerId != null && event.pointerId !== resizePointerId)) return;
            resizeStarted = false;
            resizePointerId = null;
            if (resizeRaf) {
                cancelAnimationFrame(resizeRaf);
                resizeRaf = 0;
            }
            // pointerup 可能早于下一帧；直接应用最后一次尺寸，避免丢掉最后几像素。
            const finalSize = clampSize(pendingWidth, pendingHeight);
            el.style.width = `${finalSize.width}px`;
            el.style.height = `${finalSize.height}px`;
            el.classList.remove('bvh-resizing');
            el.style.visibility = originalVisibility;
            if (resizePreview) {
                resizePreview.remove();
                resizePreview = null;
            }
            delete el.dataset.bvhResizeActive;
            try { handle.releasePointerCapture?.(event?.pointerId); } catch (_) { /* 指针捕获可能已自动释放 */ }
            el.dispatchEvent(new CustomEvent('bvh-resize-end', { bubbles: false }));
            const rect = el.getBoundingClientRect();
            const size = clampSize(rect.width, rect.height);
            el.style.width = `${size.width}px`;
            el.style.height = `${size.height}px`;
            try { GM_setValue(storageKey, { width: Math.round(size.width), height: Math.round(size.height) }); }
            catch (_) { /* 尺寸记忆失败不影响卡片使用 */ }
        };
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || resizeStarted || (skipWhenDocked && el.classList.contains('bvh-docked'))) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = el.getBoundingClientRect();
            resizeStarted = true;
            resizePointerId = event.pointerId;
            startX = event.clientX;
            startY = event.clientY;
            startWidth = rect.width;
            startHeight = rect.height;
            startLeft = rect.left;
            startTop = rect.top;
            pendingWidth = startWidth;
            pendingHeight = startHeight;
            originalVisibility = el.style.visibility;
            resizePreview = document.createElement('div');
            resizePreview.className = 'bvh-resize-preview';
            Object.assign(resizePreview.style, {
                position: 'fixed', left: `${startLeft}px`, top: `${startTop}px`,
                width: `${startWidth}px`, height: `${startHeight}px`, boxSizing: 'border-box',
                zIndex: '2147483647', pointerEvents: 'none', overflow: 'hidden',
                borderRadius: '12px', boxShadow: 'none',
                backdropFilter: 'none', webkitBackdropFilter: 'none'
            });
            const previewLabel = document.createElement('div');
            previewLabel.textContent = `${Math.round(startWidth)} × ${Math.round(startHeight)}`;
            Object.assign(previewLabel.style, {
                position: 'absolute', left: '12px', top: '10px',
                font: '600 13px/1.4 sans-serif', whiteSpace: 'nowrap'
            });
            resizePreview.appendChild(previewLabel);
            document.body.appendChild(resizePreview);
            el.style.visibility = 'hidden';
            el.classList.add('bvh-resizing');
            if (el.id === 'bvh-history-panel') el.dataset.bvhUserPositioned = 'true';
            el.dataset.bvhResizeActive = 'true';
            handle.setPointerCapture?.(event.pointerId);
            el.dispatchEvent(new CustomEvent('bvh-resize-start', { bubbles: false }));
        });
        handle.addEventListener('pointermove', event => {
            if (!resizeStarted || event.pointerId !== resizePointerId) return;
            event.preventDefault();
            pendingWidth = startWidth + event.clientX - startX;
            pendingHeight = startHeight + event.clientY - startY;
            if (!resizeRaf) resizeRaf = requestAnimationFrame(applyPendingSize);
        });
        handle.addEventListener('pointerup', finishResize);
        handle.addEventListener('pointercancel', finishResize);
        // 兜底处理指针在拖动中离开抓手/面板的情况。
        window.addEventListener('pointerup', finishResize, true);
        window.addEventListener('pointercancel', finishResize, true);
        window.addEventListener('resize', () => {
            if (!el.isConnected || resizeStarted) return;
            const rect = el.getBoundingClientRect();
            const size = clampSize(rect.width, rect.height);
            el.style.maxWidth = `${Math.max(minWidth, Math.min(maxWidth, window.innerWidth - 16))}px`;
            el.style.maxHeight = `${Math.max(minHeight, Math.min(maxHeight, window.innerHeight - 16))}px`;
            if (rect.width > window.innerWidth - 16 || rect.height > window.innerHeight - 16) {
                el.style.width = `${size.width}px`;
                el.style.height = `${size.height}px`;
            }
        });
    }

    // ── 历史页面板底部按钮条：内部框架尺寸 ──
    // 为什么放设置里而不是放面板上：按钮条在面板内部，外面既拖不到也点不准，误触只会改到别的控件。
    // 面板整体宽高不在这里——那个直接拖面板右下角边框就能调。
    const HP_ACTIONS_HEIGHT_KEY = 'BVH_HP_ACTIONS_HEIGHT_V1';
    const HP_ACTIONS_HEIGHT = { min: 24, max: 56, default: 34 };

    // 读取记住的按钮高度；越界或存坏了回默认值。
    function readHpActionsHeight() {
        let saved;
        try { saved = Number(GM_getValue(HP_ACTIONS_HEIGHT_KEY, HP_ACTIONS_HEIGHT.default)); }
        catch (_) { saved = HP_ACTIONS_HEIGHT.default; }
        if (!Number.isFinite(saved)) return HP_ACTIONS_HEIGHT.default;
        return Math.round(Math.max(HP_ACTIONS_HEIGHT.min, Math.min(HP_ACTIONS_HEIGHT.max, saved)));
    }

    // 改一个 CSS 变量就够了：按钮样式里 min-height 读的就是它，历史页与播放页两处共用。
    function applyHpActionsHeight(px) {
        const numeric = Number(px);
        const height = Number.isFinite(numeric)
            ? Math.round(Math.max(HP_ACTIONS_HEIGHT.min, Math.min(HP_ACTIONS_HEIGHT.max, numeric)))
            : HP_ACTIONS_HEIGHT.default;
        document.documentElement.style.setProperty('--bvh-hp-actions-btn-height', `${height}px`);
        return height;
    }

    function writeHpActionsHeight(px) {
        const height = applyHpActionsHeight(px);
        try { GM_setValue(HP_ACTIONS_HEIGHT_KEY, height); }
        catch (_) { /* 记住失败不影响本次显示 */ }
        return height;
    }

    // 预览：把历史页面板半透明地浮到最上层，并对指针“透明”——鼠标点上去会直接穿透到下面的设置窗口。
    // 这样既能看清真实按钮条高度，又不会挡住、拖不动设置页；面板原本关着的，预览结束自动关回去，
    // left/bottom/zIndex/opacity/pointer-events 全部还原，不污染用户自己的布局。
    function beginHistoryPanelPreview(overlay) {
        const panel = document.getElementById('bvh-history-page-panel');
        if (!panel) return null;
        const state = {
            panel,
            overlay: overlay || null,
            wasOpen: panel.classList.contains('bvh-hp-show'),
            openedByUs: false,
            left: panel.style.left,
            bottom: panel.style.bottom,
            zIndex: panel.style.zIndex,
            opacity: panel.style.opacity,
            pointerEvents: panel.style.pointerEvents
        };
        if (!state.wasOpen) {
            const float = document.getElementById('bvh-status-float');
            if (float) float.click();
            else panel.classList.add('bvh-hp-show');
            state.openedByUs = panel.classList.contains('bvh-hp-show');
        }
        panel.style.left = '8px';
        panel.style.zIndex = '10051';
        // 半透明 + 不吃鼠标事件：看得见、点得穿，设置窗口里的滑轨照常拖。
        panel.style.opacity = '0.68';
        panel.style.pointerEvents = 'none';
        panel.dataset.bvhPreview = 'true';
        return state;
    }

    function endHistoryPanelPreview(state) {
        if (!state) return;
        if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
        const panel = state.panel;
        if (panel && panel.isConnected) {
            delete panel.dataset.bvhPreview;
            panel.style.zIndex = state.zIndex;
            panel.style.left = state.left;
            panel.style.bottom = state.bottom;
            panel.style.opacity = state.opacity;
            panel.style.pointerEvents = state.pointerEvents;
            if (state.openedByUs && panel.classList.contains('bvh-hp-show')) {
                const float = document.getElementById('bvh-status-float');
                if (float) float.click();
                else panel.classList.remove('bvh-hp-show');
            }
        }
        state.panel = null;
    }

    // 让状态浮窗能够拖动、靠边停靠，并在鼠标移入时暂时展开。
    // 【模块 M25 · 交互层：悬浮窗停靠与边缘吸附】
    // 在拖动完成后处理浮窗的位置与边缘停靠效果，让悬浮窗既能自由移动，也能保持在可访问的位置。
    // 该模块只负责位置/交互，不负责判断当前视频是否有本地观看记录。
    function makeDockableFloat(dom) {
        let dockTimer = null;
        let draggable = null;

        const dockLeft = () => {
            // 历史面板打开期间保持入口当前状态；不要在面板显示时再次停靠、改写 top。
            if (!dom.isConnected || dom.dataset.bvhPanelOpen === 'true' || dom.matches(':hover') || (draggable && draggable.isDragging())) return;
            const rect = dom.getBoundingClientRect();
            if (rect.left > window.innerWidth * 0.55) {
                dom.classList.remove('bvh-docked', 'bvh-docked-right');
                return;
            }
            // 鼠标悬停时 rect.height 是展开后的高度，不能用它限制停靠位置；否则离开时会把 top 往上挤。
            const savedDockHeight = parseFloat(dom.style.getPropertyValue('--bvh-dock-height'))
                || Number(dom.dataset.bvhDockHeight) || 0;
            const dockHeight = Math.max(48, savedDockHeight || rect.height);
            dom.style.setProperty('--bvh-dock-height', `${dockHeight}px`);
            dom.dataset.bvhDockHeight = String(dockHeight);
            dom.style.transition = '';
            dom.style.bottom = 'auto';
            // 点击展开/收起会暂时改变卡片尺寸；停靠时沿用上次记录的 top，只按折叠高度校验边界。
            const rememberedTop = Number(dom.dataset.bvhDockTop);
            const alreadyDocked = dom.classList.contains('bvh-docked');
            // 已停靠入口不因 hover 展开后的实时 rect 改写坐标；只有首次停靠或视口边界校正才计算 top。
            const desiredTop = alreadyDocked && Number.isFinite(rememberedTop) && dom.dataset.bvhDockTop !== ''
                ? rememberedTop
                : (Number.isFinite(rememberedTop) && dom.dataset.bvhDockTop !== '' ? rememberedTop : rect.top);
            const dockTop = Math.max(8, Math.min(desiredTop, window.innerHeight - dockHeight - 8));
            if (!alreadyDocked || Math.abs((parseFloat(dom.style.top) || 0) - dockTop) > 1) {
                dom.style.top = `${dockTop}px`;
            }
            dom.dataset.bvhDockTop = String(dockTop);
            dom.classList.remove('bvh-docked-right');
            dom.classList.add('bvh-docked');
            dom.style.left = '0px';
        };

        const scheduleDock = (delay = 900) => {
            clearTimeout(dockTimer);
            dockTimer = null;
            if (dom.dataset.bvhPanelOpen === 'true') return;
            dockTimer = setTimeout(dockLeft, delay);
        };
        // 让打开/关闭历史面板的逻辑能暂停或恢复自动停靠计时，不必重建拖拽实例。
        dom._bvhCancelDock = () => {
            clearTimeout(dockTimer);
            dockTimer = null;
        };
        dom._bvhResumeDock = (delay = 900) => scheduleDock(delay);

        draggable = makeDraggable(dom, dom, {
            animateOnEnd: false,
            suppressClickAfterDrag: true,
            allowFlushLeft: true,
            onStart: () => {
                dom.classList.remove('bvh-docked', 'bvh-docked-right');
            },
            onEnd: (didMove, target) => {
                if (!didMove || !target) return;
                const left = target.left, top = target.top;
                dom.style.left = `${left <= window.innerWidth * .45 ? 0 : left}px`;
                dom.style.top = `${top}px`;
                dom.dataset.bvhDockTop = String(top);
                if (left <= window.innerWidth * .45) scheduleDock(700);
            }
        });

        dom.addEventListener('mouseenter', () => {
            clearTimeout(dockTimer);
            if (dom.classList.contains('bvh-docked')) dom.style.left = '0px';
        });
        dom.addEventListener('mouseleave', () => scheduleDock(900));

        scheduleDock(2600);
    }

    // 记录编辑弹窗打开时锁住背景滚轮；关闭弹窗后延迟 200ms 解锁，弹窗自身仍可滚动。
    let recordDialogWheelLocked = false;
    let recordDialogWheelUnlockTimer = null;
    document.addEventListener('wheel', event => {
        const overlay = document.querySelector('.bvh-record-dialog-overlay');
        if (overlay && event.target instanceof Node && event.target !== overlay && overlay.contains(event.target)) return;
        if (!overlay && !recordDialogWheelLocked) return;
        event.preventDefault();
    }, { capture: true, passive: false });

    // 一次性注入脚本使用的样式，避免把样式散落在各个 DOM 创建函数中。
    // 【模块 M26 · 样式层：注入脚本界面样式】
    // 统一添加历史列表、卡片标记、播放页悬浮窗和相关控件的 CSS。
    // 样式与功能逻辑分离；调整视觉效果时应避免改变 DOM 身份识别或记录读写流程。
