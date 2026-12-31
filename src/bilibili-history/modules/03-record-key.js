    const RecordKey = {
        // 判断是否为脚本管理的记录存储键：非空、且不以 bvh_ 开头（设置项/索引/信号都带该前缀，大小写不敏感）。
        // 跨BV合集容器以标题为键，无法用格式正则判定，故用排除法识别。
        isRecordKey(key) {
            return typeof key === 'string' && key.trim() !== '' && !/^bvh_/i.test(key);
        },
        // 判断是否为旧格式分 P 视频键（BV?p=N，迁移前存在，新写入归入容器）。
        isPartKey(key) {
            return typeof key === 'string' && /^BV[a-zA-Z0-9]+\?p=\d+$/i.test(key);
        },
        // 判断是否为纯 BV 键（无 ?p），可能是同BV容器或单视频，靠 value.type 区分。
        isPlainBvKey(key) {
            return typeof key === 'string' && /^BV[a-zA-Z0-9]+$/i.test(key);
        },
        // 把分P/单视频/番剧/直播/标题容器键归一到"容器存储键"：
        // 同BV多P（BV?p=N）→ BV号（容器）；单视频BV不变；番剧/直播不变；跨BV标题容器原样。
        toContainerKey(key) {
            const s = String(key == null ? '' : key).trim();
            const v = s.match(/^(BV[a-zA-Z0-9]+)(?:\?p=\d+)?$/i);
            if (v) return v[1];
            const bg = s.match(/^(ss|ep)(\d+)$/i);
            if (bg) return `${bg[1].toLowerCase()}${bg[2]}`;
            const live = s.match(/^live(\d+)$/i);
            if (live) return `live${live[1]}`;
            return s;
        },
        // 判断是否为番剧容器键（整季ss或单集ep）。
        isBangumiKey(key) { return /^(?:ss|ep)\d+$/i.test(key); },
        // 判断记录键是否为番剧单集 ep 格式。
        isEpisodeKey(key) { return /^ep\d+$/i.test(key); },
        // 判断记录键是否为番剧整季 ss 格式。
        isSeasonKey(key) { return /^ss\d+$/i.test(key); },
        // 判断记录键是否为直播间格式。
        isLiveKey(key) { return /^live\d+$/i.test(key); },
        // 把分 P 视频、番剧、直播或标题容器映射到用于归组的统一键。
        getGroupKey(key) {
            if (typeof key !== 'string') return null;
            const videoMatch = key.match(/^(BV[a-zA-Z0-9]+)/);
            if (videoMatch) return videoMatch[1];
            const bangumiMatch = key.match(/^(ss|ep)(\d+)$/i);
            if (bangumiMatch) return `${bangumiMatch[1].toLowerCase()}${bangumiMatch[2]}`;
            const liveMatch = key.match(/^live(\d+)$/i);
            if (liveMatch) return `live${liveMatch[1]}`;
            // 跨BV标题容器：本身自成一组。
            return key;
        },
        // 将搜索框内容拆成普通关键词和结构化条件。
        parse(url) {
            const raw = String(url || '');
            const bv = raw.match(/BV[a-zA-Z0-9]+/);
            if (bv) {
                const pMatch = raw.match(/[?&]p=(\d+)/);
                const p = pMatch ? pMatch[1] : '1';
                return {
                    type: 'video',
                    key: bv[0] + (Number(p) > 1 ? `?p=${p}` : ''),
                    bvid: bv[0],
                    p
                };
            }
            const bg = raw.match(/\/bangumi\/play\/(ss|ep)(\d+)/i);
            if (bg) {
                const key = `${bg[1].toLowerCase()}${bg[2]}`;
                return {
                    type: 'bangumi',
                    key,
                    bvid: key,
                    p: '1',
                    isBangumi: true,
                    isEpisode: /^ep/i.test(key),
                    isSeason: /^ss/i.test(key)
                };
            }
            const live = raw.match(/live\.bilibili\.com\/(\d+)/) || raw.match(/\/live\/(\d+)/);
            if (live) {
                const key = `live${live[1]}`;
                return { type: 'live', key, bvid: key, p: '1', isLive: true };
            }
            return null;
        },
        // 从快照里挑"续播秒数"，并说明为什么续播 / 为什么不续播。
        // 按时间从新到旧看：
        //   - 最新一条已完成（completed）或进度 ≥ RESUME_SKIP_PROGRESS：直接不续播，
        //     不往前找——否则会把用户拉回看完之前的位置；
        //   - 这一条只有百分比、没有精确秒数（官方历史同步来的老格式）：继续往前找，
        //     但只认 RESUME_LOOKBACK_MS 以内的快照；
        //   - 有秒数但不足 RESUME_MIN_POS_SEC：当作刚开头，不续播，也不往前找。
        // 返回 { second, reason }，reason 用于开发者模式下排查"为什么点了没跳"。
        describeResume(snapshots, options = {}) {
            if (!Array.isArray(snapshots) || !snapshots.length) return { second: null, reason: 'no-snapshot' };
            const ordered = snapshots
                .filter(item => item && typeof item === 'object')
                .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
            if (!ordered.length) return { second: null, reason: 'no-snapshot' };
            const lookback = Number(options.lookbackMs) > 0 ? Number(options.lookbackMs) : CONFIG.RESUME_LOOKBACK_MS;
            const newestTs = Number(ordered[0].ts || 0);
            let sawUnknownPosition = false;
            let expired = false;
            for (const snap of ordered) {
                const ts = Number(snap.ts || 0);
                if (newestTs && lookback > 0 && newestTs - ts > lookback) { expired = true; break; }
                if (snap.completed === true) return { second: null, reason: 'completed' };
                const progressNum = parseFloat(String(snap.progress == null ? '' : snap.progress));
                if (Number.isFinite(progressNum) && progressNum >= CONFIG.RESUME_SKIP_PROGRESS) {
                    return { second: null, reason: 'progress-done' };
                }
                const posNum = snap.pos === null || snap.pos === undefined || snap.pos === ''
                    ? NaN
                    : Number(snap.pos);
                if (!Number.isFinite(posNum)) { sawUnknownPosition = true; continue; }
                if (posNum < CONFIG.RESUME_MIN_POS_SEC) return { second: null, reason: 'too-early' };
                return { second: Math.floor(posNum), reason: 'ok' };
            }
            if (sawUnknownPosition) return { second: null, reason: 'position-unknown' };
            if (expired) return { second: null, reason: 'lookback-expired' };
            return { second: null, reason: 'no-snapshot' };
        },
        // 调用方只关心秒数时的简写。
        pickResumeSecond(snapshots, options) {
            return this.describeResume(snapshots, options).second;
        },
        // 根据记录键生成对应的视频、番剧或直播地址。
        // startSeconds 有效时追加 B 站原生的 t 参数，打开即跳到上次看到的位置。
        buildUrl(key, options = {}) {
            const value = String(key || '');
            const rawStart = Number(options.startSeconds);
            const resumeQuery = Number.isFinite(rawStart) && rawStart > 0 ? `t=${Math.floor(rawStart)}` : '';
            if (this.isBangumiKey(value)) {
                // 整季 ss 不带 t：季记录的快照 pos 属于某一具体集，套在季地址上，
                // B 站落地的集与这个秒数不是同一集，点进去会跳到别的集再 seek，看着像乱跳。
                // 单集 ep 的秒数就是那一集的，可以续播。
                const query = this.isSeasonKey(value) ? '' : resumeQuery;
                return this.withQuery(`https://www.bilibili.com/bangumi/play/${value}`, query);
            }
            // 直播没有"看到第几秒"的概念，不续播。
            if (this.isLiveKey(value)) return `https://live.bilibili.com/${value.slice(4)}`;
            const bv = value.match(/BV[a-zA-Z0-9]+/);
            if (!bv) return '';
            return this.withQuery(`https://www.bilibili.com/video/${value}`, resumeQuery);
        },
        // 分 P 键自带 ?p=N，追加参数要用 & 而不是再补一个 ?。
        withQuery(url, query) {
            if (!query) return url;
            return `${url}${url.includes('?') ? '&' : '?'}${query}`;
        }
    };

    // ── 页面数据：在 __INITIAL_STATE__ 等全局对象里深度搜索 seasonId（限深防循环） ──
    // 【模块 M07 · 采集层：从当前播放页解析番剧身份】
    // 结合页面 URL、页面数据和可用的 DOM 信息，尽可能确定番剧季 ID、媒体 ID 与内容类型。
    // 页面结构会随 B 站版本变化；无法取得某项信息时应允许后续逻辑使用已有记录或其他识别路径。
