    const CardDom = {
        // 判断文本是否像卡片标签，过滤明显不是标签的内容。
        isTagText(raw) {
            const t = String(raw || '').replace(/\s+/g, ' ').trim();
            if (!t || t.length > 12) return false;
            if (/^\d{1,2}:\d{2}$/.test(t)) return false;
            if (/\d{1,2}:\d{2}\/\d{1,2}:\d{2}/.test(t)) return false;
            if (/^\d+(\.\d+)?%$/.test(t)) return false;
            return true;
        },

        // 从卡片 DOM 的多个可能位置收集标签文本并去重。
        extractRawCardTags(card) {
            const result = [];
            const push = txt => {
                const t = String(txt || '').replace(/\s+/g, ' ').trim();
                if (t && !result.includes(t)) result.push(t);
            };

            const containerSelectors = [
                '.bili-cover-card__tags', '.bili-cover-card__tag',
                '.video-card__tags', '.bili-video-card__tags', '.cover-tags'
            ];

            for (const sel of containerSelectors) {
                const els = card?.querySelectorAll?.(sel) || [];
                for (const el of els) {
                    const children = Array.from(el.children || []);
                    if (children.length) {
                        children.forEach(c => {
                            const t = c.innerText || c.textContent;
                            if (this.isTagText(t)) push(t);
                        });
                    } else {
                        const t = el.innerText || el.textContent;
                        if (this.isTagText(t)) push(t);
                    }
                }
                if (result.length) break;
            }

            if (!result.length) {
                const cover = card?.querySelector?.('a[href*="/video/"], a[href*="/bangumi/play/"]')
                || card?.querySelector?.('.bili-cover-card');
                if (cover) {
                    const seen = new Set();
                    const walk = node => {
                        Array.from(node.childNodes || []).forEach(n => {
                            if (n.nodeType === Node.TEXT_NODE) {
                                const t = (n.textContent || '').replace(/\s+/g, ' ').trim();
                                if (t && !seen.has(t)) {
                                    seen.add(t);
                                    push(t);
                                }
                            } else if (n.nodeType === Node.ELEMENT_NODE) {
                                if (n.matches?.('svg, i, .bili-cover-card__progress, .bili-cover-card__stats, a[href]')) return;
                                if (!n.querySelector?.('a[href], .bili-cover-card__stats, .bili-cover-card__progress')) {
                                    const t = n.innerText || n.textContent;
                                    if (this.isTagText(t)) push(t);
                                }
                                walk(n);
                            }
                        });
                    };
                    walk(cover);
                }
            }
            return result;
        },

        // 从卡片中提取指向视频、番剧或直播的链接。
        extractCardHref(card) {
            const anchor = card?.querySelector?.('a[href*="/video/"], a[href*="/bangumi/play/"], a[href*="live.bilibili.com/"]')
            || card?.querySelector?.('a.bili-cover-card[href]');
            return String(anchor?.getAttribute('href') || '');
        },

        // 把卡片链接解析为统一的内容身份信息。
        extractIdentity(href) {
            const h = String(href || '');
            if (!/bilibili\.com|b23\.tv/.test(h)) return null;
            const parsed = RecordKey.parse(h);
            if (!parsed) return null;
            return { type: parsed.type, key: parsed.key };
        },

        // 从卡片的作者链接或作者文本中提取作者名称。
        extractAuthorFromCard(card) {
            const a = card?.querySelector('.bili-video-card__author, a.bili-video-card__author, .bili-video-card__subtitle a[href*="space.bilibili.com"], .info__bottom a.subtitle[href*="space.bilibili.com"]');
            return a?.querySelector('.bili-video-card__text span:last-child, .text')?.textContent?.trim()
            || a?.textContent?.trim() || '';
        },

        // 从当前视频页读取作者名称。
        extractAuthorFromVideoPage(identityType = '') {
            // 番剧/国创/电影/电视剧没有 UP 主；这里不返回空值就会被推荐位、评论区里的
            // 路人头像链接带出一个完全无关的 UP 名。
            if (identityType === 'bangumi') return '';
            const panel = document.querySelector('.up-panel-container, .up-info-container');
            if (!panel) return '';
            const nameEl = panel.querySelector('.up-name');
            return nameEl?.childNodes?.[0]?.textContent?.trim() || nameEl?.textContent?.trim() || '';
        },

        // 从当前视频页读取平台标签。
        //
        // 播放页正文下方本来就渲染着标签区，看一次视频就能顺手拿到，不必再请求接口——
        // 接口按 BV 一条条取，量大了会被风控，页面读取没有这个代价。
        // 选择器按新旧两版页面排布都覆盖：现在的 tag-panel 与老版的 #tag-list 都是 a.tag 结构。
        readPageTags() {
            const selectors = [
                '#v_tag a.tag', '#v_tag a[href*="/tag/"]',
                '.video-tag-container a.tag', '.video-tag a.tag',
                '.tag-panel a.tag', 'ul.tag-list a.tag', '#tag-list a.tag',
                '.video-tags a.tag'
            ];
            const result = [];
            const seen = new Set();
            for (const sel of selectors) {
                let els;
                try { els = document.querySelectorAll(sel); } catch (_) { continue; }
                if (!els || !els.length) continue;
                els.forEach(el => {
                    const text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
                    // 标签区里可能混着「标签」「添加标签」这类按钮，按长度与文案排除。
                    if (!text || text.length > 24) return;
                    if (text === '标签' || /添加标签|更多标签/.test(text)) return;
                    const href = String(el.getAttribute('href') || '');
                    if (href && !/\/tag\/|search.*keyword|tagid=/.test(href)) return;
                    if (seen.has(text)) return;
                    seen.add(text);
                    result.push(text);
                });
                // 命中一个容器就不再往下找，避免把推荐位上的同名标签也算进来。
                if (result.length) break;
            }
            return result.slice(0, 20);
        },

        // 合并作者信息，避免空值或重复同步覆盖已有有效数据。
        mergeAuthorMetadata(record, incoming) {
            if (!record || typeof incoming !== 'string') return record;
            const normalizedIncoming = incoming.trim();
            if (normalizedIncoming && normalizedIncoming !== String(record.authorName || '').trim()) {
                record.authorName = normalizedIncoming;
            }
            record.schemaVersion = 2;
            return record;
        }
    };

    // ── 官方历史同步：读取 /history 页面卡片，与本地记录对账（同分钟 / 连续播放判定） ──
    // 【模块 M20 · 采集层：B 站官方历史记录同步】
    // 读取官方历史页面中的视频条目和观看时间/进度，将其合并进本地记录，并维护同步设置与去重规则。
    // 官方历史时间通常只有分钟精度，而播放页采集精确到秒；因此同步需要与本地快照规则协作，
    // 防止同一次持续播放被重复计数，同时保留真正再次观看时的快照。
