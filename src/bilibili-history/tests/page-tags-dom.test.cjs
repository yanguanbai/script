/**
 * 播放页标签读取的 DOM 回归测试。
 *
 * 用播放页真实结构（2026-12 实测）搭一棵最小 DOM：标签区为
 *   .video-tag-container > .tag-panel > .tag
 *     .bgm-tag > .tag-link           背景音乐引用「发现《歌名》」
 *     .topic-tag > a.tag-link        活动话题「动画种草激励计划」
 *     .ordinary-tag > a.tag-link     真实标签
 * 以及折叠后 display:none 的 .tag。
 *
 * 直接执行 modules/14-card-dom.js 里的 readPageTags，断言只取真实标签。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MODULE_DIR = path.join(__dirname, '..', 'modules');

// —— 最小 DOM：只实现 readPageTags 用到的查询能力 ——

function matchSimple(node, selector) {
    // 支持 tag、.class、tag.class、tag[attr*="value"]
    const attrMatch = selector.match(/^([a-z]*)\[([\w-]+)([*^$]?)=?"?([^"\]]*)"?\]$/i);
    if (attrMatch) {
        const [, tag, attr, op, value] = attrMatch;
        if (tag && node.tagName !== tag.toLowerCase()) return false;
        const actual = String(node.attrs[attr] || '');
        if (op === '*') return actual.includes(value);
        if (op === '^') return actual.startsWith(value);
        if (op === '$') return actual.endsWith(value);
        return actual === value;
    }
    const classMatch = selector.match(/^([a-z]*)((?:\.[\w-]+)+)$/i);
    if (classMatch) {
        const [, tag, classes] = classMatch;
        if (tag && node.tagName !== tag.toLowerCase()) return false;
        const own = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
        return classes.split('.').filter(Boolean).every(name => own.has(name));
    }
    if (selector.startsWith('.')) {
        return String(node.className || '').split(/\s+/).includes(selector.slice(1));
    }
    return node.tagName === selector.toLowerCase();
}

function matchCompound(node, selector) {
    // 后代组合：'.tag-panel a.tag-link' 逐段由右向左回溯祖先
    const parts = String(selector).trim().split(/\s+/);
    if (!matchSimple(node, parts[parts.length - 1])) return false;
    let index = parts.length - 2;
    let cursor = node.parent;
    while (index >= 0 && cursor) {
        if (matchSimple(cursor, parts[index])) index--;
        cursor = cursor.parent;
    }
    return index < 0;
}

function matchesAny(node, selector) {
    return selector.split(',').map(item => item.trim()).filter(Boolean).some(sel => matchCompound(node, sel));
}

function makeNode(tagName, className, text = '', attrs = {}) {
    const node = {
        tagName: String(tagName).toLowerCase(),
        className: className || '',
        attrs,
        textContent: text,
        parent: null,
        children: [],
        getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; },
        appendChild(child) { child.parent = node; node.children.push(child); return child; },
        closest(selector) {
            let cursor = node;
            while (cursor) {
                if (matchesAny(cursor, selector)) return cursor;
                cursor = cursor.parent;
            }
            return null;
        },
        querySelectorAll(selector) {
            const found = [];
            const walk = current => {
                for (const child of current.children) {
                    if (matchesAny(child, selector)) found.push(child);
                    walk(child);
                }
            };
            walk(node);
            return found;
        }
    };
    return node;
}

function buildPage() {
    const root = makeNode('div', 'root');
    const container = makeNode('div', 'video-tag-container');
    const panel = makeNode('div', 'tag-panel');
    root.appendChild(container);
    container.appendChild(panel);

    const addTag = (className, text, href) => {
        const holder = makeNode('div', 'tag');
        const inner = makeNode('div', className);
        const link = makeNode('a', 'tag-link', text, href ? { href } : {});
        holder.appendChild(inner);
        inner.appendChild(link);
        panel.appendChild(holder);
    };

    // 背景音乐引用与活动话题：都不是内容标签
    addTag('bgm-tag', '发现《恭喜发财》', 'https://www.bilibili.com/audio/au1051059');
    addTag('topic-tag', '动画种草激励计划', 'https://m.bilibili.com/topic-detail?topic_id=1145143');
    // 真实标签
    addTag('ordinary-tag', '跨年', 'https://search.bilibili.com/all?keyword=跨年');
    addTag('ordinary-tag', 'mygo', 'https://search.bilibili.com/all?keyword=mygo');
    addTag('ordinary-tag', '凑企鹅', 'https://search.bilibili.com/all?keyword=凑企鹅');
    addTag('ordinary-tag', '新年', 'https://search.bilibili.com/all?keyword=新年');
    // 折叠后 display:none 的标签仍然要读
    const hiddenHolder = makeNode('div', 'tag not-btn-tag', '', { style: 'display: none;' });
    const hiddenInner = makeNode('div', 'ordinary-tag');
    const hiddenLink = makeNode('a', 'tag-link', '高松灯', { href: 'https://search.bilibili.com/all?keyword=高松灯' });
    hiddenHolder.appendChild(hiddenInner);
    hiddenInner.appendChild(hiddenLink);
    panel.appendChild(hiddenHolder);

    return root;
}

function loadCardDom(root) {
    const source = fs.readFileSync(path.join(MODULE_DIR, '14-card-dom.js'), 'utf8');
    const document = {
        querySelector(selector) {
            if (matchesAny(root, selector)) return root;
            return root.querySelectorAll(selector)[0] || null;
        },
        querySelectorAll(selector) { return root.querySelectorAll(selector); }
    };
    // 14-card-dom.js 是一段模块片段，求值后取回 CardDom 对象
    const factory = new Function('document', 'window', `'use strict';\n${source}\nreturn CardDom;`);
    return factory(document, {});
}

test('播放页只取真实标签，排除背景音乐引用与活动话题', () => {
    const CardDom = loadCardDom(buildPage());
    const tags = CardDom.readPageTags();
    assert.deepEqual(tags, ['跨年', 'mygo', '凑企鹅', '新年', '高松灯']);
    assert.equal(tags.includes('发现《恭喜发财》'), false);
    assert.equal(tags.includes('动画种草激励计划'), false);
});

test('折叠（display:none）的标签同样读得到', () => {
    const CardDom = loadCardDom(buildPage());
    assert.ok(CardDom.readPageTags().includes('高松灯'));
});

test('旧版结构与新结构并存时，仍按真实标签优先', () => {
    // 只有 #v_tag 容器的老页面，标签是 a.tag 形式，BGM 与话题同样要排除
    const root = makeNode('div', 'root');
    const legacy = makeNode('div', 'video-tag', '', { id: 'v_tag' });
    root.appendChild(legacy);
    const add = (className, text, href) => {
        const node = makeNode('div', className);
        const link = makeNode('a', 'tag', text, { href });
        node.appendChild(link);
        legacy.appendChild(node);
    };
    add('bgm-tag', '发现《赤伶》', 'https://www.bilibili.com/audio/au1');
    add('ordinary-tag', '原神', 'https://search.bilibili.com/all?keyword=原神');
    add('ordinary-tag', '抽卡', 'https://search.bilibili.com/all?keyword=抽卡');
    const tags = loadCardDom(root).readPageTags();
    assert.deepEqual(tags, ['原神', '抽卡']);
});
