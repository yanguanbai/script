    // ── 封面服务（5.16.0）──
    // 【模块 M38 · 采集层：封面链接的获取与批量补齐】
    //
    // 只处理"链接"，不碰图片本体。职责有三块：
    //   1. 按记录键拼出对应的官方接口，拿到封面地址；
    //   2. 把地址写回正确的存储位置（分 P / 分集要落进容器里的那个 part）；
    //   3. 批量补齐时的排队、限速、失败短路。
    //
    // 为什么不用 wbi 签名：实测 x/web-interface/view、pgc/view/web/season、
    // live Room/get_info 三个接口都能直接调，加签名只会多一层失败可能。

    // 确认"这条没有封面"的持久记录。
    //
    // 为什么要落盘：已删、私密、接口无封面的稿件会稳定返回空，这类记录一旦攒多，
    // 每次打开补全面板、每次渲染列表都会重新请求一遍 —— 而账号配额是按累计请求量算的
    // （这一点被"补到约三千条开始 412"的实测确认），白烧在死记录上就直接挤掉了能补的。
    //
    // 只记 gone（接口明确没有封面、或记录根本不在本地），不记 throttled：
    // 被限流的那批过一会儿就该重试，不能当成"没封面"写死。
    // 带有效期：稿件可能重新公开，过了 TTL 会再试一次；面板也提供"重扫"入口。
    const CoverMissStore = {
        _map: null,
        _dirty: false,
        _timer: null,
        _ttlMs() {
            const days = Number(CONFIG.COVER_MISS_TTL_DAYS);
            return (Number.isFinite(days) && days > 0 ? days : 30) * 24 * 60 * 60 * 1000;
        },
        // 惰性加载：只有用到封面功能时才读这份表，不拖慢启动。
        _load() {
            if (this._map) return this._map;
            const map = new Map();
            try {
                const raw = GM_getValue(COVER_MISS_KEY, null);
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                    for (const [key, ts] of Object.entries(raw)) {
                        const when = Number(ts) || 0;
                        if (key && when) map.set(String(key), when);
                    }
                }
            } catch (_) { /* 读不到就当空表，功能照旧 */ }
            this._map = map;
            return map;
        },
        isMiss(key) {
            const id = String(key || '').trim();
            if (!id) return false;
            const map = this._load();
            const when = map.get(id);
            if (!when) return false;
            if (Date.now() - when > this._ttlMs()) {
                map.delete(id);
                this._dirty = true;
                this._schedule();
                return false;
            }
            return true;
        },
        // 返回 true 表示"这次是新增的标记"。已经记过就不刷新时间戳，
        // 让有效期从第一次确认开始算，而不是被反复确认无限延长。
        mark(key) {
            const id = String(key || '').trim();
            if (!id) return false;
            const map = this._load();
            if (map.has(id)) return false;
            map.set(id, Date.now());
            this._dirty = true;
            this._schedule();
            return true;
        },
        forget(key) {
            const id = String(key || '').trim();
            const map = this._load();
            if (!map.delete(id)) return false;
            this._dirty = true;
            this._schedule();
            return true;
        },
        clear() {
            const map = this._load();
            const had = map.size;
            map.clear();
            this._dirty = true;
            this.flush(true);
            return had;
        },
        count() {
            return this._load().size;
        },
        // 落盘：顺手做过期清理与容量淘汰（按确认时间淘汰最旧的）。
        // 之所以不在每次 mark 时都写：整表序列化一遍，几千条时会明显卡住补齐主循环。
        flush(force = false) {
            if (!this._dirty && !force) return false;
            const map = this._load();
            const now = Date.now();
            const ttl = this._ttlMs();
            for (const [key, when] of [...map]) if (now - when > ttl) map.delete(key);
            const max = Math.max(0, Number(CONFIG.COVER_MISS_MAX) || 0);
            if (max && map.size > max) {
                const entries = [...map.entries()].sort((a, b) => a[1] - b[1]);
                for (let index = 0; index < entries.length - max; index += 1) map.delete(entries[index][0]);
            }
            const plain = {};
            for (const [key, when] of map) plain[key] = when;
            this._dirty = false;
            try { GM_setValue(COVER_MISS_KEY, plain); } catch (_) { this._dirty = true; }
            return true;
        },
        _schedule() {
            if (this._timer) return;
            this._timer = setTimeout(() => {
                this._timer = null;
                this.flush();
            }, 1500);
        },
    };

    const CoverService = {
        // 本会话内已经确认拿不到封面的键。放在内存里不落盘：
        // 下次打开浏览器值得再试一次，但没有必要在同一次浏览里反复打接口。
        _failed: new Set(),
        _lastError: new Map(),
        // 失败分类：'gone' 表示这条本来就没有封面（已删视频、接口无封面、记录找不到），
        // 不该算进"连续失败"，否则几条死记录就能把整批补齐打断。
        // 'throttled' 表示网络异常、412/403/429 这类可疑限流，才累计。
        _lastKind: new Map(),
        _inflight: new Map(),
        _aborted: false,
        // 批量补齐进行中的标记：这期间不接列表渲染的自动补，避免刷新与排队互相触发。
        _batching: false,

        // 批量任务是否在跑。补全面板和设置窗口用它上锁：
        // 任务期间不允许改配置、改开关、重开面板、再点一次开始。
        isBusy() { return this._batching; },

        // 记录键 → 官方接口。不认识的键返回空串，调用方直接跳过。
        endpointOf(key) {
            const raw = String(key || '').trim();
            if (!raw) return '';
            if (/^BV[0-9A-Za-z]+(?:\?p=\d+)?$/.test(raw)) {
                // 多 P 视频的每一 P 共用视频主封面，所以接口只认 BV 本身。
                const bv = raw.split('?')[0];
                return `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bv)}`;
            }
            const ep = raw.match(/^ep(\d+)$/i);
            if (ep) return `https://api.bilibili.com/pgc/view/web/season?ep_id=${ep[1]}`;
            const ss = raw.match(/^ss(\d+)$/i);
            if (ss) return `https://api.bilibili.com/pgc/view/web/season?season_id=${ss[1]}`;
            const live = raw.match(/^live(\d+)$/i);
            if (live) return `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${live[1]}`;
            return '';
        },

        // 三个接口的封面字段位置各不相同，统一在这里挑。
        pickFromJson(json) {
            if (!json || Number(json.code) !== 0) return '';
            const data = json.data && typeof json.data === 'object' ? json.data : {};
            const result = json.result && typeof json.result === 'object' ? json.result : {};
            return data.pic || result.cover || data.user_cover || data.keyframe || '';
        },

        // 请求一次封面地址。失败抛异常，由上层决定要不要算"这个键没戏"。
        async fetchCover(key) {
            const url = this.endpointOf(key);
            if (!url) return '';
            const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
            if (!response.ok) {
                const error = new Error(`HTTP ${response.status}`);
                error.status = response.status;
                throw error;
            }
            return normalizeCoverUrl(this.pickFromJson(await response.json()));
        },

        // 找出这条记录真实存放的存储键。
        // 分 P（BV?p=N）实际存在 BV 容器里，分集（epN）实际存在 ss 容器里，
        // 直接拿记录键去写会读不到原记录、还会凭空造一条同名扁平记录。
        // 键枚举走 StorageRouter 而不是 GM_listValues：DB 主存模式下记录不在 GM 里，
        // 只查 GM 会把所有记录都判成"不存在"，表现就是补齐永远失败。
        storageKeysOf(key) {
            const list = [];
            const push = value => {
                const text = String(value || '').trim();
                if (text && !list.includes(text)) list.push(text);
            };
            push(key);
            push(RecordKey.getGroupKey(key));
            if (RecordKey.isEpisodeKey(key)) {
                // 容器键不依赖当前页面能不能读到 ep 链接：直接在所有季容器里按 parts 的 epKey 反查。
                const epKey = String(key).toLowerCase();
                try {
                    const seasonKeys = StorageRouter.listValues().filter(name => RecordKey.isSeasonKey(name));
                    for (const seasonKey of seasonKeys) {
                        const container = StorageRouter.getValue(seasonKey, null);
                        const parts = Array.isArray(container?.parts) ? container.parts : [];
                        if (parts.some(part => String(part?.epKey || part?.bv || '').toLowerCase() === epKey)) {
                            push(String(seasonKey).toLowerCase());
                            break;
                        }
                    }
                } catch (_) { /* 存储没就绪时按只有自身键处理，批量补齐会再试 */ }
            }
            return list;
        },

        // 判断某条记录当前能不能读到（热层 GM 或 DB 主存缓存都算）。
        hasRecord(storageKey) {
            try {
                const value = StorageRouter.getValue(storageKey, null);
                return !!value && typeof value === 'object';
            } catch (_) {
                return false;
            }
        },

        // 把封面贴进一条记录的副本里；没有可改的地方返回 null。
        // 分 P 记录要 bv 与 p 同时对得上，否则会把封面写到同一视频的别的 P 上。
        _patchCover(raw, next, target, bvOnly, targetP) {
            if (!raw || typeof raw !== 'object') return null;
            if (Array.isArray(raw.parts)) {
                let hitPart = false;
                const parts = raw.parts.map(part => {
                    if (!part || typeof part !== 'object' || part.pic) return part;
                    const ident = String(part.epKey || part.bv || part.key || '').toLowerCase();
                    const hit = ident === target || (targetP > 0 && ident === bvOnly && Number(part.p) === targetP);
                    if (!hit) return part;
                    hitPart = true;
                    return { ...part, pic: next };
                });
                if (hitPart) return { ...raw, parts };
                // 分集没命中（比如键就是容器键本身）——写到容器级兜底。
                return raw.pic ? null : { ...raw, pic: next };
            }
            return raw.pic ? null : { ...raw, pic: next };
        },

        // 把封面写回热层记录（GM 或 DB 主存）。已经有封面的不动，避免每次渲染都重写一遍。
        async writeCover(key, cover) {
            const next = normalizeCoverUrl(cover);
            if (!next) return false;
            const target = String(key || '').toLowerCase();
            const bvOnly = target.split('?')[0];
            const pMatch = target.match(/[?&]p=(\d+)/);
            const targetP = pMatch ? Number(pMatch[1]) : 0;
            for (const storageKey of this.storageKeysOf(key)) {
                if (!this.hasRecord(storageKey)) continue;
                let changed = false;
                // silent：补封面只改一个显示字段，不能每写一条就让本页列表整表重画一次
                // （滚动时新出的条目一批批补、一批批重画，观感就是列表一直在闪）。
                await RecordStore.updateCommitted(storageKey, raw => {
                    const patched = this._patchCover(raw, next, target, bvOnly, targetP);
                    if (!patched) return raw;
                    changed = true;
                    return patched;
                }, [], { silent: true });
                if (changed) return true;
            }
            return false;
        },

        // 归档进冷库的记录不在热层，走这条路：按冷库 id 逐库合并更新。
        // silent 默认开着：补封面是批量任务，不能让每条写入都触发一次整表刷新。
        async writeCoverToCold(coldIds, key, cover, { silent = true } = {}) {
            const list = Array.isArray(coldIds) ? coldIds.filter(Boolean) : [];
            if (!list.length) return false;
            const next = normalizeCoverUrl(cover);
            if (!next) return false;
            const target = String(key || '').toLowerCase();
            const bvOnly = target.split('?')[0];
            const pMatch = target.match(/[?&]p=(\d+)/);
            const targetP = pMatch ? Number(pMatch[1]) : 0;
            let changed = false;
            try {
                await ColdArchiveStore.updateMergedRecord(list, key, data => {
                    const patched = this._patchCover(data, next, target, bvOnly, targetP);
                    if (!patched) return data;
                    changed = true;
                    return patched;
                }, { silent });
            } catch (_) {
                return false;
            }
            return changed;
        },

        // 记一条"这个键彻底没戏"，并把原因留到面板上，用户能看出是接口拒绝还是记录找不到。
        _giveUp(id, reason, kind = 'unknown') {
            this._failed.add(id);
            this._lastKind.set(id, kind);
            if (reason) this._lastError.set(id, String(reason).slice(0, 80));
            // 只有"确认没有封面"才落盘记住，避免以后每次重扫都白请求一遍；
            // 被限流的不写，那批过一会儿还会再试。
            if (kind === 'gone') CoverMissStore.mark(id);
            return false;
        },

        // 对外暴露三个小口，面板与测试要用。
        isKnownMiss(key) { return CoverMissStore.isMiss(key); },
        forgetMiss(key) { return CoverMissStore.forget(key); },
        clearMiss() { return CoverMissStore.clear(); },
        missCount() { return CoverMissStore.count(); },
        flushMiss() { return CoverMissStore.flush(true); },

        // 补一条。同一键并发调用会共享同一个请求，不会打两次接口。
        // coldIds 是这条记录所在冷库的 id 列表，热层找不到时用它兜底。
        fillOne(key, coldIds = []) {
            const id = String(key || '').trim();
            if (!id || this._failed.has(id)) return Promise.resolve(false);
            // 已经确认没封面的直接跳过，一次请求都不发。
            if (CoverMissStore.isMiss(id)) return Promise.resolve(false);
            if (this._inflight.has(id)) return this._inflight.get(id);
            const task = (async () => {
                try {
                    const cover = await this.fetchCover(id);
                    if (!cover) return this._giveUp(id, '接口未返回封面', 'gone');
                    let ok = await this.writeCover(id, cover);
                    if (!ok) ok = await this.writeCoverToCold(coldIds, id, cover);
                    if (ok) {
                        this._lastError.delete(id);
                        this._lastKind.delete(id);
                        // 让列表把命中这一行就地换成有图排版（5.16.19）。
                        // 写入是静默的，不会触发整表重画；这里只通知"这一条有封面了"。
                        try {
                            window.dispatchEvent(new CustomEvent('bvh-cover-filled', {
                                detail: { key: id, cover: normalizeCoverUrl(cover) || cover }
                            }));
                        } catch (_) { /* 忽略 */ }
                        return true;
                    }
                    return this._giveUp(id, '记录不在热层也没有可用的冷库副本', 'gone');
                } catch (error) {
                    const status = Number(error?.status) || 0;
                    // 412 / 403 / 429 与纯网络异常都按可疑限流处理；其余 4xx 视为这条没有封面。
                    const throttled = !status || status === 412 || status === 403 || status === 429 || status >= 500;
                    const reason = String(error?.message || error || '请求失败');
                    if (devModeCached()) {
                        try { console.debug(`${TAG} [封面] 取不到 ${id}：`, reason); } catch (_) {}
                    }
                    return this._giveUp(id, reason, throttled ? 'throttled' : 'gone');
                } finally {
                    this._inflight.delete(id);
                }
            })();
            this._inflight.set(id, task);
            return task;
        },

        // 列表渲染时按需补：一次最多补 limit 条，且不阻塞渲染。
        // 失败了会被 _failed 记住，不会每次展开列表都重打一次。
        // 入参兼容两种形态：记录键字符串，或 { key, coldIds } 对象（冷库条目要用后者）。
        backfillFromList(entries, limit = 6) {
            if (!CONFIG.COVER_RECORD || !CONFIG.COVER_SHOW) return [];
            // 批量补齐进行中时不接列表渲染的自动补：写库会触发刷新，刷新又渲染、渲染又排队，
            // 两者叠在一起就是"一直跳"的自激循环。
            if (this._batching) return [];
            const pending = (Array.isArray(entries) ? entries : [])
                .map(entry => (entry && typeof entry === 'object'
                    ? { key: String(entry.key || '').trim(), coldIds: entry.coldIds || entry._coldDatabaseIds || [] }
                    : { key: String(entry || '').trim(), coldIds: [] }))
                .filter(item => item.key && !this._failed.has(item.key) && !CoverMissStore.isMiss(item.key))
                .slice(0, Math.max(0, limit));
            pending.forEach(item => { this.fillOne(item.key, item.coldIds); });
            return pending.map(item => item.key);
        },

        // 批量补齐。keys 是用户在面板里勾选的键；中途可 abort()。
        async fillMany(keys, { onProgress = null, coldIdsOf = null } = {}) {
            const list = [...new Set((Array.isArray(keys) ? keys : [])
                .map(key => String(key || '').trim())
                .filter(Boolean))];
            // 互斥：同一时刻只允许一批在跑。两批共用同一份失败记忆、同一个休整闸门与冷却计数，
            // 同时跑会重复请求同一键、冷却互相打架，界面那边也会各写各的进度，表现就是卡住或乱跳。
            if (this._batching) {
                return {
                    total: list.length, done: 0, filled: 0, failed: 0, filledKeys: [],
                    cooled: 0, stopped: true, stopReason: 'busy', reasons: ['上一批补齐还没结束']
                };
            }
            this._aborted = false;
            this._batching = true;
            this._stopReason = '';
            const total = list.length;
            let done = 0, filled = 0, failed = 0, consecutiveFail = 0;
            const filledKeys = [];
            const gap = Math.max(0, Number(CONFIG.COVER_BATCH_INTERVAL) || 0);
            // 上限放到 24：实测这个接口在高并发下仍不触发 412，
            // 慢的时候用户可以在控制台把 COVER_BATCH_CONCURRENCY 调高，不会被硬夹回去。
            const width = Math.max(1, Math.min(24, Number(CONFIG.COVER_BATCH_CONCURRENCY) || 1));
            // 累计量才是触发 412 的主因（实测补到约三千条开始被拒），
            // 所以除了调速率，还要在途中主动松手、撞墙后退让。
            const maxFail = Math.max(1, Number(CONFIG.COVER_BATCH_MAX_FAIL) || 5);
            const chunk = Math.max(0, Number(CONFIG.COVER_BATCH_CHUNK) || 0);
            const restSeconds = Math.max(0, Number(CONFIG.COVER_BATCH_REST) || 0);
            const coolSeconds = Math.max(0, Number(CONFIG.COVER_BATCH_COOL) || 0);
            const maxCool = Math.max(0, Number(CONFIG.COVER_BATCH_MAX_COOL) || 0);
            let coolCount = 0;
            const state = { coolingUntil: 0, coolingAttempt: 0, resting: false };
            // 分页补齐：一次几千条连着跑，界面会被 Promise 链和每条几千次的 DOM 更新拖住。
            // 所以按页切片，每页跑完让出主线程、强制刷新一次进度，观感上就是"一页一页走"。
            const pageSize = Math.max(1, Number(CONFIG.COVER_FILL_PAGE) || 120);
            const pageTotal = Math.max(1, Math.ceil(total / pageSize));
            let pageIndex = 0;
            let lastReportAt = 0;
            // force 用于状态切换点（开始/冷却/休整/换页/结束）：这些必须立刻反映到界面，
            // 否则用户会看到"卡在同一个数字上"。中间的逐条进度最多 200ms 刷一次。
            const report = (force = false) => {
                const now = Date.now();
                if (!force && now - lastReportAt < 200) return;
                lastReportAt = now;
                try {
                    const left = state.coolingUntil ? Math.max(1, Math.ceil((state.coolingUntil - Date.now()) / 1000)) : 0;
                    onProgress?.({
                        done, total, filled, failed,
                        stopped: this._aborted,
                        stopReason: this._stopReason,
                        coolingSeconds: left,
                        coolingAttempt: state.coolingAttempt,
                        resting: state.resting,
                        pageIndex, pageTotal,
                        // 最近三条失败原因，用来判断是限流、没这条记录还是接口改结构
                        reasons: [...this._lastError.values()].slice(-3)
                    });
                } catch (_) {}
            };
            report(true);

            // 可中断的等待：点「停止」立刻返回，不用等冷却或休整走完。
            const wait = ms => new Promise(resolve => {
                const until = Date.now() + Math.max(0, ms);
                const tick = () => {
                    if (this._aborted || Date.now() >= until) { resolve(); return; }
                    setTimeout(tick, Math.min(500, Math.max(0, until - Date.now())));
                };
                tick();
            });

            // queue 现在只装当前页要处理的键，由外层按页往里推。
            const queue = [];
            // 分段休整：每补完 chunk 条主动歇一次，把累计请求摊薄。
            // 多个 worker 共享同一道闸，先到的负责开门，其余在门外等。
            let restedAt = 0;
            let restGate = null;
            const restIfNeeded = async () => {
                if (!chunk || !restSeconds || done - restedAt < chunk) return;
                if (restGate) { await restGate; return; }
                restedAt = done;
                state.resting = true;
                report(true);
                restGate = wait(restSeconds * 1000).then(() => {
                    state.resting = false;
                    restGate = null;
                    report(true);
                });
                await restGate;
            };
            // 冷却重试：连续失败到阈值时先退让再继续，最多 maxCool 次。
            // 光冷却不够：被 412 的键已经从队列里取走了，冷却完必须放回队列，
            // 否则"冷却后重试"只是空转。所以失败时把这些键攒下来，冷却结束统一重新排队。
            // 一次碰壁就把整批丢掉、让用户从头再来，是最伤人的做法。
            const throttledKeys = [];
            let coolGate = null;
            const coolDown = async () => {
                if (coolGate) { await coolGate; return true; }
                if (coolCount >= maxCool || !coolSeconds) return false;
                coolCount += 1;
                const ms = coolSeconds * 1000 * Math.pow(2, coolCount - 1);
                state.coolingUntil = Date.now() + ms;
                state.coolingAttempt = coolCount;
                // 状态切换必须立刻反映到界面：否则节流会把"冷却中"吞掉，看起来像卡住。
                report(true);
                coolGate = wait(ms).then(() => {
                    state.coolingUntil = 0;
                    coolGate = null;
                });
                await coolGate;
                if (this._aborted) return false;
                consecutiveFail = 0;
                // 清掉"被限流"的失败记忆，再把键塞回队列；计数同步回退，
                // 进度会往回退一小格，这是真实情况（这批要重来）。
                this.resetFailures('throttled');
                const retry = throttledKeys.splice(0);
                if (retry.length) {
                    done = Math.max(0, done - retry.length);
                    failed = Math.max(0, failed - retry.length);
                    queue.push(...retry);
                }
                report(true);
                return true;
            };

            const worker = async () => {
                while (queue.length && !this._aborted) {
                    const key = queue.shift();
                    let ok = false;
                    try {
                        ok = await this.fillOne(key, typeof coldIdsOf === 'function' ? (coldIdsOf(key) || []) : []);
                    } catch (_) {
                        ok = false;
                    }
                    done += 1;
                    if (ok) { filled += 1; filledKeys.push(key); consecutiveFail = 0; } else {
                        failed += 1;
                        // 只有可疑限流才累计连续失败；"这条本来没封面"不该打断整批。
                        if (this._lastKind.get(key) !== 'gone') {
                            consecutiveFail += 1;
                            throttledKeys.push(key);
                        }
                    }
                    report();
                    if (consecutiveFail >= maxFail) {
                        if (await coolDown()) continue;
                        this._stopReason = 'throttled';
                        this._aborted = true;
                        break;
                    }
                    await restIfNeeded();
                    if (queue.length && !this._aborted && gap) await wait(gap);
                }
            };
            try {
                // 补齐期间压住列表刷新：每写一条都重建列表，面板就会以固定节奏不停重绘，
                // 观感就是"一直在闪"。这里只记一个待刷标志，跑完统一刷一次。
                try { setHistoryListRefreshHold(true); } catch (_) {}
                // 页与页之间让出主线程：给界面一次重绘和响应的机会。
                // 单页内部仍然是并发 worker，只是把"一口气几千条"切成一页一页。
                for (let start = 0; start < total && !this._aborted; start += pageSize) {
                    pageIndex += 1;
                    queue.push(...list.slice(start, start + pageSize));
                    await Promise.all(Array.from({ length: width }, () => worker()));
                    report(true);
                    if (this._aborted) break;
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            } finally {
                try { setHistoryListRefreshHold(false); } catch (_) {}
                this._batching = false;
                // 整批结束（含中止）统一落盘一次：中途每条都写会把主循环拖慢。
                try { CoverMissStore.flush(true); } catch (_) {}
            }
            report();
            return {
                total, done, filled, failed,
                stopped: this._aborted,
                stopReason: this._stopReason,
                cooled: coolCount,
                filledKeys,
                reasons: [...this._lastError.values()].slice(-3)
            };
        },

        abort() {
            this._aborted = true;
        },

        // 用户在设置里重新打开开关时，清掉失败记忆，允许再试一次。
        // 传 'throttled' 只清被限流的那一批：冷却结束后它们值得再试，
        // 而"这条本来就没封面"（gone）不该被反复请求。
        resetFailures(kind = null) {
            if (!kind) {
                this._failed.clear();
                this._lastError.clear();
                this._lastKind.clear();
                return;
            }
            for (const id of [...this._failed]) {
                if (this._lastKind.get(id) === kind) {
                    this._failed.delete(id);
                    this._lastError.delete(id);
                    this._lastKind.delete(id);
                }
            }
        },
    };

