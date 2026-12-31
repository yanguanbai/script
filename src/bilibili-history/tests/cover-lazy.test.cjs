// 封面「看到才加载」(5.16.20)：
//   1) 渲染时只摆 data-src，一个请求都不发（src 缺失），滚动到才取图；
//   2) 取图失败时图位保留、定格成灰块，不再撤位 —— 撤位会让该行塌成完整排版，行高一变列表就窜。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'bilibili-history.user.js'), 'utf8');
const EXPORT_TAIL = 'globalThis.bvhTest = { HistoryListRenderer, CONFIG };\n})(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues);';
const script = source.replace(
    /\bmainInit\(\)\.catch\(error => console\.error\([^\n]+\)\);\s*\}\)\(GM_getValue,\s*GM_setValue,\s*GM_deleteValue,\s*GM_listValues\);\s*$/,
    EXPORT_TAIL
);

// ── 最小运行时 ──
const store = new Map();
const GM_getValue = (key, fallback) => (store.has(key) ? store.get(key) : fallback);
const GM_setValue = (key, value) => { store.set(key, value); };
const GM_deleteValue = key => { store.delete(key); };
const GM_listValues = () => [...store.keys()];

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        add(...names) { names.forEach(n => set.add(n)); },
        remove(...names) { names.forEach(n => set.delete(n)); },
        contains(name) { return set.has(name); },
        toggle(name) { set.has(name) ? set.delete(name) : set.add(name); },
        _set: set
    };
}

function makeElement(tag = 'div') {
    const attrs = new Map();
    return {
        tagName: String(tag).toUpperCase(),
        dataset: {},
        style: {},
        classList: makeClassList(),
        children: [],
        isConnected: true,
        innerHTML: '',
        textContent: '',
        setAttribute(n, v) { attrs.set(n, String(v)); },
        getAttribute(n) { return attrs.has(n) ? attrs.get(n) : null; },
        removeAttribute(n) { attrs.delete(n); },
        addEventListener(type, handler) {
            if (!this._handlers) this._handlers = new Map();
            if (!this._handlers.has(type)) this._handlers.set(type, []);
            this._handlers.get(type).push(handler);
        },
        removeEventListener() {},
        fire(type) { (this._handlers?.get(type) || []).forEach(h => h()); },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        closest() { return null; },
        contains() { return false; },
        appendChild(child) { this.children.push(child); return child; },
        append(...list) { this.children.push(...list); },
        prepend(child) { this.children.unshift(child); return child; },
        replaceChildren(...list) { this.children = list; },
        remove() {},
        getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
    };
}

const win = {
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    location: { href: 'https://www.bilibili.com/', host: 'www.bilibili.com', pathname: '/', search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: cb => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: id => clearTimeout(id),
    requestIdleCallback: cb => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 8 }), 0),
    cancelIdleCallback: id => clearTimeout(id),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    open() {},
    console
};
const doc = {
    readyState: 'complete',
    documentElement: makeElement('html'),
    head: makeElement('head'),
    body: makeElement('body'),
    createElement: tag => makeElement(tag),
    createTextNode: text => ({ textContent: text }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {}
};

class CustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
}

const sandbox = {
    window: win,
    document: doc,
    globalThis: {},
    GM_getValue, GM_setValue, GM_deleteValue, GM_listValues,
    GM_xmlhttpRequest: () => ({ abort() {} }),
    unsafeWindow: win,
    location: win.location,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    requestIdleCallback: win.requestIdleCallback,
    cancelIdleCallback: win.cancelIdleCallback,
    fetch: () => Promise.reject(new Error('no network in test')),
    Event: CustomEvent,
    CustomEvent,
    MutationObserver: class { observe() {} disconnect() {} },
    getComputedStyle: win.getComputedStyle,
    matchMedia: win.matchMedia,
    console,
    crypto: webcrypto,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    navigator: { userAgent: 'node', language: 'zh-CN' },
    performance: { now: () => Date.now() }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(script, sandbox);

const { HistoryListRenderer: R, CONFIG } = sandbox.bvhTest;

// ── 1. 渲染只给 data-src，不给 src ──
CONFIG.COVER_SHOW = true;
const PIC_A = 'https://i0.hdslb.com/bfs/archive/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg';
const tagA = R._coverTag(PIC_A);
assert.ok(tagA.includes('data-src='), `应输出 data-src 占位，实际：${tagA}`);
assert.ok(!/\ssrc="/.test(tagA), `渲染时不能带 src（否则就是一次性全量取图），实际：${tagA}`);
assert.ok(tagA.includes('bvh-cover-loading'), '未取图前应显示骨架扫光');

// ── 2. 进可视区才取图：data-src → src ──
const img = makeElement('img');
img.classList.add('bvh-cover', 'bvh-cover-loading');
img.setAttribute('data-src', PIC_A);
R._loadCover(img);
assert.equal(img.getAttribute('src'), PIC_A, '进入可视区应换上 src');
assert.equal(img.getAttribute('data-src'), null, '换上 src 后应摘掉 data-src，避免重复取');
img.fire('load');
assert.ok(!img.classList.contains('bvh-cover-loading'), '出图后应去掉骨架类');

// ── 3. 取图失败：图位保留、定格灰块、不再重试 ──
const PIC_B = 'https://i0.hdslb.com/bfs/archive/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg';
const img2 = makeElement('img');
img2.classList.add('bvh-cover', 'bvh-cover-loading');
img2.setAttribute('data-src', PIC_B);
R._loadCover(img2);
img2.fire('error');
assert.equal(img2.getAttribute('src'), null, '失败后不应留着坏地址反复请求');
assert.ok(img2.classList.contains('bvh-cover-miss'), '失败应定格为 miss 占位');
assert.ok(!img2.classList.contains('bvh-cover-loading'), '失败后不该继续扫光');

// ── 4. 已判失败的地址，再渲染直接给占位灰块，不产生请求 ──
const tagB = R._coverTag(PIC_B);
assert.ok(tagB.includes('bvh-cover-miss'), `已判失败应直接给 miss 占位，实际：${tagB}`);
assert.ok(!tagB.includes('data-src'), '已判失败不该再挂 data-src 去重试');

// ── 5. 图位存在即定排版：绑定不再删图、不改行结构 ──
const li = makeElement('li');
const img3 = makeElement('img');
img3.classList.add('bvh-cover');
li.appendChild(img3);
R._bindCoverFallback(li, img3);
assert.ok(li.classList.contains('bvh-has-cover'), '有图位就必须标记 bvh-has-cover');
assert.equal(li.children.length, 1, '绑定阶段不得移除图位');
img3.fire('error');
assert.equal(li.children.length, 1, '失败也不得移除图位（否则行高变化、滚动位置被顶走）');
assert.ok(li.classList.contains('bvh-has-cover'), '失败后排版标记仍保留');

console.log('cover-lazy: ok');
