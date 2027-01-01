    function injectStyle() {
        // 片段按原始 CSS 顺序声明；主题覆盖仍在基础规则之后。
        const styleFragments = {
            cardBadges: `
            /* [族 E · 卡片角标] 视频卡片左上角来源标签与底部进度条；由 startCardBadgeRenderer 注入。 */
            .bvh-tag {
                position: absolute; top: 8px; left: 8px; padding: 2px 6px;
                background: rgba(0,0,0,.75); color: #fff; font-size: 11px;
                border-radius: 4px; z-index: 10; border: 1px solid rgba(255,255,0,.2);
                backdrop-filter: blur(4px); pointer-events: none;
            }
            .bvh-progress-container {
                position: absolute; bottom: 0; left: 0; width: 100%; height: 4px;
                background: rgba(255,255,255,.2); z-index: 11;
            }
            .bvh-progress-bar { height: 100%; background: #fb7299; box-shadow: 0 0 5px #fb7299; }
            `,
            playbackFloat: `
            /* [族 A · 玻璃面板] 播放页左下角悬浮卡：毛玻璃外壳、拖拽与缩放过渡、停靠态。 */
            #bvh-status-float {
                position: fixed; bottom: 20px; left: 20px; box-sizing: border-box;
                background: rgba(255,255,255,.76); color: #30323a;
                border: 1px solid rgba(255,255,255,.72); border-left: 4px solid #fb7299;
                border-radius: 16px;
                box-shadow: 0 10px 34px rgba(35,25,40,.15), inset 0 1px 0 rgba(255,255,255,.8);
                backdrop-filter: blur(18px) saturate(1.35);
                -webkit-backdrop-filter: blur(18px) saturate(1.35);
                padding: 14px 16px; z-index: 10000; cursor: grab; user-select: none;
                max-width: 280px; min-width: 210px; overflow: hidden;
                transform-origin: left center;
                transition: left .42s cubic-bezier(.22,1,.36,1), top .42s cubic-bezier(.22,1,.36,1),
                    width .42s cubic-bezier(.22,1,.36,1), min-width .42s ease, max-width .42s ease,
                    padding .42s cubic-bezier(.22,1,.36,1), border-radius .42s ease,
                    transform .42s cubic-bezier(.22,1,.36,1), box-shadow .42s ease, background .42s ease;
                will-change: left, top, width, transform;
            }
            #bvh-status-float:active { cursor: grabbing; }
            #bvh-status-float.bvh-resizing { transition: none !important; cursor: nwse-resize; }
            #bvh-status-float.bvh-docked {
                resize: none;
                width: 5px !important; min-width: 5px; max-width: 5px;
                height: var(--bvh-dock-height, auto); min-height: 48px;
                padding: 0; border: 0; border-radius: 0 12px 12px 0;
                background: #fb7299; box-shadow: 0 4px 18px rgba(251,114,153,.32); cursor: pointer;
            }
            #bvh-status-float.bvh-docked:hover,
            #bvh-status-float.bvh-docked:focus-within {
                /* 展开尺寸按当前视口计算，拖拽边界也使用展开后的实际 offsetWidth。 */
                width: min(250px, calc(100vw - 16px)) !important;
                min-width: min(210px, calc(100vw - 16px)); max-width: calc(100vw - 16px); height: auto;
                padding: 14px 16px; background: rgba(255,255,255,.82);
                border: 1px solid rgba(255,255,255,.72); border-left: 4px solid #fb7299;
                border-radius: 16px; box-shadow: 0 14px 38px rgba(35,25,40,.2);
                transform: none; cursor: grab;
            }
            #bvh-status-float.bvh-docked > * { opacity: 0; pointer-events: none; transition: opacity .16s ease; }
            #bvh-status-float.bvh-docked:hover > *,
            #bvh-status-float.bvh-docked:focus-within > * { opacity: 1; pointer-events: auto; transition-delay: .08s; }

            `,
            playbackMenu: `
            /* [族 A/F · 面板与菜单] 播放悬浮窗的展开菜单与拖动把手。 */
            #bvh-menu-panel {
                position:fixed; bottom:80px; left:20px; width:246px; box-sizing:border-box;
                padding:13px; z-index:10001; display:none; overflow:hidden;
                color:#39343d; border:1px solid rgba(255,255,255,.82); border-radius:17px;
                background:rgba(255,255,255,.82); box-shadow:0 14px 38px rgba(35,25,40,.18),inset 0 1px 0 rgba(255,255,255,.9);
                backdrop-filter:blur(22px) saturate(1.4); -webkit-backdrop-filter:blur(22px) saturate(1.4);
                animation:bvh-panel-in .24s cubic-bezier(.2,1,.3,1) both;
            }
            .bvh-playback-menu-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 1px 11px; }
            .bvh-playback-menu-head strong { color:#45404a; font-size:13px; letter-spacing:.2px; }
            .bvh-playback-menu-head span { padding:3px 7px; border-radius:20px; color:#d7658b; background:rgba(251,114,153,.10); font-size:9px; letter-spacing:.5px; }
            .bvh-playback-storage { padding:9px 10px 10px; margin-bottom:9px; border:1px solid rgba(120,105,130,.10); border-radius:11px; background:rgba(255,255,255,.46); }
            #bvh-menu-panel .bvh-storage-info { margin:0 0 8px; padding:0; border:0; color:#77717c; font-size:10px; line-height:1.5; }
            .bvh-storage-meter { height:5px; overflow:hidden; border-radius:10px; background:rgba(150,140,155,.15); box-shadow:inset 0 1px 2px rgba(65,55,75,.08); }
            .bvh-storage-meter i { display:block; height:100%; width:0; border-radius:inherit; background:linear-gradient(90deg,#fb7299,#f6a0b9); box-shadow:0 0 8px rgba(251,114,153,.28); transition:width .25s ease; }
            #bvh-menu-panel .bvh-warn-text { margin-top:7px; color:#d7655b; font-size:10px; }
            #bvh-menu-panel .bvh-playback-actions { display:grid; grid-template-columns:1fr; gap:7px; }
            #bvh-menu-panel button {
                display:block; width:100%; margin:0; padding:9px 11px; border:1px solid rgba(220,210,220,.75);
                border-radius:10px; background:rgba(255,255,255,.62); color:#514852; font-size:12px;
                cursor:pointer; transition:background .2s ease,border-color .2s ease,transform .2s ease,box-shadow .2s ease;
            }
            #bvh-menu-panel button:hover { background:#fff0f5; border-color:#ffc2d2; color:#d85e87; transform:translateY(-1px); box-shadow:0 4px 12px rgba(251,114,153,.10); }
            #bvh-menu-panel #bvh-show-history { border-color:rgba(251,114,153,.32); background:linear-gradient(110deg,rgba(251,114,153,.14),rgba(255,255,255,.78)); color:#c85d83; font-weight:650; }


            `,
            settingsBase: `
            /* [族 A · 玻璃面板] 设置窗口骨架与表单：行、说明块、数值滑轨、开关、冷库块；由 createSettingsWindow 生成。 */
            /* 设置窗口：浅色磨砂玻璃面板，B站粉色液体滑轨与数值输入共用同一数值。 */
            #bvh-settings-overlay { position:fixed; inset:0; z-index:10050; display:none; align-items:center; justify-content:center; padding:16px; background:rgba(35,25,40,.25); backdrop-filter:blur(8px) saturate(1.2); -webkit-backdrop-filter:blur(8px) saturate(1.2); }
            .bvh-settings-dialog { width:min(680px,calc(100vw - 24px)); max-height:min(86vh,820px); display:flex; flex-direction:column; overflow:hidden; border:1px solid rgba(255,255,255,.82); border-radius:20px; background:rgba(255,255,255,.82); color:#30323a; box-shadow:0 18px 55px rgba(35,25,40,.22),inset 0 1px 0 rgba(255,255,255,.92); backdrop-filter:blur(24px) saturate(1.4); -webkit-backdrop-filter:blur(24px) saturate(1.4); }
            .bvh-settings-header,.bvh-settings-footer { display:flex; align-items:center; justify-content:space-between; padding:17px 21px; border-bottom:1px solid rgba(80,75,95,.10); }
            .bvh-settings-header { background:linear-gradient(105deg,rgba(251,114,153,.12),rgba(255,255,255,.12) 65%,rgba(130,155,255,.10)); }
            .bvh-settings-heading { display:flex; flex-direction:column; gap:0; }
            .bvh-settings-header strong { color:#30323a; font-size:16px; letter-spacing:.4px; }
            .bvh-settings-header small { color:#8a8490; font-size:10px; letter-spacing:1.5px; text-transform:uppercase; }
            .bvh-settings-header button { border:1px solid rgba(110,100,120,.15); border-radius:10px; width:32px; height:32px; cursor:pointer; background:rgba(255,255,255,.58); color:#6d6671; font-size:20px; transition:.2s ease; box-shadow:inset 0 1px 0 rgba(255,255,255,.8); }
            .bvh-settings-header button:hover { color:#fb7299; background:rgba(255,255,255,.9); border-color:rgba(251,114,153,.35); transform:rotate(90deg); }
            /* 顶部内边距必须为 0：吸顶以滚动容器的 padding box 为界，容器若留 top padding，
               那一条空带不归吸顶栏覆盖，滚动内容会从栏上方穿过去形成缝。
               原来的顶部留白改由 .bvh-settings-dock 自己的 padding-top 承担。 */
            .bvh-settings-body { overflow:auto; padding:0 21px 18px; scrollbar-width:thin; scrollbar-color:rgba(150,130,155,.4) transparent; }
            .bvh-setting-group { padding:13px 0 16px; border-bottom:1px solid rgba(80,75,95,.10); }
            .bvh-setting-group h4 { display:flex; align-items:center; gap:9px; margin:2px 0 15px; color:#665d6b; font-size:12px; letter-spacing:1px; }
            .bvh-setting-group h4:before { content:""; width:3px; height:13px; border-radius:3px; background:linear-gradient(#fb7299,#9c8bff); box-shadow:0 0 9px rgba(251,114,153,.28); }
            .bvh-setting-row { display:grid; grid-template-columns:minmax(155px, .9fr) minmax(230px,1.1fr); align-items:center; gap:20px; margin:17px 0; font-size:12px; }
            .bvh-setting-row > span { display:flex; align-items:center; gap:7px; color:#45404a; }
            .bvh-setting-row small { color:#d7658b; cursor:help; font-size:12px; transition:color .2s; }
            .bvh-setting-row small:hover { color:#a94c70; }
            .bvh-setting-row b { margin-left:auto; color:#c75e83; white-space:nowrap; font-variant-numeric:tabular-nums; }
            .bvh-setting-control { display:grid; grid-template-columns:minmax(0,1fr) 78px; align-items:center; gap:13px; min-width:0; }
            /* ── 数值滑轨本体（族 B） ── */
            .bvh-liquid-slider { position:relative; height:46px; display:flex; align-items:center; min-width:0; isolation:isolate; padding:0 2px; touch-action:none; }
            .bvh-liquid-track { position:absolute; left:2px; right:2px; top:15px; height:12px; transform:translateY(-50%); overflow:hidden; border-radius:99px; background:linear-gradient(180deg,rgba(120,112,130,.19),rgba(150,140,155,.12)); border:1px solid rgba(120,112,135,.13); box-shadow:inset 0 2px 4px rgba(65,55,75,.12),0 1px 0 rgba(255,255,255,.85); }
            .bvh-liquid-fill { position:absolute; inset:0 auto 0 0; width:50%; border-radius:99px; background:linear-gradient(90deg,#fb7299 0%,#ff8eaa 58%,#f7a4bd 100%); box-shadow:0 0 10px rgba(251,114,153,.30); transition:width .12s cubic-bezier(.22,.8,.24,1),filter .2s ease; }
            .bvh-liquid-fill:before { content:""; position:absolute; inset:1px 2px auto 2px; height:42%; border-radius:99px; background:linear-gradient(90deg,rgba(255,255,255,.72),rgba(255,255,255,.22),rgba(255,255,255,.55)); opacity:.82; }
            .bvh-liquid-fill:after { content:""; position:absolute; top:-5px; right:-10px; width:26px; height:24px; border-radius:50%; background:rgba(255,255,255,.32); filter:blur(5px); }
            .bvh-liquid-slider:after { content:""; position:absolute; left:var(--bvh-thumb-position,50%); top:15px; width:19px; height:19px; transform:translate(-50%,-50%); border:2px solid rgba(255,255,255,.98); border-radius:50%; background:linear-gradient(145deg,#fff 0%,#ffe4ec 38%,#fb7299 100%); box-shadow:0 2px 7px rgba(190,75,115,.25),0 0 0 3px rgba(251,114,153,.13),inset 0 1px 2px rgba(255,255,255,.95); pointer-events:none; transition:transform .18s cubic-bezier(.2,.8,.2,1),box-shadow .18s ease; z-index:3; }
            .bvh-liquid-slider:active:after { transform:translate(-50%,-50%) scale(1.12); box-shadow:0 3px 10px rgba(190,75,115,.3),0 0 0 5px rgba(251,114,153,.13),inset 0 1px 2px rgba(255,255,255,.95); }
            .bvh-liquid-slider input[type=range] { position:absolute; inset:0; z-index:2; width:100%; height:100%; margin:0; opacity:0; cursor:grab; pointer-events:none; appearance:none; -webkit-appearance:none; }
            .bvh-liquid-slider input[type=range]:active { cursor:grabbing; }
            .bvh-liquid-slider input[type=range]::-webkit-slider-thumb { appearance:none; -webkit-appearance:none; width:28px; height:28px; }
            .bvh-liquid-slider input[type=range]::-moz-range-thumb { width:28px; height:28px; border:0; background:transparent; }
            .bvh-slider-markers { position:absolute; inset:0; z-index:4; pointer-events:none; }
            .bvh-slider-node { position:absolute; top:15px; width:16px; height:16px; padding:0; border:0; border-radius:50%; transform:translate(-50%,-50%); background:transparent; cursor:pointer; pointer-events:auto; }
            .bvh-slider-node:after { content:""; position:absolute; left:50%; top:50%; width:5px; height:5px; transform:translate(-50%,-50%); border:1px solid rgba(255,255,255,.95); border-radius:50%; background:#d8cbd1; box-shadow:0 1px 2px rgba(80,50,65,.18); transition:all .16s ease; }
            .bvh-slider-node span { position:absolute; left:50%; top:13px; transform:translateX(-50%); color:#92838b; font-size:9px; line-height:12px; white-space:nowrap; font-variant-numeric:tabular-nums; pointer-events:none; }
            .bvh-slider-node:hover:after,.bvh-slider-node.is-active:after { width:8px; height:8px; border-color:#fff; background:#fb7299; box-shadow:0 0 0 2px rgba(251,114,153,.16),0 0 7px rgba(251,114,153,.42); }
            .bvh-slider-node.is-active span { color:#d95f87; font-weight:700; }
            .bvh-setting-number { width:78px; box-sizing:border-box; padding:8px 7px; border:1px solid rgba(120,105,130,.18); border-radius:11px; outline:none; background:rgba(255,255,255,.58); color:#39333d; text-align:center; font-size:12px; font-variant-numeric:tabular-nums; box-shadow:inset 0 1px 3px rgba(75,60,85,.06),0 1px 0 rgba(255,255,255,.8); transition:border-color .2s,box-shadow .2s,background .2s; }
            .bvh-setting-number:focus { border-color:rgba(251,114,153,.65); background:rgba(255,255,255,.92); box-shadow:0 0 0 3px rgba(251,114,153,.12),0 3px 12px rgba(80,60,90,.08); }
            .bvh-setting-row select { width:100%; padding:9px 11px; border:1px solid rgba(120,105,130,.18); border-radius:10px; outline:none; background:rgba(255,255,255,.65); color:#39333d; transition:border-color .2s,box-shadow .2s; }
            .bvh-setting-row select:focus { border-color:rgba(251,114,153,.65); box-shadow:0 0 0 3px rgba(251,114,153,.12); }
            .bvh-setting-note { margin:8px 0 0; padding:10px 12px; border:1px solid rgba(120,105,130,.12); border-radius:10px; background:rgba(255,255,255,.38); color:#77717c; font-size:11px; line-height:1.7; }
            .bvh-settings-footer { justify-content:flex-end; gap:9px; border-top:1px solid rgba(80,75,95,.10); border-bottom:0; background:rgba(255,255,255,.22); }
            .bvh-settings-footer button { padding:9px 17px; border:1px solid rgba(120,105,130,.16); border-radius:10px; background:rgba(255,255,255,.58); cursor:pointer; color:#655d68; transition:.2s ease; }
            .bvh-settings-footer button:hover { background:rgba(255,255,255,.92); color:#38313b; }
            /* ── 开关行（族 C） ── */
            .bvh-setting-row:has(> .bvh-toggle-input) { position:relative; cursor:pointer; }
            .bvh-setting-row > .bvh-toggle-input { position:absolute; right:0; width:48px; height:28px; opacity:0; cursor:pointer; z-index:1; }
            .bvh-setting-row > .bvh-toggle-track { justify-self:end; width:48px; height:28px; border-radius:20px; border:1px solid var(--bvh-theme-border,#eadfe5); background:var(--bvh-theme-card,#fff); transition:background .2s,border-color .2s; box-sizing:border-box; }
            .bvh-toggle-track::after { content:''; display:block; width:20px; height:20px; margin:3px; border-radius:50%; background:var(--bvh-theme-muted,#77717c); transition:transform .2s,background .2s; }
            .bvh-toggle-input:checked + .bvh-toggle-track { background:var(--bvh-theme-accent,#fb7299); border-color:var(--bvh-theme-accent,#fb7299); }
            .bvh-toggle-input:checked + .bvh-toggle-track::after { transform:translateX(20px); background:#fff; }
            .bvh-toggle-input:focus-visible + .bvh-toggle-track { outline:2px solid var(--bvh-theme-accent,#fb7299); outline-offset:2px; }
            /* ── 冷库管理块 ── */
            .bvh-cold-management { display:flex; flex-wrap:wrap; align-items:center; gap:9px; }
            .bvh-cold-management button { padding:9px 17px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:10px; background:var(--bvh-theme-card,#fff); color:var(--bvh-theme-settings-text,#624b54); cursor:pointer; transition:transform .2s,background .2s; }
            .bvh-cold-management button:hover { transform:translateY(-1px); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 12%,var(--bvh-theme-card,#fff)); }
            .bvh-cold-inventory { width:100%; min-width:0; padding:12px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:8px; background:color-mix(in srgb,var(--bvh-theme-card,#fff) 88%,transparent); }
            .bvh-cold-inventory-header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; color:var(--bvh-theme-settings-text,#624b54); }
            .bvh-cold-inventory-header button { padding:6px 10px; }
            .bvh-cold-database { padding:9px 0; border-top:1px solid var(--bvh-theme-border,#eadfe5); overflow-wrap:anywhere; }
            .bvh-cold-database:first-child { border-top:0; }
            .bvh-cold-database strong { display:block; margin-bottom:3px; }
            .bvh-cold-database small { display:block; color:var(--bvh-theme-muted,#77717c); line-height:1.6; }
            .bvh-cold-database button { margin-top:7px; padding:5px 9px; font-size:12px; }
            /* ── 不可用状态族 ── */
            /* 用于 DB 主存模式下被停用的控件：保留形状、降低存在感、给出禁止光标，避免“看着能点其实不能用”。 */
            .bvh-cold-management button:disabled, .bvh-setting-group button:disabled { color:color-mix(in srgb,var(--bvh-theme-muted,#77717c) 78%,transparent); border-color:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 60%,transparent); background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); cursor:not-allowed; transform:none; }
            .bvh-cold-management button:disabled:hover, .bvh-setting-group button:disabled:hover { transform:none; background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); }
            .bvh-setting-row:has(input:disabled) { opacity:.48; cursor:not-allowed; }
            .bvh-setting-row > .bvh-toggle-input:disabled + .bvh-toggle-track { opacity:.5; filter:grayscale(1); }
            .bvh-setting-row > .bvh-toggle-input:disabled { cursor:not-allowed; }
            .bvh-primary-note { padding:10px 12px; border-radius:9px; border:1px dashed color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 40%,transparent); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 7%,var(--bvh-theme-card,#fff)); }
            /* ── 忙碌遮罩族 ── */
            /* 长任务期间盖住整个设置窗口：转圈 + 一句“在等什么”，同时拦截全部点击，避免重复触发。 */
            .bvh-settings-dialog { position:relative; }
            .bvh-settings-busy { position:absolute; inset:0; z-index:9; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:12px; border-radius:inherit; background:linear-gradient(rgba(18,14,22,.12),rgba(18,14,22,.12)),color-mix(in srgb,var(--bvh-theme-card,#fff) 78%,transparent); backdrop-filter:blur(4px) saturate(1.2); -webkit-backdrop-filter:blur(4px); cursor:progress; }
            .bvh-settings-busy[hidden] { display:none; }
            .bvh-settings-spinner { width:36px; height:36px; border-radius:50%; border:3px solid color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 22%,transparent); border-top-color:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 92%,transparent); animation:bvh-busy-spin .85s linear infinite; }
            .bvh-settings-busy p { margin:0; padding:0 24px; color:var(--bvh-theme-settings-text,#624b54); font-size:13px; line-height:1.7; text-align:center; }
            @keyframes bvh-busy-spin { to { transform:rotate(360deg); } }
            .bvh-toast-host { position:fixed; left:0; right:0; bottom:28px; z-index:2147483000; display:flex; flex-direction:column; align-items:center; gap:8px; pointer-events:none; }
            .bvh-toast { max-width:min(760px,86vw); padding:12px 18px; border-radius:12px; background:rgba(28,22,30,.96); color:#fff; font-size:13px; line-height:1.75; box-shadow:0 8px 24px rgba(0,0,0,.3); animation:bvh-toast-in .18s ease-out; }
            @keyframes bvh-toast-in { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:translateY(0); } }
            /* ── 设置页新增族：分组导航 / 备份闸门 / 日期范围 / 运行日志 ── */
            /* 这些元素只为“功能可见、可解释”服务，沿用同一套主题变量，不引入独立配色。 */
            .bvh-settings-nav { display:flex; flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; gap:6px; margin:0 0 5px; }
            .bvh-settings-nav::-webkit-scrollbar { height:0; }
            /* 导航与二级目录合成一条吸顶栏：滚到任何分组，两级目录都停在内容区顶部，
               不再出现“目录留在首屏、人已经滚进分组里看不到”的情况。 */
            .bvh-settings-dock { position:sticky; top:0; z-index:6; margin:0 0 2px; padding:13px 0 7px; background:var(--bvh-theme-panel,#f7f7f9); box-shadow:0 6px 10px -8px rgba(90,70,95,.35); }
            /* 兜底遮盖：万一某档布局的内边距没归零，栏上方仍会被同色补住，不留缝。 */
            .bvh-settings-dock:before { content:""; position:absolute; left:0; right:0; bottom:100%; height:40px; background:inherit; }
            .bvh-settings-body { --bvh-dock-h:0px; }
            .bvh-setting-group h4, .bvh-setting-group h5.bvh-sub { scroll-margin-top:calc(var(--bvh-dock-h, 0px) + 10px); }
            .bvh-settings-nav button { padding:6px 12px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:999px; background:var(--bvh-theme-card,#fff); color:var(--bvh-theme-muted,#77717c); font-size:12px; cursor:pointer; transition:color .2s,border-color .2s,background .2s; }
            .bvh-settings-nav button:hover { color:var(--bvh-theme-accent,#fb7299); border-color:var(--bvh-theme-accent,#fb7299); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 10%,var(--bvh-theme-card,#fff)); }
            .bvh-setting-group h5 { margin:14px 0 8px; color:var(--bvh-theme-settings-text,#624b54); font-size:13px; letter-spacing:.6px; }
            /* 二级目录：点一级分组后在导航下方列出该组小节，滚动时同步高亮当前小节。 */
            .bvh-settings-nav button.is-active { color:#fff; border-color:var(--bvh-theme-accent,#fb7299); background:var(--bvh-theme-accent,#fb7299); }
            .bvh-settings-subnav { display:flex; flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; gap:6px; margin:0; }
            .bvh-settings-subnav::-webkit-scrollbar { height:0; }
            .bvh-settings-subnav[hidden] { display:none; }
            .bvh-settings-subnav button { padding:4px 10px; border:1px solid transparent; border-radius:8px; background:var(--bvh-theme-panel,#f7f7f9); color:var(--bvh-theme-muted,#77717c); font-size:12px; cursor:pointer; transition:color .2s,background .2s; }
            .bvh-settings-subnav button:hover { color:var(--bvh-theme-accent,#fb7299); }
            .bvh-settings-subnav button.is-active { color:var(--bvh-theme-accent,#fb7299); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 12%,var(--bvh-theme-panel,#f7f7f9)); }
            .bvh-setting-group h5.bvh-sub { display:flex; align-items:center; gap:7px; margin:18px 0 6px; padding-top:10px; border-top:1px solid var(--bvh-theme-border,#eadfe5); }
            .bvh-setting-group h5.bvh-sub:before { content:""; width:6px; height:6px; border-radius:2px; background:var(--bvh-theme-accent,#fb7299); opacity:.75; }
            .bvh-setting-date-range { display:flex; flex-wrap:wrap; gap:8px; }
            .bvh-setting-date-range input { flex:1 1 120px; min-width:0; padding:7px 9px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:9px; background:var(--bvh-theme-card,#fff); color:var(--bvh-theme-settings-text,#624b54); font:inherit; }
            /* 默认保存目录：目录名 + 两个小按钮，放在与日期范围相同的控件列里。 */
            .bvh-backup-dir { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0; }
            .bvh-backup-dir b { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; padding:5px 9px; border-radius:8px; background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); color:var(--bvh-theme-muted,#77717c); font-size:12px; font-weight:600; }
            .bvh-backup-dir button { padding:6px 11px; font-size:12px; }
            /* 三重确认面板：设置窗口内的独立遮罩，连续三步点击；任何一步取消都不改动任何设置。 */
            /* 危险操作的统一视觉：红色横幅 + 红色风险行 + 红色最终按钮；与普通粉色强调区分开。 */
            .bvh-triple-mask { position:fixed; inset:0; z-index:60; display:flex; align-items:center; justify-content:center; padding:20px; background:rgba(18,14,22,.55); }
            .bvh-triple-panel { width:min(560px,100%); max-height:84vh; overflow:auto; padding:0 22px 20px; border-radius:16px; border:2px solid #e0324b; background:var(--bvh-theme-panel,#fffafd); color:var(--bvh-theme-settings-text,#624b54); box-shadow:0 24px 60px rgba(150,20,40,.35); font-size:13px; }
            .bvh-triple-banner { position:sticky; top:0; margin:0 -22px 14px; padding:12px 22px; border-radius:13px 13px 0 0; background:linear-gradient(100deg,#d81b38,#ef5b6f); color:#fff; font-size:13px; font-weight:800; letter-spacing:.4px; display:flex; gap:8px; align-items:center; }
            .bvh-triple-banner span { font-size:18px; line-height:1; }
            .bvh-triple-panel h5 { margin:12px 0 8px; font-size:16px; font-weight:800; color:#c81d33; }
            .bvh-triple-progress { margin:0 0 12px; font-size:12px; color:var(--bvh-theme-muted,#77717c); }
            .bvh-triple-progress b { color:#d81b38; font-weight:800; }
            .bvh-triple-body p { margin:0 0 9px; line-height:1.65; }
            .bvh-triple-body p.bvh-triple-lead { font-weight:800; color:var(--bvh-theme-record-text,#39343a); }
            .bvh-triple-body p.bvh-triple-warn { padding:9px 11px; border-left:4px solid #e0324b; border-radius:0 8px 8px 0; background:color-mix(in srgb,#e0324b 12%,transparent); color:#8f1026; font-weight:700; }
            .bvh-triple-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:10px; margin-top:18px; }
            .bvh-triple-panel button { padding:8px 14px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:9px; background:var(--bvh-theme-card,#fff); color:inherit; font:inherit; cursor:pointer; }
            .bvh-triple-panel button.bvh-triple-next, .bvh-triple-panel button.is-danger { background:linear-gradient(100deg,#d81b38,#ef5b6f); border-color:#b3122c; color:#fff; font-weight:800; }
            .bvh-triple-panel button.is-danger { box-shadow:0 5px 16px rgba(200,29,51,.32); }
            /* 最后一步的附加选项：同样是“执行”，但走的是另一种口径（例如连时间不明的记录一起清）。 */
            .bvh-triple-panel button.bvh-triple-extra { border-color:#e0324b; color:#c81d33; font-weight:800; background:color-mix(in srgb,#e0324b 10%,var(--bvh-theme-card,#fff)); }
            .bvh-triple-panel button.bvh-triple-extra:hover { background:color-mix(in srgb,#e0324b 18%,var(--bvh-theme-card,#fff)); }
            /* 设置页里的危险按钮（清空、重置、迁移、清空冷库、退出主存）：红字红边，和普通按钮区分。 */
            .bvh-cold-management button.bvh-danger, .bvh-setting-group button.bvh-danger { border-color:#e0324b; color:#c81d33; font-weight:800; background:color-mix(in srgb,#e0324b 8%,var(--bvh-theme-card,#fff)); }
            .bvh-cold-management button.bvh-danger:hover, .bvh-setting-group button.bvh-danger:hover { background:color-mix(in srgb,#e0324b 16%,var(--bvh-theme-card,#fff)); }
            .bvh-cold-management button.bvh-danger:disabled, .bvh-setting-group button.bvh-danger:disabled { border-color:color-mix(in srgb,#e0324b 30%,var(--bvh-theme-border,#eadfe5)); color:color-mix(in srgb,#c81d33 45%,var(--bvh-theme-muted,#77717c)); background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); }
            /* 红色警示段落：用于整组操作前的风险说明，和普通灰色说明区分开。 */
            .bvh-danger-note { padding:10px 12px; border-left:4px solid #e0324b; border-radius:0 9px 9px 0; background:color-mix(in srgb,#e0324b 9%,transparent); color:#8f1026; font-weight:700; }
            .bvh-backup-state { margin-top:10px; padding:11px 13px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:11px; background:color-mix(in srgb,var(--bvh-theme-card,#fff) 86%,transparent); }
            .bvh-backup-state .bvh-setting-note { margin:0 0 8px; }
            .bvh-backup-state .bvh-setting-note:last-child { margin-bottom:0; }
            .bvh-error-list { display:flex; flex-direction:column; gap:5px; max-height:210px; overflow-y:auto; margin-top:8px; }
            .bvh-error-row { padding:6px 9px; border-radius:8px; background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 12%,var(--bvh-theme-card,#fff)); color:var(--bvh-theme-settings-text,#624b54); font-size:12px; overflow-wrap:anywhere; }
            .bvh-error-entry { color:var(--bvh-theme-muted,#77717c); font-size:11.5px; line-height:1.6; overflow-wrap:anywhere; }
            .bvh-settings-footer [data-save] { border-color:rgba(251,114,153,.55); background:linear-gradient(110deg,#fb7299,#e98db0); color:#fff; box-shadow:0 5px 18px rgba(251,114,153,.22); }
            .bvh-settings-footer [data-save]:hover { filter:brightness(1.04); transform:translateY(-1px); box-shadow:0 8px 22px rgba(251,114,153,.28); }
            @media (max-width:560px) { .bvh-settings-dialog { border-radius:17px; } .bvh-settings-header,.bvh-settings-footer { padding-left:15px; padding-right:15px; } .bvh-settings-body { padding:0 15px 14px; } .bvh-setting-row { grid-template-columns:1fr; gap:8px; margin:14px 0; } .bvh-setting-control { grid-template-columns:minmax(0,1fr) 72px; } .bvh-setting-number { width:72px; } }

            `,
            settingsLayoutOverrides: `
            /* [族 A/B · 覆盖层] 设置窗口放大版排版，覆盖上方骨架尺寸与滑轨比例；依赖行序，勿移动。 */
            /* 5.7.19：整体放大设置排版；粗滑轨作为主体，节点刻度浮在轨道上方，点击后由弹性过渡缓慢归位。 */
            .bvh-settings-dialog { width:min(820px,calc(100vw - 28px)); max-height:min(90vh,920px); border-radius:24px; }
            .bvh-settings-header,.bvh-settings-footer { padding:21px 27px; }
            .bvh-settings-header strong { font-size:20px; letter-spacing:.2px; }
            .bvh-settings-header button { width:38px; height:38px; font-size:23px; }
            .bvh-settings-body { padding:0 28px 24px; }
            .bvh-settings-intro { display:flex; align-items:flex-start; gap:15px; margin:2px 0 20px; padding:17px 19px; border:1px solid rgba(251,114,153,.20); border-radius:16px; background:linear-gradient(115deg,rgba(255,235,242,.82),rgba(255,255,255,.62) 62%,rgba(244,240,255,.60)); box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 5px 18px rgba(180,125,150,.07); }
            .bvh-settings-intro-mark { display:flex; flex:0 0 34px; width:34px; height:34px; align-items:center; justify-content:center; border-radius:11px; color:#fff; font-size:19px; background:linear-gradient(145deg,#fb7299,#e88bb0); box-shadow:0 5px 14px rgba(251,114,153,.25); }
            .bvh-settings-intro strong { display:block; margin:0 0 5px; color:#51404a; font-size:15px; font-weight:750; }
            .bvh-settings-intro p { margin:0; color:#756a74; font-size:13px; line-height:1.8; }
            .bvh-setting-group { padding:17px 0 20px; }
            .bvh-setting-group h4 { margin:3px 0 19px; font-size:15px; letter-spacing:.5px; }
            .bvh-setting-group h4:before { width:4px; height:17px; }
            .bvh-setting-row { grid-template-columns:minmax(190px,.85fr) minmax(310px,1.15fr); gap:25px; margin:23px 0; font-size:14px; }
            .bvh-setting-row > span { gap:9px; color:#403943; font-size:14px; font-weight:600; }
            .bvh-setting-row small { font-size:14px; }
            .bvh-setting-row b { font-size:14px; }
            .bvh-setting-control { grid-template-columns:minmax(0,1fr) 88px; gap:16px; }
            .bvh-liquid-slider { height:64px; padding:0 3px; }
            .bvh-liquid-track { left:0; right:0; top:22px; height:20px; border-width:1px; box-shadow:inset 0 3px 6px rgba(65,55,75,.13),0 1px 0 rgba(255,255,255,.9); }
            .bvh-liquid-fill { transition:width .58s cubic-bezier(.16,1.22,.3,1),filter .35s ease; }
            .bvh-liquid-slider:after { top:22px; width:24px; height:24px; left:var(--bvh-thumb-position,50%); transition:left .58s cubic-bezier(.16,1.22,.3,1),transform .25s cubic-bezier(.2,1.5,.35,1),box-shadow .25s ease; z-index:7; }
            .bvh-liquid-slider:active:after { transform:translate(-50%,-50%) scale(1.16,.94); }
            .bvh-liquid-slider input[type=range] { cursor:grab; }
            .bvh-liquid-slider.bvh-pointer-dragging .bvh-liquid-fill,
            .bvh-liquid-slider.bvh-pointer-dragging:after { transition:none; }
            .bvh-slider-markers { z-index:8; }
            .bvh-slider-node { top:22px; width:22px; height:22px; z-index:9; }
            .bvh-slider-node:after { width:7px; height:7px; border:1.5px solid rgba(255,255,255,.98); background:#d66c91; box-shadow:0 0 0 1px rgba(255,255,255,.7),0 1px 3px rgba(80,50,65,.22); }
            .bvh-slider-node span { top:20px; color:#82747d; font-size:11px; line-height:15px; }
            .bvh-slider-node:hover:after,.bvh-slider-node.is-active:after { width:10px; height:10px; background:#fff; border-color:#fb7299; box-shadow:0 0 0 3px rgba(251,114,153,.25),0 0 10px rgba(251,114,153,.48); }
            .bvh-slider-node.is-active span { color:#d65380; font-size:11px; }
            .bvh-setting-number { width:88px; padding:10px 8px; border-radius:12px; font-size:14px; }
            .bvh-setting-row select { padding:11px 13px; font-size:14px; }
            .bvh-setting-note { margin:13px 0 3px; padding:15px 17px; border-radius:14px; background:linear-gradient(110deg,rgba(255,240,245,.78),rgba(255,255,255,.62)); color:#655b66; font-size:13px; line-height:1.85; box-shadow:inset 0 1px 0 rgba(255,255,255,.85); }
            .bvh-settings-footer button { padding:11px 20px; font-size:14px; border-radius:12px; }
            .bvh-settings-dialog { --bvh-setting-font-size: 16px; }
            .bvh-setting-row, .bvh-setting-row > span, .bvh-setting-row select, .bvh-setting-group h4, .bvh-settings-intro strong, .bvh-settings-intro p, .bvh-setting-note { font-size: var(--bvh-setting-font-size) !important; }
            .bvh-setting-row b, .bvh-setting-row small { font-size: calc(var(--bvh-setting-font-size) * .9) !important; }
            .bvh-settings-intro p, .bvh-setting-note { line-height: 1.75; }
            .bvh-setting-tooltip { position:fixed; z-index:2147483001; box-sizing:border-box; width:min(440px,calc(100vw - 32px)); margin:0; padding:15px 18px; pointer-events:auto; }
            .bvh-setting-tooltip[hidden] { display:none !important; }
            .bvh-setting-tooltip .bvh-settings-intro-mark { flex-basis:30px; width:30px; height:30px; font-size:16px; }
            .bvh-setting-tooltip p { font-size:calc(var(--bvh-ui-font-size, 16px) * .9375); line-height:1.75; }
            .bvh-playback-menu-head { min-height:25px; cursor:grab; user-select:none; touch-action:none; }
            #bvh-menu-panel.bvh-dragging .bvh-playback-menu-head { cursor:grabbing; }
            .bvh-menu-drag-hint { padding:4px 8px !important; border:1px solid rgba(251,114,153,.16); border-radius:8px !important; color:#d7658b !important; background:rgba(251,114,153,.09) !important; font-size:10px !important; letter-spacing:0 !important; }
            @media (max-width:560px) {
                .bvh-settings-dialog { width:calc(100vw - 20px); max-height:92vh; }
                .bvh-settings-header,.bvh-settings-footer { padding:15px 17px; }
                .bvh-settings-body { padding:0 17px 18px; }
                .bvh-setting-row { grid-template-columns:1fr; gap:8px; margin:18px 0; }
                .bvh-setting-control { grid-template-columns:minmax(0,1fr) 78px; }
                .bvh-setting-number { width:78px; }
            }

            `,
            historyPanelAndSearch: `
            /* [族 A/D · 面板与列表] 播放页历史面板、搜索行与帮助卡、列表容器、加载态。 */
            .bvh-storage-info {
                font-size: 12px; color: #555; margin-bottom: 6px;
                border-bottom: 1px solid #eee; padding-bottom: 4px;
            }

            #bvh-history-panel {
                position: fixed; bottom: 80px; left: 360px;
                width: min(480px, calc(100vw - 40px)); height: 460px; resize: both; min-width: 300px; min-height: 220px; max-width: calc(100vw - 16px);
                background: rgba(255,255,255,.80); color: #30323a;
                border: 1px solid rgba(255,255,255,.76); border-radius: 18px;
                box-shadow: 0 14px 42px rgba(35,25,40,.18);
                backdrop-filter: blur(20px) saturate(1.35);
                -webkit-backdrop-filter: blur(20px) saturate(1.35);
                padding: 42px 12px 12px; z-index: 10002; display: none; overflow: hidden;
                box-sizing: border-box; flex-direction: column;
                max-height: calc(100vh - 16px);
                animation: bvh-panel-in .32s cubic-bezier(.2,1.2,.35,1);
            }
            #bvh-history-panel:before {
                content: ""; position: absolute; left: 15px; top: 13px;
            }
            .bvh-playback-history-dragbar { position:absolute; top:7px; left:12px; right:42px; height:30px; display:flex; align-items:center; gap:9px; cursor:grab; user-select:none; touch-action:none; }
            .bvh-playback-history-dragbar strong { color:#e95f89; font-size:13px; font-weight:700; }
            .bvh-playback-history-dragbar:active { cursor:grabbing; }
            .bvh-playback-history-dragbar:after { content:"⠿ 拖动"; color:#c75e83; font-size:11px; font-weight:600; padding:3px 7px; border:1px solid rgba(251,114,153,.18); border-radius:7px; background:rgba(251,114,153,.08); }
            #bvh-history-close {
                position: absolute; top: 9px; right: 10px; width: 25px; height: 25px;
                border: 0; border-radius: 50%; background: rgba(251,114,153,.14);
                color: #d94f7b; font-size: 15px; line-height: 1; cursor: pointer;
                transition: background .2s ease, transform .28s cubic-bezier(.2,1.4,.4,1);
            }
            #bvh-history-close:hover { background: rgba(251,114,153,.28); transform: rotate(90deg) scale(1.08); }
            @keyframes bvh-panel-in {
                from { opacity: 0; transform: translateY(9px) scale(.985); }
                to { opacity: 1; transform: none; }
            }

            /* ── 搜索行与帮助卡 ── */
            .bvh-search-row { position: relative; display: flex; align-items: center; gap: 6px; width: 100%; margin-bottom: 8px; flex: 0 0 auto; }
            #bvh-history-search, #bvh-hp-search {
                flex: 1 1 auto; min-width: 0; width: 0; box-sizing: border-box; padding: 9px 11px; margin-bottom: 0;
                border: 1px solid rgba(225,220,228,.85); border-radius: 11px; outline: none;
                background: rgba(255,255,255,.68); color: #30323a;
                transition: border-color .2s, box-shadow .2s;
            }
            #bvh-history-search:focus, #bvh-hp-search:focus {
                border-color: #fb7299; box-shadow: 0 0 0 3px rgba(251,114,153,.12);
            }
            .bvh-search-help-btn { flex: 0 0 28px; width: 28px; height: 28px; padding: 0; border: 1px solid #fb7299; border-radius: 50%; background: rgba(251,114,153,.12); color: #d94f7b; font-weight: 700; cursor: pointer; }
            .bvh-search-help { position: fixed; z-index: 2147483000; top: 0; left: 0; box-sizing:border-box; width: min(600px, calc(100vw - 32px)); max-height: min(64vh, 520px); overflow:auto; padding: 18px 20px; border: 1px solid rgba(225,220,228,.95); border-radius: 13px; background: rgba(255,255,255,.99); color: #30323a; box-shadow: 0 12px 32px rgba(35,25,40,.22); font-size:calc(var(--bvh-ui-font-size, 16px) * .9375); line-height: 1.8; white-space: normal; user-select: text; }
            .bvh-search-help[hidden] { display:none !important; }
            .bvh-search-help-head { position:sticky; top:-18px; z-index:1; display:flex; justify-content:space-between; align-items:center; margin:-18px -20px 12px; padding:13px 18px; border-bottom:1px solid rgba(225,220,228,.8); background:rgba(255,255,255,.98); color:#b44f75; font-size:calc(var(--bvh-ui-font-size, 16px) * 1.0625); font-weight:700; }
            .bvh-search-help-head button { width:30px; height:30px; border:0; border-radius:8px; background:rgba(251,114,153,.10); color:#b44f75; font-size:20px; cursor:pointer; }
            .bvh-search-help-head button:hover { background:rgba(251,114,153,.2); }
            .bvh-search-help-section + .bvh-search-help-section { margin-top:12px; padding-top:11px; border-top:1px solid rgba(225,220,228,.72); }
            .bvh-search-help-section strong { display:block; margin-bottom:4px; color:#51404a; font-size:calc(var(--bvh-ui-font-size, 16px) * .9375); }
            .bvh-search-help-section p { margin:0; color:#625b65; }

            #bvh-history-list, #bvh-hp-list {
                overflow-y: auto; border: 1px solid rgba(235,228,235,.8);
                border-radius: 12px; padding: 5px; background: rgba(255,255,255,.38);
                list-style: none; margin: 0;
            }
            #bvh-history-list { flex: 1 1 auto; min-height: 0; height: auto; }

            /* ── 加载态与转圈 ── */
            .bvh-history-loading {
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                gap: 9px; min-height: 112px; padding: 18px 12px; color: #777; list-style: none;
                text-align: center; font-size: 13px;
            }
            .bvh-history-loading small { color: #999; font-size: 11px; }
            .bvh-history-loading-inline { flex-direction: row; justify-content: flex-start; min-height: 0; padding: 8px 10px; font-size: 12px; color: #999; }
            /* 分批渲染的续批哨兵（5.16.17）：滚到它附近自动续，也可以直接点。 */
            .bvh-list-more {
                min-height: 0; padding: 11px 10px; font-size: 12px; color: #8d8794;
                cursor: pointer; user-select: none;
            }
            .bvh-list-more:hover { color: #fb7299; }
            .bvh-history-loading-inline .bvh-loading-spinner { width: 13px; height: 13px; border-width: 2px; }
            .bvh-loading-spinner {
                width: 22px; height: 22px; border: 2px solid rgba(251,114,153,.22);
                border-top-color: #fb7299; border-right-color: #fb7299; border-radius: 50%;
                animation: bvh-loading-spin .78s linear infinite;
            }
            @keyframes bvh-loading-spin { to { transform: rotate(360deg); } }

            `,
            recordMenusAndDialogs: `
            /* [族 F · 菜单与对话框] 右键记录菜单与「调整观看次数」对话框。 */
            .bvh-record-context-menu {
                position: fixed; z-index: 2147483647; min-width: 188px; padding: 7px;
                box-sizing: border-box; border: 1px solid rgba(255,255,255,.78);
                border-radius: 14px; color: #30323a; background: rgba(255,255,255,.84);
                box-shadow: 0 12px 34px rgba(35,25,40,.2), inset 0 1px 0 rgba(255,255,255,.85);
                backdrop-filter: blur(18px) saturate(1.35);
                -webkit-backdrop-filter: blur(18px) saturate(1.35);
                animation: bvh-panel-in .16s cubic-bezier(.2,1.2,.35,1) both;
            }
            .bvh-record-context-title {
                padding: 5px 9px 7px; margin-bottom: 4px; color: #e95f89;
                font-size: 12px; font-weight: 700; border-bottom: 1px solid rgba(235,228,235,.8);
            }
            .bvh-record-context-action {
                display: block; width: 100%; padding: 9px 10px; border: 1px solid transparent;
                border-radius: 9px; text-align: left; font-size: 13px; color: #3a3940;
                background: transparent; cursor: pointer;
                transition: background .18s ease, border-color .18s ease, transform .18s ease;
            }
            .bvh-record-context-action:hover {
                background: rgba(255,240,245,.95); border-color: rgba(255,194,210,.8); transform: translateX(2px);
            }
            .bvh-record-context-action.is-danger { color: #d94f68; }
            .bvh-record-context-action.is-danger:hover {
                background: rgba(255,235,238,.95); border-color: rgba(244,170,180,.75);
            }
            /* ── 调整次数对话框 ── */
            .bvh-record-dialog-overlay {
                position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: flex-start;
                justify-content: center; padding: 20px; box-sizing: border-box;
                overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;
                background: rgba(35,25,40,.22); backdrop-filter: blur(5px);
                -webkit-backdrop-filter: blur(5px); animation: bvh-record-fade-in .16s ease both;
            }
            .bvh-record-dialog {
                width: min(360px, calc(100vw - 36px)); box-sizing: border-box; padding: 20px;
                border: 1px solid rgba(255,255,255,.82); border-radius: 18px;
                color: #30323a; background: rgba(255,255,255,.92);
                box-shadow: 0 18px 55px rgba(35,25,40,.24), inset 0 1px 0 rgba(255,255,255,.9);
                margin: auto 0; flex-shrink: 0;
                backdrop-filter: blur(22px) saturate(1.35); -webkit-backdrop-filter: blur(22px) saturate(1.35);
                animation: bvh-record-dialog-in .22s cubic-bezier(.2,1.2,.35,1) both;
            }
            .bvh-record-dialog-title { color: #e95f89; font-size: 16px; font-weight: 700; }
            .bvh-record-dialog-desc { margin: 8px 0 16px; color: #77727b; font-size: 12px; line-height: 1.6; }
            .bvh-record-count-label { display: block; margin-bottom: 7px; color: #514b55; font-size: 12px; }
            .bvh-record-count-input {
                display: block; width: 100%; box-sizing: border-box; padding: 10px 12px;
                border: 1px solid #e8dce3; border-radius: 10px; outline: none;
                color: #30323a; background: rgba(255,255,255,.8); font-size: 15px;
                transition: border-color .18s ease, box-shadow .18s ease;
            }
            .bvh-record-count-input:focus { border-color: #fb7299; box-shadow: 0 0 0 3px rgba(251,114,153,.14); }
            .bvh-record-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
            .bvh-record-dialog-btn {
                padding: 8px 15px; border: 1px solid #e8dce3; border-radius: 10px;
                color: #625b65; background: rgba(255,255,255,.7); font-size: 13px; cursor: pointer;
                transition: background .18s ease, transform .18s ease;
            }
            .bvh-record-dialog-btn:hover { background: #fff0f5; transform: translateY(-1px); }
            .bvh-record-dialog-btn.is-primary { border-color: #fb7299; color: #fff; background: #fb7299; }
            .bvh-record-dialog-btn.is-primary:hover { background: #ed648c; }
            /* [开发者模式] 写回对话框：红色警告 + 等宽 JSON 编辑区，明确“这是直接改库”。 */
            .bvh-dev-edit-dialog { width: min(720px, calc(100vw - 32px)); border-color: #e0324b; box-shadow: 0 18px 48px rgba(200,29,51,.22); }
            .bvh-dev-edit-dialog .bvh-record-dialog-title { color: #c81d33; }
            .bvh-dev-edit-note {
                margin: 0 0 10px; padding: 8px 11px; border-left: 4px solid #e0324b; border-radius: 0 8px 8px 0;
                background: color-mix(in srgb, #e0324b 9%, transparent); color: #8f1026; font-size: 12px; font-weight: 700;
            }
            .bvh-dev-edit-json {
                display: block; width: 100%; box-sizing: border-box; min-height: 300px; max-height: 52vh;
                padding: 10px 12px; border: 1px solid #e8dce3; border-radius: 10px; outline: none; resize: vertical;
                color: #30323a; background: rgba(255,255,255,.86); font-size: 12px; line-height: 1.55;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; tab-size: 2;
            }
            .bvh-dev-edit-json:focus { border-color: #e0324b; box-shadow: 0 0 0 3px rgba(224,50,75,.14); }
            .bvh-dev-edit-hint { min-height: 18px; margin-top: 8px; color: #c81d33; font-size: 12px; font-weight: 700; }
            .bvh-record-dialog-btn.is-danger {
                border-color: #b3122c; color: #fff; font-weight: 800;
                background: linear-gradient(100deg, #d81b38, #ef5b6f); box-shadow: 0 5px 16px rgba(200,29,51,.28);
            }
            .bvh-record-dialog-btn.is-danger:hover { background: linear-gradient(100deg, #c4152f, #e04a5e); }
            @keyframes bvh-record-fade-in { from { opacity: 0; } to { opacity: 1; } }
            @keyframes bvh-record-dialog-in { from { opacity: 0; transform: translateY(8px) scale(.98); } to { opacity: 1; transform: translateY(0) scale(1); } }

            `,
            historyRecordsAndGroups: `
            /* [族 D · 列表] 单条记录、合集分组卡、分集子列表与快照条目。 */
            .bvh-history-item {
                font-size: calc(var(--bvh-ui-font-size, 16px) * .75); padding: 7px 5px; border-radius: 10px;
                line-height: 1.5; cursor: pointer; list-style: none;
                transition: background-color .24s ease, box-shadow .28s ease, transform .28s cubic-bezier(.2,.75,.25,1), border-color .24s ease;
            }
            .bvh-history-item:not(.bvh-history-group-item):hover { background: rgba(245,242,246,.72); }
            /* [族 D · 封面] 缩略图（5.16.0）。
               只有拿到合法地址时才加 bvh-has-cover；没有封面、或图片加载失败（onerror 会把
               这个类撤掉并删掉节点）时，下面这些规则一律不生效，排版与没有这功能时一致。
               三条硬约束，决定这块能不能稳、会不会把条目顶高：
               1) 图必须绝对定位、且高度跟着条目走（min() + calc(100%)），绝不参与纵向布局。
                  原先写死 50px 再加 min-height:64px，同一列表里带图/不带图的条目高度不同，
                  任何一次重渲染之后总高度都变，恢复滚动位置就会来回跳。
               2) 比例固定 16:9（aspect-ratio），宽度由高度推出来，所以条目矮的时候图自然变窄，
                  不会拉成竖长条，也不会把文字挤到下一行。
               3) 占位宽度要克制：条目首行是"[观看N次] [类型] BV号 | 进度"，左右一挤就会折行，
                  一折行整条就高出一截。图按 40px 高（约 71px 宽）、文字从 84px 起排，首行放得下。 */
            .bvh-cover {
                /* 图位底色/扫光走变量：深色面板下黑色低透明度等于看不见，必须换亮色（6.0.0）。 */
                --bvh-cover-base: rgba(120, 110, 125, .10);
                --bvh-cover-hi: rgba(120, 110, 125, .22);
                position: absolute; left: 7px; top: 50%; transform: translateY(-50%);
                height: min(40px, calc(100% - 8px)); width: auto; aspect-ratio: 16 / 9;
                display: block; object-fit: cover;
                overflow: hidden; border-radius: 5px;
                background: var(--bvh-cover-base); pointer-events: none;
            }
            .bvh-history-item.bvh-has-cover:not(.bvh-compact) { position: relative; padding-left: 84px; }
            /* 图位在下载完成前显示骨架扫光（5.16.16）：以前这里是一块静止的浅灰，
               网慢的时候几十条都是"空位"、断网时再一条条撤成无图排版，观感就是来回跳。
               现在固定图位 + 扫光，图到了就地换掉；图出不来才撤位，且结论记在
               coverStatusCache 里，同一次会话不会对同一个地址再试第二次。 */
            .bvh-cover.bvh-cover-loading {
                background-image: linear-gradient(100deg,
                    var(--bvh-cover-base) 25%,
                    var(--bvh-cover-hi) 45%,
                    var(--bvh-cover-base) 65%);
                background-size: 220% 100%;
                animation: bvh-cover-shimmer 1.1s linear infinite;
            }
            :root[data-bvh-theme="dark"] .bvh-cover {
                --bvh-cover-base: rgba(255, 255, 255, .07);
                --bvh-cover-hi: rgba(255, 255, 255, .18);
            }
            @keyframes bvh-cover-shimmer {
                from { background-position: 130% 0; }
                to { background-position: -30% 0; }
            }
            @media (prefers-reduced-motion: reduce) {
                .bvh-cover.bvh-cover-loading { animation: none; }
            }
            /* 已确认出不了的图（6.0.0）：图位保留、定格成一块浅灰，不再扫光也不再重试。
               保留图位是为了排版稳定 —— 撤掉图位会让该行塌成完整多行排版，行高一变列表就窜。 */
            .bvh-cover.bvh-cover-miss { background: var(--bvh-cover-base, rgba(120, 110, 125, .10)); }
            /* 索引构建期的列表骨架（6.0.0）：一行文案 + 几条占位行，形状与真条目一致。
               颜色走主题变量：深色面板下用黑色低透明度等于看不见，必须换成亮色扫光。 */
            .bvh-list-skeleton {
                --bvh-skel-base: rgba(120, 110, 125, .10);
                --bvh-skel-hi: rgba(120, 110, 125, .22);
                display: block; padding: 2px 0 6px;
            }
            .bvh-skel-note {
                display: flex; align-items: center; gap: 8px;
                color: var(--bvh-theme-muted, #77717c); padding: 8px 6px 10px;
            }
            .bvh-skel-row { display: flex; align-items: center; gap: 10px; padding: 7px 6px; }
            .bvh-skel-thumb {
                flex: 0 0 auto; width: 96px; height: 54px; border-radius: 6px;
                background-image: linear-gradient(100deg,
                    var(--bvh-skel-base) 25%, var(--bvh-skel-hi) 45%, var(--bvh-skel-base) 65%);
                background-size: 220% 100%;
                animation: bvh-cover-shimmer 1.1s linear infinite;
            }
            .bvh-skel-lines { flex: 1 1 auto; min-width: 0; }
            .bvh-skel-lines i {
                display: block; height: 10px; border-radius: 4px; margin: 6px 0;
                background: var(--bvh-skel-base);
            }
            .bvh-skel-lines i:last-child { width: 55%; }
            :root[data-bvh-theme="dark"] .bvh-list-skeleton {
                --bvh-skel-base: rgba(255, 255, 255, .07);
                --bvh-skel-hi: rgba(255, 255, 255, .20);
            }
            :root[data-bvh-theme="dark"] .bvh-cover.bvh-cover-miss {
                background: rgba(255, 255, 255, .08);
            }
            @media (prefers-reduced-motion: reduce) {
                .bvh-skel-thumb { animation: none; }
            }
            /* 合集组头与分集行的封面（5.16.1 适配）：有图才套 bvh-group-cover / bvh-part-cover。
               这两处原来是"绝对定位图 + padding-left 让位"，图只有 30–40px 高、文字被挤窄。
               现在统一改成 flex 横排：图是普通子项，宽度由内容决定；组头标题限两行，
               分集行标题单行省略，完整信息仍走「详情⌄」展开，不会因为加图丢掉。 */
            .bvh-group-head.bvh-group-cover {
                padding-left: 8px;
                /* 面板窄的时候这一行放不下"图 + 文字列 + 两个按钮"：
                   文字列会被压到几个像素宽，中文逐字换行，整块变成竖排。
                   所以给文字列留一个最小可读宽度，按钮放不下就整体折到第二行。 */
                flex-wrap: wrap; align-items: flex-start; row-gap: 8px;
            }
            .bvh-group-head.bvh-group-cover > .bvh-cover {
                position: static; left: auto; top: auto; transform: none;
                flex: 0 0 auto; height: 54px; width: auto; aspect-ratio: 16 / 9;
                border-radius: 6px; object-fit: cover;
            }
            .bvh-group-head.bvh-group-cover .bvh-group-main { flex: 1 1 170px; min-width: 140px; }
            .bvh-group-head.bvh-group-cover .bvh-group-actions { flex: 0 0 auto; margin-left: auto; }
            /* 紧凑组头：标题两行封顶 + 一行次数/数量（单行省略），其余信息进悬停浮层。 */
            .bvh-group-head.bvh-group-cover .bvh-group-meta {
                margin-top: 4px; color: #88818d;
                font-size: calc(var(--bvh-ui-font-size, 16px) * .6875); line-height: 1.5;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            .bvh-group-head.bvh-group-cover .bvh-group-title-line { flex-wrap: wrap; row-gap: 2px; }
            .bvh-group-head.bvh-group-cover .bvh-group-title {
                display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
                overflow: hidden; word-break: break-word;
            }
            .bvh-part-row.bvh-part-cover {
                display: flex; align-items: center; gap: 8px; padding-left: 8px;
            }
            .bvh-part-row.bvh-part-cover > .bvh-cover {
                position: static; left: auto; top: auto; transform: none;
                flex: 0 0 auto; height: 40px; width: auto; aspect-ratio: 16 / 9;
                border-radius: 5px; object-fit: cover;
            }
            .bvh-part-row.bvh-part-cover > .bvh-part-body { flex: 1 1 auto; min-width: 0; }
            .bvh-part-row.bvh-part-cover .bvh-part-title {
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            }
            .bvh-part-row.bvh-part-cover .bvh-part-quick-meta {
                display: block; margin-left: 0;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            .bvh-part-row.bvh-part-cover .bvh-part-quick-time { white-space: nowrap; }
            .bvh-part-row.bvh-part-cover .bvh-part-details { margin-left: 0; }
            /* [族 D · 紧凑条目] 5.16.1。只在"这条真有封面图"时套上 bvh-compact：
               有图走紧凑三行「图 + 标题两行 + 次数·作者」，没图仍用原来的多行完整排版
               （编号、进度、UP、快照照旧摆在面上），两套形态由 renderer 按 coverTag 决定。
               为什么紧凑形态这么排：
               1) 标题 -webkit-line-clamp:2 把高度钉死。之前是自由换行，标题长短不同就让条目
                  时高时矮，一条顶两三条，面板里能看到的记录数少一半。
               2) 图从绝对定位改成 flex 子项，固定 54px 高（16:9 约 96px 宽）。条目高度因此
                  只由"图高 + 内边距"决定，重渲染后恢复滚动位置不会再因图片加载而漂移。
               3) 文字块 flex:1 + min-width:0，面板拉宽就把宽度让给标题，省略号自然减少——
                  面板窄时才截断，不是硬写死字数。 */
            .bvh-history-item.bvh-compact {
                position: relative; display: flex; align-items: center; gap: 10px;
                min-height: 78px; padding: 8px 8px; box-sizing: border-box;
            }
            .bvh-compact > .bvh-cover {
                position: static; left: auto; top: auto; transform: none; pointer-events: none;
                flex: 0 0 auto; height: 54px; width: auto; aspect-ratio: 16 / 9;
                border-radius: 6px; object-fit: cover;
            }
            .bvh-compact > .bvh-item-body { flex: 1 1 auto; min-width: 0; }
            .bvh-compact .bvh-item-title {
                display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
                overflow: hidden; word-break: break-word;
                line-height: 1.4; min-height: 2.8em; font-weight: 500;
            }
            .bvh-compact .bvh-item-meta {
                margin-top: 3px; line-height: 1.35;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            .bvh-compact .bvh-item-meta .bvh-exp-mark,
            .bvh-compact .bvh-item-meta .bvh-cold-origin { margin-right: 4px; }
            /* [族 D · 悬停详情] 5.16.1。全脚本共用一个 #bvh-item-detail 节点，
               挂在 body 上、position: fixed，所以必须走主题 token 才能跟上面板配色。 */
            #bvh-item-detail {
                position: fixed; z-index: 2147483647; width: 330px; max-width: calc(100vw - 16px);
                max-height: 62vh; overflow: auto; box-sizing: border-box;
                padding: 12px 13px; border-radius: 14px;
                border: 1px solid var(--bvh-theme-border, #eadfe5);
                background: var(--bvh-theme-panel, #fffafd);
                color: var(--bvh-theme-record-text, #39343a);
                box-shadow: 0 14px 38px rgba(35, 25, 40, .22), inset 0 1px 0 rgba(255, 255, 255, .55);
                font-size: calc(var(--bvh-ui-font-size, 16px) * .8); line-height: 1.55;
                animation: bvh-panel-in .16s cubic-bezier(.2, 1.2, .35, 1) both;
            }
            #bvh-item-detail .bvh-item-detail-title {
                margin-bottom: 7px; font-weight: 700; word-break: break-word;
                color: var(--bvh-theme-accent, #fb7299);
            }
            #bvh-item-detail .bvh-item-detail-row { display: flex; gap: 8px; margin: 2px 0; }
            #bvh-item-detail .bvh-item-detail-key {
                flex: 0 0 auto; min-width: 46px; color: var(--bvh-theme-muted, #77717c);
            }
            #bvh-item-detail .bvh-item-detail-val { flex: 1 1 auto; min-width: 0; word-break: break-word; }
            #bvh-item-detail .bvh-item-detail-actions {
                display: flex; flex-wrap: wrap; gap: 8px; margin-top: 11px;
            }
            #bvh-item-detail button {
                flex: 1 1 auto; min-height: 30px; padding: 5px 10px; cursor: pointer;
                border: 1px solid var(--bvh-theme-border, #eadfe5); border-radius: 9px;
                background: var(--bvh-theme-card, #fff); color: inherit; font-size: inherit;
                transition: background .18s ease, border-color .18s ease, color .18s ease;
            }
            #bvh-item-detail button:hover {
                border-color: var(--bvh-theme-accent, #fb7299); color: var(--bvh-theme-accent, #fb7299);
                background: color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 10%, var(--bvh-theme-card, #fff));
            }
            #bvh-item-detail .bvh-item-detail-hint {
                margin-top: 9px; color: var(--bvh-theme-muted, #77717c); font-size: .92em;
            }
            /* 浮层里的分集行（合集组头）：一行一条，标题单行省略、右侧进度，点击直接打开。
               必须排在 #bvh-item-detail button 之后才能盖掉通用的"撑满一行"按钮样式。 */
            #bvh-item-detail .bvh-item-detail-entries {
                margin-top: 9px; padding-top: 7px;
                border-top: 1px dashed var(--bvh-theme-border, #eadfe5);
                display: flex; flex-direction: column; gap: 1px;
            }
            #bvh-item-detail button.bvh-item-detail-entry {
                display: flex; flex: 0 0 auto; align-items: baseline; gap: 8px; width: 100%;
                min-height: 0; padding: 4px 5px; text-align: left;
                border: 0; border-radius: 7px; background: transparent; font-size: inherit; line-height: 1.5;
            }
            #bvh-item-detail button.bvh-item-detail-entry:hover {
                background: color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 12%, transparent);
                border: 0; color: var(--bvh-theme-accent, #fb7299);
            }
            #bvh-item-detail .bvh-item-detail-entry-label {
                flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            #bvh-item-detail .bvh-item-detail-entry-meta {
                flex: 0 0 auto; color: var(--bvh-theme-muted, #77717c); font-size: .92em;
            }
            /* 带封面的分集行：和列表里展开合集的分集行同构 —— 左图、右边两行文字。
               图位固定 16:9 且不参与纵向布局，避免图片加载完成后把行高顶开。 */
            #bvh-item-detail button.bvh-item-detail-entry.has-cover {
                align-items: center; gap: 9px; padding: 4px 4px;
            }
            #bvh-item-detail .bvh-item-detail-entry-cover {
                flex: 0 0 auto; width: 58px; aspect-ratio: 16 / 9; height: auto;
                border-radius: 5px; object-fit: cover; background: rgba(0, 0, 0, .07);
            }
            #bvh-item-detail .bvh-item-detail-entry-body {
                flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px;
            }
            #bvh-item-detail .bvh-item-detail-entry.has-cover .bvh-item-detail-entry-label { flex: 0 0 auto; }
            #bvh-item-detail .bvh-item-detail-entry.has-cover .bvh-item-detail-entry-meta {
                flex: 0 0 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            /* 小窗打开时先报"加载封面"，等图有结果再一次性画行，避免先无图后有图的跳动。 */
            #bvh-item-detail .bvh-item-detail-loading {
                display: flex; align-items: center; gap: 8px; padding: 10px 4px;
                color: var(--bvh-theme-muted, #77717c); font-size: .95em;
            }
            #bvh-item-detail .bvh-item-detail-loading-spinner { width: 14px; height: 14px; border-width: 2px; }
            /* 「展开全部 N 条」：居中、弱化，看起来是操作而不是一条分集。 */
            #bvh-item-detail button.bvh-item-detail-entry.bvh-item-detail-more {
                justify-content: center; margin-top: 4px; color: var(--bvh-theme-muted, #77717c);
                border-top: 1px dashed var(--bvh-theme-border, #eadfe5); border-radius: 0 0 7px 7px;
            }
            #bvh-item-detail button.bvh-item-detail-entry.bvh-item-detail-more .bvh-item-detail-entry-label {
                flex: 0 0 auto;
            }
            #bvh-item-detail button.bvh-item-detail-entry.bvh-item-detail-more:hover {
                color: var(--bvh-theme-accent, #fb7299);
            }
            /* [族 A · 封面补齐面板] 5.16.0。独立浮层，不进设置窗口的滚动区。 */
            .bvh-cover-fill-mask {
                position: fixed; inset: 0; z-index: 999999; display: flex;
                align-items: center; justify-content: center;
                background: rgba(20, 16, 22, .38);
            }
            .bvh-cover-fill-panel {
                width: min(560px, 92vw); max-height: 78vh; display: flex; flex-direction: column;
                background: var(--bvh-theme-panel, #fffafd); color: var(--bvh-theme-record-text, #39343a);
                border: 1px solid var(--bvh-theme-border, #eadfe5); border-radius: 14px;
                box-shadow: 0 18px 48px rgba(48, 30, 52, .28);
                font-size: calc(var(--bvh-ui-font-size, 16px) * .8); overflow: hidden;
            }
            .bvh-cover-fill-head {
                display: flex; align-items: center; justify-content: space-between;
                padding: 12px 14px; font-weight: 650; border-bottom: 1px solid var(--bvh-theme-border, #eadfe5);
            }
            .bvh-cover-fill-head button { border: 0; background: transparent; cursor: pointer; font-size: 1.1em; color: inherit; }
            .bvh-cover-fill-note { margin: 10px 14px 0; color: var(--bvh-theme-muted, #77717c); line-height: 1.6; }
            .bvh-cover-fill-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 14px; }
            .bvh-cover-fill-actions button {
                padding: 4px 10px; border-radius: 8px; cursor: pointer; font-size: .95em;
                border: 1px solid var(--bvh-theme-border, #eadfe5); background: var(--bvh-theme-card, #fff); color: inherit;
            }
            .bvh-cover-fill-actions button[data-start] { border-color: var(--bvh-theme-accent, #fb7299); color: var(--bvh-theme-accent, #fb7299); }
            .bvh-cover-fill-picked { margin-left: auto; color: var(--bvh-theme-muted, #77717c); }
            .bvh-cover-fill-progress { margin: 0 14px 8px; padding: 6px 9px; border-radius: 8px; background: rgba(0, 0, 0, .04); }
            .bvh-cover-fill-list { list-style: none; margin: 0; padding: 0 8px 12px; overflow-y: auto; }
            .bvh-cover-fill-list li { padding: 3px 6px; border-radius: 7px; }
            .bvh-cover-fill-list li:hover { background: rgba(0, 0, 0, .035); }
            .bvh-cover-fill-list li.is-done { opacity: .45; }
            .bvh-cover-fill-list label { display: flex; align-items: center; gap: 7px; cursor: pointer; min-width: 0; }
            /* 键与「冷库」标记都不可压缩：flex 默认会把过长的键压到内容宽度以下，
               文字溢出就会压到相邻标记上，看起来像两块重叠。键超长时自己省略。 */
            .bvh-cover-fill-list input[type="checkbox"] { flex: 0 0 auto; margin: 0; }
            .bvh-cover-fill-key {
                flex: 0 0 auto; max-width: 42%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                font-variant-numeric: tabular-nums; color: var(--bvh-theme-muted, #77717c);
            }
            .bvh-cover-fill-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            /* 补齐进行中：设置窗口整体不可交互，避免任务跑着还去改开关/导出/清理，
               两边的写入与索引刷新撞在一起就会出现列表乱跳、界面卡住。 */
            #bvh-settings-overlay.bvh-cover-busy { pointer-events: none; }
            #bvh-settings-overlay.bvh-cover-busy .bvh-settings-dialog { opacity: .6; filter: saturate(.6); }
            /* 冷库来源标记：这条热层已经没有副本，补写要走数据库那条路径。 */
            .bvh-cover-fill-cold {
                flex: 0 0 auto; margin-right: 0; padding: 1px 5px; border-radius: 5px;
                border: 1px solid color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 45%, transparent);
                background: color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 12%, transparent);
                color: var(--bvh-theme-accent, #fb7299); font-size: .86em; white-space: nowrap;
            }
            /* [族 D · 同步明细] 本次同步“新增 + 更新”的临时卡片：默认收起，刷新页面即消失。 */
            .bvh-sync-changes-card {
                border: 1px dashed rgba(214,198,215,.9); border-radius: 10px; padding: 8px 10px;
                background: color-mix(in srgb, var(--bvh-theme-accent,#fb7299) 6%, transparent);
                cursor: default;
            }
            .bvh-sync-changes-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; cursor: pointer; }
            .bvh-sync-changes-title { font-weight: 650; color: var(--bvh-theme-settings-text,#624b54); }
            .bvh-sync-changes-count { font-size: .92em; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-changes-toggle {
                margin-left: auto; padding: 3px 9px; font-size: .85em; border-radius: 8px; cursor: pointer;
                border: 1px solid var(--bvh-theme-border,#eadfe5); background: var(--bvh-theme-card,#fff);
                color: var(--bvh-theme-settings-text,#624b54);
            }
            .bvh-sync-changes-note { margin-top: 4px; font-size: .82em; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-changes-list { list-style: none; margin: 8px 0 0; padding: 0; max-height: 220px; overflow-y: auto; }
            .bvh-sync-change-row { display: flex; gap: 6px; align-items: baseline; padding: 3px 0; font-size: .86em; border-top: 1px solid rgba(224,216,227,.5); }
            .bvh-sync-change-row:first-child { border-top: 0; }
            .bvh-sync-change-kind {
                flex: 0 0 auto; padding: 0 5px; border-radius: 6px; font-size: .92em;
                background: color-mix(in srgb, var(--bvh-theme-accent,#fb7299) 18%, transparent);
                color: var(--bvh-theme-settings-text,#624b54);
            }
            .bvh-sync-change-key { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--bvh-theme-settings-text,#624b54); }
            .bvh-sync-change-detail { flex: 1 1 auto; min-width: 0; text-align: right; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-change-empty { padding: 6px 0; font-size: .86em; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-changes-actions { display: flex; gap: 8px; margin-top: 8px; }
            .bvh-sync-changes-actions button {
                padding: 4px 10px; font-size: .85em; border-radius: 8px; cursor: pointer;
                border: 1px solid var(--bvh-theme-border,#eadfe5); background: var(--bvh-theme-card,#fff);
                color: var(--bvh-theme-settings-text,#624b54);
            }
            .bvh-sync-changes-actions button:hover { background: color-mix(in srgb, var(--bvh-theme-accent,#fb7299) 12%, var(--bvh-theme-card,#fff)); }
            .bvh-history-group-item {
                position: relative; padding: 0; margin: 0 1px 9px; overflow: hidden;
                border: 1px solid rgba(224,216,227,.82); border-radius: 12px;
                background: rgba(255,255,255,.84);
                box-shadow: 0 2px 5px rgba(52,39,58,.045), 0 1px 0 rgba(255,255,255,.9) inset;
                transform: translateY(0);
            }
            .bvh-history-group-item:hover {
                background: rgba(255,255,255,.98); border-color: rgba(214,198,215,.95);
                box-shadow: 0 7px 16px rgba(52,39,58,.09), 0 2px 4px rgba(52,39,58,.035);
                transform: translateY(-2px); z-index: 1;
            }
            /* ── 合集分组头 ── */
            .bvh-group-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 11px 8px; cursor: pointer; transition: background-color .22s ease; }
            .bvh-group-head:hover { background: rgba(251,239,249,.72); }
            .bvh-group-main { min-width: 0; flex: 1 1 auto; }
            .bvh-group-title-line { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
            .bvh-group-title { font-size: calc(var(--bvh-ui-font-size, 16px) * .75); font-weight: 650; color: #393640; line-height: 1.55; overflow-wrap: anywhere; transition: color .2s ease; }
            .bvh-group-head:hover .bvh-group-title { color: #b44f83; }
            .bvh-group-latest { margin-top: 6px; color: #88818d; font-size: calc(var(--bvh-ui-font-size, 16px) * .6875); line-height: 1.65; overflow-wrap: anywhere; }
            .bvh-group-toggle { flex: 0 0 auto; border: 1px solid rgba(220,211,223,.9); border-radius: 8px; padding: 5px 8px; background: rgba(247,244,249,.9); color: #766a7c; font-size: 11px; cursor: pointer; transition: background .22s ease, border-color .22s ease, transform .22s ease; }
            .bvh-group-toggle:hover { background: #f0eaf3; border-color: #d6c8dc; transform: translateY(-1px); }
            .bvh-group-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
            .bvh-part-label { display: inline-flex; align-items: center; padding: 2px 7px; border: 1px solid rgba(220,207,223,.9); border-radius: 6px; background: rgba(247,242,249,.95); color: #806d88; font-size: 10px; line-height: 1.45; white-space: nowrap; }
            /* ── 分集子列表 ── */
            .bvh-group-children { padding: 0 10px 10px 15px; }
            .bvh-group-children[hidden] { display: none !important; }
            .bvh-small-collection-box {
                margin: 10px 0 8px; overflow: hidden; border: 1px solid rgba(220,207,230,.92);
                border-left: 3px solid #c28fce; border-radius: 10px; background: rgba(248,243,251,.76);
                box-shadow: 0 1px 3px rgba(66,42,75,.035);
                transition: background-color .24s ease, border-color .24s ease, box-shadow .28s ease, transform .28s cubic-bezier(.2,.75,.25,1);
            }
            .bvh-small-collection-box:hover { background: rgba(252,247,255,.98); border-color: rgba(194,143,206,.78); border-left-color: #a965bd; box-shadow: 0 5px 13px rgba(101,62,115,.10); transform: translateY(-1px); }
            .bvh-small-collection-head { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 6px 9px; cursor: pointer; user-select: none; transition: background-color .2s ease, color .2s ease; }
            .bvh-small-collection-head:hover { background: rgba(229,207,239,.42); }
            .bvh-small-collection-mark { flex: 0 0 7px; width: 7px; height: 7px; border-radius: 2px; background: #bd7dce; box-shadow: 0 0 0 3px rgba(189,125,206,.12); }
            .bvh-small-collection-name { min-width: 0; flex: 1 1 auto; color: #63466f; font-size: 11px; font-weight: 700; line-height: 1.5; overflow-wrap: anywhere; }
            .bvh-small-collection-count { flex: 0 0 auto; color: #9b83a5; font-size: 10px; white-space: nowrap; }
            .bvh-small-collection-chevron { flex: 0 0 auto; color: #a27caf; font-size: 14px; transition: transform .22s ease; }
            .bvh-small-collection-box.is-collapsed .bvh-small-collection-chevron { transform: rotate(-90deg); }
            .bvh-small-collection-body { padding: 0 7px 6px 9px; }
            .bvh-small-collection-box.is-collapsed .bvh-small-collection-body { display: none; }
            .bvh-part-row {
                padding: 6px 8px 6px 9px; margin-top: 4px; border: 1px solid transparent;
                border-left: 2px solid rgba(196,177,207,.58); border-radius: 7px;
                background: rgba(255,255,255,.56); cursor: pointer;
                transition: background-color .2s ease, border-color .2s ease, box-shadow .22s ease, transform .22s cubic-bezier(.2,.75,.25,1);
            }
            .bvh-part-row:hover { background: #fff; border-color: rgba(220,185,231,.92); border-left-color: #bd79ce; box-shadow: 0 3px 9px rgba(91,56,104,.085); transform: translateX(2px) scale(1.003); }
            .bvh-part-row.is-detail-open { background: rgba(255,255,255,.96); border-color: rgba(220,185,231,.8); }
            .bvh-part-main-line { display: flex; align-items: center; gap: 7px; min-width: 0; }
            .bvh-part-title { min-width: 0; flex: 1 1 auto; color: #393640; font-size: calc(var(--bvh-ui-font-size, 16px) * .6875); font-weight: 550; line-height: 1.55; overflow-wrap: anywhere; }
            .bvh-part-row:hover .bvh-part-title { color: #a54ebd; }
            .bvh-part-detail-toggle { flex: 0 0 auto; padding: 2px 5px; border: 1px solid transparent; border-radius: 5px; background: transparent; color: #9b8ba2; font-size: 10px; cursor: pointer; transition: background .18s ease, color .18s ease, border-color .18s ease; }
            .bvh-part-detail-toggle:hover { color: #a54ebd; border-color: #e7c9ef; background: #fbf1ff; }
            .bvh-part-quick-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; margin: 3px 0 0 28px; color: #928896; font-size: 10px; line-height: 1.5; }
            .bvh-part-quick-meta strong { color: #74617d; font-weight: 650; }
            .bvh-part-quick-time { min-width: 0; overflow-wrap: anywhere; }
            .bvh-part-details { margin: 7px 0 2px 28px; padding: 6px 8px; border-top: 1px solid rgba(226,210,233,.8); border-radius: 0 0 5px 5px; background: rgba(248,242,251,.52); cursor: default; }
            .bvh-part-details[hidden] { display: none !important; }
            .bvh-part-detail-line { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px; color: #8f8394; font-size: 10px; line-height: 1.6; }
            .bvh-part-snapshots { margin-top: 6px; padding-top: 6px; border-top: 1px dashed rgba(228,220,232,.85); font-size: 10px; line-height: 1.55; }
            .bvh-part-section-title { margin-bottom: 6px; color: #8c8191; font-size: 10px; letter-spacing: .04em; }
            .bvh-snapshot-item { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; padding: 4px 0; color: #766d7b; }
            .bvh-snapshot-item + .bvh-snapshot-item { border-top: 1px dashed rgba(226,218,230,.72); }
            .bvh-snapshot-time { min-width: 0; flex: 1 1 130px; overflow-wrap: anywhere; }
            .bvh-snapshot-progress { flex: 0 0 auto; color: #8b7b94; }
            .bvh-snapshot-empty { color: #aaa2ad; padding: 3px 0; }
            .bvh-history-header {
                font-weight: bold; color: #fb7299; background: #fef4f7;
                border-radius: 9px; padding: 7px 6px; list-style: none;
            }
            .bvh-history-header-green { color: #27ae60; background: #f0f9f3; }
            .bvh-history-divider {
                height: 2px; background: #f1f1f1; margin: 8px 4px;
                border-radius: 2px; pointer-events: none; list-style: none;
            }

            .bvh-exp-mark { color: #f56c6c; }
            .bvh-count-mark { color: #27ae60; font-weight: bold; }
            .bvh-warn-text { color: #e67e22; font-weight: bold; }

            `,
            historyPagePanel: `
            /* [族 A · 面板] 历史记录页左下角入口卡与主面板。 */
            #bvh-history-page-entry { position: fixed; left: 24px; bottom: 24px; z-index: 9999; }
            /* 历史页入口卡片只增加高度，不开放尺寸拖拽，保持与视频页相同的收起/展开逻辑。 */
            #bvh-history-page-entry #bvh-status-float {
                min-height: 66px; padding-top: 17px; padding-bottom: 17px;
                display: flex; flex-direction: column; justify-content: center;
            }
            #bvh-history-page-panel {
                position: fixed; left: 24px; bottom: 92px;
                width: 480px; height: 440px; resize: both; min-width: 320px; min-height: 240px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); border-radius: 20px;
                background: rgba(255,255,255,.78); color: #30323a;
                box-shadow: 0 18px 48px rgba(35,25,40,.18), inset 0 1px 0 rgba(255,255,255,.8);
                backdrop-filter: blur(22px) saturate(1.35);
                -webkit-backdrop-filter: blur(22px) saturate(1.35);
                z-index: 9998; display: none; overflow: hidden; box-sizing: border-box;
                border: 1px solid rgba(255,255,255,.78);
                transition: opacity .32s ease, transform .52s cubic-bezier(.22,1,.36,1);
            }
            #bvh-history-page-panel.bvh-hp-show {
                display: block; animation: bvh-panel-in .38s cubic-bezier(.22,1,.36,1);
            }
            `,
            panelDragAndResize: `
            /* [族 H · 状态修饰] 拖动 / 调整尺寸时的降级绘制与预览提示。 */
            /* 调整尺寸时暂停昂贵的毛玻璃与子树绘制；半透明遮罩只负责遮住内容，不再执行 backdrop-filter。 */
            #bvh-history-panel.bvh-resizing,
            #bvh-history-page-panel.bvh-resizing {
                transition: none !important;
                animation: none !important;
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: none !important;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent) !important;
                contain: strict !important;
                isolation: isolate !important;
            }
            /* 拖动搜索面板时临时切换为轻量预览：不让超长结果列表和毛玻璃每帧重绘；松手后完整恢复。 */
            #bvh-history-panel.bvh-dragging,
            #bvh-history-page-panel.bvh-dragging {
                transition: none !important;
                animation: none !important;
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: 0 8px 24px rgba(35,25,40,.14) !important;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 94%,transparent) !important;
                contain: strict !important;
                isolation: isolate !important;
                will-change: left, top;
            }
            #bvh-history-panel.bvh-compositor-dragging,
            #bvh-history-page-panel.bvh-compositor-dragging {
                transition: none !important;
                animation: none !important;
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: 0 8px 24px rgba(35,25,40,.14) !important;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent) !important;
                contain: strict !important;
                isolation: isolate !important;
                will-change: transform;
            }
            #bvh-history-panel.bvh-dragging > *,
            #bvh-history-page-panel.bvh-dragging > *,
            #bvh-history-panel.bvh-compositor-dragging > *,
            #bvh-history-page-panel.bvh-compositor-dragging > * { visibility: hidden !important; }
            #bvh-history-panel.bvh-dragging::before,
            #bvh-history-page-panel.bvh-dragging::before,
            #bvh-history-panel.bvh-compositor-dragging::before,
            #bvh-history-page-panel.bvh-compositor-dragging::before {
                content: "移动搜索卡片";
                position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
                color: var(--bvh-theme-accent,#fb7299); font-size: 13px; font-weight: 600; pointer-events: none;
            }
            #bvh-history-panel.bvh-compositor-dragging,
            #bvh-history-page-panel.bvh-compositor-dragging {
                transition:none !important; animation:none !important; backdrop-filter:none !important;
                -webkit-backdrop-filter:none !important; background:color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent) !important;
                box-shadow:0 8px 24px rgba(35,25,40,.14) !important; will-change:transform;
            }
            /* 调整期间直接移除列表与控件子树，避免超长列表继续参与每一帧布局；结束后自动恢复。 */
            #bvh-history-panel.bvh-resizing > *,
            #bvh-history-page-panel.bvh-resizing > * { display: none !important; }
            .bvh-resize-handle {
                position: absolute; right: 2px; bottom: 2px; z-index: 2147483001;
                width: 18px; height: 18px; cursor: nwse-resize; touch-action: none;
                border-radius: 4px 0 12px 0;
                background: linear-gradient(135deg, transparent 0 42%, color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 55%,transparent) 43% 49%, transparent 50% 61%, color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 72%,transparent) 62% 68%, transparent 69%);
            }
            .bvh-resize-preview { border:2px dashed var(--bvh-theme-accent,#fb7299); background:color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent); }
            .bvh-resize-preview > div { color:var(--bvh-theme-accent,#fb7299); }
            .bvh-resizing > .bvh-resize-handle { display: block !important; }
            #bvh-history-panel.bvh-resizing > .bvh-resize-handle,
            #bvh-history-page-panel.bvh-resizing > .bvh-resize-handle { display: block !important; }
            #bvh-history-panel.bvh-resizing::before, #bvh-history-page-panel.bvh-resizing::before { content: "正在调整大小…"; position:absolute; left:14px; top:13px; color:var(--bvh-theme-accent,#fb7299); font-size:13px; font-weight:700; }
            #bvh-history-panel.bvh-resizing::after,
            #bvh-history-page-panel.bvh-resizing::after {
                content: ""; position: absolute; inset: 0; z-index: 2147483000;
                border-radius: inherit; pointer-events: none;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 8%,transparent);
                backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
            }
            `,
            historyPageControls: `
            /* [族 D · 控件] 历史页顶栏、操作按钮、存储信息与列表渲染遮罩。 */
            #bvh-hp-drag-bar {
                display: flex; align-items: center; justify-content: space-between;
                padding: 10px 14px;
                background: linear-gradient(135deg, rgba(251,114,153,.94) 0%, rgba(255,158,187,.88) 100%);
                color: #fff; border-radius: 18px 18px 0 0; font-size: 13px; font-weight: 600;
                cursor: grab; user-select: none; touch-action:none;
            }
            #bvh-hp-drag-bar:active { cursor: grabbing; }
            #bvh-hp-close-btn {
                background: rgba(255,255,255,.28); color: #fff; border: none;
                width: 22px; height: 22px; border-radius: 50%; cursor: pointer;
                font-size: 12px; line-height: 1;
            }
            #bvh-hp-close-btn:hover { background: rgba(255,255,255,.48); }
            #bvh-hp-inner {
                padding: 12px; height: calc(100% - 44px); box-sizing: border-box;
                display: flex; flex-direction: column; gap: 10px;
            }
            #bvh-hp-storage { margin: 0; padding-bottom: 5px; font-size: 11px; }
            .bvh-hp-actions { display: flex; gap: 8px; }
            /* 按钮高度走变量：这个值在设置页“面板尺寸”组里调，默认 34px（见 HP_ACTIONS_HEIGHT）。
               用 flex 居中，改 min-height 就能真正决定高度，不会被内边距顶回去。 */
            .bvh-hp-actions button {
                flex: 1; display: flex; align-items: center; justify-content: center;
                min-height: var(--bvh-hp-actions-btn-height, 34px); padding: 4px 7px;
                border: 1px solid rgba(225,220,228,.8);
                border-radius: 11px; background: rgba(255,255,255,.64); color: #3a3940;
                transition: transform .22s ease, background .22s ease, border-color .22s ease;
                font-size: 11px; line-height: 1.35; cursor: pointer;
            }
            .bvh-hp-actions button:hover {
                background: rgba(255,240,245,.9); border-color: #ffc2d2; transform: translateY(-1px);
            }
            .bvh-hp-actions button:focus { outline: none; }
            /* 刷新按钮（6.0.0）：列表默认是静态快照，后台写进来的记录不自动重画。
               有新数据时按钮点亮并带一个小红点，点一下才重新读取。 */
            #hp-refresh { flex: 0 0 auto; position: relative; }
            #hp-refresh.bvh-has-new {
                border-color: var(--bvh-theme-accent);
                color: var(--bvh-theme-accent);
                background: color-mix(in srgb, var(--bvh-theme-accent) 12%, rgba(255,255,255,.64));
            }
            #hp-refresh.bvh-has-new::after {
                content: ''; position: absolute; top: 3px; right: 3px;
                width: 6px; height: 6px; border-radius: 50%;
                background: var(--bvh-theme-accent);
            }
            #bvh-hp-list { flex: 1; }
            #bvh-history-list.bvh-list-rendering,
            #bvh-hp-list.bvh-list-rendering {
                position: relative;
            }
            #bvh-history-list.bvh-list-rendering::before,
            #bvh-hp-list.bvh-list-rendering::before {
                content: "";
                position: absolute;
                inset: 0;
                z-index: 2;
                border-radius: 12px;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 82%,transparent);
                pointer-events: none; touch-action: pan-y;
            }
            `,
            themeVariablesAndOverrides: `
            /* [族 G · 主题变量] 主题 token 定义 + 各组件对 token 的映射；默认 B 站粉。 */
            :root {
                --bvh-theme-accent:#fb7299; --bvh-theme-accent-2:#f6a0b9;
                --bvh-theme-panel:#fffafd; --bvh-theme-card:#fff; --bvh-theme-text:#624b54;
                --bvh-theme-settings-text:#624b54; --bvh-theme-record-text:#39343a;
                --bvh-theme-muted:#77717c; --bvh-theme-border:#eadfe5;
                --bvh-theme-progress-start:#fb7299; --bvh-theme-progress-end:#f7a4bd;
                --bvh-theme-header-start:#f45f8b; --bvh-theme-header-end:#ffb4ca;
                --bvh-theme-header-text:#fff; --bvh-theme-search-border:#eadfe5;
                --bvh-theme-slider-dot:#d65b80;
                --bvh-theme-accent-text:#fff; --bvh-theme-watch-count-text:#27ae60;
            }
            /* ── 面板壳统一映射到主题 token ── */
            #bvh-history-page-panel, #bvh-history-panel, #bvh-menu-panel, .bvh-settings-dialog {
                background-color:var(--bvh-theme-panel) !important; color:var(--bvh-theme-text);
                border-color:var(--bvh-theme-border) !important;
            }
            #bvh-status-float { background:color-mix(in srgb,var(--bvh-theme-card) 90%,transparent); color:var(--bvh-theme-record-text); border-left-color:var(--bvh-theme-accent); }
            .bvh-float-accent { color:var(--bvh-theme-accent) !important; }
            .bvh-float-accent-2 { color:var(--bvh-theme-watch-count-text,#27ae60) !important; }
            .bvh-count-mark { color:var(--bvh-theme-watch-count-text,#27ae60) !important; }
            .bvh-float-record { color:var(--bvh-theme-record-text) !important; }
            .bvh-float-muted { color:var(--bvh-theme-muted) !important; }
            .bvh-settings-dialog, .bvh-settings-dialog .bvh-setting-row > span,
            .bvh-settings-dialog .bvh-setting-group h4, .bvh-settings-dialog .bvh-setting-note,
            .bvh-settings-header strong, .bvh-settings-footer button, .bvh-setting-number,
            .bvh-setting-row select, .bvh-settings-intro strong, .bvh-settings-intro p,
            .bvh-hp-actions button, #bvh-hp-search, .bvh-storage-info,
            .bvh-search-help, .bvh-setting-tooltip { color:var(--bvh-theme-settings-text) !important; }
            .bvh-history-item, .bvh-history-group-item, .bvh-part-row, .bvh-group-title,
            .bvh-part-title, #bvh-status-float { color:var(--bvh-theme-record-text); }
            .bvh-history-item small, .bvh-group-latest, .bvh-part-quick-meta,
            .bvh-part-detail-line, .bvh-snapshot-item { color:var(--bvh-theme-muted); }
            #bvh-status-float.bvh-docked { background:var(--bvh-theme-accent); }
            #bvh-status-float.bvh-docked:hover, #bvh-status-float.bvh-docked:focus-within { background:var(--bvh-theme-card); border-left-color:var(--bvh-theme-accent); }
            #bvh-status-float.bvh-docked { box-shadow:0 4px 18px color-mix(in srgb,var(--bvh-theme-accent) 35%,transparent); }
            #bvh-status-float [style*="color:#666"], #bvh-status-float [style*="color: #666"],
            #bvh-status-float [style*="color:#555"], #bvh-status-float [style*="color: #555"],
            #bvh-status-float [style*="color:#888"] { color:var(--bvh-theme-muted) !important; }
            #bvh-status-float [style*="color:#fb7299"] { color:var(--bvh-theme-accent) !important; }
            #bvh-status-float [style*="color:#27ae60"] { color:var(--bvh-theme-accent-2) !important; }
            #bvh-hp-drag-bar { color:var(--bvh-theme-header-text) !important; background:linear-gradient(135deg,var(--bvh-theme-header-start),var(--bvh-theme-header-end)) !important; }
            #bvh-menu-panel button:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 45%,var(--bvh-theme-border)) !important; color:var(--bvh-theme-accent) !important; box-shadow:0 4px 12px color-mix(in srgb,var(--bvh-theme-accent) 12%,transparent) !important; }
            #bvh-menu-panel #bvh-show-history { border-color:color-mix(in srgb,var(--bvh-theme-accent) 35%,transparent) !important; background:linear-gradient(110deg,color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent),var(--bvh-theme-card)) !important; color:var(--bvh-theme-accent) !important; }
            .bvh-settings-header button:hover, .bvh-setting-row small, .bvh-setting-row b,
            .bvh-setting-group h4:before { color:var(--bvh-theme-accent) !important; }
            .bvh-settings-header button:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 40%,var(--bvh-theme-border)) !important; }
            .bvh-slider-node.is-active span { color:var(--bvh-theme-slider-dot) !important; }
            .bvh-setting-group h4:before { background:linear-gradient(var(--bvh-theme-accent),var(--bvh-theme-accent-2)) !important; }
            .bvh-settings-footer [data-save] { border-color:var(--bvh-theme-accent) !important; background:linear-gradient(110deg,var(--bvh-theme-accent),var(--bvh-theme-accent-2)) !important; box-shadow:0 5px 18px color-mix(in srgb,var(--bvh-theme-accent) 24%,transparent) !important; }
            .bvh-setting-number:focus, .bvh-setting-row select:focus, .bvh-record-count-input:focus { border-color:var(--bvh-theme-accent) !important; box-shadow:0 0 0 3px color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent) !important; }
            .bvh-playback-history-dragbar strong, .bvh-record-context-title, .bvh-record-dialog-title,
            .bvh-group-head:hover .bvh-group-title, .bvh-part-row:hover .bvh-part-title,
            .bvh-part-detail-toggle:hover, .bvh-search-help-head, .bvh-playback-menu-head span { color:var(--bvh-theme-accent) !important; }
            .bvh-playback-history-dragbar:after, #bvh-history-close, #bvh-history-close:hover,
            .bvh-search-help-head button { color:var(--bvh-theme-accent) !important; background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 28%,var(--bvh-theme-border)) !important; }
            .bvh-search-help-head button:hover, .bvh-record-dialog-btn:hover,
            .bvh-group-toggle:hover, .bvh-part-detail-toggle:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 40%,var(--bvh-theme-border)) !important; }
            .bvh-record-dialog-btn.is-primary, .bvh-record-dialog-btn.is-primary:hover { background:var(--bvh-theme-accent) !important; border-color:var(--bvh-theme-accent) !important; }
            .bvh-menu-drag-hint { color:var(--bvh-theme-accent) !important; background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 28%,var(--bvh-theme-border)) !important; }
            #bvh-history-panel.bvh-resizing:before, #bvh-history-page-panel.bvh-resizing:before,
            #bvh-history-panel.bvh-dragging:before, #bvh-history-page-panel.bvh-dragging:before,
            #bvh-history-panel.bvh-compositor-dragging:before, #bvh-history-page-panel.bvh-compositor-dragging:before { color:var(--bvh-theme-accent) !important; }
            #bvh-history-page-entry [style*="color:#fb7299"], #bvh-status-float [style*="color:#fb7299"] { color:var(--bvh-theme-accent) !important; }
            #bvh-history-page-entry #bvh-status-float { color:var(--bvh-theme-record-text); }
            .bvh-page-entry-content { display:flex; align-items:center; gap:11px; }
            .bvh-page-entry-icon { flex:0 0 auto; font-size:23px; line-height:1; }
            .bvh-page-entry-copy { display:flex; min-width:0; flex-direction:column; gap:3px; }
            .bvh-page-entry-title { color:var(--bvh-theme-accent) !important; font-size:14px; font-weight:700; line-height:1.25; }
            .bvh-page-entry-subtitle { color:var(--bvh-theme-muted) !important; font-size:11px; line-height:1.3; }
            .bvh-settings-header { background:linear-gradient(105deg,color-mix(in srgb,var(--bvh-theme-accent) 14%,transparent),color-mix(in srgb,var(--bvh-theme-accent-2) 10%,transparent) 65%,transparent) !important; }
            .bvh-settings-intro { border-color:color-mix(in srgb,var(--bvh-theme-accent) 25%,transparent); background:linear-gradient(115deg,color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-panel)),var(--bvh-theme-card) 62%,color-mix(in srgb,var(--bvh-theme-accent-2) 10%,var(--bvh-theme-panel))) !important; }
            .bvh-setting-note { background:linear-gradient(110deg,color-mix(in srgb,var(--bvh-theme-accent) 8%,var(--bvh-theme-panel)),color-mix(in srgb,var(--bvh-theme-card) 78%,transparent)) !important; }
            .bvh-settings-intro-mark { background:linear-gradient(145deg,var(--bvh-theme-accent),var(--bvh-theme-accent-2)) !important; box-shadow:0 5px 14px color-mix(in srgb,var(--bvh-theme-accent) 25%,transparent) !important; }
            .bvh-setting-group h4:before { box-shadow:0 0 9px color-mix(in srgb,var(--bvh-theme-accent) 28%,transparent) !important; }
            #bvh-playback-history-dragbar strong, .bvh-playback-history-dragbar strong,
            .bvh-record-context-title, .bvh-record-dialog-title, .bvh-settings-header button:hover,
            .bvh-setting-row b { color:var(--bvh-theme-accent) !important; }
            #bvh-history-close, #bvh-history-close:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent); color:var(--bvh-theme-accent); }
            /* ── 列表与条目映射 ── */
            #bvh-history-list, #bvh-hp-list { background:color-mix(in srgb,var(--bvh-theme-card) 62%,transparent); border-color:var(--bvh-theme-border); }
            .bvh-history-item:not(.bvh-history-header):not(.bvh-history-group-item), .bvh-history-group-item,
            .bvh-part-row { background:var(--bvh-theme-card); color:var(--bvh-theme-record-text); border-color:var(--bvh-theme-border); }
            .bvh-group-title, .bvh-part-title { color:var(--bvh-theme-record-text); }
            .bvh-group-latest, .bvh-part-quick-meta, .bvh-part-detail-line,
            .bvh-snapshot-item, .bvh-snapshot-progress { color:var(--bvh-theme-muted); }
            .bvh-history-item:not(.bvh-history-group-item):hover, .bvh-part-row:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)); }
            .bvh-hp-actions button:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)); border-color:color-mix(in srgb,var(--bvh-theme-accent) 52%,var(--bvh-theme-border)); }
            .bvh-history-header { color:var(--bvh-theme-accent); background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)); }
            .bvh-hp-actions button, #bvh-history-search, #bvh-hp-search,
            .bvh-setting-row select, .bvh-setting-number { border-color:var(--bvh-theme-border); }
            #bvh-history-search:focus, #bvh-hp-search:focus, .bvh-setting-row select:focus,
            .bvh-setting-number:focus { border-color:var(--bvh-theme-accent); box-shadow:0 0 0 3px color-mix(in srgb,var(--bvh-theme-accent) 16%,transparent); }
            #bvh-history-search, #bvh-hp-search { border-color:var(--bvh-theme-search-border) !important; }
            #bvh-history-search:focus, #bvh-hp-search:focus { border-color:var(--bvh-theme-accent) !important; }
            .bvh-search-help-btn { border-color:var(--bvh-theme-accent) !important; background:var(--bvh-theme-accent) !important; color:var(--bvh-theme-header-text) !important; }
            .bvh-hp-actions button:focus-visible { outline:2px solid var(--bvh-theme-accent) !important; outline-offset:2px; border-color:var(--bvh-theme-accent) !important; }
            .bvh-record-dialog-btn.is-primary, .bvh-settings-footer [data-save] {
                border-color:var(--bvh-theme-accent) !important; background:var(--bvh-theme-accent) !important; color:var(--bvh-theme-accent-text) !important;
            }
            .bvh-progress-bar, .bvh-storage-meter i, .bvh-liquid-fill {
                background:linear-gradient(90deg,var(--bvh-theme-progress-start),var(--bvh-theme-progress-end)) !important;
            }
            .bvh-liquid-slider:after { background:linear-gradient(145deg,#fff 0%,color-mix(in srgb,var(--bvh-theme-accent) 18%,#fff) 38%,var(--bvh-theme-accent) 100%) !important; box-shadow:0 2px 7px color-mix(in srgb,var(--bvh-theme-accent) 38%,transparent),0 0 0 3px color-mix(in srgb,var(--bvh-theme-accent) 16%,transparent),inset 0 1px 2px rgba(255,255,255,.95) !important; }
            .bvh-liquid-track { border-color:var(--bvh-theme-border) !important; box-shadow:inset 0 2px 5px rgba(0,0,0,.12) !important; }
            .bvh-liquid-fill { box-shadow:0 0 9px color-mix(in srgb,var(--bvh-theme-accent) 32%,transparent) !important; }
            .bvh-liquid-slider:active:after { box-shadow:0 3px 10px color-mix(in srgb,var(--bvh-theme-accent) 42%,transparent),0 0 0 5px color-mix(in srgb,var(--bvh-theme-accent) 20%,transparent),inset 0 1px 2px rgba(255,255,255,.95) !important; }
            .bvh-slider-node:after { background:var(--bvh-theme-slider-dot) !important; }
            .bvh-slider-node:hover:after, .bvh-slider-node.is-active:after { background:var(--bvh-theme-slider-dot) !important; border-color:var(--bvh-theme-border) !important; box-shadow:0 0 0 3px color-mix(in srgb,var(--bvh-theme-slider-dot) 22%,transparent),0 0 9px color-mix(in srgb,var(--bvh-theme-slider-dot) 40%,transparent) !important; }
            .bvh-loading-spinner { border-color:color-mix(in srgb,var(--bvh-theme-accent) 22%,transparent); border-top-color:var(--bvh-theme-accent) !important; border-right-color:var(--bvh-theme-accent) !important; }
            `,
            darkThemeOverrides: `
            /* [族 G · 主题变量] 黑金主题的 token 覆盖。 */
            :root[data-bvh-theme="dark"] #bvh-history-page-panel,
            :root[data-bvh-theme="dark"] #bvh-history-panel,
            :root[data-bvh-theme="dark"] #bvh-menu-panel { background:color-mix(in srgb,var(--bvh-theme-panel) 94%,transparent) !important; }
            :root[data-bvh-theme="dark"] #bvh-history-page-panel, :root[data-bvh-theme="dark"] #bvh-history-panel,
            :root[data-bvh-theme="dark"] #bvh-menu-panel, :root[data-bvh-theme="dark"] .bvh-settings-dialog { border:1px solid var(--bvh-theme-border) !important; box-shadow:0 14px 38px rgba(0,0,0,.42) !important; }
            :root[data-bvh-theme="dark"] #bvh-status-float:not(.bvh-docked) { border-color:var(--bvh-theme-border) !important; border-left:4px solid var(--bvh-theme-accent) !important; box-shadow:0 10px 30px rgba(0,0,0,.38) !important; }
            :root[data-bvh-theme="dark"] .bvh-history-group-item,
            :root[data-bvh-theme="dark"] .bvh-history-group-item:hover { border-color:var(--bvh-theme-border) !important; box-shadow:0 2px 7px rgba(0,0,0,.3) !important; }
            :root[data-bvh-theme="dark"] #bvh-status-float.bvh-docked { background:var(--bvh-theme-accent) !important; border-color:var(--bvh-theme-accent) !important; }
            :root[data-bvh-theme="dark"] #bvh-history-list, :root[data-bvh-theme="dark"] #bvh-hp-list,
            :root[data-bvh-theme="dark"] .bvh-settings-dialog { color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-history-item, :root[data-bvh-theme="dark"] .bvh-history-group-item,
            :root[data-bvh-theme="dark"] .bvh-part-row, :root[data-bvh-theme="dark"] #bvh-status-float { color:var(--bvh-theme-record-text); }
            :root[data-bvh-theme="dark"] .bvh-history-item, :root[data-bvh-theme="dark"] .bvh-part-row,
            :root[data-bvh-theme="dark"] .bvh-hp-actions button, :root[data-bvh-theme="dark"] #bvh-history-search,
            :root[data-bvh-theme="dark"] #bvh-hp-search, :root[data-bvh-theme="dark"] .bvh-setting-row select,
            :root[data-bvh-theme="dark"] .bvh-setting-number,
            :root[data-bvh-theme="dark"] #bvh-status-float.bvh-docked:hover,
            :root[data-bvh-theme="dark"] #bvh-status-float.bvh-docked:focus-within { background:var(--bvh-theme-card) !important; color:var(--bvh-theme-record-text) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions button, :root[data-bvh-theme="dark"] #bvh-hp-search,
            :root[data-bvh-theme="dark"] #bvh-history-search, :root[data-bvh-theme="dark"] .bvh-setting-row select,
            :root[data-bvh-theme="dark"] .bvh-setting-number { color:var(--bvh-theme-settings-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-group-title, :root[data-bvh-theme="dark"] .bvh-part-title { color:var(--bvh-theme-record-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-settings-dialog .bvh-setting-row > span,
            :root[data-bvh-theme="dark"] .bvh-settings-dialog .bvh-setting-group h4 { color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-hp-storage, :root[data-bvh-theme="dark"] .bvh-storage-info,
            :root[data-bvh-theme="dark"] .bvh-history-loading { color:var(--bvh-theme-muted) !important; }
            :root[data-bvh-theme="dark"] .bvh-settings-intro, :root[data-bvh-theme="dark"] .bvh-setting-note,
            :root[data-bvh-theme="dark"] .bvh-settings-header, :root[data-bvh-theme="dark"] .bvh-settings-footer { background:var(--bvh-theme-card); color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-settings-intro strong, :root[data-bvh-theme="dark"] .bvh-settings-intro p,
            :root[data-bvh-theme="dark"] .bvh-settings-header strong, :root[data-bvh-theme="dark"] .bvh-setting-note { color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-group-toggle, :root[data-bvh-theme="dark"] .bvh-part-label,
            :root[data-bvh-theme="dark"] .bvh-small-collection-box, :root[data-bvh-theme="dark"] .bvh-part-details,
            :root[data-bvh-theme="dark"] .bvh-record-context-menu, :root[data-bvh-theme="dark"] .bvh-record-dialog,
            :root[data-bvh-theme="dark"] .bvh-search-help { background:var(--bvh-theme-card) !important; color:var(--bvh-theme-settings-text) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] .bvh-small-collection-name, :root[data-bvh-theme="dark"] .bvh-search-help-section strong,
            :root[data-bvh-theme="dark"] .bvh-search-help-section p, :root[data-bvh-theme="dark"] .bvh-record-context-action,
            :root[data-bvh-theme="dark"] .bvh-record-count-label, :root[data-bvh-theme="dark"] .bvh-record-dialog-desc { color:var(--bvh-theme-settings-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-search-help-head { background:var(--bvh-theme-card) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] #bvh-menu-panel button, :root[data-bvh-theme="dark"] .bvh-record-count-input,
            :root[data-bvh-theme="dark"] .bvh-record-dialog-btn { background:var(--bvh-theme-card) !important; color:var(--bvh-theme-settings-text) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] #bvh-menu-panel #bvh-show-history,
            :root[data-bvh-theme="dark"] .bvh-record-dialog-btn.is-primary { background:var(--bvh-theme-accent) !important; color:var(--bvh-theme-accent-text) !important; border-color:var(--bvh-theme-accent) !important; }
            :root[data-bvh-theme="dark"] .bvh-dev-edit-json { background:rgba(24,24,30,.92) !important; color:#e9e3ec !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] .bvh-dev-edit-dialog .bvh-record-dialog-title { color:#ff8fa3 !important; }
            :root[data-bvh-theme="dark"] .bvh-dev-edit-note { color:#ffb3bf !important; }
            .bvh-resize-handle { background:linear-gradient(135deg,transparent 0 42%,color-mix(in srgb,var(--bvh-theme-accent) 55%,transparent) 43% 49%,transparent 50% 61%,color-mix(in srgb,var(--bvh-theme-accent) 72%,transparent) 62% 68%,transparent 69%) !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-drag-bar { color:var(--bvh-theme-header-text) !important; background:linear-gradient(120deg,var(--bvh-theme-header-start),var(--bvh-theme-header-end)) !important; }
            #bvh-hp-close-btn { background:color-mix(in srgb,var(--bvh-theme-header-text) 12%,transparent) !important; color:var(--bvh-theme-header-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions { display:flex !important; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions button { min-width:0; min-height:var(--bvh-hp-actions-btn-height,34px); padding:4px 6px; border:1px solid var(--bvh-theme-border) !important; border-radius:10px; background:#242321 !important; color:var(--bvh-theme-settings-text) !important; font-size:12px; line-height:1.3; white-space:normal; overflow-wrap:anywhere; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions button:hover { border-color:var(--bvh-theme-accent) !important; background:color-mix(in srgb,var(--bvh-theme-accent) 18%,#242321) !important; color:var(--bvh-theme-settings-text) !important; transform:translateY(-1px); }
            :root[data-bvh-theme="dark"] #bvh-history-page-panel { border:0 !important; box-shadow:0 18px 48px rgba(0,0,0,.48) !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-list { border:1px solid #343537 !important; background:#1b1c1f !important; scrollbar-color:#77736a #222326; scrollbar-width:thin; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar { width:10px; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar-track { border-radius:8px; background:#222326; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar-thumb { border:2px solid #222326; border-radius:8px; background:#716d63; }
            :root[data-bvh-theme="dark"] #bvh-hp-search { border:1px solid var(--bvh-theme-search-border) !important; background:#202124 !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-search:focus { border-color:var(--bvh-theme-accent) !important; }
            #bvh-history-search, #bvh-hp-search { border-color:var(--bvh-theme-search-border) !important; }
            #bvh-history-search:focus, #bvh-hp-search:focus { border-color:var(--bvh-theme-accent) !important; }
            :root[data-bvh-theme="dark"] .bvh-history-group-item, :root[data-bvh-theme="dark"] .bvh-part-row { border-color:#38393a !important; }
            :root[data-bvh-theme="dark"] .bvh-history-header { background:#292722 !important; color:#e4c368 !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar-thumb:hover { background:#a28c58; }
            :root[data-bvh-theme="dark"] .bvh-resize-handle { background:linear-gradient(135deg,transparent 0 42%,color-mix(in srgb,var(--bvh-theme-accent) 30%,transparent) 43% 49%,transparent 50% 61%,color-mix(in srgb,var(--bvh-theme-accent) 44%,transparent) 62% 68%,transparent 69%) !important; }
            `,
            themeEditorAndPreview: `
            /* [族 G · 主题变量] 预设主题卡、高级取色与配色预览卡。 */
            .bvh-theme-presets { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:9px; margin:4px 0 12px; }
            .bvh-theme-option { display:flex; min-width:0; flex-direction:column; gap:5px; }
            .bvh-theme-presets button[data-theme-preset] { display:flex; align-items:center; gap:9px; min-width:0; padding:9px 11px; border:1px solid var(--bvh-theme-border); border-radius:11px; background:var(--bvh-theme-card); color:var(--bvh-theme-text); cursor:pointer; }
            .bvh-theme-presets button[data-theme-preset].is-active { border-color:var(--bvh-theme-accent); box-shadow:0 0 0 2px color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent); }
            .bvh-theme-reset-row { display:flex; flex-wrap:wrap; gap:7px; margin:0 11px 11px; }
            .bvh-theme-reset-row button { display:none; padding:6px 9px; border:1px solid var(--bvh-theme-border); border-radius:8px; background:var(--bvh-theme-panel); color:var(--bvh-theme-muted); font-size:11px; cursor:pointer; }
            .bvh-theme-reset-row button.is-active { display:inline-flex; }
            .bvh-theme-reset-row button:hover { border-color:var(--bvh-theme-accent); color:var(--bvh-theme-accent); }
            .bvh-theme-presets i { display:block; flex:0 0 25px; width:25px; height:25px; border-radius:8px; box-shadow:inset 0 0 0 1px rgba(0,0,0,.08); }
            .bvh-theme-advanced { margin:8px 0 12px; border:1px solid var(--bvh-theme-border); border-radius:11px; background:color-mix(in srgb,var(--bvh-theme-card) 80%,transparent); color:var(--bvh-theme-text); }
            .bvh-theme-advanced summary { padding:10px 12px; color:var(--bvh-theme-accent); cursor:pointer; font-weight:650; }
            .bvh-theme-color-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:8px; padding:0 11px 11px; }
            .bvh-theme-color-section + .bvh-theme-color-section { margin-top:8px; padding-top:8px; border-top:1px solid var(--bvh-theme-border); }
            .bvh-theme-color-section h5 { margin:4px 11px 8px; color:var(--bvh-theme-settings-text); font-size:12px; font-weight:700; }
            .bvh-theme-color-grid label { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px; border:1px solid var(--bvh-theme-border); border-radius:9px; color:var(--bvh-theme-text); font-size:12px; }
            .bvh-theme-color-grid input { width:34px; height:28px; padding:2px; border:1px solid var(--bvh-theme-border); border-radius:6px; background:transparent; cursor:pointer; }
            .bvh-theme-preview { overflow:hidden; border:1px solid var(--bvh-theme-border); border-radius:12px; background:var(--bvh-theme-panel); color:var(--bvh-theme-text); box-shadow:0 5px 16px rgba(30,25,35,.08); }
            .bvh-theme-preview-head { display:flex; justify-content:flex-start; align-items:center; gap:10px; padding:9px 12px; background:linear-gradient(110deg,var(--bvh-theme-header-start),var(--bvh-theme-header-end)); color:var(--bvh-theme-header-text); font-weight:700; font-size:12px; }
            .bvh-theme-preview-head span { opacity:.82; font-weight:500; }
            .bvh-theme-preview-body { padding:11px 12px; background:var(--bvh-theme-card); }
            .bvh-theme-preview-body strong { display:block; color:var(--bvh-theme-record-text); }
            .bvh-theme-preview-body small { display:block; color:var(--bvh-theme-muted); }
            .bvh-theme-preview-body small { margin-top:3px; color:var(--bvh-theme-muted); }
            .bvh-theme-preview-help { margin-left:8px; width:22px; height:22px; border:0; border-radius:50%; background:var(--bvh-theme-accent); color:var(--bvh-theme-header-text); font-weight:700; }
            .bvh-theme-preview-track { height:9px; margin:10px 0; overflow:hidden; border-radius:99px; background:var(--bvh-theme-border); }
            .bvh-theme-preview-track i { display:block; width:68%; height:100%; border-radius:inherit; background:linear-gradient(90deg,var(--bvh-theme-progress-start),var(--bvh-theme-progress-end)); }
            .bvh-theme-preview-track b { position:absolute; top:50%; left:45%; width:9px; height:9px; transform:translate(-50%,-50%); border:1px solid var(--bvh-theme-card); border-radius:50%; background:var(--bvh-theme-slider-dot); box-shadow:0 0 0 2px color-mix(in srgb,var(--bvh-theme-slider-dot) 22%,transparent); }
            .bvh-theme-preview-track { position:relative; }
            .bvh-theme-preview-body button { padding:5px 10px; border:0; border-radius:8px; background:var(--bvh-theme-accent); color:var(--bvh-theme-accent-text); }
            .bvh-theme-contrast { margin:8px 0 0; color:#b35b28; font-size:11px; }
            .bvh-theme-contrast button { margin:5px 0 0; padding:6px 9px; border:1px solid var(--bvh-theme-border); border-radius:8px; background:var(--bvh-theme-card); color:var(--bvh-theme-text); cursor:pointer; }
            `
        };
        GM_addStyle(Object.values(styleFragments).join(''));
    }

    // 播放页浮窗内容：existingFloat 分支和新建分支共用同一份 HTML 生成
    // 【模块 M27 · 界面层：构建播放页悬浮窗内容】
    // 根据传入的历史信息生成悬浮窗的展示结构，包括记录状态和可供用户操作的内容。
    // 这里负责生成界面，不单独决定记录是否存在；记录判断应由统一的解析/读取逻辑提供。
