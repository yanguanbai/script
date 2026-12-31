// 重画时的滚动位置：光记 scrollTop 数值不够——重画从第 1 条重新铺，翻到深处时列表还没那么长，
// scrollTop 设不回去，位置就被"顶"到上面。这里用可控 DOM 验证"按视口顶部那条记录校正"的数学。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'bilibili-history.user.js'), 'utf8');
const tail = /\bmainInit\(\)\.catch\(error => console\.error\([^\n]+\)\);\s*\}\)\(GM_getValue,\s*GM_setValue,\s*GM_deleteValue,\s*GM_listValues\);\s*$/;
assert.match(source, tail, '产物尾部结构变了，测试需要同步更新');
const script = source.replace(tail, 'globalThis.bvhTest = { HistoryListRenderer, CONFIG };\n})(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues);');

// ── 迷你 DOM：只实现 renderTasks 用得到的部分 ──
const LIST_HEIGHT = 400;
const ROW_HEIGHT = 60;

let scrollTop = 0;

class El {
    constructor(tag = 'div') {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.dataset = {};
        this.style = {};
        this.className = '';
        this.textContent = '';
        this._set = new Set();
        const self = this;
        this.classList = {
            add(...n) { n.forEach(x => self._set.add(x)); },
            remove(...n) { n.forEach(x => self._set.delete(x)); },
            contains(n) { return self._set.has(n); },
            toggle(n) { self._set.has(n) ? self._set.delete(n) : self._set.add(n); }
        };
    }
    get isConnected() { let n = this; while (n) { if (n === document.body) return true; n = n.parentNode; } return false; }
    get scrollTop() { return this === bodyList ? scrollTop : (this._scrollTop || 0); }
    set scrollTop(v) {
        // 真实浏览器里 scrollTop 会被内容高度钳住：内容只有 120 条时设 10000 只能拿到 6800。
        const max = Math.max(0, this.scrollHeight - LIST_HEIGHT);
        const value = Math.min(Math.max(0, Number(v) || 0), max);
        if (this === bodyList) scrollTop = value;
        else this._scrollTop = value;
    }
    get scrollHeight() { return this.children.length * ROW_HEIGHT; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...list) { list.forEach(c => this.appendChild(c)); }
    prepend(child) { child.parentNode = this; this.children.unshift(child); return child; }
    remove() {
        const p = this.parentNode;
        if (!p) return;
        p.children = p.children.filter(c => c !== this);
        this.parentNode = null;
    }
    replaceChildren(...list) {
        this.children.forEach(c => { c.parentNode = null; });
        this.children = [];
        list.forEach(c => this.appendChild(c));
    }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name] ?? null; }
    removeAttribute(name) { delete this[name]; }
    addEventListener() {}
    removeEventListener() {}
    click() {}
    closest() { return null; }
    contains(node) {
        if (node === this) return true;
        return this.children.some(c => c.contains?.(node));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
        const out = [];
        const walk = node => {
            for (const child of node.children) {
                if (matches(child, sel)) out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }
    getBoundingClientRect() {
        // 列表内的行按"序号 × 行高 − 当前滚动量"动态算位置，等价真实布局，
        // 这样重画过程中新行追加进来时坐标也是对的。
        if (this.parentNode === bodyList) {
            const index = bodyList.children.indexOf(this);
            const top = index * ROW_HEIGHT - scrollTop;
            return { top, bottom: top + ROW_HEIGHT, left: 0, right: 0, width: 600, height: ROW_HEIGHT };
        }
        return { top: 0, bottom: LIST_HEIGHT, left: 0, right: 0, width: 600, height: LIST_HEIGHT };
    }
}

function matches(el, sel) {
    const hasClass = name => el.classList.contains(name)
        || String(el.className || '').split(/\s+/).includes(name);
    if (sel === 'li') return el.tagName === 'LI';
    if (sel === 'li[data-record-key]') return el.tagName === 'LI' && !!el.dataset.recordKey;
    if (sel === '.bvh-list-more') return hasClass('bvh-list-more');
    if (sel === 'img.bvh-cover[data-src]') return el.tagName === 'IMG' && !!el['data-src'];
    return false;
}

// 列表的每条 li 在"当前滚动位置"下的坐标要跟真实布局一致：top = index*60 - scrollTop
function syncRects(list) {
    let index = 0;
    for (const li of list.children) {
        li._rectTop = 0;                    // 先占位，下面按序修正
        li._rectTop = index * ROW_HEIGHT - scrollTop;
        index += 1;
    }
}

const bodyList = new El('ul');
bodyList.id = 'bvh-history-list';

const listeners = new Map();
const document = {
    body: new El('body'),
    head: new El('head'),
    documentElement: new El('html'),
    readyState: 'complete',
    createElement: tag => new El(tag),
    createTextNode: t => ({ textContent: t }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
};
document.body.appendChild(bodyList);

const win = {
    addEventListener(type, h) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(h); },
    removeEventListener() {},
    dispatchEvent() { return true; },
    location: { href: 'https://www.bilibili.com/history', host: 'www.bilibili.com', pathname: '/history', search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    // 同步 rAF：帧立即执行，测的是"画到哪、滚到哪"的数学，不受真实调度影响
    requestAnimationFrame: cb => { cb(0); return 0; },
    cancelAnimationFrame() {},
    setTimeout, clearTimeout, setInterval, clearInterval,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    console
};

const records = new Map();
const context = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    crypto: webcrypto,
    navigator: { onLine: true, userAgent: 'node-test', language: 'zh-CN' },
    location: win.location,
    history: { pushState() {}, replaceState() {} },
    window: win,
    document,
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    EventTarget: class { addEventListener() {} removeEventListener() {} dispatchEvent() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    URL, URLSearchParams, Blob, AbortController,
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    GM_getValue: (k, d) => (records.has(k) ? records.get(k) : d),
    GM_setValue: (k, v) => { records.set(k, v); },
    GM_deleteValue: k => { records.delete(k); },
    GM_listValues: () => [...records.keys()],
    GM_addValueChangeListener: () => 0,
    GM_registerMenuCommand: () => {},
    GM_addStyle: () => {},
    GM_download: () => {},
    unsafeWindow: win,
    atob: v => Buffer.from(v, 'base64').toString('binary'),
    btoa: v => Buffer.from(v, 'binary').toString('base64'),
    TextEncoder, TextDecoder, structuredClone
};
context.globalThis = context;
context.self = context;

vm.createContext(context);
new vm.Script(script, { filename: 'bilibili-history.user.js' }).runInContext(context);

const { HistoryListRenderer } = context.bvhTest;
assert.ok(HistoryListRenderer, '应导出 HistoryListRenderer');

const TOTAL = 300;
const buildTasks = () => Array.from({ length: TOTAL }, (_, i) => () => {
    const li = new El('li');
    li.dataset.recordKey = 'K' + (i + 1);
    li.textContent = '条目 ' + (i + 1);
    return li;
});

// ── 第一次渲染：画满第一批就停手（有哨兵） ──
HistoryListRenderer.renderTasks(bodyList, buildTasks(), {});
const firstBatch = bodyList.children.filter(li => li.dataset.recordKey).length;
assert.ok(firstBatch === 120, `首屏应画 120 条，实际 ${firstBatch}`);
assert.ok(bodyList.querySelector('.bvh-list-more'), '首屏画满后应挂"继续往下加载"哨兵');

// ── 续画到全部画完 ──
let guard = 0;
while (bodyList.querySelector('.bvh-list-more') && guard++ < 20) {
    bodyList._bvhResume?.();
}
const drawn = bodyList.children.filter(li => li.dataset.recordKey).length;
assert.equal(drawn, TOTAL, `续画后应画出全部 ${TOTAL} 条，实际 ${drawn}`);

// ── 滚到深处：这个位置在"只画了 120 条"的时候根本滚不到（7200px 封顶），
//    旧逻辑直接设 scrollTop 会被钳到最底，位置就丢了 —— 正是用户说的"被顶掉"。
const DEEP = 10000;
scrollTop = DEEP;
const listTop = 0;
const visible = bodyList.children.find(li => li.getBoundingClientRect().bottom > listTop + 1);
const anchorKey = visible.dataset.recordKey;
const anchorOffset = visible.getBoundingClientRect().top - listTop;
assert.equal(anchorKey, 'K167', `${DEEP}px 处视口顶部应为第 167 条：${anchorKey}`);

// ── 模拟"存储变更触发的重画"：同样的 preserveScrollTop 再来一遍 ──
const beforeScrollTop = scrollTop;
HistoryListRenderer.renderTasks(bodyList, buildTasks(), { preserveScrollTop: beforeScrollTop });

const afterAnchor = bodyList.children.find(li => li.dataset.recordKey && li.getBoundingClientRect().bottom > listTop + 1);
assert.ok(afterAnchor, '重画后应有条目落在视口内');
assert.equal(afterAnchor.dataset.recordKey, anchorKey, '重画后视口顶部应还是同一条记录（位置没被顶掉）');
const afterOffset = afterAnchor.getBoundingClientRect().top - listTop;
assert.ok(Math.abs(afterOffset - anchorOffset) <= 1, `重画后相对偏移应保持：${anchorOffset} → ${afterOffset}`);
assert.ok(Math.abs(scrollTop - beforeScrollTop) <= 1, `重画后 scrollTop 应回到原位：${beforeScrollTop} → ${scrollTop}`);

// ── 对照组：如果只按数值恢复（旧做法），重画瞬间列表只有 120 条，
//    10000px 会被钳到 scrollHeight - 400 = 6800，位置就丢了。
{
    const oldList = new El('ul');
    document.body.appendChild(oldList);
    for (let i = 1; i <= 120; i++) {
        const li = new El('li');
        li.dataset.recordKey = 'K' + i;
        oldList.appendChild(li);
    }
    const clamped = (() => { oldList.scrollTop = DEEP; return oldList.scrollTop; })();
    assert.ok(clamped < DEEP - 1000, `只设数值会被钳住（${DEEP} → ${clamped}），这就是位置被顶掉的来由`);
    oldList.remove();
}

console.log(`scroll-anchor: 通过（重画前 scrollTop=${beforeScrollTop} 锚点=${anchorKey} 偏移=${anchorOffset}；`
    + `重画后 scrollTop=${scrollTop} 锚点=${afterAnchor.dataset.recordKey} 偏移=${afterOffset}）`);
