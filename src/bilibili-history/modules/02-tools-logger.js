    const TimeTool = {
        now: () => Date.now(),
        // 把时间戳格式化为本地日期和时间，非法时间返回空字符串。
        formatTimestamp(ts) {
            const d = new Date(ts);
            if (!Number.isFinite(d.getTime())) return '';
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        },
        // 解析 B 站历史卡片上的相对时间或日期文本，返回时间戳及有效性标记。
        parseWatchTime(text, nowTs = Date.now()) {
            if (!text) return { ts: 0, text: '', valid: false };
            const raw = String(text).trim().replace(/\s+/g, ' ');
            const now = new Date(nowTs);
            let m;
            let d = new Date(nowTs);

            if ((m = raw.match(/^(今天|昨日|昨天|前天)\s*(\d{1,2}):(\d{1,2})$/))) {
                if (Number(m[2]) > 23 || Number(m[3]) > 59) return { ts: 0, text: raw, valid: false };
                const dayOffset = m[1] === '前天' ? 2 : (m[1] === '昨天' || m[1] === '昨日' ? 1 : 0);
                d.setDate(d.getDate() - dayOffset);
                d.setHours(Number(m[2]), Number(m[3]), 0, 0);
                return { ts: d.getTime(), text: raw, valid: Number.isFinite(d.getTime()) };
            }

            if ((m = raw.match(/^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{1,2})$/))) {
                if (Number(m[1]) < 1 || Number(m[1]) > 12 || Number(m[2]) < 1 || Number(m[2]) > 31 || Number(m[3]) > 23 || Number(m[4]) > 59) {
                    return { ts: 0, text: raw, valid: false };
                }
                d = new Date(now.getFullYear(), Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), 0, 0);
                if (d.getMonth() !== Number(m[1]) - 1 || d.getDate() !== Number(m[2])) return { ts: 0, text: raw, valid: false };
                if (d.getTime() > nowTs) d.setFullYear(d.getFullYear() - 1);
                return { ts: d.getTime(), text: raw, valid: Number.isFinite(d.getTime()) };
            }

            if ((m = raw.match(/^(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?\s*(\d{1,2}):(\d{1,2})$/))) {
                if (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31 || Number(m[4]) > 23 || Number(m[5]) > 59) {
                    return { ts: 0, text: raw, valid: false };
                }
                d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
                const valid = Number.isFinite(d.getTime())
                && d.getFullYear() === Number(m[1])
                && d.getMonth() === Number(m[2]) - 1
                && d.getDate() === Number(m[3]);
                return { ts: valid ? d.getTime() : 0, text: raw, valid };
            }

            return { ts: 0, text: raw, valid: false };
        }
    };

    // ── 存储体积工具：估算 GM 存储占用（结果缓存 1.5 秒，避免频繁全量序列化） ──
    // 【模块 M05 · 工具层：油猴存储用量统计】
    // 汇总 GM 存储中的键和值，估算当前占用空间和记录条数，并提供界面展示所需的单位格式。
    // 统计结果带短时缓存，避免搜索、列表刷新等高频操作反复序列化全部数据。
    const ByteTool = {
        _cache: { ts: 0, size: 0, recordCount: 0 },
        _indexBytes: 0,
        // 索引体积由写入时实测并落地，读取端不再为量它去反序列化那个几 MB 的巨键。
        setIndexBytes(bytes) {
            const value = Math.max(0, Number(bytes) || 0);
            if (!value) return;
            this._indexBytes = value;
            try { GM_setValue(STORAGE_INDEX_BYTES_KEY, value); } catch (_) { /* 体积登记失败不影响主流程 */ }
        },
        indexBytes() {
            if (this._indexBytes) return this._indexBytes;
            try {
                const stored = Number(GM_getValue(STORAGE_INDEX_BYTES_KEY, 0)) || 0;
                this._indexBytes = stored;
                return stored;
            } catch (_) { return 0; }
        },
        // 按字节、KB、MB 选择合适单位，供存储信息展示。
        format(bytes) {
            if (bytes < 1024) return bytes + ' B';
            if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
            return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
        },
        // 遍历油猴存储并估算占用体积。
        // force=false 时直接复用上次结果：这份统计要序列化全部 GM 数据，播放中每存一次进度
        // 都会走到这里，同步全量扫描会把播放卡住；真实校准交给 refreshStorageSize 在空闲时做。
        calcStorageSize(force = false) {
            const now = Date.now();
            if (!force && this._cache.ts) return this._cache.size;
            const keys = GM_listValues();
            let totalStr = '';
            let recordCount = 0;
            let indexBytes = this.indexBytes();
            if (!indexBytes && keys.includes(HISTORY_VIEW_INDEX_KEY)) {
                // 升级后还没有登记值，先量一次并登记，后续统计直接复用。
                try {
                    indexBytes = new Blob([JSON.stringify(GM_getValue(HISTORY_VIEW_INDEX_KEY))]).size;
                    this.setIndexBytes(indexBytes);
                } catch (_) { indexBytes = 0; }
            }
            keys.forEach(k => {
                // 诊断类键不计入占用：日志和备份确认信息不应影响容量判断与清理提示。
                if (ErrorLog.EXCLUDED_FROM_SIZE.includes(k)) return;
                if (RecordKey.isRecordKey(k)) recordCount++;
                // 索引是单个几 MB 的巨键，它的体积由写入时实测登记，这里直接取，不再反序列化。
                if (k === HISTORY_VIEW_INDEX_KEY) return;
                totalStr += k + JSON.stringify(GM_getValue(k));
            });
            const size = new Blob([totalStr]).size + indexBytes;
            this._cache = { ts: now, size, recordCount };
            return size;
        },
        // 空闲时校准真实占用；不占用交互路径，结果写回缓存供同步读取。
        refreshStorageSize() {
            const run = () => { try { this.calcStorageSize(true); } catch (_) { /* 校准失败保留旧值 */ } };
            if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
                window.requestIdleCallback(run, { timeout: 3000 });
                return;
            }
            setTimeout(run, 200);
        },
        // 汇总当前已用空间和剩余空间，并提供格式化后的显示值。
        getStorageInfo() {
            const used = this.calcStorageSize();
            return {
                used,
                free: Math.max(0, CONFIG.STORAGE_MAX_BYTE - used),
                usedStr: this.format(used),
                freeStr: this.format(Math.max(0, CONFIG.STORAGE_MAX_BYTE - used)),
                recordCount: this._cache.recordCount
            };
        },
        // 冷库记录数：冷库存放在 IndexedDB，不占油猴存储容量，也不参与"已用"统计，
        // 因此上面 recordCount 只是热层条数，不能当总条数展示。
        // 这里取各库维护在目录里的 count 之和，零 IO；同一记录归档到多个库时会重复计数，
        // 只作规模参考，不用于精确对账。
        coldRecordCount() {
            try {
                const list = ColdArchiveStore.list();
                return list.reduce((sum, meta) => sum + (Number(meta && meta.count) || 0), 0);
            } catch (_) { return 0; }
        },
        // 统一存储摘要文案：容量只代表热层，条数分热层与冷库两段，避免把热层条数误读成总数。
        storageSummary(info = this.getStorageInfo()) {
            const cold = this.coldRecordCount();
            return `存储：已用 ${info.usedStr} / 剩余 ${info.freeStr}（上限 ${this.format(CONFIG.STORAGE_MAX_BYTE)}） · 热层 ${info.recordCount} 条 · 冷库 ${cold} 条`;
        }
    };

    // ── 诊断：错误码与运行日志 ──
    // 【模块 M05b · 工具层：错误码与运行日志】
    // 所有面向用户的失败都从这里上报：给出可识别的错误码、写一条运行日志、返回可直接展示的文本。
    // 日志只保留最近 MAX 条，并且不计入存储占用（见 ByteTool.calcStorageSize 的排除列表）。
    // 约定：错误码按域分段，E1 导入、E2 备份导出、E3 存储、E4 冷库、E5 维护；新增错误先在此登记再使用。
    const ERR = {
        // E1xxx 导入
        E1001: '文件内容不是有效 JSON',
        E1002: '备份顶层不是对象',
        E1003: '备份里没有可识别的记录',
        E1101: '记录字段无法识别',
        E1102: '分集归属无法确定',
        E1201: '合集身份冲突',
        E1202: '合集写入后回读不一致',
        E1203: '记录写入提交校验失败',
        // E2xxx 备份与导出
        E2001: '只能在 B 站历史页执行',
        E2002: 'DB 主存库不可用，无法生成完整备份',
        E2003: '已取消保存，未登记为备份',
        E2004: '保存未确认，不登记为备份',
        E2005: '浏览器拒绝写入文件',
        E2006: '备份生成失败，未生成文件',
        E2007: '等待下载结果超时，无法确认是否保存',
        E2008: 'GM_download 下载失败',
        E2009: '下载请求被浏览器拦截',
        E2010: '写入默认保存目录失败',
        E2011: '当前浏览器不支持选择保存目录',
        E2012: '默认保存目录没有写入权限',
        // E3xxx 存储
        E3001: '存储占用接近上限',
        E3002: '存储写入校验失败',
        E3003: '冷库失联',
        E3004: '数据库版本不兼容',
        E3005: '存储写入失败',
        // E4xxx 冷库与归档
        E4001: '没有可用冷库',
        E4002: '归档中断',
        E4003: '移除旧库登记失败',
        // E5xxx 维护工具
        E5001: '结构迁移未完成',
        E5002: '单集归并失败',
        E5003: '分集身份修复失败',
        E5004: '开发者模式写回失败',
        // E6xxx 采集
        E6001: '同步官方历史失败',
        E6002: '同步官方历史单条失败',
        E6003: '播放记录写入失败',
    };

    const ErrorLog = {
        MAX: 50,
        // 排除在存储占用统计之外的键：诊断数据不应影响容量判断。
        EXCLUDED_FROM_SIZE: [ERROR_LOG_KEY, BACKUP_CONFIRM_KEY, DEV_MODE_KEY, DEV_EDIT_BACKUP_KEY],
        read() {
            try {
                const raw = GM_getValue(ERROR_LOG_KEY, []);
                return Array.isArray(raw) ? raw.filter(item => item && typeof item === 'object') : [];
            } catch (_) { return []; }
        },
        write(list) {
            try { GM_setValue(ERROR_LOG_KEY, list.slice(-this.MAX)); } catch (_) { /* 日志写不进去不能影响主流程 */ }
        },
        clear() { this.write([]); },
        // 上报一次失败。code 必须是 ERR 里的键；detail 具体到哪条记录/哪个文件；
        // silent=true 表示只进日志不弹窗（用于被吞掉的内部降级路径）。
        report(code, detail = '', { where = '', silent = false } = {}) {
            const label = ERR[code] || '未归类错误';
            const text = `[${code}] ${label}${detail ? `：${detail}` : ''}`;
            const entry = { ts: Date.now(), code, label, detail: String(detail || ''), where: String(where || '') };
            try { console.error(`[BVH ${code}] ${label}`, detail || '', where || ''); } catch (_) { /* 控制台不可用时忽略 */ }
            const list = this.read();
            list.push(entry);
            this.write(list);
            return silent ? '' : text;
        },
        // 把一组日志按错误码归类，供界面显示“E1201 ×2”这类摘要。
        summarize(entries = null) {
            const items = Array.isArray(entries) ? entries : this.read();
            const map = new Map();
            items.forEach(item => {
                const code = item?.code || 'UNKNOWN';
                const bucket = map.get(code) || {
                    code,
                    label: item?.label || ERR[code] || '未归类错误',
                    count: 0,
                    first: item?.detail || '',
                    where: item?.where || ''
                };
                bucket.count++;
                if (!bucket.first && item?.detail) bucket.first = item.detail;
                map.set(code, bucket);
            });
            return [...map.values()].sort((a, b) => b.count - a.count);
        }
    };

    // 简写入口：业务代码只关心“报哪个码 + 具体细节”，不需要自己拼文案。
    function reportError(code, detail, options) { return ErrorLog.report(code, detail, options); }

    // 同步变更明细（新增 + 更新）的临时存储：只写 sessionStorage，不落油猴存储。
    // 页面一刷新就消失；每次同步覆盖上一次，因此永远只反映“最近这一次同步”。
    const SyncChangeTrace = {
        read() {
            try {
                const raw = sessionStorage.getItem(SYNC_UPDATES_TEMP_KEY);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                if (!parsed || !Array.isArray(parsed.items)) return null;
                return parsed;
            } catch (_) { return null; }
        },
        write(payload) {
            try {
                const source = Array.isArray(payload?.items) ? payload.items : [];
                sessionStorage.setItem(SYNC_UPDATES_TEMP_KEY, JSON.stringify({
                    at: TimeTool.now(),
                    scanned: Number(payload?.scanned) || 0,
                    added: Number(payload?.added) || 0,
                    updated: Number(payload?.updated) || 0,
                    totalItems: source.length,
                    items: source.slice(-SYNC_UPDATES_TEMP_LIMIT)
                }));
                return true;
            } catch (_) { return false; }
        },
        clear() { try { sessionStorage.removeItem(SYNC_UPDATES_TEMP_KEY); } catch (_) { /* 忽略 */ } }
    };

    // 开发者模式：默认关闭。开启需要设置页三步确认；开启后右键记录才能“写回原始数据”。
    const DevMode = {
        isOn() {
            try { return GM_getValue(DEV_MODE_KEY, false) === true; } catch (_) { return false; }
        },
        set(on) {
            try { GM_setValue(DEV_MODE_KEY, on === true); } catch (_) { /* 忽略 */ }
            return this.isOn();
        },
        // 写回前把原值压进环形留档，撤销时按这条还原；只留最近 DEV_EDIT_BACKUP_LIMIT 条。
        pushBackup(entry) {
            try {
                const ring = Array.isArray(GM_getValue(DEV_EDIT_BACKUP_KEY, [])) ? GM_getValue(DEV_EDIT_BACKUP_KEY, []) : [];
                ring.push({ at: TimeTool.now(), ...entry });
                GM_setValue(DEV_EDIT_BACKUP_KEY, ring.slice(-DEV_EDIT_BACKUP_LIMIT));
                return true;
            } catch (_) { return false; }
        },
        lastBackup() {
            try {
                const ring = Array.isArray(GM_getValue(DEV_EDIT_BACKUP_KEY, [])) ? GM_getValue(DEV_EDIT_BACKUP_KEY, []) : [];
                return ring.length ? ring[ring.length - 1] : null;
            } catch (_) { return null; }
        },
        popBackup() {
            try {
                const ring = Array.isArray(GM_getValue(DEV_EDIT_BACKUP_KEY, [])) ? GM_getValue(DEV_EDIT_BACKUP_KEY, []) : [];
                const last = ring.length ? ring[ring.length - 1] : null;
                GM_setValue(DEV_EDIT_BACKUP_KEY, ring.slice(0, Math.max(0, ring.length - 1)));
                return last;
            } catch (_) { return null; }
        },
        backupCount() {
            try {
                const ring = GM_getValue(DEV_EDIT_BACKUP_KEY, []);
                return Array.isArray(ring) ? ring.length : 0;
            } catch (_) { return 0; }
        }
    };

    // 渲染循环里要频繁判断开发者模式，读一次油猴存储缓存 5 秒，避免逐条记录都发一次 GM_getValue。
    let _devModeCacheAt = 0;
    let _devModeCacheValue = false;
    function devModeCached() {
        const now = TimeTool.now();
        if (now - _devModeCacheAt > 5000) {
            _devModeCacheValue = DevMode.isOn();
            _devModeCacheAt = now;
        }
        return _devModeCacheValue;
    }

    // 合并短时间内连续触发的调用，只在最后一次触发后等待指定时间执行。
    function debounce(fn, delay) {
        let t = null;
        return function (...args) {
            clearTimeout(t);
            t = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    // 把耗时工作尽量安排在浏览器空闲时执行，避免阻塞页面交互。
    function runWhenIdle(callback, timeout = 1200) {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(callback, { timeout });
        } else {
            setTimeout(() => callback({ timeRemaining: () => 0, didTimeout: true }), 80);
        }
    }

    // 返回高精度计时值；不支持 performance.now() 时退回普通时间戳。
    function nowHighRes() {
        return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    }

    // ── 分钟级去重工具（跨来源重复判断的统一入口） ──
    // 官方历史卡片只显示 HH:mm（没有秒），播放页快照精确到秒，
    // 直接比 ts 永远对不上；压到"分钟"后，同一次观看产生的多条快照
    //（播放页轮询、官方卡片、ep→ss 合并）才能对上号。
    // 注意粒度就是"分钟"：同一分钟内进度差很多是正常现象
    //（5 秒轮询连续记录、拖动进度条、官方卡片实时刷新），
    // 所以快照去重只认分钟、不认进度；跨分钟的情况由
    // OfficialHistorySync._isContinuousView 再判是否"连续播放"。
    function minuteKeyOf(ts) {
        const n = Number(ts);
        return Number.isFinite(n) && n > 0 ? Math.floor(n / 60000) : '';
    }

    // 进度归一化：把 "45%"/"45.0%"/"45.00%" 都归到 45，用来判断"是不是同一个进度"。
    function normalizeProgressValue(value) {
        const raw = String(value == null ? '' : value).trim();
        const match = raw.match(/-?\d+(?:\.\d+)?/);
        return match ? Number(match[0]) : raw;
    }

    // ── 记录键工具：识别视频/番剧/直播及合集容器的存储键 ──
    // 5.3.0 容器结构：同BV多P容器 key=BV号；跨BV合集容器 key=合集标题；单视频=BV；番剧=ss/ep；直播=live。
    // 【模块 M06 · 身份层：记录键识别与规范化】
    // 负责识别普通 BV、BV 分 P、番剧季 ss、番剧集 ep、直播 live 等身份形式，
    // 并提供容器键转换、分组键计算、URL 解析和播放链接构建。
    // 这里决定“某条记录属于哪个视频/分集/整季”，是存储、同步、迁移和悬浮窗读取共同依赖的身份规则。
