    function openTripleConfirm(overlay, { title, steps, danger = true }) {
        return new Promise(resolve => {
            const mask = document.createElement('div');
            mask.className = 'bvh-triple-mask';
            const panel = document.createElement('section');
            panel.className = 'bvh-triple-panel';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
            panel.setAttribute('aria-label', title);
            // 顶部红色横幅：进面板第一眼就是“这是高风险操作”，而不是读完三步才发现。
            const banner = document.createElement('p');
            banner.className = 'bvh-triple-banner';
            const bannerIcon = document.createElement('span');
            bannerIcon.textContent = '⚠';
            const bannerText = document.createElement('span');
            bannerText.textContent = danger ? '高风险操作 · 会改动本地数据，请逐步读完再继续' : '请逐步确认后再继续';
            banner.append(bannerIcon, bannerText);
            const heading = document.createElement('h5');
            heading.textContent = `${danger ? '⚠ ' : ''}${title}`;
            const progress = document.createElement('p');
            progress.className = 'bvh-triple-progress';
            const body = document.createElement('div');
            body.className = 'bvh-triple-body';
            const actions = document.createElement('div');
            actions.className = 'bvh-triple-actions';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'bvh-triple-cancel';
            cancel.textContent = '取消，什么都不做';
            const next = document.createElement('button');
            next.type = 'button';
            next.className = 'bvh-triple-next';
            actions.append(cancel, next);
            panel.append(banner, heading, progress, body, actions);
            mask.appendChild(panel);
            // 面板挂在设置窗口内部：遮罩跟随窗口层级，关闭窗口时一起消失，不会留在页面上。
            overlay.appendChild(mask);
            let index = 0;
            // 最后一步可以带“附加选项按钮”（step.extra）：它解决的是“同一个操作有两种处理口径”的情况，
            // 例如清理过期记录时“时间不明的记录要不要一起清”。用按钮二选一，比再弹一个 confirm 清楚。
            let extraButtons = [];
            const finish = value => { mask.remove(); resolve(value); };
            const paint = () => {
                const step = steps[index] || {};
                // 步数用 <b> 标红，让“第 3 步 / 共 3 步”在长文案里也一眼可见。
                const current = document.createElement('b');
                current.textContent = String(index + 1);
                progress.textContent = '';
                progress.append(document.createTextNode('第 '), current, document.createTextNode(` 步 / 共 ${steps.length} 步`));
                body.textContent = '';
                if (step.heading) {
                    const lead = document.createElement('p');
                    lead.className = 'bvh-triple-lead';
                    lead.textContent = step.heading;
                    body.appendChild(lead);
                }
                (step.lines || []).forEach(line => {
                    const warn = /^[!！]/.test(line);
                    const p = document.createElement('p');
                    if (warn) p.className = 'bvh-triple-warn';
                    p.textContent = warn ? `⚠ ${line.replace(/^[!！]\s*/, '')}` : line;
                    body.appendChild(p);
                });
                next.textContent = step.confirm || '继续';
                // 最后一步是真正执行的那一下：红色加深并加阴影，和“继续”区分开。
                next.classList.toggle('is-danger', danger && index === steps.length - 1);
                extraButtons.forEach(button => button.remove());
                extraButtons = [];
                if (index === steps.length - 1 && Array.isArray(step.extra)) {
                    step.extra.forEach(item => {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'bvh-triple-extra';
                        button.textContent = item.label;
                        button.addEventListener('click', () => finish(item.value === undefined ? true : item.value));
                        actions.insertBefore(button, next);
                        extraButtons.push(button);
                    });
                }
            };
            cancel.addEventListener('click', () => finish(false));
            next.addEventListener('click', () => {
                if (index < steps.length - 1) { index += 1; paint(); next.focus(); return; }
                finish(true);
            });
            paint();
            next.focus();
        });
    }

    // ── 界面构造与表单同步：菜单只负责数据维护，窗口参数统一在这里生成 ──
    // 【模块 M34 · 界面层：脚本内设置窗口 UI】
    // 职责：createSettingsWindow 只构造 DOM；openSettingsWindow 负责显隐；refreshSettingsWindow
    // 把当前 CONFIG 灌入表单并绑定交互。参数如何生效由 loadSettings / StorageApi 决定，这里不写存储。
    function createSettingsWindow() {
        const overlay = document.createElement('div');
        overlay.id = 'bvh-settings-overlay';
        overlay.innerHTML = `
                <section class="bvh-settings-dialog" role="dialog" aria-modal="true" aria-label="观看历史设置">
                    <header class="bvh-settings-header"><div class="bvh-settings-heading"><strong>观看历史设置</strong></div><button type="button" data-close title="关闭">×</button></header>
                    <div class="bvh-settings-body">
                        <section class="bvh-settings-intro">
                            <div class="bvh-settings-intro-mark">✦</div>
                            <div><strong>按你的观看习惯精细调整</strong><p>设置分九组：界面配色、面板尺寸、观看去重、记录与保留、冷库与存储、数据与元数据、维护工具、运行日志、开发者模式。点上方分组后，导航下方会列出该组的小节目录，滚动时两级目录同步高亮。滑轨节点为常用值，右侧数字框可输入精确值。</p></div>
                        </section>
                        <div class="bvh-settings-dock">
                            <nav class="bvh-settings-nav" aria-label="设置分组导航">
                            <button type="button" data-nav="bvh-group-theme">界面配色</button>
                            <button type="button" data-nav="bvh-group-panel-size">面板尺寸</button>
                            <button type="button" data-nav="bvh-group-dedup">观看去重</button>
                            <button type="button" data-nav="bvh-group-retain">记录与保留</button>
                            <button type="button" data-nav="bvh-group-cold">冷库与存储</button>
                            <button type="button" data-nav="bvh-group-transfer">数据与元数据</button>
                            <button type="button" data-nav="bvh-group-maint">维护工具</button>
                            <button type="button" data-nav="bvh-group-log">运行日志</button>
                            <button type="button" data-nav="bvh-group-dev">开发者模式</button>
                            </nav>
                            <div class="bvh-settings-subnav" data-subnav hidden aria-label="当前分组的次级目录"></div>
                        </div>
                        <div class="bvh-setting-group bvh-theme-settings" id="bvh-group-theme"><h4>界面配色</h4>
                            <h5 class="bvh-sub" id="bvh-sub-theme-basic">主题与字号</h5>
                            <label class="bvh-setting-row"><span>界面字号 <small title="调整设置窗口、历史列表、搜索规则卡和设置说明卡的主要文字字号。建议值：标准（16 px）。">ⓘ</small></span><select id="bvh-setting-font-size"><option value="14">较小（14px）</option><option value="16">标准（16px）</option><option value="18">较大（18px）</option><option value="20">特大（20px）</option></select></label>
                            <div class="bvh-theme-presets" role="group" aria-label="预设主题">
                                <div class="bvh-theme-option" data-theme-option="pink">
                                    <button type="button" data-theme-preset="pink"><i style="background:linear-gradient(135deg,#f45f8b,#ffb4ca)"></i><span>B站粉</span></button>
                                </div>
                                <div class="bvh-theme-option" data-theme-option="blue">
                                    <button type="button" data-theme-preset="blue"><i style="background:linear-gradient(135deg,#087fa9,#56c4e4)"></i><span>B站蓝</span></button>
                                </div>
                                <div class="bvh-theme-option" data-theme-option="dark">
                                    <button type="button" data-theme-preset="dark"><i style="background:linear-gradient(135deg,#a47a2d,#e3c774)"></i><span>黑金</span></button>
                                </div>
                            </div>
                            <h5 class="bvh-sub" id="bvh-sub-theme-colors">高级颜色</h5>
                            <details class="bvh-theme-advanced"><summary>高级颜色选择</summary>
                                <section class="bvh-theme-color-section"><h5>设置界面</h5><div class="bvh-theme-color-grid">
                                    <label>主色<input type="color" data-theme-color="accent"></label>
                                    <label>辅助色<input type="color" data-theme-color="accent2"></label>
                                    <label>设置文字<input type="color" data-theme-color="settingsText"></label>
                                    <label>标题栏文字和 !<input type="color" data-theme-color="headerText"></label>
                                    <label>标题栏渐变起点<input type="color" data-theme-color="headerStart"></label>
                                    <label>标题栏渐变终点<input type="color" data-theme-color="headerEnd"></label>
                                </div></section>
                                <section class="bvh-theme-color-section"><h5>历史读取内容</h5><div class="bvh-theme-color-grid">
                                    <label>记录文字<input type="color" data-theme-color="recordText"></label>
                                    <label>观看次数文字<input type="color" data-theme-color="watchCountText"></label>
                                    <label>历史搜索框边框<input type="color" data-theme-color="searchBorder"></label>
                                    <label>面板背景<input type="color" data-theme-color="panel"></label>
                                    <label>卡片背景<input type="color" data-theme-color="card"></label>
                                    <label>次级文字<input type="color" data-theme-color="muted"></label>
                                    <label>边框<input type="color" data-theme-color="border"></label>
                                </div></section>
                                <section class="bvh-theme-color-section"><h5>进度和滑轨</h5><div class="bvh-theme-color-grid">
                                    <label>滑动条刻度点<input type="color" data-theme-color="sliderDot"></label>
                                    <label>进度渐变起点<input type="color" data-theme-color="progressStart"></label>
                                    <label>进度渐变终点<input type="color" data-theme-color="progressEnd"></label>
                                </div></section>
                                <div class="bvh-theme-reset-row" aria-label="恢复当前主题默认配色">
                                    <button type="button" data-theme-reset-preset="pink">恢复 B 站粉默认</button>
                                    <button type="button" data-theme-reset-preset="blue">恢复 B 站蓝默认</button>
                                    <button type="button" data-theme-reset-preset="dark">恢复黑金默认</button>
                                </div>
                            </details>
                            <div class="bvh-theme-preview" id="bvh-theme-preview">
                                <div class="bvh-theme-preview-head">本地观看记录 <span>预览</span><button class="bvh-theme-preview-help" type="button" tabindex="-1">!</button></div>
                                <div class="bvh-theme-preview-body"><strong>视频标题示例</strong><small>UP主 · 最近观看</small><div class="bvh-theme-preview-track"><i></i><b></b></div><button type="button" tabindex="-1">打开记录</button></div>
                            </div>
                            <p class="bvh-theme-contrast" id="bvh-theme-contrast" hidden>文字与背景对比度偏低，可能不容易看清。<button type="button">自动修正设置/记录文字</button></p>
                            <p class="bvh-setting-note">粉、蓝、黑金配色分别记忆。调整只预览此样例；点击“保存设置”后应用，取消不保存。高级颜色选择中只显示当前主题的恢复默认按钮。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-panel-size"><h4>面板按钮条</h4>
                            <p class="bvh-setting-note">历史页面板最底下那排按钮（同步官方历史、设置、导出 JSON、导出 CSV、导入 JSON）的高度。范围 24–56 px，默认 34 px：调太高会占掉记录列表的空间，调太矮文字会挤成一团、不好点。</p>
                            <label class="bvh-setting-row"><span>按钮高度 <b id="bvh-setting-hp-actions-height-value"></b><small title="历史页面板底部那排按钮的高度（同步官方历史、设置、导出 JSON、导出 CSV、导入 JSON）。范围 24–56 px，默认 34 px；太矮不好点，太高会挤占列表空间。">ⓘ</small></span><input id="bvh-setting-hp-actions-height" type="range" min="24" max="56" step="1"></label>
                            <div class="bvh-cold-management">
                                <button type="button" data-hp-actions-preview>显示面板对照调整</button>
                                <button type="button" data-hp-actions-reset>恢复默认高度</button>
                            </div>
                            <p class="bvh-setting-note" data-hp-actions-status>拖动滑轨或点圆点即可调整，值立即保存；面板会半透明浮在最上层供对照，不挡操作。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-dedup"><h4>观看去重</h4>
                            <label class="bvh-setting-row"><span>判定方式 <small title="时间：只比较两次快照的时间间隔；进度：只比较进度百分比差值；同时满足：时间和进度差都在阈值内才合并。建议值：时间和进度都满足。">ⓘ</small></span><select id="bvh-setting-dedup-mode"><option value="both">时间和进度都满足</option><option value="time">只根据时间差</option><option value="progress">只根据进度差</option></select></label>
                            <label class="bvh-setting-row"><span>时间差上限 <b id="bvh-setting-gap-value"></b><small title="两次快照相隔不超过该分钟数时，时间条件成立。范围 1–180 分钟。建议值：30 分钟。">ⓘ</small></span><input id="bvh-setting-gap" type="range" min="1" max="180" step="1"></label>
                            <label class="bvh-setting-row"><span>进度差上限 <b id="bvh-setting-progress-value"></b><small title="比较两次快照进度的绝对差值。例如 35% 和 40% 相差 5 个百分点。建议值：10 个百分点。">ⓘ</small></span><input id="bvh-setting-progress" type="range" min="0" max="100" step="1"></label>
                            <p class="bvh-setting-note">差值按百分点计算。选择“只根据时间”时忽略进度；选择“只根据进度”时忽略时间；“时间和进度都满足”要求两项同时在阈值内。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-retain"><h4>记录与保留</h4>
                            <p class="bvh-setting-note">这一组决定什么算同一次观看、多久算过期、面板显示多少条、同步读多少页。改动只影响之后的行为，不会主动删除已有记录；“过期天数”只决定何时标记为可清理。</p>
                            <h5 class="bvh-sub" id="bvh-sub-retain-expire">保留与过期</h5>
                            <label class="bvh-setting-row"><span>长期记录过期天数 <b id="bvh-setting-expire-value"></b><small title="超过该天数且已备份的长期未更新记录会被标记为可清理，不会自动删除。建议值：60 天；记录约达 2,000 条时建议导出备份。观看越频繁，越应缩短导出和清理间隔。">ⓘ</small></span><input id="bvh-setting-expire" type="range" min="1" max="365" step="1"></label>
                            <h5 class="bvh-sub" id="bvh-sub-retain-sync">官方历史同步与标签补齐</h5>
                            <label class="bvh-setting-row"><span>官方历史同步页数 <b id="bvh-setting-pages-value"></b><small title="每次同步最多加载的官方历史页数；页数越多读取越多，也越耗时。建议值：30 页。">ⓘ</small></span><input id="bvh-setting-pages" type="range" min="1" max="100" step="1"></label>
                            <label class="bvh-setting-row"><span>标签补齐间隔 <b id="bvh-setting-tag-interval-value"></b><small title="历史页按该间隔补一轮存量标签，每轮条数随间隔放大；只有页面前台时才跑，撞限流自动阶梯暂停。范围 5 分钟–2 天，默认 1 小时。">ⓘ</small></span><input id="bvh-setting-tag-interval" type="range" min="5" max="2880" step="1"></label>
                            <h5 class="bvh-sub" id="bvh-sub-retain-snapshot">快照显示与短观看</h5>
                            <label class="bvh-setting-row"><span>最近快照显示条数 <b id="bvh-setting-recent-value"></b><small title="player 与 official 各最多保留 N 条候选（合计最多 2N）；历史页读满前 N 条后固定 official 候选，player 候选继续更新。修改 N 后刷新历史页生效。不改变每条记录保存的快照上限。建议值：5 条。">ⓘ</small></span><input id="bvh-setting-recent" type="range" min="1" max="50" step="1"></label>
                            <label class="bvh-setting-row"><span>自动获取来源占比 <b id="bvh-setting-quota-value"></b><small title="player 至少占展示名额的该比例；剩余名额从 player 与 official 的未选候选中按观看时间排序补齐。0% 不会排除较新的 player 快照。建议值：0%。">ⓘ</small></span><input id="bvh-setting-quota" type="range" min="0" max="100" step="5"></label>
                            <label class="bvh-setting-row"><span>短观看阈值 <b id="bvh-setting-short-value"></b><small title="播放位置严格小于该秒数的记录会被视为短观看，按下面的保留天数清理。建议值：5 秒。">ⓘ</small></span><input id="bvh-setting-short" type="range" min="0" max="120" step="1"></label>
                            <label class="bvh-setting-row"><span>短观看保留天数 <b id="bvh-setting-retention-value"></b><small title="短观看记录保留多久；0 表示立即符合清理条件。建议值：7 天。">ⓘ</small></span><input id="bvh-setting-retention" type="range" min="0" max="365" step="1"></label>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-cold"><h4>冷库与存储</h4>
                            <p class="bvh-setting-note bvh-primary-note" data-primary-note hidden></p>
                            <p class="bvh-setting-note">这一组管理 IndexedDB 冷库。归档会把超过“归档年龄”的记录从油猴热层搬进冷库，热层副本再按“热层保留天数”延迟删除：宽限期内两边都在，到期时先按当时的热层内容重新归档一次、回读校验通过才删，所以这段时间里新增的观看不会丢。归档年龄设为 0 会启用 DB 主存模式（全部记录只写数据库、更快也更省油猴存储）。该模式可以用下面的“退出主存模式”回到油猴存储：当前库整份转为归档，热层从零开始记录。导出与导入在下一组，这里只负责归档与库本身。</p>
                            <h5 class="bvh-sub" id="bvh-sub-cold-policy">归档策略</h5>
                            <label class="bvh-setting-row"><span>归档年龄 <b id="bvh-setting-cold-age-value"></b><small title="大于 0 天时，旧记录从 GM 迁入 IndexedDB。设为 0 会启用 DB 主存模式（全部记录只写数据库），开始前会连续确认三步；之后可用“退出主存模式”回到油猴存储。建议值：30 天。">ⓘ</small></span><input id="bvh-setting-cold-age" type="range" min="0" max="180" step="1"></label>
                            <label class="bvh-setting-row"><span>自动归档周期 <b id="bvh-setting-cold-interval-value"></b><small title="history 页面按周期检查并归档达到年龄的记录；检查周期从上次成功检查后计算。建议值：7 天。年龄设为 0 后不再归档。">ⓘ</small></span><input id="bvh-setting-cold-interval" type="range" min="1" max="90" step="1"></label>
                            <label class="bvh-setting-row"><span>热层保留天数 <b id="bvh-setting-hot-retain-value"></b><small title="归档成功后热层副本再保留多少天。到期时会按当时的热层内容重新归档一次、回读校验通过才删除，保留期内的新观看因此不会丢。设为 0 等于归档后立刻删除。建议值：45 天，通常要比归档年龄长。">ⓘ</small></span><input id="bvh-setting-hot-retain" type="range" min="0" max="365" step="1"></label>
                            <label class="bvh-setting-row"><span>自动归档 <small title="开启后按上方周期在打开 history 页面时执行；年龄为 0 的 DB 主存模式不需归档。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cold-auto><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <label class="bvh-setting-row"><span>无结果自动查冷库 <small title="开启后，只有搜索词未命中油猴热层记录时才扫描 IndexedDB。会增加这类搜索的等待时间；本地记录较少时建议开启。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cold-search-auto><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <h5 class="bvh-sub" id="bvh-sub-cold-manage">冷库维护</h5>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-cold-delete-empty>⚠ 删除空白冷库</button>
                                <button type="button" data-cold-archive>立即归档</button>
                                <button type="button" data-cold-import>导入 JSON 到冷库</button>
                                <button type="button" class="bvh-danger" data-cold-exit-primary>⚠ 退出主存模式（当前库转为归档）</button>
                                <input type="file" accept=".json,application/json" data-cold-file hidden>
                                <p class="bvh-setting-note" data-cold-status>脚本自动识别并复用冷库；新观看记录保存在油猴热层，达到年龄的记录自动归档。</p>
                                <p class="bvh-setting-note" data-cold-exit-note>“退出主存模式”只在 DB 主存模式下可用：它不复制、不合并任何记录，直接把当前主库当作一份普通冷库登记为归档目标，油猴热层清空后重新开始记录。退出后历史面板暂时看不到旧记录，需要到冷库里查；冷库里的记录也不再按“长期记录过期天数”自动清理。执行前会连续确认三步。</p>
                                <div class="bvh-cold-inventory">
                                    <div class="bvh-cold-inventory-header"><strong>已识别的冷库</strong><button type="button" data-cold-refresh>刷新数据库信息</button></div>
                                    <div data-cold-databases aria-live="polite">正在等待数据库扫描。</div>
                                </div>
                            </div>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-transfer"><h4>数据与元数据</h4>
                            <p class="bvh-setting-note">导出、导入记录，以及补齐封面与平台标签、分区。JSON 是唯一能登记“已备份”的格式，CSV 只供查看。</p>
                            <h5 class="bvh-sub" id="bvh-sub-transfer-io">导入与导出</h5>
                            <div class="bvh-cold-management">
                                <button type="button" data-cold-export-all data-backup-export>导出完整备份</button>
                                <button type="button" data-backup-csv>导出热层 CSV</button>
                                <button type="button" data-backup-csv-all>导出全部 CSV</button>
                                <button type="button" data-backup-import>导入到当前存储</button>
                                <button type="button" data-backup-sync>同步官方历史</button>
                            </div>
                            <label class="bvh-setting-row"><span>本次同步明细 <small title="开启后，官方历史同步结束会在历史页顶部插入一张卡片（新增 N · 更新 M，可展开逐条看、可复制）；关闭则不插卡片，同步照常进行。明细只存在当前会话，刷新即消失。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-sync-card><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <p class="bvh-setting-note" data-backup-sync-note hidden></p>
                            <p class="bvh-setting-note">导出完整备份：把热层与全部冷库合并成一份 JSON，可登记为“已备份”，也是唯一能让清理生效的导出。范围选“只导出油猴存储”时只包含热层记录，冷库里的记录不会被导出、也不会被放行为可清理。<br>导出热层 CSV：只展开油猴热层里的记录。DB 主存模式下热层就是当前库，内容与“导出全部 CSV”完全相同，因此该按钮会置灰，请直接用“导出全部 CSV”。<br>导出全部 CSV：把热层与所有冷库合并后展开，已归档的记录也会出现在表里，用于整体核对。<br>两者都只读不写，不会登记为备份，也不会放行清理。</p>导入到当前存储：按同键取较新的规则合并进当前记录，不覆盖更新的本地记录；无法确认归属的番剧分集会被跳过。<br>导入到冷库（在“冷库与存储”组）：只写进一个冷库，不合并到当前记录，用来单独保存一份外部备份。<br>同步官方历史：按“记录与保留”里的同步页数读取官方历史页并合并到本地，不会删除本地已有记录；离开历史页时该操作无效。</p>
                            <label class="bvh-setting-row"><span>导出范围 <small title="只导出所选类型的记录。只导出油猴存储：跳过已归档进冷库的记录，适合只想备份热层的情况。范围外的记录不会被登记为已备份，清理时也不会被删除。">ⓘ</small></span><select data-backup-scope><option value="all">全部记录</option><option value="video">只要视频</option><option value="bangumi">只要番剧</option><option value="live">只要直播</option><option value="collection">只要合集</option><option value="gm">只导出油猴存储</option></select></label>
                            <label class="bvh-setting-row"><span>时间范围 <small title="留空表示不限。只导出在该时间段内有观看记录的条目；合集按分集的最早/最晚时间判断。">ⓘ</small></span><span class="bvh-setting-date-range"><input type="date" data-backup-since aria-label="导出起始日期"><input type="date" data-backup-until aria-label="导出结束日期"></span></label>
                            <div class="bvh-setting-row"><span>默认保存目录 <small title="选定一个目录后，之后每次导出都直接写进这里，不再弹保存对话框；目录授权只保存在本机浏览器，不会上传。">ⓘ</small></span><span class="bvh-backup-dir"><b data-backup-dir-name>未设置</b><button type="button" data-backup-dir-pick>选择目录</button><button type="button" data-backup-dir-clear>清除</button></span></div>
                            <p class="bvh-setting-note" data-backup-dir-note>设置默认目录后，导出会自动写进该目录，写入完成（close() 返回）才算成功并自动登记，不再需要你点确认；目录被系统收回权限时会自动退回系统保存对话框。清除后恢复成“每次选择保存位置”。</p>
                            <div class="bvh-backup-state">
                                <p class="bvh-setting-note">保存方式按浏览器能力自动选择：①系统保存对话框（写入完成才返回成功）；②GM_download（下载完成回调才算成功，首次会问是否允许下载）；③普通下载（脚本拿不到结果，只能由你点“我已确认文件已保存”）。前两种成功即自动登记。</p>
                                <p class="bvh-setting-note" data-backup-state-text>还没有已确认保存的备份。清理过期记录前需要先完成一次。</p>
                                <div class="bvh-cold-management" data-backup-pending hidden>
                                    <button type="button" data-backup-picker>用系统对话框另存（成功后自动登记）</button>
                                    <button type="button" data-backup-confirm>我已在下载列表确认过文件</button>
                                    <button type="button" data-backup-cancel>取消这次备份</button>
                                </div>
                                <p class="bvh-setting-note" data-backup-pending-buttons hidden>三个按钮的区别：①“用系统对话框另存”＝重新弹一次保存对话框把这份备份写到指定位置，写入完成即自动登记，适合第一次被浏览器拦下的情况；②“我已在下载列表确认过文件”＝仅表示你亲眼确认过文件已落盘，由你为这次保存背书，脚本不会去写盘；③“取消这次备份”＝丢弃这份待确认内容，什么都不登记。</p>
                                <p class="bvh-setting-note" data-backup-pending-hint hidden></p>
                            </div>
                            <h5 class="bvh-sub" id="bvh-sub-transfer-cover">视频封面</h5>
                            <p class="bvh-setting-note">记录只存封面地址、不存图片本体，每条约 100 字节。列表按需从图床加载 16:9 缩略图，失败退回纯文字、不留空位。采集需打开对应的视频页、番剧页、直播页或官方历史页。</p>
                            <label class="bvh-setting-row"><span>记录封面 <small title="在视频播放页、番剧页、直播页与官方历史卡片上采集封面地址并写入对应记录。关闭后停止新增采集，已采集的地址保留。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cover-record><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <label class="bvh-setting-row"><span>显示封面 <small title="在历史列表与分组标题中渲染封面缩略图。关闭后只停用渲染，已采集的地址保留。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cover-show><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <div class="bvh-cold-management">
                                <button type="button" data-cover-fill>补齐封面…</button>
                            </div>
                            <p class="bvh-setting-note" data-cover-status>补齐封面只处理缺封面的记录，可逐条勾选；并发 2、间隔 350ms，连续失败达阈值自动中止。开关改动需点保存生效。</p>
                            <h5 class="bvh-sub" id="bvh-sub-transfer-tags">平台标签与分区</h5>
                            <p class="bvh-setting-note">标签（约 60 字节/条）与分区编号（12 字节/条）只存平台原值，不存名称对照；名称与内容域映射由报告端维护，规则调整不必回写记录。报告端判定顺序为标签、分区、标题关键词、作者名。</p>
                            <div class="bvh-cold-management">
                                <button type="button" data-enrich-fill>补齐标签与分区…</button>
                            </div>
                            <p class="bvh-setting-note" data-enrich-status>补齐先标签后分区，并发受限，连续失败冷却后放回重试，可随时中止；稿件已失效的条目记入负缓存，标签 90 天、分区 180 天内不再请求。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-maint"><h4>维护工具</h4>
                            <p class="bvh-setting-note bvh-danger-note">⚠ 本组含改写、合并与删除操作，“清空全部记录”不可恢复，开始前先完成一次已确认备份。执行结果写在下方并记入运行日志。</p>
                            <h5 class="bvh-sub" id="bvh-sub-maint-repair">修复与迁移</h5>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-maint="reset-counts">⚠ 重置所有观看次数为 1</button>
                                <button type="button" class="bvh-danger" data-maint="merge-ep">⚠ 归并单集到整季</button>
                                <button type="button" data-maint="repair-identity">修复分集身份与完整键</button>
                                <button type="button" class="bvh-danger" data-maint="migrate">⚠ 迁移到合集容器</button>
                                <button type="button" data-maint="reconcile-titles">对齐同合集容器标题</button>
                            </div>
                            <p class="bvh-setting-note">重置所有观看次数：把每条记录改回 1 次，快照与进度保留。<br>归并单集到整季：把散落的 ep 记录并进所属 ss 季，合并后单集键消失。<br>修复分集身份：按本地数据重新推断分集归属与完整键。<br>迁移到合集容器：把旧扁平记录迁成合集结构，未确认备份时会直接中止。<br>对齐同合集容器标题：跨 BV 合集本来是一 BV 一个容器，这里按 collectionKey 分组，用“合集级名称”统一那些标题其实等于自身分集视频名的容器；只改标题，不动观看数据与快照，判定不确定时保持原值。</p>
                            <h5 class="bvh-sub" id="bvh-sub-maint-clean">清理</h5>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-maint="clean-expire">⚠ 清理已备份过期记录</button>
                                <button type="button" data-maint="clean-short">清理短观看快照</button>
                                <button type="button" class="bvh-danger" data-maint="delete-all">⚠ 清空全部记录</button>
                            </div>
                            <p class="bvh-setting-note">⚠ 清理已备份过期：只删已确认备份且超过过期天数的记录，删除前两次确认，不可撤销。<br>清理短观看：删掉播放位置低于阈值且超过保留天数的快照，原来只在保存设置时自动执行，这里可以手动触发。<br>⚠ 清空全部：删除所有记录，不可恢复，需要二次确认。</p>
                            <p class="bvh-setting-note" data-maint-status aria-live="polite"></p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-log"><h4>运行日志</h4>
                            <p class="bvh-setting-note">每次失败都会带错误码记进这里，最多保留最近 50 条，不占用存储预算。出问题时点“复制全部”把内容发出来，就能定位到具体是哪一步、哪条记录失败。</p>
                            <div class="bvh-cold-management">
                                <button type="button" data-error-copy>复制全部</button>
                                <button type="button" data-error-clear>清空日志</button>
                            </div>
                            <p class="bvh-setting-note" data-error-summary aria-live="polite">最近没有失败记录。</p>
                            <div class="bvh-error-list" data-error-list></div>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-dev"><h4>开发者模式</h4>
                            <p class="bvh-setting-note bvh-danger-note">☠ 高风险 · 仅供调试。打开后，在历史页或冷库搜索结果里右键任一记录，菜单会多出“写回原始数据”：它把这条记录的本地 JSON 直接摊开给你改，<b>保存就整条覆盖</b>，不合并、不做业务校验、也不再弹二次确认。改坏的数据只能靠本组的“撤销最近一次写回”或你自己导出的备份找回。热层与冷库都生效。</p>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-dev="enable">☠ 开启开发者模式（三步确认）</button>
                                <button type="button" data-dev="disable">关闭开发者模式</button>
                                <button type="button" data-dev="undo">撤销最近一次写回</button>
                            </div>
                            <p class="bvh-setting-note">每次写回前会自动留一份原值，本机最多保留最近 10 份；撤销只还原最近那一次，且不区分热层/冷库。写回的数据仍会经过记录结构归一化，未识别的字段会被丢弃。</p>
                            <p class="bvh-setting-note" data-dev-status aria-live="polite"></p>
                        </div>
                    </div>
                    <footer class="bvh-settings-footer"><button type="button" data-cancel>取消</button><button type="button" data-save>保存设置</button></footer>
                    <div class="bvh-settings-busy" data-settings-busy hidden>
                        <span class="bvh-settings-spinner" aria-hidden="true"></span>
                        <p data-settings-busy-text aria-live="polite"></p>
                    </div>
                </section>`;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', e => {
            if (e.target === overlay || e.target.closest('[data-close], [data-cancel]')) {
                if (overlay._bvhTask === 'save') return;
                // 关窗前收起“按钮高度”的面板预览，避免面板留在被提上层的位置。
                endHistoryPanelPreview(overlay._bvhHpPreview || null);
                overlay._bvhHpPreview = null;
                applyColorTheme(readColorTheme());
                overlay.style.display = 'none';
                const tooltip = document.getElementById('bvh-setting-tooltip');
                if (tooltip) tooltip.hidden = true;
            }
        });
        // 保存按钮：如果用户把归档年龄拖到 0，先在设置窗口内走完三步确认，再进入真正的保存流程。
        // 确认放在 run 之前，是因为 run 会挂上全屏忙碌遮罩并锁住所有控件，面板就没法点了。
        overlay.querySelector('[data-save]').addEventListener('click', async () => {
            const ageInput = overlay.querySelector('#bvh-setting-cold-age');
            const requestedColdAge = StorageRouter.isPrimaryMode() ? 0 : Number(ageInput?.value);
            if (requestedColdAge === 0 && !CONFIG.COLD_PRIMARY_MODE) {
                const status = overlay.querySelector('[data-cold-status]');
                let preview;
                try { preview = await StorageRouter.previewPrimaryEnable(); }
                catch (error) {
                    if (status) status.textContent = `无法开始迁移，未做任何改动：${error.message}`;
                    return;
                }
                if (!preview.ok) {
                    if (status) status.textContent = preview.reason;
                    return;
                }
                const ok = await openTripleConfirm(overlay, {
                    title: '启用 DB 主存模式（全部记录只写数据库）',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `会把当前 ${preview.total} 条记录汇总成一个 IndexedDB 主库（油猴存储里 ${preview.gmCount} 条、已有 ${preview.coldCount} 个冷库里 ${Math.max(0, preview.total - preview.gmCount)} 条量级）。`,
                                '每一条都会写进数据库后再读回来逐字比对；只要有一条对不上，迁移就中止，油猴存储里的原记录一条都不会删。',
                                preview.queued
                                    ? `!还有 ${preview.queued} 条写入正在等待落盘，它们会先并入再迁移；迁移期间请勿关闭页面。`
                                    : '迁移期间请勿关闭页面；整个过程不联网、不上传。',
                                '核验全部通过后，脚本才会启用主存模式，并把油猴存储里的记录副本删掉。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：启用之后会变成什么样',
                            lines: [
                                '历史面板改为从数据库读取，看到的内容不变（同样的记录、同样的次数和快照）。',
                                '!归档年龄、自动归档周期、自动归档、立即归档会置灰：主存模式下记录本来就直接写在数据库里，没有“热层要搬进冷库”这回事。',
                                '!“只导出油猴存储”这个范围会不可选（热层已没有记录）；“导出热层 CSV”与“导出全部 CSV”内容相同，前者置灰。',
                                '!完整备份只读取这个主存库；其它旧的冷库副本不再参与完整备份，需要时请单独导出或先清理。',
                                '!以后想回到油猴存储：用下面的“退出主存模式”。退出后旧记录整份留在冷库、热层从零开始，历史面板要“查冷库”才看得到它们——这和迁移前的热层/冷库分布并不相同。',
                                '长期记录过期清理仍然可用，只是删的是数据库里的记录；删除前依旧要求已确认备份。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将执行：写入主库并逐条核验 ${preview.total} 条记录 → 启用 DB 主存模式 → 删除油猴存储里的旧副本。`,
                                '!迁移失败时脚本会保留原存储模式与全部原记录，并在设置页写明失败原因。',
                                '确认后开始执行，期间不要刷新或关闭这个页面。'
                            ],
                            confirm: '确认迁移并启用 DB 主存模式'
                        }
                    ]
                });
                if (!ok) {
                    // 取消时把滑块退回到原来的有效值，避免界面继续显示 0 造成误解。
                    if (ageInput) {
                        ageInput.value = String(Math.max(1, Number(CONFIG.COLD_ARCHIVE_AGE_DAY) || 30));
                        ageInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    if (status) status.textContent = '已取消启用 DB 主存模式，存储模式与全部记录保持原样。';
                    return;
                }
            }
            SettingsOperations.run(overlay, 'save', async function saveSettings() {
                const get = id => Number(overlay.querySelector(`#${id}`).value);
                const requestedColdAge = StorageRouter.isPrimaryMode() ? 0 : get('bvh-setting-cold-age');
                if (requestedColdAge === 0 && !CONFIG.COLD_PRIMARY_MODE) {
                    const saveButton = overlay.querySelector('[data-save]');
                    const status = overlay.querySelector('[data-cold-status]');
                    saveButton.disabled = true;
                    if (status) status.textContent = '正在迁移并核验记录；完成前请勿关闭此页面。';
                    try {
                        const result = await StorageRouter.enablePrimaryMode();
                        if (status) status.textContent = `DB 主存模式已启用：${result.count} 条记录已迁移并核验。`;
                        const ageControl = overlay.querySelector('#bvh-setting-cold-age');
                        if (ageControl) ageControl.disabled = true;
                        const intervalControl = overlay.querySelector('#bvh-setting-cold-interval');
                        if (intervalControl) intervalControl.disabled = true;
                        const autoArchiveControl = overlay.querySelector('[data-cold-auto]');
                        if (autoArchiveControl) autoArchiveControl.disabled = true;
                        // 迁移成功后，界面立刻按主存模式重新置灰，不必等再次打开设置窗口。
                        SettingsOperations.sync(overlay);
                        if (status) status.textContent = `DB 主存模式已启用：${result.count} 条记录已迁移并核验；归档相关设置已置灰，需要回到油猴存储请点“退出主存模式”。`;
                    } catch (error) {
                        if (status) status.textContent = `迁移未完成，原存储模式与源记录保留：${error.message}`;
                        alert(`DB 主存迁移失败，GM 中的原记录已保留：${error.message}`);
                        return;
                    }
                }
                CONFIG.CONTINUOUS_DEDUP_MODE = overlay.querySelector('#bvh-setting-dedup-mode').value;
                CONFIG.CONTINUOUS_GAP_MIN = Math.max(1, Math.min(180, Math.round(get('bvh-setting-gap'))));
                CONFIG.CONTINUOUS_PROGRESS_DELTA = get('bvh-setting-progress');
                CONFIG.EXPIRE_DAY = get('bvh-setting-expire');
                CONFIG.EXPIRE_MS = CONFIG.EXPIRE_DAY * 86400000;
                CONFIG.HISTORY_SYNC_PAGES = get('bvh-setting-pages');
                CONFIG.TAG_TIMER_INTERVAL_MIN = Math.max(5, Math.min(2880, Math.round(get('bvh-setting-tag-interval'))));
                CONFIG.RECENT_SNAPSHOT_COUNT = get('bvh-setting-recent');
                CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA = get('bvh-setting-quota') / 100;
                CONFIG.SHORT_WATCH_MAX_POS_SEC = get('bvh-setting-short');
                CONFIG.SHORT_WATCH_EXPIRE_DAY = get('bvh-setting-retention');
                CONFIG.COLD_ARCHIVE_AGE_DAY = StorageRouter.isPrimaryMode() ? 0 : Math.max(1, requestedColdAge);
                CONFIG.COLD_ARCHIVE_INTERVAL_DAY = Math.max(1, Math.min(90, get('bvh-setting-cold-interval')));
                CONFIG.COLD_ARCHIVE_ENABLED = overlay.querySelector('[data-cold-auto]')?.checked === true;
                CONFIG.COLD_SEARCH_AUTO = overlay.querySelector('[data-cold-search-auto]')?.checked === true;
                CONFIG.COVER_RECORD = overlay.querySelector('[data-cover-record]')?.checked === true;
                CONFIG.COVER_SHOW = overlay.querySelector('[data-cover-show]')?.checked === true;
                CONFIG.SYNC_CHANGES_CARD = overlay.querySelector('[data-sync-card]')?.checked === true;
                // 延迟删除必须晚于归档年龄，否则等于回到“归档即删”。
                CONFIG.COLD_HOT_RETAIN_DAY = Math.max(CONFIG.COLD_ARCHIVE_AGE_DAY, Math.max(0, Math.min(365, Math.round(get('bvh-setting-hot-retain')))));
                CONFIG.UI_FONT_SIZE = Number(overlay.querySelector('#bvh-setting-font-size').value);
                const themeState = readColorThemeState();
                const drafts = overlay._bvhThemeDrafts || themeState.themes;
                const activePreset = THEME_PRESETS.includes(overlay._bvhThemeActivePreset) ? overlay._bvhThemeActivePreset : themeState.activePreset;
                const savedThemes = Object.fromEntries(THEME_PRESETS.map(preset => [preset, cloneColorTheme(drafts[preset] || themeState.themes[preset])]));
                GM_setValue(COLOR_THEME_SETTINGS_KEY, { version: 3, activePreset, themes: savedThemes });
                // 同步写页面镜像，保证下次（哪怕是扩展刚唤醒）首屏就能直接上色。
                writeColorThemeMirror({ version: 3, activePreset, themes: savedThemes });
                const chosenTheme = { ...COLOR_THEMES[activePreset], ...savedThemes[activePreset], preset: activePreset, basePreset: activePreset, mode: activePreset === 'dark' ? 'dark' : 'light' };
                applyColorTheme(chosenTheme);
                document.documentElement.style.setProperty('--bvh-ui-font-size', `${CONFIG.UI_FONT_SIZE}px`);
                overlay.querySelector('.bvh-settings-dialog').style.setProperty('--bvh-setting-font-size', `${CONFIG.UI_FONT_SIZE}px`);
                const now = Date.now();
                RecordStore.set(CONTINUOUS_GAP_SETTINGS_KEY, { minutes: CONFIG.CONTINUOUS_GAP_MIN, updatedAt: now });
                RecordStore.set(CONTINUOUS_PROGRESS_SETTINGS_KEY, { delta: CONFIG.CONTINUOUS_PROGRESS_DELTA, updatedAt: now });
                RecordStore.set(CONTINUOUS_MODE_SETTINGS_KEY, { mode: CONFIG.CONTINUOUS_DEDUP_MODE, updatedAt: now });
                RecordStore.set(EXPIRE_SETTINGS_KEY, { days: CONFIG.EXPIRE_DAY, updatedAt: now });
                RecordStore.set(HISTORY_SYNC_SETTINGS_KEY, { pages: CONFIG.HISTORY_SYNC_PAGES, updatedAt: now });
                RecordStore.set(TAG_TIMER_SETTINGS_KEY, { intervalMin: CONFIG.TAG_TIMER_INTERVAL_MIN, updatedAt: now });
                RecordStore.set(RECENT_SNAPSHOT_SETTINGS_KEY, { count: CONFIG.RECENT_SNAPSHOT_COUNT, updatedAt: now });
                RecordStore.set(RECENT_SNAPSHOT_QUOTA_SETTINGS_KEY, { quota: CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA, updatedAt: now });
                RecordStore.set(SHORT_WATCH_SETTINGS_KEY, { seconds: CONFIG.SHORT_WATCH_MAX_POS_SEC, days: CONFIG.SHORT_WATCH_EXPIRE_DAY, updatedAt: now });
                GM_setValue(COLD_ARCHIVE_SETTINGS_KEY, {
                    ...(GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {}),
                    ageDays: CONFIG.COLD_ARCHIVE_AGE_DAY,
                    intervalDays: CONFIG.COLD_ARCHIVE_INTERVAL_DAY,
                    enabled: CONFIG.COLD_ARCHIVE_ENABLED,
                    searchAuto: CONFIG.COLD_SEARCH_AUTO,
                    hotRetainDays: CONFIG.COLD_HOT_RETAIN_DAY,
                    updatedAt: now
                });
                GM_setValue(COVER_SETTINGS_KEY, { record: CONFIG.COVER_RECORD, show: CONFIG.COVER_SHOW, updatedAt: now });
                GM_setValue(SYNC_CARD_SETTINGS_KEY, { show: CONFIG.SYNC_CHANGES_CARD === true, updatedAt: now });
                // 开关状态变了就清掉"这个键取不到封面"的记忆，允许重新试一次。
                CoverService.resetFailures();
                if (HistoryViewIndex._index) HistoryViewIndex._rebuild(HistoryViewIndex._index.itemsByKey, true);
                updateCleanupButtonLabels();
                refreshOpenHistoryLists();
                // 间隔改动立即生效：停掉旧排期，按新间隔重新起算（首轮仍走 2–5 分钟的随机延后）。
                try {
                    if (TagTimer.status().running) { TagTimer.stop(); TagTimer.start(); }
                } catch (_) { /* 定时器重启失败不影响已保存的设置 */ }
                StorageApi.cleanShortWatchRecords();
                overlay.style.display = 'none';
                const tooltip = document.getElementById('bvh-setting-tooltip');
                if (tooltip) tooltip.hidden = true;
            }).catch(error => alert(`保存设置失败：${error.message}`));
        });
        return overlay;
    }

    function openSettingsWindow() {
        // 打开前先按已存配色回刷一次根节点变量：启动首读偶发没读到油猴存储时根节点会落在默认粉，
        // 预览卡片是局部变量不受影响，容易出现“选的蓝、外壳还是粉”。这里兜底对齐，不必靠手动刷新。
        applyColorTheme(readColorTheme());
        const overlay = document.getElementById('bvh-settings-overlay') || createSettingsWindow();
        overlay.style.display = 'flex';
        if (overlay._bvhTask || overlay._bvhScanning) { SettingsOperations.sync(overlay); return; }
        refreshSettingsWindow(overlay);
    }

    function refreshSettingsWindow(overlay) {
        // 重新刷新窗口前先收起上一次的面板预览，避免旧状态（提上层/临时位置）残留。
        endHistoryPanelPreview(overlay._bvhHpPreview || null);
        overlay._bvhHpPreview = null;
        // 打开时按当前滚动位置重置两级目录高亮：窗口是复用的，上一次留下的高亮不该带到这次。
        overlay._bvhNavGroup = null;
        try { overlay._bvhSyncDockHeight?.(); overlay._bvhSyncNav?.(); } catch (_) { /* 目录高亮失败不影响设置项本身 */ }
        const values = {
            'bvh-setting-dedup-mode': CONFIG.CONTINUOUS_DEDUP_MODE,
            'bvh-setting-gap': CONFIG.CONTINUOUS_GAP_MIN,
            'bvh-setting-progress': CONFIG.CONTINUOUS_PROGRESS_DELTA,
            'bvh-setting-expire': CONFIG.EXPIRE_DAY,
            'bvh-setting-pages': CONFIG.HISTORY_SYNC_PAGES,
            'bvh-setting-tag-interval': CONFIG.TAG_TIMER_INTERVAL_MIN,
            'bvh-setting-recent': CONFIG.RECENT_SNAPSHOT_COUNT,
            'bvh-setting-quota': Math.round(CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA * 100),
            'bvh-setting-short': CONFIG.SHORT_WATCH_MAX_POS_SEC,
            'bvh-setting-retention': CONFIG.SHORT_WATCH_EXPIRE_DAY,
            'bvh-setting-cold-age': CONFIG.COLD_ARCHIVE_AGE_DAY,
            'bvh-setting-cold-interval': CONFIG.COLD_ARCHIVE_INTERVAL_DAY,
            'bvh-setting-hot-retain': CONFIG.COLD_HOT_RETAIN_DAY,
            'bvh-setting-font-size': CONFIG.UI_FONT_SIZE,
            'bvh-setting-hp-actions-height': readHpActionsHeight()
        };
        const dialog = overlay.querySelector('.bvh-settings-dialog');
        document.documentElement.style.setProperty('--bvh-ui-font-size', `${CONFIG.UI_FONT_SIZE}px`);
        dialog.style.setProperty('--bvh-setting-font-size', `${CONFIG.UI_FONT_SIZE}px`);
        const initialThemeState = readColorThemeState();
        overlay._bvhThemeDrafts = Object.fromEntries(THEME_PRESETS.map(preset => [preset, { ...initialThemeState.themes[preset] }]));
        const initialTheme = { ...overlay._bvhThemeDrafts[initialThemeState.activePreset] };
        const syncThemeControls = theme => {
            const preset = THEME_PRESETS.includes(theme?.preset) ? theme.preset : (THEME_PRESETS.includes(theme?.basePreset) ? theme.basePreset : 'pink');
            const normalizedTheme = {
                ...COLOR_THEMES[preset],
                ...cloneColorTheme(theme),
                preset,
                basePreset: preset,
                mode: preset === 'dark' ? 'dark' : 'light'
            };
            overlay._bvhThemeDrafts[preset] = normalizedTheme;
            overlay._bvhThemeDraft = normalizedTheme;
            overlay._bvhThemeActivePreset = preset;
            const colors = applyColorThemePreview(normalizedTheme, overlay.querySelector('#bvh-theme-preview'));
            overlay.querySelectorAll('[data-theme-color]').forEach(input => { input.value = colors[input.dataset.themeColor]; });
            overlay.querySelectorAll('[data-theme-preset]').forEach(button => button.classList.toggle('is-active', button.dataset.themePreset === preset));
            overlay.querySelectorAll('[data-theme-option]').forEach(option => option.classList.toggle('is-active', option.dataset.themeOption === preset));
            overlay.querySelectorAll('[data-theme-reset-preset]').forEach(button => button.classList.toggle('is-active', button.dataset.themeResetPreset === preset));
            updateThemeContrast(colors);
        };
        const updateThemeContrast = colors => {
            const lowContrast = themeContrastRatio(colors.settingsText, colors.panel) < 4.5
                || themeContrastRatio(colors.recordText, colors.panel) < 4.5
                || themeContrastRatio(colors.recordText, colors.card) < 4.5
                || themeContrastRatio(colors.muted, colors.panel) < 3
                || themeContrastRatio(colors.muted, colors.card) < 3;
            overlay.querySelector('#bvh-theme-contrast').hidden = !lowContrast;
        };
        const scheduleThemeSampleUpdate = () => {
            if (overlay._bvhThemePreviewRaf) return;
            overlay._bvhThemePreviewRaf = window.requestAnimationFrame(() => {
                overlay._bvhThemePreviewRaf = 0;
                const current = overlay._bvhThemeDraft;
                if (!current) return;
                const colors = applyColorThemePreview(current, overlay.querySelector('#bvh-theme-preview'));
                if (overlay._bvhThemeContrastPending) {
                    overlay._bvhThemeContrastPending = false;
                    updateThemeContrast(colors);
                }
            });
        };
        syncThemeControls(initialTheme);
        overlay.querySelectorAll('[data-theme-preset]').forEach(button => {
            if (button.dataset.bvhThemeBound) return;
            button.dataset.bvhThemeBound = 'true';
            button.addEventListener('click', () => {
                const selected = button.dataset.themePreset;
                const theme = overlay._bvhThemeDrafts[selected] || { ...COLOR_THEMES[selected], preset: selected, basePreset: selected, mode: selected === 'dark' ? 'dark' : 'light' };
                syncThemeControls(theme);
            });
        });
        overlay.querySelectorAll('[data-theme-color]').forEach(input => {
            if (input.dataset.bvhThemeBound) return;
            input.dataset.bvhThemeBound = 'true';
            input.addEventListener('input', () => {
                const current = overlay._bvhThemeDraft || COLOR_THEMES.pink;
                const preset = THEME_PRESETS.includes(current.preset) ? current.preset : 'pink';
                const theme = { ...current, preset, basePreset: preset, [input.dataset.themeColor]: input.value };
                overlay._bvhThemeDrafts[preset] = theme;
                overlay._bvhThemeDraft = theme;
                overlay._bvhThemeActivePreset = preset;
                scheduleThemeSampleUpdate();
            });
            input.addEventListener('change', () => {
                overlay._bvhThemeContrastPending = true;
                scheduleThemeSampleUpdate();
            });
        });
        overlay.querySelectorAll('[data-theme-reset-preset]').forEach(button => {
            if (button.dataset.bvhThemeBound) return;
            button.dataset.bvhThemeBound = 'true';
            button.addEventListener('click', () => {
                const preset = button.dataset.themeResetPreset;
                const theme = { ...COLOR_THEMES[preset], preset, basePreset: preset, mode: preset === 'dark' ? 'dark' : 'light' };
                syncThemeControls(theme);
            });
        });
        const contrastFixButton = overlay.querySelector('#bvh-theme-contrast button');
        if (contrastFixButton && !contrastFixButton.dataset.bvhThemeBound) {
            contrastFixButton.dataset.bvhThemeBound = 'true';
            contrastFixButton.addEventListener('click', () => {
                const current = overlay._bvhThemeDraft || COLOR_THEMES.pink;
                const colors = cloneColorTheme(current);
                const settingsReadable = bestThemeTextColor([colors.panel]);
                const recordReadable = bestThemeTextColor([colors.panel, colors.card]);
                const theme = { ...current, settingsText: settingsReadable, recordText: recordReadable, muted: recordReadable };
                syncThemeControls(theme);
            });
        }
        let settingTooltip = document.getElementById('bvh-setting-tooltip');
        if (!settingTooltip) {
            settingTooltip = document.createElement('div');
            settingTooltip.id = 'bvh-setting-tooltip';
            settingTooltip.className = 'bvh-settings-intro bvh-setting-tooltip';
            settingTooltip.setAttribute('role', 'tooltip');
            settingTooltip.hidden = true;
            settingTooltip.innerHTML = '<div class="bvh-settings-intro-mark">i</div><div><strong>设置说明</strong><p></p></div>';
            document.body.appendChild(settingTooltip);
        }
        const tooltipText = settingTooltip.querySelector('p');
        overlay.querySelectorAll('.bvh-setting-row small[title]').forEach(help => {
            if (help.dataset.bvhTooltipBound) return;
            help.dataset.bvhTooltipBound = 'true';
            help.tabIndex = 0;
            help.setAttribute('role', 'button');
            const description = help.title;
            help.removeAttribute('title');
            const showTooltip = () => {
                tooltipText.textContent = description;
                settingTooltip.hidden = false;
                const rect = help.getBoundingClientRect();
                const width = Math.min(440, window.innerWidth - 32);
                const left = Math.max(16, Math.min(window.innerWidth - width - 16, rect.left));
                const top = rect.bottom + settingTooltip.offsetHeight <= window.innerHeight - 12
                    ? rect.bottom + 8 : Math.max(12, rect.top - settingTooltip.offsetHeight - 8);
                settingTooltip.style.left = `${left}px`;
                settingTooltip.style.top = `${top}px`;
            };
            help.addEventListener('mouseenter', showTooltip);
            help.addEventListener('focus', showTooltip);
            help.setAttribute('aria-describedby', 'bvh-setting-tooltip');
            help.addEventListener('mouseleave', e => {
                if (!settingTooltip.contains(e.relatedTarget)) settingTooltip.hidden = true;
            });
            help.addEventListener('blur', () => { settingTooltip.hidden = true; });
        });
        SettingsOperations.bind(settingTooltip, 'mouseleave', () => { settingTooltip.hidden = true; });
        const coldEnabledControl = overlay.querySelector('[data-cold-auto]');
        if (coldEnabledControl) coldEnabledControl.checked = CONFIG.COLD_ARCHIVE_ENABLED;
        const coldSearchAutoControl = overlay.querySelector('[data-cold-search-auto]');
        if (coldSearchAutoControl) coldSearchAutoControl.checked = CONFIG.COLD_SEARCH_AUTO;
        // 封面开关（5.16.0）回填当前状态；没存过就是关。
        const coverRecordControl = overlay.querySelector('[data-cover-record]');
        if (coverRecordControl) coverRecordControl.checked = CONFIG.COVER_RECORD === true;
        const coverShowControl = overlay.querySelector('[data-cover-show]');
        if (coverShowControl) coverShowControl.checked = CONFIG.COVER_SHOW === true;
        // 「本次同步明细」开关（5.16.15）回填；没存过就是关。
        const syncCardControl = overlay.querySelector('[data-sync-card]');
        if (syncCardControl) syncCardControl.checked = CONFIG.SYNC_CHANGES_CARD === true;
        const refreshColdDatabaseInfo = async (afterOperation = false) => {
            const button = overlay.querySelector('[data-cold-refresh]');
            const list = overlay.querySelector('[data-cold-databases]');
            if (!list || overlay._bvhScanning || (overlay._bvhTask && !afterOperation)) return;
            overlay._bvhScanning = true;
            SettingsOperations.sync(overlay);
            if (button) button.disabled = true;
            list.textContent = '正在扫描并读取冷库信息…';
            const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
            try {
                const databases = await ColdArchiveStore.reconcileDirectory();
                list.replaceChildren();
                if (!databases.length) {
                    list.textContent = '没有发现冷库数据库。';
                    return;
                }
                const formatDate = value => Number(value) > 0 ? new Date(Number(value)).toLocaleString() : '未知';
                for (const meta of databases) {
                    const item = document.createElement('div');
                    item.className = 'bvh-cold-database';
                    const title = document.createElement('strong');
                    title.textContent = `${meta.name}${meta.id === primaryId ? ' · 主存库' : ''}`;
                    item.appendChild(title);
                    const idLine = document.createElement('small');
                    idLine.textContent = `ID：${meta.id}`;
                    item.appendChild(idLine);
                    let recordCount = Number(meta.count) || 0;
                    let readError = '';
                    if (!meta.unavailable) {
                        let db;
                        try {
                            db = await ColdArchiveStore._open(meta);
                            recordCount = await new Promise((resolve, reject) => {
                                const request = db.transaction(ColdArchiveStore.RECORDS_STORE, 'readonly').objectStore(ColdArchiveStore.RECORDS_STORE).count();
                                request.onsuccess = () => resolve(Number(request.result) || 0);
                                request.onerror = () => reject(request.error || new Error('读取记录数失败'));
                            });
                        } catch (error) {
                            readError = error?.message || String(error);
                        } finally { db?.close(); }
                    }
                    const state = meta.unavailable ? `不可用：${meta.unavailableReason || '数据库无法打开'}`
                        : readError ? `读取失败：${readError}`
                            : meta.metadataMissing ? '可用；已识别，元信息缺失，将按现有数据库复用' : '可用';
                    const range = Number(meta.minTs) || Number(meta.maxTs)
                        ? `${formatDate(meta.minTs)} 至 ${formatDate(meta.maxTs)}` : '无记录时间范围';
                    const details = document.createElement('small');
                    details.textContent = `状态：${state}；记录：${meta.unavailable || readError ? `目录记载 ${recordCount} 条` : `${recordCount} 条`}；创建：${formatDate(meta.createdAt)}；最近归档：${formatDate(meta.archivedAt)}；记录时间：${range}`;
                    item.appendChild(details);
                    if (meta.unavailable && meta.databaseMissing && meta.id !== primaryId
                        && meta.id !== StorageRouter._activeId && location.hostname === 'www.bilibili.com'
                        && location.protocol === 'https:' && typeof indexedDB.databases === 'function') {
                        const removeButton = document.createElement('button');
                        removeButton.type = 'button';
                        removeButton.textContent = '移除失联旧库登记';
                        removeButton.title = '只移除油猴中的目录登记，不删除数据库记录';
                        removeButton.addEventListener('click', () => SettingsOperations.run(overlay, 'remove-registration', async () => {
                            if (!confirm(`⚠ 注意：确认移除失联旧库“${meta.name}”的登记吗？\n\n目录原记载 ${Number(meta.count) || 0} 条记录。此操作只移除油猴目录项，不删除实际数据库内容；数据库已被确认不存在，之后脚本无法再从此登记定位其数据，完整备份也不再等待这个旧库。`)) return;
                            removeButton.disabled = true;
                            try {
                                await ColdArchiveStore.removeMissingDatabaseRegistration(meta.id);
                                await refreshColdDatabaseInfo(true);
                            } catch (error) {
                                removeButton.disabled = false;
                                alert(`移除旧库登记失败：${error.message}`);
                            }
                        }));
                        item.appendChild(removeButton);
                    }
                    list.appendChild(item);
                    if (item.querySelector('button')) SettingsOperations.sync(overlay);
                }
                if (typeof indexedDB.databases !== 'function') {
                    const note = document.createElement('small');
                    note.textContent = '当前浏览器不支持枚举全部数据库；以上信息来自脚本已登记的数据库。';
                    list.appendChild(note);
                }
            } catch (error) {
                list.textContent = `数据库扫描失败：${error?.message || error}`;
            } finally {
                overlay._bvhScanning = false;
                SettingsOperations.sync(overlay);
            }
        };
        const refreshColdButton = overlay.querySelector('[data-cold-refresh]');
        SettingsOperations.bind(refreshColdButton, 'click', () => refreshColdDatabaseInfo());
        const coldAgeControl = overlay.querySelector('#bvh-setting-cold-age');
        if (coldAgeControl && CONFIG.COLD_PRIMARY_MODE) {
            coldAgeControl.disabled = true;
            coldAgeControl.title = 'DB 主存模式已启用：需要回到油猴存储时，请点下面的“退出主存模式”。';
            if (coldEnabledControl) coldEnabledControl.disabled = true;
            const coldIntervalControl = overlay.querySelector('#bvh-setting-cold-interval');
            if (coldIntervalControl) coldIntervalControl.disabled = true;
            const hotRetainControl = overlay.querySelector('#bvh-setting-hot-retain');
            if (hotRetainControl) hotRetainControl.disabled = true;
            const status = overlay.querySelector('[data-cold-status]');
            if (status) status.textContent = 'DB 主存模式已启用；新记录直接写入 IndexedDB，需要回到油猴存储请点“退出主存模式”。';
        }
        // 删除空白冷库：删的是整个数据库，虽然“空”是前提，也要走三步确认，避免误点。
        SettingsOperations.bind(overlay.querySelector('[data-cold-delete-empty]'), 'click', async () => {
            const status = overlay.querySelector('[data-cold-status]');
            if (overlay._bvhTask || overlay._bvhConfirming) return;
            overlay._bvhConfirming = true;
            let answer;
            try {
                answer = await openTripleConfirm(overlay, {
                    title: '删除空白冷库（记录数为 0 的数据库）',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                '扫描脚本已登记的全部冷库，把实际记录数为 0 的数据库整个删除，并从油猴里的冷库目录里去掉。',
                                '判断标准是数据库里真实读取到的条数，不看目录上写的数字。',
                                '当前主库、正在使用的库、以及打不开（失联）的库会被跳过，不会删。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!数据库一旦删除就无法恢复，脚本也不会为它保留副本。',
                                '!如果你以为某个库是空的、其实里面有你后来导进去的记录，这里的“空白”判断以实际条数为准——有条数就不会删。',
                                '!如果某个库正被其他 B 站页面占用，删除会被浏览器拦下并报 E4003，关掉其它页面再试。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                '即将扫描全部已登记冷库并删除其中的空白库。',
                                '删除数量与保留数量写在下方冷库状态行，清单会同时刷新。'
                            ],
                            confirm: '确认删除空白冷库'
                        }
                    ]
                });
            } finally { overlay._bvhConfirming = false; }
            if (!answer) { if (status) status.textContent = '已取消，没有删除任何冷库。'; return; }
            SettingsOperations.run(overlay, 'delete-empty', async () => {
                try {
                    const result = await ColdArchiveStore.deleteEmptyDatabases();
                    if (status) status.textContent = result.removed.length
                        ? `已删除 ${result.removed.length} 个空白冷库；保留 ${result.remaining.length} 个有记录的冷库。`
                        : `没有空白冷库；当前保留 ${result.remaining.length} 个冷库。`;
                } catch (error) {
                    const text = `删除空白冷库失败：${error.message}`;
                    if (status) status.textContent = reportError('E4003', error.message, { where: 'deleteEmptyDatabases', silent: true }) || text;
                    alert(`${text}\n${reportError('E4003', error.message, { where: 'deleteEmptyDatabases' })}`);
                }
                await refreshColdDatabaseInfo(true);
            });
        });
        SettingsOperations.bind(overlay.querySelector('[data-cold-archive]'), 'click', () => SettingsOperations.run(overlay, 'archive', async () => {
            const ageDays = Number(overlay.querySelector('#bvh-setting-cold-age').value);
            if (!(ageDays > 0)) { alert('年龄为 0 时请点击“保存设置”，确认后再进入主存模式。'); return; }
            const retainDays = Math.max(ageDays, Number(overlay.querySelector('#bvh-setting-hot-retain')?.value) || 0);
            const status = overlay.querySelector('[data-cold-status]');
            const defaultStatus = status?.textContent || '';
            // 归档是长任务且没有网络请求，只有阶段进度可看：把阶段名与计数写进状态行，
            // 否则面板停在“正在把过期记录归档到冷库…”一句话上，看起来像卡死。
            const phaseText = progress => {
                if (!status || !progress) return;
                const { phase, done = 0, total = 0, note = '' } = progress;
                if (phase === 'release') {
                    status.textContent = total ? `正在释放已归档的热层副本：${done}/${total}` : '正在检查已归档记录…';
                    return;
                }
                if (phase === 'scan') {
                    status.textContent = total ? `正在核对其它冷库：${done}/${total}${note ? `（${note}）` : ''}` : '正在核对其它冷库…';
                    return;
                }
                if (phase === 'write') {
                    status.textContent = `正在写入冷库：${done}/${total} 条`;
                    return;
                }
                if (phase === 'verify') {
                    status.textContent = `正在回读校验：${done}/${total} 条`;
                }
            };
            try { await ColdArchiveApi.archiveNow(ageDays, retainDays, phaseText); }
            catch (error) { alert(`归档失败，热层记录已保留：${reportError('E4002', error.message, { where: 'archiveNow' })}`); }
            finally { if (status) status.textContent = defaultStatus; }
            // 归档后把热层真实分布报出来：保留期设成多少天、热层实际还剩多少条，一眼能对上。
            try {
                const hist = ColdArchiveStore.hotAgeHistogram([ageDays, retainDays]);
                alert(`归档完成。\n${ColdArchiveStore.describeHotAge(hist)}`);
            } catch (_) { /* 统计失败不影响归档结果 */ }
            await refreshColdDatabaseInfo(true);
        }));
        const coldFile = overlay.querySelector('[data-cold-file]');
        // 退出主存模式：先把真实数字盘点出来，再连续确认三步，最后才动开关。
        SettingsOperations.bind(overlay.querySelector('[data-cold-exit-primary]'), 'click', async () => {
            const status = overlay.querySelector('[data-cold-status]');
            if (!StorageRouter.isPrimaryMode()) {
                if (status) status.textContent = '当前不在 DB 主存模式，不需要退出。';
                return;
            }
            let prep;
            try { prep = await StorageRouter.preparePrimaryExit(); }
            catch (error) {
                if (status) status.textContent = `退出前检查失败，未做任何改动：${error.message}`;
                return;
            }
            if (!prep.ok) {
                if (status) status.textContent = `本次不能退出，未做任何改动：${prep.reason}`;
                return;
            }
            if (prep.conflict.length) {
                if (status) {
                    status.textContent = `本次不能退出：GM 里有 ${prep.conflict.length} 条记录与冷库同名但内容不同` +
                        `（${prep.conflict.slice(0, 3).join('、')}${prep.conflict.length > 3 ? '…' : ''}）。` +
                        '为避免产生两份不一致的副本，请先导出完整备份并手动处理这些记录。';
                }
                return;
            }
            const ok = await openTripleConfirm(overlay, {
                title: '退出 DB 主存模式（当前库整体转为归档）',
                steps: [
                    {
                        heading: '第 1 步：这次要做什么',
                        lines: [
                            `当前主库「${prep.dbName}」里共有 ${prep.count} 条记录，会原样登记为一份普通冷库（归档库）。`,
                            '整个操作不复制、不合并、不改写任何一条记录，只改“存储模式”和“归档设置”这两处开关。',
                            prep.identical.length
                                ? `油猴存储里还留着 ${prep.identical.length} 条与冷库完全相同的旧副本，会在最后一步清掉，让热层真正从零开始。`
                                : '油猴存储里没有与冷库重复的副本，热层本身就是空的。',
                            prep.keepOnly.length
                                ? `另有 ${prep.keepOnly.length} 条记录只存在于油猴存储（冷库里没有），会原样保留在热层，不会丢。`
                                : '没有“只在油猴存储里”的记录。'
                        ],
                        confirm: '我看明白了，继续'
                    },
                    {
                        heading: '第 2 步：退出之后会变成什么样',
                        lines: [
                            '!历史面板会看起来“一条记录都没有”：旧记录全部在冷库里，要走搜索框的“查冷库”才看得到，这是正常现象，不是数据丢失。',
                            '!冷库里的记录不再按“长期记录过期天数”自动清理；清理只作用于油猴热层。想清理冷库要自己用“导入/导出”和备份确认流程处理。',
                            `!归档年龄会恢复成退出前的设置（${prep.ageDays} 天）；以后新观看先进热层，超过 ${prep.ageDays} 天再归档进这份库。`,
                            '!如果之后又想回到 DB 主存模式，把归档年龄设成 0 再走一遍三步确认即可；但那时热层里已经有新记录，会一起并入。',
                            '这项操作只影响存储位置，不影响记录内容；想留一份外部底稿，建议先导出完整备份。'
                        ],
                        confirm: '这些后果我接受，继续'
                    },
                    {
                        heading: '第 3 步：最后确认',
                        lines: [
                            `即将执行：把「${prep.dbName}」登记为归档库 → 关闭 DB 主存模式 → 清空油猴热层里 ${prep.identical.length} 条重复副本。`,
                            '!执行中途如果写入失败，脚本会停在主存模式并提示原因；已经改过的开关会回显在设置页，不会静默继续。',
                            '确认后马上生效，撤销的方式是把归档年龄重新设为 0 再迁移一次。'
                        ],
                        confirm: '确认退出主存模式'
                    }
                ]
            });
            if (!ok) {
                if (status) status.textContent = '已取消退出，存储模式与所有记录保持原样。';
                return;
            }
            try {
                const result = await SettingsOperations.run(overlay, 'exit-primary', async () => StorageRouter.disablePrimaryMode());
                // 归档年龄滑块同步到恢复值，避免界面上仍显示 0。
                const ageInput = overlay.querySelector('#bvh-setting-cold-age');
                if (ageInput) {
                    ageInput.value = String(result.ageDays);
                    ageInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                if (status) {
                    status.textContent = `已退出 DB 主存模式：${result.count} 条记录随「${result.dbName}」转为归档库，` +
                        `油猴热层清空 ${result.cleared} 条重复副本${result.kept ? `、保留 ${result.kept} 条只在热层的记录` : ''}；` +
                        `归档年龄恢复为 ${result.ageDays} 天。旧记录现在需要“查冷库”才能看到。`;
                }
                SettingsOperations.sync(overlay);
                await refreshColdDatabaseInfo(true);
            } catch (error) {
                if (status) status.textContent = `退出未完成，仍处于 DB 主存模式：${error.message}`;
            }
        });
        SettingsOperations.bind(overlay.querySelector('[data-cold-import]'), 'click', () => { if (!overlay._bvhTask) coldFile?.click(); });
        SettingsOperations.bind(coldFile, 'change', () => SettingsOperations.run(overlay, 'import', async () => {
            const file = coldFile.files?.[0];
            if (!file) return;
            try {
                const result = await ColdArchiveApi.importFile(file);
                overlay.querySelector('[data-cold-status]').textContent = `导入完成：${result.inserted} 条新增，${result.merged} 条合并。`;
            } catch (error) { alert(`冷库导入失败：${error.message}`); }
            finally { coldFile.value = ''; await refreshColdDatabaseInfo(true); }
        }));
        // ── 数据与元数据：范围选择、备份确认闸门、CSV 与导入入口 ──
        // 确认闸门的意义：只有确认文件确实保存后，才把记录登记为“已备份”，清理才敢删。
        const backupStateText = overlay.querySelector('[data-backup-state-text]');
        const pendingActions = overlay.querySelector('[data-backup-pending]');
        const pendingHint = overlay.querySelector('[data-backup-pending-hint]');
        const pendingButtonHelp = overlay.querySelector('[data-backup-pending-buttons]');
        const pickerButton = overlay.querySelector('[data-backup-picker]');

        // 三种保存方式对用户的含义不同，统一在这里翻译成人话，避免只显示内部标识。
        const backupMethodLabel = method => ({
            default_dir: '默认保存目录（已校验写入）',
            picker: '系统保存对话框（已校验写入）',
            gm_download: 'GM_download（下载完成已确认）',
            download: '手动确认下载'
        }[method] || '手动确认下载');

        const renderBackupState = () => {
            const prep = StorageApi._pendingBackup;
            const meta = StorageApi.readConfirmedBackup();
            // 系统里根本没有可用的保存对话框时，“另存”这个按钮点了只会再降级一次下载，直接置灰更诚实。
            const canPick = !!StorageApi._nativeSaveFilePicker();
            if (pickerButton) {
                pickerButton.disabled = !canPick;
                pickerButton.title = canPick
                    ? '重新弹一次系统保存对话框，把这份备份写到指定位置；写入完成即自动登记为已备份。'
                    : '当前环境没有可用的系统保存对话框：请用浏览器下载后，在下载列表确认文件，再点“我已在下载列表确认过文件”。';
            }
            if (pendingButtonHelp) pendingButtonHelp.hidden = !prep;
            if (prep) {
                if (pendingActions) pendingActions.hidden = false;
                if (pendingHint) {
                    pendingHint.hidden = false;
                    pendingHint.textContent = `已生成 ${prep.filename}（${ByteTool.format(prep.bytes)}，${prep.count} 条），等待确认保存。确认前不会登记为已备份，清理也不会删除任何记录。`;
                }
                if (backupStateText) backupStateText.textContent = '待确认的备份：请在浏览器下载列表里确认文件确实已保存，然后点“我已在下载列表确认过文件”；也可以点“用系统对话框另存”重新写盘并自动登记。';
            } else {
                if (pendingActions) pendingActions.hidden = true;
                if (pendingHint) { pendingHint.hidden = true; pendingHint.textContent = ''; }
                if (backupStateText) {
                    backupStateText.textContent = meta
                        ? `上次确认备份：${new Date(Number(meta.ts) || Date.now()).toLocaleString()} · ${meta.name || '未记录文件名'} · ${Number(meta.count) || 0} 条 · ${backupMethodLabel(meta.method)}`
                        : '还没有已确认保存的备份。清理过期记录前需要先完成一次。';
                }
            }
            SettingsOperations.sync(overlay);
        };

        // 默认保存目录的状态行：目录名 + 权限是否还有效；不支持目录选择的浏览器直接把“选择目录”置灰。
        const dirNameText = overlay.querySelector('[data-backup-dir-name]');
        const dirPickButton = overlay.querySelector('[data-backup-dir-pick]');
        const dirClearButton = overlay.querySelector('[data-backup-dir-clear]');
        const renderDirState = async () => {
            const support = !!StorageApi._nativeDirectoryPicker();
            let info = { configured: false, name: '', granted: false };
            try { info = await StorageApi.readDefaultBackupDirInfo(); } catch (error) { console.debug('[BVH] 读取默认目录状态失败', error); }
            if (dirNameText) {
                dirNameText.textContent = info.configured
                    ? `📁 ${info.name || '已授权目录'}${info.granted ? '' : '（权限失效，下次导出需重新确认）'}`
                    : '未设置：每次导出都会弹出保存位置';
            }
            if (dirPickButton) {
                dirPickButton.disabled = !support;
                dirPickButton.title = support
                    ? '选择一个固定目录，之后导出直接写进去，不再弹保存对话框。'
                    : '当前浏览器不支持目录选择（需要 File System Access API），只能每次选择保存位置。';
            }
            if (dirClearButton) dirClearButton.disabled = !info.configured;
        };

        const readBackupScope = () => {
            const rawKind = overlay.querySelector('[data-backup-scope]')?.value || 'all';
            // 主存模式下“只导出油猴存储”已无意义（记录都在库里），按全量处理。
            const kind = rawKind === 'gm' && StorageRouter.isPrimaryMode() ? 'all' : rawKind;
            const dayStart = el => {
                const value = el?.value || '';
                const ts = value ? new Date(`${value}T00:00:00`).getTime() : 0;
                return Number.isFinite(ts) ? ts : 0;
            };
            const since = dayStart(overlay.querySelector('[data-backup-since]'));
            const untilDay = dayStart(overlay.querySelector('[data-backup-until]'));
            // 结束日期算到当天最后一毫秒，避免最后一天被排除。
            return { kind, since, until: untilDay ? untilDay + 86400000 - 1 : 0 };
        };

        const finishBackupFlow = (prep, save) => {
            if (save.ok) {
                const result = StorageApi.confirmBackup(prep, save.method);
                renderBackupState();
                if (backupStateText) {
                    backupStateText.textContent = `已保存并登记：${prep.filename}（${ByteTool.format(prep.bytes)}，${result.marked} 条）`
                        + `${result.stale ? `；另有 ${result.stale} 条在生成备份后被改动，未登记为已备份` : ''}`;
                }
                return;
            }
            renderBackupState();
            if (backupStateText) backupStateText.textContent = save.message;
        };

        // 选目录必须在点击手势内完成，所以整个动作放在 SettingsOperations.run 里立即发起。
        SettingsOperations.bind(dirPickButton, 'click', () => SettingsOperations.run(overlay, 'dir-pick', async () => {
            try {
                const handle = await StorageApi.pickDefaultBackupDir();
                if (!handle) return;
                await renderDirState();
                renderBackupState();
                if (backupStateText) backupStateText.textContent = `默认保存目录已设为「${handle.name}」：之后导出直接写进该目录，写入完成即自动登记，不再弹保存对话框。`;
            } catch (error) {
                if (backupStateText) backupStateText.textContent = `设置默认保存目录失败：${error?.message || error}`;
            }
        }));

        SettingsOperations.bind(dirClearButton, 'click', () => SettingsOperations.run(overlay, 'dir-clear', async () => {
            try {
                await StorageApi.clearDefaultBackupDir();
                await renderDirState();
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '已清除默认保存目录：之后导出恢复为每次选择保存位置。';
            } catch (error) {
                if (backupStateText) backupStateText.textContent = `清除默认保存目录失败：${error?.message || error}`;
            }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-export]'), 'click', () => SettingsOperations.run(overlay, 'export', async () => {
            const scope = readBackupScope();
            // 先定目标：已记住的目录一次授权后静默写入；没有才在手势内弹系统保存对话框。
            const target = await StorageApi.requestBackupTarget(StorageApi._backupFileName(scope));
            if (target.cancelled) {
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '已取消保存，未生成备份，也没有登记任何记录。';
                return;
            }
            let prep;
            try {
                prep = await StorageApi.prepareFullBackup(scope);
            } catch (error) {
                if (backupStateText) backupStateText.textContent = error.message;
                return;
            }
            finishBackupFlow(prep, await StorageApi.saveBackupVerified(prep, target.handle, { dir: target.dir, pickerTried: true }));
        }));

        // 系统保存对话框需要新的用户手势，所以单独一个按钮触发，避免生成过程耗尽激活窗口。
        SettingsOperations.bind(pickerButton, 'click', () => SettingsOperations.run(overlay, 'export-save', async () => {
            const prep = StorageApi._pendingBackup;
            if (!prep) {
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '本次没有待保存的备份：请先点上方的“导出完整备份”生成一份，再来另存。';
                return;
            }
            if (!StorageApi._nativeSaveFilePicker()) {
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '当前环境没有可用的系统保存对话框，这次不会重复下载；请在浏览器下载列表确认文件后，点“我已在下载列表确认过文件”。';
                return;
            }
            finishBackupFlow(prep, await StorageApi.saveBackupVerified(prep, null, { pickerTried: false }));
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-confirm]'), 'click', () => SettingsOperations.run(overlay, 'export-confirm', async () => {
            const result = StorageApi.confirmPendingBackup('download');
            renderBackupState();
            if (backupStateText) {
                backupStateText.textContent = result.ok
                    ? `已确认并登记 ${result.marked} 条为已备份${result.stale ? `；${result.stale} 条在生成后被改动，未登记` : ''}`
                    : `未登记：${result.reason || '没有待确认的备份'}`;
            }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-cancel]'), 'click', () => {
            StorageApi.cancelPendingBackup();
            renderBackupState();
        });

        SettingsOperations.bind(overlay.querySelector('[data-backup-csv]'), 'click', () => SettingsOperations.run(overlay, 'csv', async () => {
            // 先让遮罩画出来：CSV 整理是同步的，不这样会让整个操作在 1 帧内结束、看不到任何反馈。
            await SettingsOperations.paintBusyFrame();
            try { StorageApi.exportCSVRecords(); }
            catch (error) { if (backupStateText) backupStateText.textContent = reportError('E2006', error.message, { where: 'exportCSVRecords' }); }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-csv-all]'), 'click', () => SettingsOperations.run(overlay, 'csv-all', async () => {
            try { await StorageApi.exportAllCSVRecords(); }
            catch (error) {
                const text = error.message || String(error);
                if (backupStateText) backupStateText.textContent = text;
                alert(`导出全部 CSV 失败：\n${text}`);
            }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-import]'), 'click', () => { if (!overlay._bvhTask) StorageApi.importRecords(); });

        // 官方历史同步原先只能从历史页面板发起；这里给出同一入口，并明确写出前提与结果。
        const syncNote = overlay.querySelector('[data-backup-sync-note]');
        SettingsOperations.bind(overlay.querySelector('[data-backup-sync]'), 'click', () => SettingsOperations.run(overlay, 'sync', async () => {
            const say = text => { if (syncNote) { syncNote.hidden = false; syncNote.textContent = text; } };
            if (!/^\/history(\/|$)/.test(location.pathname)) {
                say('同步只能在 B 站“历史记录”页执行：请先打开 www.bilibili.com/history，再回来点这个按钮。');
                return;
            }
            try {
                const result = await OfficialHistorySync.sync(true);
                if (result && result.error) say(reportError('E6001', String(result.error), { where: 'syncFromSettings' }));
                else if (result && result.skipped) say('上一次同步还没结束，本次已跳过。');
                else {
                    // 静默模式下没有 alert，这里必须把失败明细带出来，否则等于什么都没有。
                    const failures = Array.isArray(result?.failures) ? result.failures : [];
                    if (failures.length) {
                        const head = failures.slice(0, 3).map(item => `${item.key}｜${item.reason}`).join('；');
                        say(`同步结束，但有 ${failures.length} 条失败：${head}${failures.length > 3 ? `…（另有 ${failures.length - 3} 条）` : ''}。完整清单见本页“运行日志”，可一键复制。`);
                    } else {
                        say('同步已结束；本页卡片已刷新，条数与详情以历史页提示为准。');
                    }
                }
                refreshOpenHistoryLists(true);
            } catch (error) {
                say(reportError('E6001', String(error && error.message || error), { where: 'syncFromSettings' }));
            }
        }));

        // ─── 维护工具：原先只在油猴菜单里的操作，以及清理类操作 ───
        // 每个操作都走 SettingsOperations.run，复用同一把忙碌锁，避免与归档/迁移并发改写记录。
        const maintStatus = overlay.querySelector('[data-maint-status]');
        const setMaintStatus = text => { if (maintStatus) maintStatus.textContent = text; };
        // 危险操作的三步确认面板：点按钮时按当前真实数字生成文案，走完三步才进入 run（run 会挂忙碌遮罩、锁住面板）。
        // 返回 null 表示“当场就不能执行”，原因已经写进下方状态行，不再弹面板。
        const DANGER_MAINT_PANELS = {
            'reset-counts': () => {
                const keys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
                if (!keys.length) { setMaintStatus('当前没有任何观看记录，不需要重置。'); return null; }
                return {
                    title: `重置所有观看次数为 1（${keys.length} 条记录）`,
                    cancelText: '已取消重置，所有观看次数保持原样。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `把 ${keys.length} 条记录的“观看次数”统一改回 1。`,
                                '只改次数这一个字段：快照、标题、作者、进度、封面和合集结构都原样保留。',
                                '合集容器按分集逐个改；整季的旧累计次数也会一起归 1。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!观看次数的原值不会另存副本，执行后无法恢复成原来的次数。',
                                '!列表默认按观看次数排序，重置后几乎所有记录都会挤在“1 次”这一档，看起来顺序会变。',
                                '想保留原次数，请先在“数据与元数据”里导出完整备份并确认保存。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将把 ${keys.length} 条记录的观看次数全部改为 1。`,
                                '执行后列表与索引立即重建，处理条数写在下方状态行。'
                            ],
                            confirm: `确认把 ${keys.length} 条记录的次数改为 1`
                        }
                    ]
                };
            },
            'merge-ep': () => {
                const epCount = GM_listValues().filter(k => RecordKey.isEpisodeKey(k)).length;
                return {
                    title: `归并单集到整季（当前 ${epCount} 个分集键）`,
                    cancelText: '已取消归并，分集记录保持原样。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                epCount ? `油猴存储里当前有 ${epCount} 个分集键（ep）。` : '油猴存储里当前没有分集键（ep），执行后大概率不会改动任何记录。',
                                '脚本逐个判断每个分集属于哪一季，把它的快照并进那一季的记录，然后删掉这个分集键。',
                                '无法确定归属的分集不会硬塞进某一季，会跳过并计入结果。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!并入后分集键消失：之后没法再按分集单独查看或删除，只能看到季记录里的合并结果。',
                                '!如果某个分集其实属于另一季（旧数据的身份写错了），合并后归属就固定下来，脚本不会自动纠正。',
                                '!季记录的观看次数按合并规则取较大值，不做累加。',
                                '想留底请先在“数据与元数据”里导出完整备份并确认保存。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将扫描 ${epCount} 个分集键并归并。`,
                                '处理条数与跳过条数写在下方状态行，同时记入运行日志。'
                            ],
                            confirm: '确认归并单集到整季'
                        }
                    ]
                };
            },
            'migrate': () => {
                // 迁移会删旧键，缺备份时 migrateToContainerStructure 内部也会直接中止（E2004），这里提前说明，别让用户白读三步。
                if (!StorageApi.hasConfirmedBackup()) {
                    setMaintStatus('⚠ 还不能迁移：迁移会删除旧的分P键，开始前必须已有一份“已确认保存”的备份。请到“数据与元数据”导出并确认保存后再来。');
                    return null;
                }
                const allKeys = GM_listValues().filter(k => RecordKey.isRecordKey(k)).length;
                if (!allKeys) { setMaintStatus('当前没有任何记录，不需要迁移。'); return null; }
                return {
                    title: `迁移到合集容器结构（共 ${allKeys} 个键）`,
                    cancelText: '已取消迁移，没有改动任何键。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `把 ${allKeys} 个键整理成“合集容器”结构：同一个 BV 的多 P（BV?p=N）并成一个容器，分集进 parts[]。`,
                                '没有任何观看事实、也没有标题/合集信息的空记录按无效记录清掉；有元数据的空记录保留。',
                                '开始前必需的那份“已确认保存”备份，现在已具备。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!会删除旧的分P键和无效空记录，删除后无法恢复；删之前脚本会先把受影响的容器与旧键内容写进一份备份键。',
                                '!键名结构会改变：之后用旧版本脚本或外部工具读这些键会对不上号。',
                                '!扫描完成后如果确实有要删的键，脚本会把键名（最多列 20 条）再问你一次；那一步点取消就整体中止、不删任何键。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将扫描并迁移 ${allKeys} 个键。`,
                                '写入容器与删除旧键的条数会写在提示和下方状态行里，同时记入运行日志。'
                            ],
                            confirm: '确认迁移到合集容器'
                        }
                    ]
                };
            },
            'clean-expire': () => {
                let plan;
                try { plan = StorageApi._collectExpireCandidates(); }
                catch (error) { setMaintStatus(`扫描可清理记录失败：${error?.message || error}`); return null; }
                const expired = plan.expiredExported.length;
                const unknown = plan.unknownTimeExported.length;
                const unconfirmed = plan.unconfirmedExpired;
                const hasBackup = StorageApi.hasConfirmedBackup();
                if (!expired && !unknown) {
                    setMaintStatus(
                        `没有可清理的已备份过期记录（条件：已确认保存 + 超过 ${CONFIG.EXPIRE_DAY} 天未更新）` +
                        (unconfirmed ? `；另有 ${unconfirmed} 条已过期但不在已确认备份里，不会删除` : '') + '。'
                    );
                    return null;
                }
                return {
                    title: `清理已备份过期记录（${expired}${unknown ? ` + ${unknown} 条时间不明` : ''} 条）`,
                    cancelText: '已取消清理，没有删除任何记录。',
                    // 面板里显示的就是 plan 里的条数；执行时把同一份 plan 传下去，保证“说的”和“删的”是同一批。
                    answer: value => ({ plan, includeUnknownTime: value === 'include-unknown' }),
                    steps: [
                        {
                            heading: '第 1 步：这次会删什么',
                            lines: [
                                `已确认备份、且超过 ${CONFIG.EXPIRE_DAY} 天没更新的记录：${expired} 条（番剧按分集算）。`,
                                unknown ? `另有 ${unknown} 条虽然已备份，但缺少有效时间戳，无法判断是否过期。` : '',
                                '只有“已确认保存”的备份覆盖到的记录才会被删；范围导出没覆盖到的记录一律保留。',
                                unconfirmed ? `当前有 ${unconfirmed} 条已经过期，但不在已确认备份里，本次会保留。` : '',
                                hasBackup ? '' : '!当前还没有“已确认保存”的备份：执行时不会删除任何记录，请先导出并在设置页确认保存。'
                            ].filter(Boolean),
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!删除不可恢复，脚本不保留副本。',
                                '!清掉某一季的最后一集时，这一季的旧累计数据会一起删除。',
                                unknown ? `!时间不明的 ${unknown} 条默认保留；要把它们一起清掉，请在第 3 步点第二个按钮。` : ''
                            ].filter(Boolean),
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将删除 ${expired} 条已备份且明确过期的记录。`,
                                unknown ? `时间不明的 ${unknown} 条默认保留。` : '',
                                '删除完成后下方状态行会写出实际清理的条数。'
                            ].filter(Boolean),
                            confirm: `确认删除 ${expired} 条过期记录`,
                            extra: unknown ? [{
                                label: `连时间不明的 ${unknown} 条一起清（共 ${expired + unknown} 条）`,
                                value: 'include-unknown'
                            }] : undefined
                        }
                    ]
                };
            },
            'delete-all': () => {
                const count = GM_listValues().filter(k => RecordKey.isRecordKey(k)).length;
                const primary = StorageRouter.isPrimaryMode();
                if (!count) {
                    setMaintStatus(primary
                        ? '当前油猴存储里没有记录：DB 主存模式下记录都在数据库里，这个按钮只清油猴热层；要清数据库请用冷库清单里的入口。'
                        : '当前没有任何记录，不需要清空。');
                    return null;
                }
                return {
                    title: `清空全部观看记录（${count} 条，不可恢复）`,
                    cancelText: '已取消清空，全部记录保持原样。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `删除油猴存储里的 ${count} 条观看记录，连同快照、标题、作者、观看次数一起删掉。`,
                                primary
                                    ? '当前是 DB 主存模式：热层本来就是空的，这个按钮只作用于热层，数据库里的记录不受影响。'
                                    : '冷库（IndexedDB）里的记录不受这个按钮影响，要清冷库得用冷库清单里的入口。',
                                '同时会清空“已备份”登记，并重建列表索引。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!删除后无法恢复，脚本不保留任何副本；想留底请先导出完整备份并确认保存。',
                                '!“已备份”登记会一起清空：之后清理功能会认为没有任何记录被备份过，需要重新导出并确认一次。',
                                '!执行完成后这个页面会自动刷新。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将删除 ${count} 条记录 → 清空备份登记 → 重建索引并刷新页面。`
                            ],
                            confirm: `确认清空这 ${count} 条记录`
                        }
                    ]
                };
            }
        };
        const MAINT_ACTIONS = {
            'reset-counts': async () => {
                const result = await StorageApi.resetAllWatchCounts({ confirmed: true });
                return result?.cancelled ? '已取消，观看次数保持原样。' : `已把 ${result?.count || 0} 条记录的观看次数重置为 1。`;
            },
            'merge-ep': async () => {
                const result = await StorageApi.mergeEpIntoSeason({ silent: true });
                return `归并完成：处理 ${result.merged?.length || 0} 条单集，跳过 ${result.skipped?.length || 0} 条。`;
            },
            'repair-identity': async () => { await StorageApi.repairBangumiIdentityFromLocalData(); return '分集身份修复已执行。'; },
            'migrate': async () => { await StorageApi.migrateToContainerStructure({ confirmed: true }); return '结构迁移已返回，是否完成见提示与运行日志。'; },
            'clean-expire': async options => {
                const result = StorageApi.cleanExpireRecords({ plan: options?.plan, confirmed: true, includeUnknownTime: options?.includeUnknownTime === true });
                return result?.cleared ? `已清理 ${result.cleared} 条已备份过期记录/分集。` : '本次没有删除任何记录。';
            },
            'clean-short': async () => {
                const result = StorageApi.cleanShortWatchRecords();
                return `短观看清理完成：删除 ${result.deletedRecords} 条记录、${result.deletedSnapshots} 个快照。`;
            },
            'reconcile-titles': async () => {
                // 冷库要整表读，慢的时候得有东西看：先让遮罩画上屏，再按库报进度。
                // 整段包起来，失败也要落到状态行与底部通知，不能只闪一下遮罩就没下文。
                try {
                setSettingsBusyText('正在按 collectionKey 对齐容器标题… 先读冷库，记录多时需要几秒');
                await SettingsOperations.paintBusyFrame(120);
                const report = progress => {
                    if (!progress) return;
                    if (progress.phase === 'start') {
                        setSettingsBusyText(progress.total
                            ? `共 ${progress.total} 个冷库，开始读取…`
                            : '没有可用的冷库，直接对齐热层…');
                    } else if (progress.phase === 'read') {
                        setSettingsBusyText(`正在读取冷库 ${progress.index}/${progress.total}（已扫 ${progress.scanned} 条）…`);
                    } else if (progress.phase === 'write') {
                        setSettingsBusyText(`已读完 ${progress.scanned || 0} 条，共 ${progress.groups || 0} 组（多容器组 ${progress.multi || 0} 个），正在改写标题…`);
                    }
                };
                const { cold, hot, total, groups, multiGroups, probe, videoLike, stuck } = await reconcileCollectionTitlesNow(report);
                let message;
                if (cold.reason === 'tooLarge') {
                    message = `冷库记录已超过 ${cold.scanned} 条上限，本次只处理热层：纠正 ${hot.changed || 0} 个容器。`;
                } else if (!total) {
                    message = `没有需要对齐的容器：扫描冷库 ${cold.databases || 0} 个（${cold.scanned || 0} 条）、热层 ${hot.containers || 0} 个容器，`;
                    message += `按 collectionKey 分成 ${groups || 0} 组，其中多容器组 ${multiGroups || 0} 个；已跳过（未发现“标题等于自身分集视频名”的容器，或候选冲突）。`;
                    message += ` 视频名型容器 ${videoLike?.length || 0} 个${videoLike?.length ? `：${videoLike.slice(0, 4).join('；')}` : ''}。`;
                    if (stuck?.length) message += ` 全视频名型组（本地没有合集名）：${stuck.join('；')}。`;
                    if (probe?.length) message += ` 多容器组样本：${probe.join('；')}`;
                } else {
                    message = `已对齐 ${total} 个容器标题（冷库 ${cold.changed || 0} 个、热层 ${hot.changed || 0} 个）；`;
                    message += `扫描冷库 ${cold.databases || 0} 个（${cold.scanned || 0} 条）、热层 ${hot.containers || 0} 个容器，分成 ${groups || 0} 组（多容器组 ${multiGroups || 0} 个）。`;
                }
                // 任务常常几百毫秒就跑完，遮罩一闪而过什么都看不到：遮罩停半秒，同时弹一条底部通知留 8 秒。
                setSettingsBusyText(message);
                showBvhToast(message);
                await SettingsOperations.paintBusyFrame(500);
                return message;
                } catch (error) {
                    const message = `对齐失败：${error?.message || error}`;
                    setSettingsBusyText(message);
                    showBvhToast(message, 12000);
                    await SettingsOperations.paintBusyFrame(300);
                    return message;
                }
            },
            'delete-all': async () => {
                const changed = StorageApi.deleteAllRecords({ confirmed: true });
                return changed === false ? '已取消，没有删除任何记录。' : '已清空全部记录，页面即将刷新。';
            }
        };
        // 危险按钮：先跑三步确认面板，通过了才进入 run。
        // 面板必须在 run 之前打开——run 会挂全屏忙碌遮罩并禁用所有控件，面板就点不动了。
        overlay.querySelectorAll('[data-maint]').forEach(button => {
            SettingsOperations.bind(button, 'click', async () => {
                if (overlay._bvhTask || overlay._bvhConfirming) return;
                const name = button.dataset.maint;
                const action = MAINT_ACTIONS[name];
                if (!action) return;
                let options = {};
                const buildPanel = DANGER_MAINT_PANELS[name];
                if (buildPanel) {
                    let panel;
                    try { panel = buildPanel(); }
                    catch (error) { setMaintStatus(`无法开始：${error?.message || String(error)}`); return; }
                    if (!panel) return;
                    overlay._bvhConfirming = true;
                    let answer;
                    try { answer = await openTripleConfirm(overlay, { title: panel.title, steps: panel.steps }); }
                    finally { overlay._bvhConfirming = false; }
                    if (!answer) { setMaintStatus(panel.cancelText || '已取消，未改动任何记录。'); return; }
                    options = panel.answer ? panel.answer(answer) : {};
                }
                SettingsOperations.run(overlay, `maint-${name}`, async () => {
                    setMaintStatus('正在执行…');
                    try {
                        const message = await action(options);
                        setMaintStatus(message || '执行完成。');
                    } catch (error) {
                        setMaintStatus(reportError('E5001', error?.message || String(error), { where: `maint:${name}` }));
                    } finally {
                        refreshOpenHistoryLists(true);
                        renderErrorLog();
                    }
                });
            });
        });

        // ── 运行日志：按错误码归类汇总，并提供一键复制 ──
        const errorSummary = overlay.querySelector('[data-error-summary]');
        const errorList = overlay.querySelector('[data-error-list]');
        const renderErrorLog = () => {
            const entries = ErrorLog.read();
            if (errorSummary) {
                errorSummary.textContent = entries.length
                    ? `最近 ${entries.length} 条失败记录，按错误码归类如下：`
                    : '最近没有失败记录。';
            }
            if (!errorList) return;
            errorList.replaceChildren();
            if (!entries.length) return;
            ErrorLog.summarize(entries).forEach(bucket => {
                const row = document.createElement('div');
                row.className = 'bvh-error-row';
                row.textContent = `${bucket.code} · ${bucket.label} ×${bucket.count}${bucket.first ? `｜例：${bucket.first}` : ''}`;
                errorList.appendChild(row);
            });
            entries.slice(-8).reverse().forEach(entry => {
                const row = document.createElement('div');
                row.className = 'bvh-error-entry';
                const when = new Date(Number(entry.ts) || Date.now()).toLocaleString();
                row.textContent = `${when}  ${entry.code}  ${entry.detail || entry.label}${entry.where ? `（${entry.where}）` : ''}`;
                errorList.appendChild(row);
            });
        };
        SettingsOperations.bind(overlay.querySelector('[data-error-copy]'), 'click', async () => {
            const entries = ErrorLog.read();
            const text = entries
                .map(entry => `${new Date(Number(entry.ts) || Date.now()).toLocaleString()} ${entry.code} ${entry.label} ${entry.detail} ${entry.where}`)
                .join('\n') || '（没有失败记录）';
            try {
                await navigator.clipboard.writeText(text);
                if (errorSummary) errorSummary.textContent = `已复制 ${entries.length} 条日志。`;
            } catch (_) {
                if (errorSummary) errorSummary.textContent = `复制失败，请手动选择下方内容：${text}`;
            }
        });
        SettingsOperations.bind(overlay.querySelector('[data-error-clear]'), 'click', () => {
            ErrorLog.clear();
            renderErrorLog();
        });

        // ── 开发者模式：开关本身不改数据，只决定右键菜单里有没有“写回原始数据”。 ──
        // 开启能力等于给了“直接改库”的手，所以同样走三步确认；关闭不改动任何记录，直接生效。
        const devStatus = overlay.querySelector('[data-dev-status]');
        const renderDevStatus = () => {
            if (!devStatus) return;
            const on = DevMode.isOn();
            const backups = DevMode.backupCount();
            devStatus.textContent = on
                ? `当前：已开启（右键记录 → “☠ 开发者：写回原始数据”）。本机留档 ${backups} 份原值，可撤销最近一次。`
                : `当前：已关闭，右键菜单不会出现写回入口。${backups ? `本机仍有 ${backups} 份历史留档，可撤销最近一次。` : ''}`;
        };
        renderDevStatus();
        SettingsOperations.bind(overlay.querySelector('[data-dev="enable"]'), 'click', async () => {
            if (overlay._bvhTask || overlay._bvhConfirming) return;
            if (DevMode.isOn()) { renderDevStatus(); return; }
            overlay._bvhConfirming = true;
            let answer;
            try {
                answer = await openTripleConfirm(overlay, {
                    title: '开启开发者模式',
                    steps: [
                        {
                            heading: '这一步会给脚本“直接改库”的能力。',
                            lines: [
                                '开启后，历史页与冷库搜索结果里每条记录右键都会多出“☠ 开发者：写回原始数据”。',
                                '它把本地这条记录的 JSON 原样摊开，你改完点保存就整条覆盖，不合并、不校验字段含义。',
                            ],
                            confirm: '我知道这只是调试入口'
                        },
                        {
                            heading: '写回没有第二次确认，也没有业务兜底。',
                            lines: [
                                '!保存时只检查能不能解析成 JSON，不检查快照顺序、次数、合集归属是否合理。',
                                '写坏的记录可能丢快照、刷次数、把分集塞错季，只能靠留档撤销或自己导出的备份找回。',
                                '本机会自动留最近 10 份原值，撤销只还原最近那一次，10 次之后最早的一份会被挤掉。',
                            ],
                            confirm: '我接受写坏后可能找回不完整'
                        },
                        {
                            heading: '确认开启？',
                            lines: [
                                '冷库记录同样可以被改写；冷库是多库合并读写，同一键可能被同时写进多个库。',
                                '!建议先在设置页做一次“已确认备份”，再打开这个开关。',
                            ],
                            confirm: '☠ 开启开发者模式'
                        }
                    ]
                });
            } finally { overlay._bvhConfirming = false; }
            if (!answer) { renderDevStatus(); return; }
            DevMode.set(true);
            renderDevStatus();
        });
        SettingsOperations.bind(overlay.querySelector('[data-dev="disable"]'), 'click', () => {
            if (!DevMode.isOn()) { renderDevStatus(); return; }
            DevMode.set(false);
            renderDevStatus();
            refreshOpenHistoryLists();
        });
        SettingsOperations.bind(overlay.querySelector('[data-dev="undo"]'), 'click', async () => {
            const last = DevMode.lastBackup();
            if (!last) { if (devStatus) devStatus.textContent = '没有可撤销的写回留档。'; return; }
            const label = `${last.key}${Array.isArray(last.coldDatabaseIds) && last.coldDatabaseIds.length ? '（冷库）' : '（热层）'}`;
            if (!confirm(`⚠ 撤销最近一次写回？\n\n将把 ${label} 恢复成写回前的样子。\n撤销只处理这一条，不影响其它记录。`)) return;
            try {
                if (Array.isArray(last.coldDatabaseIds) && last.coldDatabaseIds.length) {
                    await ColdArchiveStore.updateMergedRecord(last.coldDatabaseIds, last.key, () => last.data);
                } else {
                    await RecordStore.setCommitted(last.key, RecordNormalizer.normalize(last.data) || last.data);
                }
                DevMode.popBackup();
                renderDevStatus();
                refreshOpenHistoryLists(true);
                if (devStatus) devStatus.textContent = `已恢复 ${last.key} 的原值。`;
            } catch (error) {
                reportError('E5004', `撤销开发者写回失败：${last.key}｜${error?.message || String(error)}`, { where: 'devUndo', silent: true });
                if (devStatus) devStatus.textContent = `撤销失败：${error?.message || String(error)}（已记入运行日志）`;
            }
        });

        // ── 分组导航：两级目录 ──
        // 一级是分组，二级是该组的小节（h5.bvh-sub）。二级在点到某个分组后出现在导航下方，
        // 滚动时两级都跟着高亮；只有一节或没有小节的组不显示二级条，不造空目录。
        const navDom = overlay.querySelector('.bvh-settings-nav');
        const subnavDom = overlay.querySelector('[data-subnav]');
        const groupDoms = [...overlay.querySelectorAll('.bvh-setting-group')];
        const subsOf = group => [...group.querySelectorAll('h5.bvh-sub')];

        // 吸顶栏高度要量出来写进 CSS 变量：滚动到分组或小节时靠它留出不被遮住的偏移。
        overlay._bvhSyncDockHeight = () => {
            const dock = overlay.querySelector('.bvh-settings-dock');
            const body = overlay.querySelector('.bvh-settings-body');
            if (!dock || !body) return;
            body.style.setProperty('--bvh-dock-h', `${Math.round(dock.offsetHeight)}px`);
        };

        overlay._bvhRenderSubnav = group => {
            if (!subnavDom) return;
            subnavDom.innerHTML = '';
            const subs = group ? subsOf(group) : [];
            subnavDom.hidden = subs.length < 2;
            if (subs.length >= 2) {
                for (const sub of subs) {
                    const item = document.createElement('button');
                    item.type = 'button';
                    item.dataset.sub = sub.id;
                    item.textContent = sub.textContent;
                    item.addEventListener('click', () => sub.scrollIntoView({ block: 'start', behavior: 'smooth' }));
                    subnavDom.appendChild(item);
                }
            }
            overlay._bvhSyncDockHeight();
        };

        overlay._bvhSetNavGroup = group => {
            if (!group || group === overlay._bvhNavGroup) return;
            overlay._bvhNavGroup = group;
            const activeButton = navDom?.querySelector(`[data-nav="${group.id}"]`);
            navDom?.querySelectorAll('[data-nav]').forEach(item => item.classList.toggle('is-active', item === activeButton));
            overlay._bvhRenderSubnav(group);
        };

        // 按当前滚动位置反推所在分组与小节：两级高亮都从这里出，点击与滚动共用一套判定。
        overlay._bvhSyncNav = () => {
            const body = overlay.querySelector('.bvh-settings-body');
            if (!body || !groupDoms.length) return;
            const top = body.getBoundingClientRect().top;
            let current = groupDoms[0];
            for (const group of groupDoms) {
                if (group.getBoundingClientRect().top - top <= 24) current = group;
                else break;
            }
            overlay._bvhSetNavGroup(current);
            const subs = subsOf(current);
            if (subs.length >= 2 && subnavDom && !subnavDom.hidden) {
                let currentSub = subs[0];
                for (const sub of subs) if (sub.getBoundingClientRect().top - top <= 40) currentSub = sub;
                subnavDom.querySelectorAll('button').forEach(item => item.classList.toggle('is-active', item.dataset.sub === currentSub.id));
            }
            overlay._bvhSyncDockHeight();
        };

        overlay.querySelectorAll('[data-nav]').forEach(button => {
            SettingsOperations.bind(button, 'click', () => {
                const target = overlay.querySelector(`#${button.dataset.nav}`);
                if (!target) return;
                overlay._bvhSetNavGroup(target);
                target.scrollIntoView({ block: 'start', behavior: 'smooth' });
            });
        });

        if (!overlay._bvhNavScrollBound) {
            overlay._bvhNavScrollBound = true;
            const body = overlay.querySelector('.bvh-settings-body');
            let frame = 0;
            body?.addEventListener('scroll', () => {
                if (frame) return;
                frame = window.requestAnimationFrame(() => {
                    frame = 0;
                    overlay._bvhSyncNav();
                });
            });
        }
        const coldAutoControl = overlay.querySelector('[data-cold-auto]');
        const fontSizeControl = overlay.querySelector('#bvh-setting-font-size');
        if (!fontSizeControl.dataset.bvhPreviewBound) {
            fontSizeControl.dataset.bvhPreviewBound = 'true';
            fontSizeControl.addEventListener('change', () => dialog.style.setProperty('--bvh-setting-font-size', `${fontSizeControl.value}px`));
        }
        // 设置控件只在首次创建时包装；重复打开窗口只刷新数值，不能重复插入数字框或滑轨。
        Object.entries(values).forEach(([id, value]) => {
            const input = overlay.querySelector(`#${id}`);
            const output = overlay.querySelector(`#${id}-value`);
            const suffix = id.includes('gap') ? ' 分钟' : id.includes('progress') || id.includes('quota') ? '%'
                : id.includes('expire') || id.includes('retention') || id.includes('cold-age') || id.includes('cold-interval') || id.includes('hot-retain') ? ' 天'
                    : id.includes('short') ? ' 秒' : id.includes('height') ? ' px' : '';
            let control = input.closest('.bvh-setting-control');
            let liquid = control?.querySelector('.bvh-liquid-slider');
            let liquidFill = control?.querySelector('.bvh-liquid-fill');
            let numberInput = control?.querySelector('.bvh-setting-number');
            let markerLayer = control?.querySelector('.bvh-slider-markers');

            const markerValues = {
                'bvh-setting-gap': [1, 5, 10, 15, 30, 60, 120, 180],
                'bvh-setting-progress': [0, 5, 10, 20, 30, 50, 75, 100],
                'bvh-setting-expire': [1, 7, 30, 60, 90, 180, 365],
                'bvh-setting-pages': [1, 5, 10, 20, 30, 50, 100],
                'bvh-setting-tag-interval': [5, 15, 30, 60, 240, 720, 1440, 2880],
                'bvh-setting-recent': [1, 5, 10, 20, 30, 50],
                'bvh-setting-quota': [0, 25, 50, 75, 100],
                'bvh-setting-short': [0, 5, 10, 15, 30, 60, 120],
                'bvh-setting-retention': [0, 1, 3, 7, 14, 30, 90, 180, 365],
                'bvh-setting-cold-age': [0, 1, 3, 7, 14, 30, 60, 90, 180],
                'bvh-setting-cold-interval': [1, 3, 7, 14, 30, 60, 90],
                'bvh-setting-hot-retain': [0, 7, 14, 30, 45, 60, 90, 180, 365],
                'bvh-setting-hp-actions-height': [24, 28, 34, 42, 50, 56]
            };
            // 标签补齐间隔以分钟存储，显示时换算成分钟/小时/天，避免出现“2880 分钟”这种读不动的数字。
            const isTagInterval = id === 'bvh-setting-tag-interval';
            const tagIntervalText = minutes => {
                const value = Math.max(0, Math.round(Number(minutes) || 0));
                if (value < 60) return `${value} 分钟`;
                if (value < 1440) return `约 ${Math.round(value / 60 * 10) / 10} 小时`;
                return `约 ${Math.round(value / 1440 * 10) / 10} 天`;
            };
            const tagIntervalMarkText = minutes => {
                const value = Math.max(0, Math.round(Number(minutes) || 0));
                if (value < 60) return `${value}分`;
                if (value < 1440) return `${Math.round(value / 60 * 10) / 10}时`;
                return `${Math.round(value / 1440 * 10) / 10}天`;
            };
            const formatSliderValue = value => (isTagInterval ? tagIntervalText(value) : `${value}${suffix}`);
            const min = Number(input.min || 0);
            const max = Number(input.max || 100);
            const sliderMarkers = markerValues[id] || [];
            const valueToPercent = numeric => {
                if (!sliderMarkers.length) return max > min ? ((numeric - min) / (max - min)) * 100 : 0;
                if (numeric <= sliderMarkers[0]) return 0;
                if (numeric >= sliderMarkers[sliderMarkers.length - 1]) return 100;
                const index = sliderMarkers.findIndex((marker, i) => i < sliderMarkers.length - 1 && numeric <= sliderMarkers[i + 1]);
                const low = sliderMarkers[index], high = sliderMarkers[index + 1];
                return (index + (numeric - low) / (high - low)) / (sliderMarkers.length - 1) * 100;
            };
            const percentToValue = percent => {
                if (!sliderMarkers.length) return min + (max - min) * percent / 100;
                const scaled = Math.max(0, Math.min(100, percent)) / 100 * (sliderMarkers.length - 1);
                const index = Math.min(sliderMarkers.length - 2, Math.floor(scaled));
                const fraction = scaled - index;
                return sliderMarkers[index] + (sliderMarkers[index + 1] - sliderMarkers[index]) * fraction;
            };

            // 这一整行是个 <label>：浏览器会把「行内任意点击」按坐标转交给里面的 range 输入，
            // 于是点到文字、点到空白、甚至点到右侧数字框，都会被换算成最左/最右一格 ——
            // 表现就是「点一下直接回到最开头」。滑轨的取值只交给下面的 pointerdown / 圆点 click，
            // 所以这一行里除 range 自身外的点击全部拦掉 label 的转发（数字框的聚焦在 pointerdown 已完成）。
            const rowLabel = input.closest('label');
            if (rowLabel && !rowLabel.dataset.bvhLabelGuard) {
                rowLabel.dataset.bvhLabelGuard = 'true';
                rowLabel.addEventListener('click', e => {
                    if (e.target === input) return;
                    e.preventDefault();
                });
            }

            if (input.type === 'range' && !control) {
                control = document.createElement('div');
                control.className = 'bvh-setting-control';
                input.parentNode.insertBefore(control, input);
                liquid = document.createElement('div');
                liquid.className = 'bvh-liquid-slider';
                liquid.setAttribute('role', 'group');
                liquid.setAttribute('aria-label', input.getAttribute('aria-label') || id);
                const track = document.createElement('div');
                track.className = 'bvh-liquid-track';
                liquidFill = document.createElement('div');
                liquidFill.className = 'bvh-liquid-fill';
                track.appendChild(liquidFill);
                liquid.appendChild(track);
                markerLayer = document.createElement('div');
                markerLayer.className = 'bvh-slider-markers';
                liquid.appendChild(markerLayer);
                liquid.appendChild(input);
                control.appendChild(liquid);

                numberInput = document.createElement('input');
                numberInput.type = 'number';
                numberInput.className = 'bvh-setting-number';
                numberInput.min = input.min;
                numberInput.max = input.max;
                numberInput.step = input.step || '1';
                numberInput.setAttribute('aria-label', `${id} 数值`);
                numberInput.title = `可直接输入数值，范围 ${input.min}–${input.max}`;
                control.appendChild(numberInput);

                (markerValues[id] || []).forEach(markerValue => {
                    const marker = document.createElement('button');
                    marker.type = 'button';
                    marker.className = 'bvh-slider-node';
                    marker.dataset.value = String(markerValue);
                    marker.style.left = `${valueToPercent(markerValue)}%`;
                    marker.title = isTagInterval ? tagIntervalText(markerValue) : `${markerValue}${suffix}`;
                    marker.setAttribute('aria-label', `设为 ${formatSliderValue(markerValue)}`);
                    marker.innerHTML = `<span>${isTagInterval ? tagIntervalMarkText(markerValue) : markerValue}</span>`;
                    marker.addEventListener('click', e => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (input.disabled) return;
                        input.value = String(markerValue);
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        // 点圆点也算一次确定的取值：补发 change，让“松手/确定才落盘”的监听能保存。
                        input.dispatchEvent(new Event('change', { bubbles: true }));
                    });
                    markerLayer.appendChild(marker);
                });
            }

            const step = Math.max(Number(input.step || 1), 0.000001);
            const toPercent = valueToPercent;
            const fromPercent = percentToValue;
            const paint = (raw, syncNumber = true) => {
                let numeric = Number(raw);
                if (!Number.isFinite(numeric)) numeric = min;
                numeric = Math.max(min, Math.min(max, numeric));
                numeric = Math.round((numeric - min) / step) * step + min;
                const precision = (String(step).split('.')[1] || '').length;
                const normalized = Number(Math.max(min, Math.min(max, numeric)).toFixed(Math.min(precision, 6)));
                input.value = String(normalized);
                if (numberInput && syncNumber) numberInput.value = String(normalized);
                const percent = Math.max(0, Math.min(100, toPercent(normalized)));
                if (liquidFill) liquidFill.style.width = `${percent}%`;
                if (liquid) liquid.style.setProperty('--bvh-thumb-position', `${percent}%`);
                if (output) output.textContent = formatSliderValue(normalized);
                if (markerLayer) {
                    markerLayer.querySelectorAll('.bvh-slider-node').forEach(node => {
                        node.classList.toggle('is-active', Number(node.dataset.value) === normalized);
                    });
                }
            };

            if (input.type === 'range') {
                input.value = value;
                paint(value);
                if (!input.dataset.bvhSliderBound) {
                    input.dataset.bvhSliderBound = 'true';
                    input.addEventListener('input', () => paint(input.value));
                    // 常用节点等距排布，节点之间按实际数值线性插值，便于操作密集数值区。
                    let pointerActive = false;
                    const updateFromPointer = e => {
                        if (input.disabled) return;
                        const rect = liquid.getBoundingClientRect();
                        if (!rect.width) return;
                        const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        input.value = String(fromPercent(percent * 100));
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                    };
                    liquid.addEventListener('pointerdown', e => {
                        if (input.disabled) return;
                        // 按在刻度圆点上交给圆点自己的 click（直接取该点的值），不启动拖动——
                        // 否则按下瞬间会先按坐标取一个中间值，再被 click 覆盖，显得“点哪都跳”。
                        if (e.target.closest('.bvh-slider-node')) return;
                        pointerActive = true;
                        liquid.classList.add('bvh-pointer-dragging');
                        try { liquid.setPointerCapture?.(e.pointerId); } catch (_) { /* 忽略 */ }
                        updateFromPointer(e);
                        e.preventDefault();
                    });
                    liquid.addEventListener('pointermove', e => {
                        if (pointerActive) updateFromPointer(e);
                    });
                    const stopPointer = () => {
                        const wasActive = pointerActive;
                        pointerActive = false;
                        liquid.classList.remove('bvh-pointer-dragging');
                        // 松手补发一次 change：拖动过程中只发 input，change 才是“这次取值定了”。
                        if (wasActive) input.dispatchEvent(new Event('change', { bubbles: true }));
                    };
                    liquid.addEventListener('pointerup', stopPointer);
                    liquid.addEventListener('pointercancel', stopPointer);
                    liquid.addEventListener('lostpointercapture', stopPointer);
                }
                if (numberInput && !numberInput.dataset.bvhNumberBound) {
                    numberInput.dataset.bvhNumberBound = 'true';
                    numberInput.addEventListener('input', () => {
                        if (input.disabled) return;
                        if (numberInput.value === '') return;
                        paint(numberInput.value, false);
                    });
                    const normalizeNumber = () => {
                        if (input.disabled) return;
                        const raw = numberInput.value === '' ? input.min : numberInput.value;
                        paint(raw);
                    };
                    numberInput.addEventListener('change', normalizeNumber);
                    numberInput.addEventListener('blur', normalizeNumber);
                }
            } else {
                input.value = value;
            }
        });
        // ── 面板按钮条高度：调的时候把历史页面板显示到设置窗口左边对照，值随手就存 ──
        // 监听挂在整条控件上：滑轨拖动（input）、点圆点 / 松手（change）、右侧数字框（change）都会冒泡到这里，
        // 所以不管用哪种方式改，值都能落进存储，不依赖“必须点保存设置”。
        const hpActionsInput = overlay.querySelector('#bvh-setting-hp-actions-height');
        const hpControl = hpActionsInput?.closest('.bvh-setting-control');
        const hpActionsStatus = overlay.querySelector('[data-hp-actions-status]');
        const setHpStatus = text => { if (hpActionsStatus) hpActionsStatus.textContent = text; };
        const dropHpPreview = () => {
            const state = overlay._bvhHpPreview;
            if (state && state.timer) { clearTimeout(state.timer); state.timer = 0; }
            endHistoryPanelPreview(state || null);
            overlay._bvhHpPreview = null;
        };
        const ensureHpPreview = () => {
            const state = overlay._bvhHpPreview;
            if (state) {
                if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
                return state;
            }
            const created = beginHistoryPanelPreview(overlay);
            overlay._bvhHpPreview = created;
            return created;
        };
        const scheduleHpPreviewEnd = () => {
            const state = overlay._bvhHpPreview;
            if (!state) return;
            if (state.timer) clearTimeout(state.timer);
            state.timer = setTimeout(() => {
                dropHpPreview();
                setHpStatus('预览已收起；高度已经记住，下次打开面板就是这个高度。');
            }, 1500);
        };
        let hpSaveTimer = 0;
        const commitHpActionsHeight = () => {
            if (!hpActionsInput) return HP_ACTIONS_HEIGHT.default;
            if (hpSaveTimer) { clearTimeout(hpSaveTimer); hpSaveTimer = 0; }
            return writeHpActionsHeight(hpActionsInput.value);
        };
        if (hpControl) {
            SettingsOperations.bind(hpControl, 'input', () => {
                if (!hpActionsInput) return;
                const height = applyHpActionsHeight(hpActionsInput.value);
                const state = ensureHpPreview();
                // 拖动中每 200ms 落一次盘，防止拖到一半直接关窗丢值；松手时 change 立刻再落一次。
                if (hpSaveTimer) clearTimeout(hpSaveTimer);
                hpSaveTimer = setTimeout(() => { hpSaveTimer = 0; writeHpActionsHeight(hpActionsInput.value); }, 200);
                setHpStatus(!state ? `按钮高度 ${height} px（当前页面没有历史页面板，去历史记录页才看得到效果）`
                    : `按钮高度 ${height} px；面板半透明浮在最上层，点它会穿透到设置窗口，不影响继续拖。`);
            });
            SettingsOperations.bind(hpControl, 'change', () => {
                if (!hpActionsInput) return;
                const height = commitHpActionsHeight();
                setHpStatus(`已保存：按钮高度 ${height} px。`);
                scheduleHpPreviewEnd();
            });
        }
        SettingsOperations.bind(overlay.querySelector('[data-hp-actions-preview]'), 'click', () => {
            if (!document.getElementById('bvh-history-page-panel')) {
                // 不在历史页：带标记跳过去，历史页初始化时会自动把面板打开，回来就能对照。
                location.href = 'https://www.bilibili.com/history#bvh-panel-actions';
                return;
            }
            if (overlay._bvhHpPreview) {
                dropHpPreview();
                setHpStatus('预览已收起；面板回到原来的位置与层级。');
                return;
            }
            ensureHpPreview();
            setHpStatus('面板已半透明浮在最上层：拖上面的滑轨就能对照，点面板会穿透过去；再点一次这个按钮收起，关窗也会收起。');
        });
        SettingsOperations.bind(overlay.querySelector('[data-hp-actions-reset]'), 'click', () => {
            if (hpActionsInput) {
                hpActionsInput.value = String(HP_ACTIONS_HEIGHT.default);
                applyHpActionsHeight(HP_ACTIONS_HEIGHT.default);
                commitHpActionsHeight();
                const numberInput = hpControl?.querySelector('.bvh-setting-number');
                if (numberInput) numberInput.value = String(HP_ACTIONS_HEIGHT.default);
                hpActionsInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
            ensureHpPreview();
            setHpStatus(`已恢复默认 ${HP_ACTIONS_HEIGHT.default} px 并保存。`);
            scheduleHpPreviewEnd();
        });
        overlay.style.display = 'flex';
        SettingsOperations.sync(overlay);
        renderBackupState();
        renderDirState();
        renderErrorLog();
        refreshColdDatabaseInfo();
        // 封面（5.16.0）：开关提示 + 补齐入口。
        bindCoverToggles(overlay);
        SettingsOperations.bind(overlay.querySelector('[data-cover-fill]'), 'click', () => openCoverFillPanel(overlay));
        SettingsOperations.bind(overlay.querySelector('[data-enrich-fill]'), 'click', () => openEnrichFillPanel(overlay));
    }

    // 封面开关的状态说明：说明开启后的实际行为与代价，而不是只报“已开启”。
    function bindCoverToggles(overlay) {
        const status = overlay.querySelector('[data-cover-status]');
        const say = text => { if (status) status.textContent = text; };
        const record = overlay.querySelector('[data-cover-record]');
        record?.addEventListener('change', () => {
            say(record.checked
                ? '采集将启用：在视频页、番剧页、直播页与官方历史卡片上取封面地址写入记录，需要联网；占用约每条 100 字节。点“保存设置”后生效。'
                : '采集将停用：不再新增封面地址，已采集的地址与显示开关不受影响。点“保存设置”后生效。');
        });
        const show = overlay.querySelector('[data-cover-show]');
        show?.addEventListener('change', () => {
            say(show.checked
                ? '显示将启用：历史列表与分组标题按 16:9 渲染缩略图，尺寸随条目高度自适应；加载失败自动回到纯文字。点“保存设置”后生效。'
                : '显示将停用：列表恢复纯文字排版，已采集的封面地址保留。点“保存设置”后生效。');
        });
    }

    // 补齐封面面板（5.16.0）。
    // 先列清单再执行的原因：每条记录对应一次接口请求，几千条连续请求会触发图床限流。
    // 先把候选列出来由用户取舍（已删除视频、不关心的条目可以勾掉），再按限速参数成批执行。
    // 补齐封面（5.16.0 起，5.16.1 补上冷库）。
    // 候选来自两处：① 热层索引 itemsByKey；② 冷库——归档之后热层副本被释放的记录
    // 已经不在这份索引里，只扫索引永远补不到它们，表现出"冷库的封面补不上"。
    // 冷库逐库顺序扫描，边扫边筛，不把整库读成数组；单库超时或超上限只提示、不中断。
    // 扫冷库是异步的，按钮连点会并发扫同一批库；用一个开关挡住重复进入。
    let coverFillOpening = false;
    async function openCoverFillPanel(overlay = null) {
        if (coverFillOpening) return;
        // 已经有批量任务在跑，就别再开第二个面板：两批同时写库会让列表和进度乱掉。
        if (CoverService.isBusy()) {
            alert('正在补齐封面，请等这一批跑完，或先回到面板点「停止」。');
            return;
        }
        // 打开面板就等于"这次想再试一次"：把上一轮被限流（throttled）的失败记忆放掉，
        // 那些条目还能重新进候选；而确认没封面（gone）的继续记住，不再反复请求。
        CoverService.resetFailures('throttled');
        const button = overlay?.querySelector ? overlay.querySelector('[data-cover-fill]') : null;
        const restoreButton = () => { if (button) { button.disabled = false; button.textContent = '补齐封面…'; } };

        const index = HistoryViewIndex._index;
        const indexReady = !!(index && HistoryViewIndex._ready);
        const itemsByKey = indexReady ? (index.itemsByKey || {}) : {};

        // key -> { key, title, lastTs, coldIds: Set, cold }
        const candidates = new Map();
        // 已被确认"没有封面"而跳过的条数，用来在面板上交代清楚为什么候选变少了。
        let missSkipped = 0;
        const pick = (key, title, lastTs) => {
            const id = String(key || '').trim();
            if (!id || !CoverService.endpointOf(id)) return null;
            // 确认过没封面的不进候选，连请求都不发；要重试走面板上的"重扫"入口。
            if (CoverService.isKnownMiss(id)) { missSkipped += 1; return null; }
            let entry = candidates.get(id);
            if (!entry) {
                entry = { key: id, title: title || '无标题', lastTs: 0, coldIds: new Set(), cold: false };
                candidates.set(id, entry);
            } else if ((!entry.title || entry.title === '无标题') && title) {
                entry.title = title;
            }
            entry.lastTs = Math.max(entry.lastTs || 0, Number(lastTs) || 0);
            return entry;
        };

        Object.keys(itemsByKey).forEach(key => {
            const item = itemsByKey[key];
            if (!item || item.pic) return;
            const entry = pick(key, item.title, item.lastTs);
            if (!entry) return;
            const ids = item._coldDatabaseIds || (item._coldDatabaseId ? [item._coldDatabaseId] : []);
            ids.filter(Boolean).forEach(id => entry.coldIds.add(id));
        });

        // 冷库扫描放到面板挂上去之后再跑：先让面板出现，候选边扫边往里加。
        // 扫之前就干等，是"点了没反应、像卡死"的另一半原因。
        const coldNotes = [];
        let coldScanned = 0;
        let databases = [];

        // 耗时的构成：每条的间隔 + 一次接口往返（约 220ms），再除以并发。
        // 用户看到"还要多久、在等什么"就不会以为卡死；估算值会随实际速度修正。
        // 必须定义在面板 DOM 构造之前：面板说明里的休整与冷却时长也要用它格式化。
        const fmtSeconds = value => {
            const seconds = Math.max(0, Math.round(Number(value) || 0));
            if (seconds < 60) return `${seconds} 秒`;
            const minutes = Math.floor(seconds / 60);
            const rest = seconds % 60;
            return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
        };

        // 面板先挂上去，再开始扫冷库。候选随时可能增加，列表按 candidates 实时重建
        // （一次 DocumentFragment，几千行也就几十毫秒）。
        const mask = document.createElement('div');
        mask.className = 'bvh-cover-fill-mask';
        const panel = document.createElement('div');
        panel.className = 'bvh-cover-fill-panel';
        panel.innerHTML = `
            <div class="bvh-cover-fill-head">
                <span>补齐封面</span>
                <button type="button" data-close aria-label="关闭">✕</button>
            </div>
            <p class="bvh-cover-fill-note" data-note></p>
            <div class="bvh-cover-fill-actions">
                <button type="button" data-all disabled>全选</button>
                <button type="button" data-none disabled>全不选</button>
                <span class="bvh-cover-fill-picked" data-picked></span>
                <button type="button" data-start disabled>开始补齐</button>
                <button type="button" data-stop hidden>停止</button>
            </div>
            <div class="bvh-cover-fill-progress" data-progress hidden></div>
            <ul class="bvh-cover-fill-list" data-list></ul>
        `;

        const listDom = panel.querySelector('[data-list]');
        const noteDom = panel.querySelector('[data-note]');
        const pickedLabel = panel.querySelector('[data-picked]');
        const progressDom = panel.querySelector('[data-progress]');
        const actionsDom = panel.querySelector('.bvh-cover-fill-actions');
        const startBtn = panel.querySelector('[data-start]');
        const stopBtn = panel.querySelector('[data-stop]');
        const allBtn = panel.querySelector('[data-all]');
        const noneBtn = panel.querySelector('[data-none]');

        // 用户手动取消的键要记住：扫描还在往列表里加东西时，新条目默认选中，
        // 但不能把他已经取消的那些又勾回去。
        const picked = new Set();
        const userUnpicked = new Set();
        let scanning = true;
        let closed = false;
        let coldCount = 0;
        let rowTick = 0;
        const missDays = Math.max(1, Number(CONFIG.COVER_MISS_TTL_DAYS) || 30);

        const syncPicked = () => {
            if (pickedLabel) pickedLabel.textContent = `已选 ${picked.size} / ${candidates.size}`;
        };

        const setActionsEnabled = enabled => {
            [allBtn, noneBtn, startBtn].forEach(el => { if (el) el.disabled = !enabled; });
        };

        const renderNote = () => {
            if (scanning) {
                // 扫描中只写一句进度，别用长段落占地方：这一步本来就是最慢的一段。
                noteDom.innerHTML = `正在收集候选：已找到 <b>${candidates.size}</b> 条缺封面`
                    + `${databases.length ? `，冷库已读 <b>${coldScanned}</b> 行` : ''}…`;
                return;
            }
            noteDom.innerHTML = `共 <b>${candidates.size}</b> 条缺封面${coldCount ? `，冷库 <b>${coldCount}</b> 条` : ''}`
                + `${databases.length ? `（扫 ${databases.length} 个库、${coldScanned} 行）` : ''}。取消勾选即跳过，已补到的不再列出`
                + `${missSkipped ? `；另有 <b>${missSkipped}</b> 条<b>确认无封面</b>，${missDays} 天内不再请求，要重试点「重扫」` : ''}。`
                + `<br>并发 <b>${Math.max(1, Math.min(24, Number(CONFIG.COVER_BATCH_CONCURRENCY) || 1))}</b>、间隔 <b>${Math.max(0, Number(CONFIG.COVER_BATCH_INTERVAL) || 0)}</b>ms，每 <b>${Math.max(0, Number(CONFIG.COVER_BATCH_CHUNK) || 0)}</b> 条休整 <b>${fmtSeconds(Number(CONFIG.COVER_BATCH_REST) || 0)}</b>；连续失败先冷却 <b>${fmtSeconds(Number(CONFIG.COVER_BATCH_COOL) || 0)}</b> / <b>${fmtSeconds((Number(CONFIG.COVER_BATCH_COOL) || 0) * 2)}</b> / <b>${fmtSeconds((Number(CONFIG.COVER_BATCH_COOL) || 0) * 4)}</b>，三次仍被拒才停；配额按账号<b>累计请求量</b>算，撞墙就停一会儿再「再补一次」。`
                + `${indexReady ? '' : ' 热层索引未就绪，本次只列冷库记录。'}`
                + `${coldNotes.length ? ` 冷库提示：${coldNotes.join('；')}。` : ''}`;
        };

        // 重画整张列表。补齐期间不会调用它（那时列表是静态的，只逐条划掉），
        // 所以不会把 is-done 状态冲掉。
        const renderList = () => {
            coldCount = 0;
            const rows = [...candidates.values()].sort((a, b) => b.lastTs - a.lastTs);
            const fragment = document.createDocumentFragment();
            rows.forEach(entry => {
                if (entry.cold) coldCount += 1;
                if (!userUnpicked.has(entry.key)) picked.add(entry.key);
                const li = document.createElement('li');
                const label = document.createElement('label');
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.checked = picked.has(entry.key);
                box.value = entry.key;
                box.addEventListener('change', () => {
                    if (box.checked) { picked.add(entry.key); userUnpicked.delete(entry.key); }
                    else { picked.delete(entry.key); userUnpicked.add(entry.key); }
                    syncPicked();
                });
                const keySpan = document.createElement('span');
                keySpan.className = 'bvh-cover-fill-key';
                keySpan.textContent = entry.key;
                const titleSpan = document.createElement('span');
                titleSpan.className = 'bvh-cover-fill-title';
                titleSpan.textContent = entry.title;
                // 冷库归档的记录热层里已经没有副本，补的时候要走数据库那条写入路径，
                // 标出来让用户知道为什么这条不在列表里见过。
                if (entry.cold) {
                    const flag = document.createElement('span');
                    flag.className = 'bvh-cover-fill-cold';
                    flag.textContent = '冷库';
                    label.append(box, keySpan, flag, titleSpan);
                } else {
                    label.append(box, keySpan, titleSpan);
                }
                li.appendChild(label);
                fragment.appendChild(li);
            });
            listDom.textContent = '';
            listDom.appendChild(fragment);
            syncPicked();
            renderNote();
        };

        mask.appendChild(panel);
        document.body.appendChild(mask);
        // 热层候选是内存遍历，先立刻画出来，用户点完就已经看到东西了。
        renderList();

        // 关面板：任务在跑时不许关。关掉就没有「停止」按钮了，
        // 后台还在写库、用户却以为已经停了，这是最容易出问题的一条路。
        const close = () => {
            if (CoverService.isBusy()) {
                alert('正在补齐封面，先点「停止」再关闭。');
                return;
            }
            closed = true;
            mask.remove();
        };
        panel.querySelector('[data-close]')?.addEventListener('click', close);
        mask.addEventListener('click', event => { if (event.target === mask) close(); });

        // 任务期间把面板与设置窗口一起按下：面板里只留「停止」可点，
        // 设置窗口整体不可交互（见样式 [族 D · 封面补齐面板] 的 .bvh-cover-busy）。
        const setLocked = locked => {
            const controls = [panel.querySelector('[data-all]'), panel.querySelector('[data-none]'),
                panel.querySelector('[data-rescan]'), panel.querySelector('[data-close]'), startBtn];
            controls.forEach(el => { if (el) el.disabled = !!locked; });
            listDom.querySelectorAll('input[type="checkbox"]').forEach(box => {
                if (locked) box.disabled = true;
                // 已经补到的条目保持禁用，解锁时不要把它重新打开。
                else if (!box.closest('li')?.classList.contains('is-done')) box.disabled = false;
            });
            if (overlay && overlay.classList) overlay.classList.toggle('bvh-cover-busy', !!locked);
        };
        // 重扫：先放掉「确认无封面」的记忆，再重新走一遍候选枚举。
        // 这条出口是必要的 —— 稿件重新公开后封面会变回可取，没有它那些条目就永远补不上。
        // 但它会把一份有用的负缓存清空，代价是真实的请求量，所以必须让用户看清代价再决定：
        // 一次说明代价、一次确认动作，两道都过才执行。
        // 这个按钮要等扫描完、missSkipped 定下来才出现，所以单独建元素再插进操作栏。
        const handleRescan = () => {
            if (CoverService.isBusy()) { alert('正在补齐封面，先点「停止」再重扫。'); return; }
            if (scanning) { alert('还在扫描候选，等它扫完再重扫。'); return; }
            const had = CoverService.missCount();
            if (!had) { alert('现在没有「确认无封面」的记录，不需要重扫。'); return; }
            const warning = `重扫会把 ${had} 条「确认没有封面」的记录全部作废，让它们重新进入候选。\n\n`
                + `会有这些后果：\n`
                + `· 这 ${had} 条会重新请求一次接口。账号配额按累计请求量算，多出来的请求会直接挤占本轮能补的名额；\n`
                + `· 它们大多是已经删掉、设为私密、或接口本来就不返回封面的稿件（番剧与直播也是），大概率白跑；\n`
                + `· 请求量上去了，更容易更早撞上 412 限流，冷却与休整也会跟着变多；\n`
                + `· 重扫只是重新列一遍候选，不会自动开始补齐 —— 之后要你自己勾选再点「开始补齐」。\n\n`
                + `只在确认某些稿件重新公开、值得再试一次的时候用。继续吗？`;
            if (!confirm(warning)) return;
            if (!confirm(`二次确认：现在清掉这 ${had} 条记忆并重新扫描？\n记忆一旦清除不会自动恢复（除非那些条目再次被确认没有封面）。`)) return;
            CoverService.clearMiss();
            CoverService.resetFailures();
            close();
            openCoverFillPanel(overlay);
        };
        allBtn?.addEventListener('click', () => {
            picked.clear();
            userUnpicked.clear();
            candidates.forEach(entry => picked.add(entry.key));
            listDom.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = true; });
            syncPicked();
        });
        noneBtn?.addEventListener('click', () => {
            picked.clear();
            candidates.forEach(entry => userUnpicked.add(entry.key));
            listDom.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = false; });
            syncPicked();
        });
        stopBtn?.addEventListener('click', () => { CoverService.abort(); });

        startBtn?.addEventListener('click', async () => {
            const keys = [...picked];
            if (!keys.length) { alert('一条都没选，没法补。'); return; }
            // 已有任务在跑就不再开新的一批；正常路径下面板已经锁住了，这里是兜底。
            if (CoverService.isBusy()) { alert('上一批还没结束，先点「停止」。'); return; }
            const width = Math.max(1, Math.min(24, Number(CONFIG.COVER_BATCH_CONCURRENCY) || 1));
            const gap = Math.max(0, Number(CONFIG.COVER_BATCH_INTERVAL) || 0);
            const estimatedSeconds = keys.length * (gap + 220) / width / 1000;
            const startedAt = Date.now();
            setLocked(true);
            startBtn.disabled = true;
            startBtn.textContent = '补齐中…';
            stopBtn.hidden = false;
            progressDom.hidden = false;
            progressDom.textContent = `0 / ${keys.length} · 预计 ${fmtSeconds(estimatedSeconds)}`
                + `（并发 ${width}、间隔 ${gap}ms，可随时停止；补齐期间设置窗口已锁定，改配置请先停）`;
            const result = await CoverService.fillMany(keys, {
                coldIdsOf: key => [...(candidates.get(key)?.coldIds || [])],
                onProgress: ({ done, total, filled, failed, stopped, stopReason, coolingSeconds, coolingAttempt, resting, reasons, pageIndex, pageTotal }) => {
                    if (!done) return; // 首帧已经写过预计耗时，别被 0/总数 覆盖掉
                    const elapsed = (Date.now() - startedAt) / 1000;
                    const eta = elapsed > 0 && done > 0 ? elapsed / done * (total - done) : estimatedSeconds;
                    const why = Array.isArray(reasons) && reasons.length ? ` · 最近原因：${reasons.join('、')}` : '';
                    // 冷却与休整要写明「在等什么、等多久」，不然看起来和卡死一样。
                    const phase = coolingSeconds
                        ? ` · 被限流，冷却中 剩 ${fmtSeconds(coolingSeconds)}（第 ${coolingAttempt} 次，冷却后自动继续）`
                        : resting ? ' · 分段休整中' : '';
                    // 分页推进：一段一段走，页号要显示出来，用户才知道它还在动。
                    const pageText = pageTotal > 1 ? ` · 第 ${pageIndex}/${pageTotal} 页` : '';
                    progressDom.textContent = `${done} / ${total} · 成功 ${filled} · 失败 ${failed}`
                        + ` · 已用 ${fmtSeconds(elapsed)} · 剩余约 ${fmtSeconds(eta)}`
                        + pageText
                        + phase
                        + (stopped && stopReason === 'throttled' ? ' · 已停止：冷却后仍被限流，过一段时间再点「再补一次」' : '')
                        + why;
                }
            });
            setLocked(false);
            startBtn.disabled = false;
            startBtn.textContent = result.stopReason === 'busy' ? '开始补齐' : '再补一次';
            stopBtn.hidden = true;
            if (result.stopReason === 'busy') {
                progressDom.textContent = '上一批还在跑，本次没有启动。等它结束再点。';
                return;
            }
            progressDom.textContent = `完成：成功 ${result.filled} 条，失败 ${result.failed} 条，共 ${result.total} 条。`
                + (result.cooled ? `期间被限流冷却 ${result.cooled} 次。` : '')
                + (result.stopped && result.stopReason === 'throttled'
                    ? '中途因持续被限流停止：已补的都已写入，剩下的过一段时间再点「再补一次」即可，不会重复请求已完成的条目。'
                    : '')
                + (Array.isArray(result.reasons) && result.reasons.length ? ` 最近原因：${result.reasons.join('、')}` : '');
            try { refreshOpenHistoryLists(); } catch (_) { /* 列表没打开时忽略 */ }
            // 已经补到的条目当场划掉；索引可能还没刷新，所以以本次写入成功的键为准。
            const doneKeys = new Set(Array.isArray(result.filledKeys) ? result.filledKeys : []);
            listDom.querySelectorAll('li').forEach(li => {
                const box = li.querySelector('input[type="checkbox"]');
                const key = box?.value;
                if (key && doneKeys.has(key)) {
                    box.checked = false;
                    box.disabled = true;
                    li.classList.add('is-done');
                    picked.delete(key);
                }
            });
            syncPicked();
        });

        // ── 冷库扫描：所有交互绑定好之后才开始读库 ──
        // 顺序很重要：先挂面板、先绑按钮，再 await 扫库。反过来的话，扫描那几秒里
        // 面板上的按钮还没接事件，看起来就是"卡住不动"。
        coverFillOpening = true;
        try {
            try {
                databases = (ColdArchiveStore && typeof ColdArchiveStore.list === 'function')
                    ? ColdArchiveStore.list().filter(meta => meta && !meta.unavailable)
                    : [];
            } catch (_) {
                databases = [];
            }
            for (const meta of databases) {
                if (closed) break;
                if (noteDom) noteDom.innerHTML = `正在读取冷库「${meta.name || meta.id}」：先把这个库逐行过一遍…`;
                const result = await ColdArchiveStore.scanRecords(meta.id, {
                    onRow: row => {
                        const data = row?.data;
                        const key = String(row?.key || data?.key || '').trim();
                        // 容器与扁平记录的封面字段都叫 pic；已经有图的不用再列。
                        if (!key || !data || data.pic) return;
                        const entry = pick(key, data.title, data.lastTs);
                        if (!entry) return;
                        entry.coldIds.add(meta.id);
                        entry.cold = true;
                        // 大库中途也要让用户看到条目在长，否则一行不动更容易被当成卡死。
                        rowTick += 1;
                        if (rowTick % 2000 === 0 && !closed) renderList();
                    }
                });
                coldScanned += Number(result?.scanned) || 0;
                if (result?.stopped === 'timeout' || result?.stopped === 'limit') {
                    coldNotes.push(`「${meta.name || meta.id}」只扫了 ${result.scanned} 条就${result.stopped === 'timeout' ? '超时' : '达到上限'}，可能仍有未列出的记录，稍后可再点一次`);
                }
                if (!closed) renderList();
            }
        } finally {
            scanning = false;
            coverFillOpening = false;
            restoreButton();
            if (!closed) {
                renderList();
                setActionsEnabled(candidates.size > 0);
                if (missSkipped) {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.dataset.rescan = '';
                    btn.textContent = `重扫（含 ${missSkipped} 条已跳过）`;
                    btn.title = '清除「确认无封面」的记忆，重新扫描一次';
                    btn.addEventListener('click', handleRescan);
                    actionsDom?.insertBefore(btn, noneBtn ? noneBtn.nextSibling : null);
                }
                if (!candidates.size) {
                    if (noteDom) {
                        noteDom.innerHTML = `没有需要补齐的记录${CoverService.missCount() ? `；另有 <b>${CoverService.missCount()}</b> 条<b>确认无封面</b>，${missDays} 天内不再请求` : ''}。`;
                    }
                }
            }
        }
    }

    // 补齐平台元数据面板（2.1）。
    // 候选取自热层索引中缺少标签或分区号的 BV 键，执行顺序先标签、后分区：
    // 标签是内容域判定的第一级证据（发布者逐条标注），分区只作兜底，先拿价值更高的那一份。
    // 不列逐条勾选清单：两项都是平台给出的事实，没有取舍空间，只报进度与结果。
    // 已归档条目只要热层副本还在，写入时由对应服务同步冷库副本，避免两处不一致。
    let enrichFillOpening = false;
    async function openEnrichFillPanel(overlay = null) {
        if (enrichFillOpening) return;
        if (TagService.isBusy() || RegionService.isBusy()) {
            alert('上一批补齐还没结束，请等它跑完，或先回到面板点「停止」。');
            return;
        }
        enrichFillOpening = true;
        const button = overlay?.querySelector ? overlay.querySelector('[data-enrich-fill]') : null;
        const restoreButton = () => { if (button) { button.disabled = false; button.textContent = '补齐标签与分区…'; } };
        if (button) { button.disabled = true; button.textContent = '正在收集…'; }
        // 进面板等于"这次想再试一次"：上一轮被限流中止的条目放回候选；
        // 已确认取不到的（稿件已删、不可见）留在负缓存，不再请求。
        TagService.resetFailures('throttled');
        RegionService.resetFailures('throttled');

        try {
            const index = HistoryViewIndex._index;
            const indexReady = !!(index && HistoryViewIndex._ready);
            const itemsByKey = indexReady ? (index.itemsByKey || {}) : {};
            const coldIdsOf = new Map();
            const tagKeys = [];
            const regionKeys = [];
            for (const key of Object.keys(itemsByKey)) {
                const item = itemsByKey[key];
                if (!item || !RegionService.endpointOf(key)) continue;
                const ids = (item._coldDatabaseIds || (item._coldDatabaseId ? [item._coldDatabaseId] : [])).filter(Boolean);
                if (ids.length) coldIdsOf.set(key, ids);
                if (!(Array.isArray(item.mediaTags) && item.mediaTags.length) && !TagService.isKnownMiss(key)) tagKeys.push(key);
                if (!(Number(item.mediaTid) > 0) && !RegionService.isKnownMiss(key)) regionKeys.push(key);
            }
            const missTags = TagService.missCount();
            const missRegions = RegionService.missCount();

            const mask = document.createElement('div');
            mask.className = 'bvh-cover-fill-mask';
            const panel = document.createElement('div');
            panel.className = 'bvh-cover-fill-panel';
            panel.innerHTML = `
                <div class="bvh-cover-fill-head">
                    <span>补齐标签与分区</span>
                    <button type="button" data-close aria-label="关闭">✕</button>
                </div>
                <p class="bvh-cover-fill-note" data-note></p>
                <div class="bvh-cover-fill-actions">
                    <button type="button" data-start disabled>开始补齐</button>
                    <button type="button" data-stop hidden>停止</button>
                </div>
                <div class="bvh-cover-fill-progress" data-progress hidden></div>
            `;
            const noteDom = panel.querySelector('[data-note]');
            const progressDom = panel.querySelector('[data-progress]');
            const startBtn = panel.querySelector('[data-start]');
            const stopBtn = panel.querySelector('[data-stop]');
            const close = () => {
                if (TagService.isBusy() || RegionService.isBusy()) {
                    const ok = confirm('补齐还在进行，关闭面板会中止这一批。确定关闭吗？');
                    if (!ok) return;
                    TagService.abort();
                    RegionService.abort();
                }
                mask.remove();
                restoreButton();
            };
            panel.querySelector('[data-close]').addEventListener('click', close);
            mask.addEventListener('click', event => { if (event.target === mask) close(); });
            mask.appendChild(panel);
            document.body.appendChild(mask);

            const fmtSeconds = value => {
                const seconds = Math.max(0, Math.round(Number(value) || 0));
                if (seconds < 60) return `${seconds} 秒`;
                const minutes = Math.floor(seconds / 60);
                const rest = seconds % 60;
                return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
            };

            if (!tagKeys.length && !regionKeys.length) {
                noteDom.innerHTML = `没有缺少元数据的记录`
                    + `${missTags ? `；另有 <b>${missTags}</b> 条已确认取不到标签` : ''}`
                    + `${missRegions ? `；<b>${missRegions}</b> 条已确认取不到分区` : ''}`
                    + `。这类条目对应稿件删除或不可见，负缓存到期前不再请求。`
                    + `${indexReady ? '' : '热层索引未就绪，刷新历史页后重试。'}`;
                return;
            }

            noteDom.innerHTML = `缺少标签 <b>${tagKeys.length}</b> 条、缺少分区号 <b>${regionKeys.length}</b> 条`
                + `${missTags || missRegions ? `；已确认取不到：标签 <b>${missTags}</b>、分区 <b>${missRegions}</b>` : ''}。`
                + `先取标签、再取分区。标签并发 <b>${Math.max(1, Math.min(8, Number(CONFIG.TAG_BATCH_CONCURRENCY) || 6))}</b>、间隔 <b>${Math.max(0, Number(CONFIG.TAG_BATCH_INTERVAL) || 0)}</b>ms，`
                + `分区并发 <b>${Math.max(1, Math.min(16, Number(CONFIG.REGION_BATCH_CONCURRENCY) || 8))}</b>、间隔 <b>${Math.max(0, Number(CONFIG.REGION_BATCH_INTERVAL) || 0)}</b>ms；`
                + `连续失败先冷却 ${fmtSeconds(Number(CONFIG.TAG_BATCH_COOL) || 0)} 后放回重试，三次仍被拒才停。`
                + `标签与分区都不会变动，取得一次后长期有效。`;
            startBtn.disabled = false;

            startBtn.addEventListener('click', async () => {
                startBtn.disabled = true;
                startBtn.hidden = true;
                stopBtn.hidden = false;
                stopBtn.disabled = false;
                progressDom.hidden = false;
                const render = (stage, info) => {
                    const pages = info.pageTotal > 1 ? `（第 ${info.pageIndex}/${info.pageTotal} 页）` : '';
                    let head = `${stage}：已处理 ${info.done} / ${info.total}，成功 ${info.filled}，失败 ${info.failed}${pages}`;
                    if (info.coolingSeconds) head += `；被限流，冷却 ${info.coolingSeconds} 秒后重试（第 ${info.coolingAttempt} 次）`;
                    else if (info.resting) head += '；分段休整中';
                    else if (info.stopped) head += `；已中止${info.stopReason === 'throttled' ? '（连续失败触发冷却）' : ''}`;
                    const last = info.reasons && info.reasons.length ? info.reasons[info.reasons.length - 1] : '';
                    progressDom.textContent = `${head}${last ? `；最近错误：${last}` : ''}`;
                };
                const runStage = async (label, service, keys) => {
                    if (!keys.length) return { filled: 0, stopped: false };
                    return service.fillMany(keys, { onProgress: info => render(label, info), coldIdsOf: key => coldIdsOf.get(key) || [] });
                };
                try {
                    const tagResult = await runStage('标签', TagService, tagKeys);
                    if (!tagResult.stopped) await runStage('分区', RegionService, regionKeys);
                    if (tagResult.filled) {
                        try { HistoryViewIndex.refresh?.(); } catch (_) { /* 索引刷新失败不影响已写入的数据 */ }
                    }
                } finally {
                    stopBtn.hidden = true;
                    startBtn.hidden = false;
                    startBtn.disabled = false;
                    startBtn.textContent = '再补一次';
                    restoreButton();
                }
            });
            stopBtn.addEventListener('click', () => {
                TagService.abort();
                RegionService.abort();
                stopBtn.disabled = true;
            });
        } finally {
            enrichFillOpening = false;
            if (!TagService.isBusy() && !RegionService.isBusy()) restoreButton();
        }
    }

    // 启动时检查本地记录格式，只在归一化结果确有变化时写回。
    // 【模块 M35 · 运维层：批量规范化本地记录】
    // 遍历现有本地记录并使用统一规范化规则修整旧字段、快照结构和容器/分集形态。
    // 该过程服务于兼容性维护，不能把索引缓存当作原始记录来源。
