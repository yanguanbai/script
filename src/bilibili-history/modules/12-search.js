    function decorateEntry(entry, exportedMap, nowTs) {
        const key = entry.key != null ? entry.key : entry.bvKey;
        const rawTs = Number(entry.lastTs);
        const validTs = Number.isFinite(rawTs) && rawTs > 0;
        const isExported = Object.prototype.hasOwnProperty.call(exportedMap, key);
        const isExp = isExported && validTs && (nowTs - rawTs) > CONFIG.EXPIRE_MS;
        const isUnknownTime = !validTs;
        return {
            ...entry,
            isExp,
            isUnknownTime,
            isExported,
            canClean: isExported && (isExp || isUnknownTime)
        };
    }

    // ── 高级搜索解析器：把搜索框输入拆成"普通关键词"和"结构化条件" ──
    //
    // 写法（全部用空格分隔，不必记符号；符号写法继续可用）：
    //   普通词            BV号 / 标题 / 作者 / 标签 / 分集 任意字段包含即命中
    //   标签 汽车          平台标签包含该文本；多个词按“任一命中”，如 标签 汽车 自行车
    //   分区 183           平台分区编号精确相等；没有补全过分区的记录不会命中
    //   次数 3             观看次数等于 3；次数 大于 3、次数 至少 3 表示比较
    //   总观看 至少 10     同一合集（无合集时同一 BV）的观看次数之和
    //   进度 大于 50       最后播放进度百分比比较；进度 100 表示正好 100%
    //   时间 2024 2024-05  观看时间匹配，多个日期按“任一命中”
    //   快照 45%           只在快照内容（时间+进度+位置+完播状态）里检索
    //
    // 示例：
    //   "次数 至少 3 进度 大于 50"     → 看过至少 3 次、且进度超过 50% 的
    //   "时间 2024-05 老番茄"          → 2024 年 5 月看过、标题/作者含“老番茄”
    //   "标签 汽车 次数 2"             → 带“汽车”标签、且看过 2 次的
    //   "快照 100%"                    → 任何带“已看完”快照的记录
    //
    // 兼容旧写法：次数>=3、进度>50、标签:汽车、分区:183、时间:2024-05、快照:45% 等价于上面的空格写法。
    // 【模块 M17 · 查询层：历史记录搜索语法与条件匹配】
    // 解析用户输入中的普通关键词和结构化条件，再分别匹配观看次数、进度、时间及快照内容。
    // 普通关键词用于标题、作者、合集等可搜索文本；条件查询用于精确筛选记录。
    // 多个条件如何组合由各匹配函数明确规定，避免把搜索语法的含义散落在渲染代码中。
    // 空格写法的参数名：命中这些词后，紧随其后的词按该参数解释，不必再写冒号或斜杠。
    // 中文与英文别名并存，老写法（次数>=3、标签:汽车、快照:45%）继续可用。
    const SEARCH_PREFIX_KINDS = {
        标签: 'tag', tag: 'tag', label: 'tag',
        分区: 'region', tid: 'region', region: 'region',
        时间: 'time', 日期: 'time', time: 'time', date: 'time',
        快照: 'snapshot', snap: 'snapshot',
        次数: 'count', 观看: 'count', 观看次数: 'count', 单条观看: 'count', count: 'count', watchcount: 'count',
        总观看: 'totalcount', 总观看次数: 'totalcount', 总次数: 'totalcount', totalcount: 'totalcount',
        进度: 'progress', progress: 'progress'
    };
    // 比较符的写法：符号本身与常用中文词都收，供“次数 大于 3”“进度 至少 50”这类全空格输入。
    const SEARCH_OP_WORDS = {
        大于等于: '>=', 不小于: '>=', 至少: '>=',
        小于等于: '<=', 不大于: '<=', 至多: '<=',
        不等于: '!=',
        大于: '>', 超过: '>', 多于: '>', 高于: '>',
        小于: '<', 低于: '<', 少于: '<',
        等于: '=',
        '>=': '>=', '<=': '<=', '!=': '!=', '>': '>', '<': '<', '=': '='
    };
    // 时间值只认年份、年月、完整日期与月日；其它词不当作日期，避免“时间 简史”这类搜索词被吞掉。
    const SEARCH_DATE_TOKEN = /^(?:\d{4}(?:[-/]\d{1,2}(?:[-/]\d{1,2})?)?|\d{1,2}[-/]\d{1,2})$/;

    const SearchQuery = {
        // 将搜索框内容拆成普通关键词和结构化条件。
        parse(raw) {
            const text = String(raw || '').trim();
            const keywords = [];
            const conditions = [];
            if (!text) return { keywords, conditions };
            const tokens = text.split(/\s+/);
            let i = 0;
            while (i < tokens.length) {
                const kind = SEARCH_PREFIX_KINDS[String(tokens[i]).toLowerCase()];
                if (kind) {
                    const picked = this._collectByPrefix(kind, tokens, i + 1);
                    if (picked) {
                        conditions.push(...picked.conds);
                        i = picked.next;
                        continue;
                    }
                }
                const cond = this._parseCondition(tokens[i]);
                if (cond) conditions.push(cond);
                else keywords.push(tokens[i].toLowerCase());
                i += 1;
            }
            return { keywords, conditions };
        },

        // 把参数名之后的词收成条件：返回 { conds, next }，收不出合法值就返回 null，
        // 由调用方退回普通关键词。这样“时间”“标签”作为正文出现时不会把搜索词吃掉。
        _collectByPrefix(kind, tokens, start) {
            const isBoundary = token => SEARCH_PREFIX_KINDS[String(token).toLowerCase()] || this._parseCondition(token);
            // 标签与快照吃任意文本：前者按“或”命中，后者把多词拼成一句做包含比较。
            if (kind === 'tag' || kind === 'snapshot') {
                const values = [];
                let i = start;
                while (i < tokens.length && !isBoundary(tokens[i])) {
                    values.push(tokens[i].toLowerCase());
                    i += 1;
                }
                if (!values.length) return null;
                return kind === 'tag'
                    ? { conds: [{ type: 'tag', needles: values }], next: i }
                    : { conds: [{ type: 'snapshot', needle: values.join(' ') }], next: i };
            }
            // 分区只认编号；后续若是别的词（例如“分区 汽车”），整体退回普通关键词。
            if (kind === 'region') {
                const value = tokens[start];
                if (!/^\d+$/.test(String(value || ''))) return null;
                return { conds: [{ type: 'region', value: Number(value) }], next: start + 1 };
            }
            // 时间可连写多个日期，多个条件之间按“或”命中。
            if (kind === 'time') {
                const conds = [];
                let i = start;
                while (i < tokens.length && SEARCH_DATE_TOKEN.test(tokens[i])) {
                    conds.push({ type: 'time', needle: tokens[i].replace(/\//g, '-') });
                    i += 1;
                }
                return conds.length ? { conds, next: i } : null;
            }
            // 次数、总观看、进度：比较词可有可无，值必须是数字。
            let op = '=';
            let valueToken = tokens[start];
            let next = start + 1;
            const opWord = SEARCH_OP_WORDS[String(tokens[start] || '').toLowerCase()];
            if (opWord) {
                op = opWord;
                valueToken = tokens[start + 1];
                next = start + 2;
            }
            const numeric = String(valueToken || '').replace(/[%次]$/, '');
            if (!/^\d+(?:\.\d+)?$/.test(numeric)) return null;
            return { conds: [{ type: kind, op, value: Number(numeric) }], next };
        },

        // 把一个 token 解析成结构化条件；识别不了就当普通关键词
        _parseCondition(token) {
            let m;
            // 单条观看次数与分组总观看次数分开：次数>=3；总观看>=20 / 总次数>5 / totalcount:>=10
            if ((m = token.match(/^(?:总观看(?:次数)?|总次数|合计观看|合集观看|totalcount|groupcount|totalwatch)\s*[:：]?\s*(>=|<=|>|<|!=|=)\s*(\d+)次?$/i))) {
                return { type: 'totalcount', op: m[1], value: Number(m[2]) };
            }
            if ((m = token.match(/^(?:次数|观看(?:次数)?|单条观看|count|watchcount)\s*[:：]?\s*(>=|<=|>|<|!=|=)\s*(\d+)次?$/i))) {
                return { type: 'count', op: m[1], value: Number(m[2]) };
            }
            // 进度：进度>50 / progress:=100 / 进度<=80（百分号可写可不写）
            if ((m = token.match(/^(?:进度|progress)\s*[:：]?\s*(>=|<=|>|<|!=|=)\s*(\d+(?:\.\d+)?)%?$/i))) {
                return { type: 'progress', op: m[1], value: Number(m[2]) };
            }
            // 时间：支持年份、年月、完整日期、月日；允许用“时间:”或“time:”显式标记。
            // 年月格式单独处理，避免 2024-05 被错误地当成“月-日”解析。
            if ((m = token.match(/^(?:(?:时间|time)\s*[:：])?(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{4}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}|\d{4})$/))) {
                return { type: 'time', needle: m[1].replace(/\//g, '-') };
            }
            // 快照内容：快照:45% / snap:2024-05
            if ((m = token.match(/^(?:快照|snap)\s*[:：](.+)$/i))) {
                return { type: 'snapshot', needle: m[1].toLowerCase() };
            }
            // 平台标签：标签:汽车 / tag:汽车 / 标签:AT/变速箱（一个 token 内多个标签用 / 分隔，按“或”命中）
            if ((m = token.match(/^(?:标签|tag)\s*[:：](.+)$/i))) {
                const needles = m[1].split('/').map(part => part.trim().toLowerCase()).filter(Boolean);
                return needles.length ? { type: 'tag', needles } : null;
            }
            // 平台分区：分区:183 / tid:183；也接受中文分区名里的关键词（分区:汽车）
            if ((m = token.match(/^(?:分区|tid|region)\s*[:：](\d+)$/i))) {
                return { type: 'region', value: Number(m[1]) };
            }
            return null;
        },

        // 按指定比较符比较两个数值，供次数和进度条件共用。
        compare(op, left, right) {
            switch (op) {
                case '>': return left > right;
                case '<': return left < right;
                case '>=': return left >= right;
                case '<=': return left <= right;
                case '!=': return left !== right;
                case '=':
                default: return left === right;
            }
        },

        // 各条件判定：conditions 里没有该类型 = 不限制（恒 true）；全部满足才命中
        matchCount(q, count) {
            return q.conditions.every(c => c.type !== 'count' || this.compare(c.op, Number(count) || 0, c.value));
        },
        // 提取进度数值，并判断其是否满足所有进度条件。
        matchProgress(q, progress) {
            return q.conditions.every(c => {
                if (c.type !== 'progress') return true;
                const m = String(progress || '').match(/-?\d+(?:\.\d+)?/);
                return this.compare(c.op, m ? Number(m[0]) : 0, c.value);
            });
        },
        // 判断记录中任一观看时间是否命中日期条件；历史记录不能只看最后一次观看时间。
        matchTime(q, watchTimeStr, ts) {
            const timeConds = q.conditions.filter(c => c.type === 'time');
            if (!timeConds.length) return true;
            const values = Array.isArray(watchTimeStr) ? watchTimeStr : [watchTimeStr || TimeTool.formatTimestamp(ts)];
            // 多个时间条件及同一记录的多个快照都按"或"处理。
            return timeConds.some(c => values.some(value => String(value || '').includes(c.needle)));
        },
        // 把快照时间、进度和播放位置合并检索，检查快照条件是否全部命中。
        matchSnapshot(q, snapshots) {
            const snapConds = q.conditions.filter(c => c.type === 'snapshot');
            if (!snapConds.length) return true;
            const snapText = (snapshots || [])
            .map(s => `${s.watchTimeStr || ''} ${s.progress || ''} ${s.pos ?? ''} ${s.completed ? '已看完 完播' : ''}`)
            .join(' ')
            .toLowerCase();
            return snapConds.every(c => snapText.includes(c.needle));
        },
        // 要求每个普通关键词都能在可搜索文本中找到。
        matchKeywords(q, haystack) {
            return q.keywords.every(k => haystack.includes(k));
        },

        // 平台标签条件：每个 标签: 条件都要求记录标签里有一项包含其中的任一 needle。
        // 标签是发布者逐条标注的原始文本，用包含比较而不是完全相等，避免“汽车”“汽车生活”被割裂。
        matchTags(q, tags) {
            const conds = q.conditions.filter(c => c.type === 'tag');
            if (!conds.length) return true;
            const haystack = (Array.isArray(tags) ? tags : []).map(tag => String(tag || '').toLowerCase()).join(' ');
            if (!haystack) return false;
            return conds.every(c => c.needles.some(needle => haystack.includes(needle)));
        },

        // 平台分区条件：按分区编号精确相等。没有 mediaTid 的记录一律不命中，
        // 不能退回标题猜测 —— 否则“分区:183”会变成一条似是而非的模糊查询。
        matchRegion(q, tid) {
            const conds = q.conditions.filter(c => c.type === 'region');
            if (!conds.length) return true;
            const own = Number(tid) || 0;
            return conds.every(c => own === c.value);
        }
    };

    // 【模块 M18 · 渲染层：历史列表查询与渲染】
    // 负责把索引/原始记录转成历史列表 UI，包括搜索过滤、合集分组、分集显示、快照条目、
    // 状态标记、右键菜单和存储信息展示。播放悬浮窗与历史记录页面可复用同一套记录展示逻辑，
    // 通过 variant/options 区分具体场景，而不是各自维护一套互不一致的匹配规则。
