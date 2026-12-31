// 补封面写入必须"静默"：只更新索引、不广播记录变更，也不该让本页列表整表重画。
// 这条链路以前是自激环：滚动 → 新条目缺封面 → 补一条写一条 → 广播 → 整表重画 → 再滚动。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'bilibili-history.user.js'), 'utf8');
const EXPORT_TAIL = 'globalThis.bvhTest = { CoverService, RecordStore, CONFIG, normalizeCoverUrl };\n})(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues);';
const script = source.replace(
    /\bmainInit\(\)\.catch\(error => console\.error\([^\n]+\)\);\s*\}\)\(GM_getValue,\s*GM_setValue,\s*GM_deleteValue,\s*GM_listValues\);\s*$/,
    EXPORT_TAIL
);

// ── 最小运行时 ──
const records = new Map();
const writes = [];
const events = [];
const GM_getValue = (key, fallback) => (records.has(key) ? records.get(key) : fallback);
const GM_setValue = (key, value) => { writes.push(key); records.set(key, value); };
const GM_deleteValue = key => { records.delete(key); };
const GM_listValues = () => [...records.keys()];

class FakeElement {
    constructor(tag = 'div') {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.classList = {
            _set: new Set(),
            add(...names) { names.forEach(n => this._set.add(n)); },
            remove(...names) { names.forEach(n => this._set.delete(n)); },
            contains(name) { return this._set.has(name); },
            toggle(name) { this._set.has(name) ? this._set.delete(name) : this._set.add(name); }
        };
        this.innerHTML = '';
        this.textContent = '';
    }
    appendChild(child) { this.children.push(child); return child; }
    append(...list) { list.forEach(c => this.children.push(c)); }
    prepend(child) { this.children.unshift(child); return child; }
    replaceChildren(...list) { this.children = list; }
    remove() {}
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name] ?? null; }
    removeAttribute(name) { delete this[name]; }
    addEventListener() {}
    removeEventListener() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains() { return false; }
    getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
}

const listeners = new Map();
const win = {
    addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) { listeners.get(type)?.delete(handler); },
    dispatchEvent(event) {
        events.push(event.type);
        for (const handler of listeners.get(event.type) || []) handler(event);
        return true;
    },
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
    documentElement: new FakeElement('html'),
    head: new FakeElement('head'),
    body: new FakeElement('body'),
    createElement: tag => new FakeElement(tag),
    createTextNode: text => ({ textContent: text }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
};

class CustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
}

const context = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    queueMicrotask,
    crypto: webcrypto,
    navigator: { onLine: true, userAgent: 'node-test', language: 'zh-CN' },
    location: win.location,
    history: { pushState() {}, replaceState() {} },
    window: win,
    document: doc,
    CustomEvent,
    Event: CustomEvent,
    EventTarget: class { addEventListener() {} removeEventListener() {} dispatchEvent() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    URL, URLSearchParams, Blob,
    AbortController,
    fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ code: 0, data: { pic: 'https://i0.hdslb.com/bfs/archive/testcover.jpg' } })
    }),
    GM_getValue, GM_setValue, GM_deleteValue, GM_listValues,
    GM_addValueChangeListener: () => 0,
    GM_registerMenuCommand: () => 0,
    GM_addStyle: () => {},
    GM_download: () => {},
    unsafeWindow: win,
    atob: value => Buffer.from(value, 'base64').toString('binary'),
    btoa: value => Buffer.from(value, 'binary').toString('base64'),
    TextEncoder, TextDecoder,
    structuredClone
};
context.globalThis = context;
context.self = context;

// 预置一条带快照但没封面的记录
records.set('BV1xx411c7mD', {
    key: 'BV1xx411c7mD',
    title: '测试视频',
    authorName: 'UP',
    mediaType: 'video',
    watchCount: 3,
    lastTs: Date.now(),
    lastProgress: '30%',
    hasReachedWatchThreshold: true,
    snapshots: [{ ts: Date.now(), watchTimeStr: '2026-12-31 20:00:00', progress: '30%', pos: 120 }]
});

vm.createContext(context);
new vm.Script(script, { filename: 'bilibili-history.user.js' }).runInContext(context);

const api = context.bvhTest;
assert.ok(api, '产物应导出 CoverService/RecordStore/CONFIG');
const { CoverService, RecordStore, CONFIG } = api;

(async () => {
    CONFIG.COVER_RECORD = true;
    CONFIG.COVER_SHOW = true;

    let listRefreshSignals = 0;
    let coverFilled = 0;
    win.addEventListener('bvh-record-storage-changed', () => { listRefreshSignals += 1; });
    win.addEventListener('bvh-cover-filled', () => { coverFilled += 1; });

    const ok = await CoverService.fillOne('BV1xx411c7mD');
    assert.equal(ok, true, 'fillOne 应成功补到封面');

    const saved = records.get('BV1xx411c7mD');
    assert.match(String(saved.pic || ''), /hdslb\.com/, '封面应写回记录');

    assert.equal(listRefreshSignals, 0, '补封面写入不得广播记录变更（否则本页列表整表重画）');
    assert.equal(coverFilled, 1, '补封面成功后应派发一次 bvh-cover-filled，让列表就地换那一行');

    // 对照：非 silent 的普通写入仍然要通知，证明 silent 只是给补封面用的旁路，没把通知整体关掉。
    await RecordStore.updateCommitted('BV1xx411c7mD', raw => ({ ...raw, title: '改标题' }));
    assert.ok(listRefreshSignals >= 1, '普通写入仍应广播记录变更');

    console.log('cover-silent-write: 通过（补封面 0 次广播 / 1 次就地更新事件；普通写入照旧广播）');
})().catch(error => {
    console.error(error);
    process.exit(1);
});
