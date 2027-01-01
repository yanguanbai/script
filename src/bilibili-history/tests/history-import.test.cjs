// Exercise the actual userscript importer against an isolated GM mock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'bilibili-history.user.js'), 'utf8');
assert.match(source, /\bmainInit\(\)\.catch\(error => console\.error\([^\n]+\)\);\s*\}\)\(GM_getValue,\s*GM_setValue,\s*GM_deleteValue,\s*GM_listValues\);\s*$/);
const script = source.replace(/\bmainInit\(\)\.catch\(error => console\.error\([^\n]+\)\);\s*\}\)\(GM_getValue,\s*GM_setValue,\s*GM_deleteValue,\s*GM_listValues\);\s*$/, 'globalThis.bvhTest = { StorageApi, RecordStore, RecordNormalizer, RecordKey, SearchQuery, HistoryListRenderer, mergeContainers, applyContainerTitle, repairCollectionPartTitles, resolveSiblingCollectionTitle, groupContainersByCollectionKey, collectionPartIdentity, ColdArchiveStore, ColdArchiveApi, StorageRouter, DevMode, pickThemeSettings, normalizeCoverUrl, CoverService, CONFIG };\n})(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues);');
const records = new Map();
const databases = new Map();
let failWrites = false;
let importCompletion = Promise.resolve();
const later = callback => queueMicrotask(callback);
const indexedDB = {
  async databases() { return [...databases.keys()].map(name => ({ name })); },
  open(name) {
    const request = {};
    later(() => {
      let db = databases.get(name);
      if (!db) {
        db = mockDatabase({ id: name.slice('bvh_cold_'.length), name, createdAt: Date.now(), archivedAt: 0, count: 0, minTs: 0, maxTs: 0 }, []);
        databases.set(name, db);
        let aborted = false;
        request.result = db;
        request.transaction = { abort() { aborted = true; } };
        request.onupgradeneeded?.();
        if (aborted) {
          databases.delete(name);
          request.error = new Error('aborted');
          request.onerror?.();
          return;
        }
      }
      request.result = db;
      request.onsuccess?.();
    });
    return request;
  },
  deleteDatabase(name) {
    const request = {};
    later(() => { databases.delete(name); request.onsuccess?.(); });
    return request;
  }
};
function mockDatabase(meta, rows = []) {
  const stores = {
    metadata: new Map([['database', { key: 'database', ...meta }]]),
    records: new Map(rows.map(row => [row.key, row]))
  };
  return {
    objectStoreNames: { contains(name) { return Object.hasOwn(stores, name); } },
    createObjectStore(name) { stores[name] = new Map(); return {}; },
    transaction(names) {
      const tx = { oncomplete: null, onerror: null, onabort: null, pending: 0, completionQueued: false };
      const checkComplete = () => {
        if (tx.pending || tx.completionQueued) return;
        tx.completionQueued = true;
        later(() => { tx.completionQueued = false; if (!tx.pending) tx.oncomplete?.(); });
      };
      const schedule = callback => {
        tx.pending++;
        later(() => {
          try { callback(); } finally { tx.pending--; checkComplete(); }
        });
      };
      tx.objectStore = name => {
        const store = stores[name];
        return {
          get(key) {
            const request = {};
            schedule(() => { request.result = store.get(key) || null; request.onsuccess?.(); });
            return request;
          },
          count() {
            const request = {};
            schedule(() => { request.result = store.size; request.onsuccess?.(); });
            return request;
          },
          put(value) {
            const request = {};
            if (failWrites) {
              request.error = new Error('mock quota failure');
              schedule(() => { request.onerror?.(); tx.onerror?.(); });
              return request;
            }
            store.set(value.key, value);
            schedule(() => { request.result = value.key; request.onsuccess?.(); });
            return request;
          },
          add(value) {
            const request = {};
            store.set(value.key, value);
            schedule(() => { request.result = value.key; request.onsuccess?.(); });
            return request;
          },
          delete(key) {
            const request = {};
            store.delete(key);
            schedule(() => { request.onsuccess?.(); });
            return request;
          },
          openCursor(range) {
            const request = {};
            // 真实 IndexedDB 按主键字典序遍历，range 用来从上次位置续读；mock 照此实现，
            // 否则分页扫描的"漏行 / 重行"在测试里根本测不出来。
            const keys = [...store.keys()].sort();
            let index = 0;
            if (range && range.lower != null) {
              while (index < keys.length && (range.open ? keys[index] <= range.lower : keys[index] < range.lower)) index += 1;
            }
            const advance = () => schedule(() => {
              if (index >= keys.length) { request.result = null; request.onsuccess?.(); return; }
              const key = keys[index];
              request.result = { key, primaryKey: key, value: store.get(key), continue() { index++; advance(); } };
              request.onsuccess?.();
            });
            advance();
            return request;
          }
        };
      };
      return tx;
    },
    close() {}
  };
}
let fixture = null;
let lastMessage = '';
const ctx = {
  GM_getValue(key, fallback = undefined) { return records.has(key) ? structuredClone(records.get(key)) : fallback; },
  GM_setValue(key, value) { records.set(key, structuredClone(value)); },
  GM_deleteValue(key) { records.delete(key); },
  GM_listValues() { return [...records.keys()]; },
  GM_addValueChangeListener() {},
  confirm() { return true; },
  alert(message) { lastMessage = message; },
  console,
  Date, Math, JSON, Set, Map, Promise, URL, crypto: webcrypto,
  location: { hostname: 'www.bilibili.com', pathname: '/history', href: 'https://www.bilibili.com/history' },
  indexedDB,
  window: { indexedDB, dispatchEvent() {}, addEventListener() {}, requestAnimationFrame: cb => cb() },
  document: {
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      assert.equal(tag, 'input');
      return { click() { this.onchange({ target: { files: [{}] } }); } };
    },
    getElementById() { return null; }
  },
  CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
  FileReader: class {
    readAsText() { importCompletion = Promise.resolve(this.onload({ target: { result: JSON.stringify(fixture) } })); }
  },
  // 补齐的冷却与休整都靠 setTimeout 计时；原来这里是空实现，会让相关用例直接挂死，
  // 所以接到 node 的真实定时器上（其它用例只当它是"秒回"，不受影响）。
  setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: id => clearTimeout(id),
  requestAnimationFrame() {},
  // 分页扫描靠主键范围续读，沙箱必须提供它，否则会退化成一次读完。
  IDBKeyRange: { lowerBound: (value, open) => ({ lower: value, open: !!open }) },
};
vm.createContext(ctx);
vm.runInContext(script, ctx, { filename: 'Bilibili-history.user.js' });
const { StorageApi, RecordStore, RecordNormalizer, SearchQuery, HistoryListRenderer, collectionPartIdentity, mergeContainers, applyContainerTitle, repairCollectionPartTitles, resolveSiblingCollectionTitle, groupContainersByCollectionKey, ColdArchiveStore, ColdArchiveApi, StorageRouter, DevMode, pickThemeSettings } = ctx.bvhTest;

// 5.15.5：长时间闲置后油猴首读可能为空，主题要能退回页面镜像，而不是掉回默认粉。
const themeStateBlue = { version: 3, activePreset: 'blue', themes: { blue: { accent: '#00a1d6' } } };
assert.equal(pickThemeSettings(themeStateBlue, null), themeStateBlue, '油猴读到有效设置时以油猴为准');
assert.equal(pickThemeSettings(null, themeStateBlue), themeStateBlue, '油猴首读为空时退回页面镜像，不再落到默认粉');
assert.equal(pickThemeSettings(null, { version: 2, activePreset: 'blue', themes: {} }), null, '旧结构镜像不当作有效设置');
assert.equal(pickThemeSettings(undefined, undefined), null, '两边都没有时由上层落到默认粉');

// 5.15.6：点击记录打开视频要续播到上次位置，用 B 站原生 t 参数；边界口径见 RecordKey.pickResumeSecond。
const recordKey = ctx.bvhTest.RecordKey;
assert.equal(recordKey.buildUrl('BV1xx411c7mD'), 'https://www.bilibili.com/video/BV1xx411c7mD',
  '没有续播秒数时仍拼裸链接');
assert.equal(recordKey.buildUrl('BV1xx411c7mD', { startSeconds: 90 }), 'https://www.bilibili.com/video/BV1xx411c7mD?t=90',
  '普通视频追加 ?t=');
assert.equal(recordKey.buildUrl('BV1xx411c7mD?p=3', { startSeconds: 90 }), 'https://www.bilibili.com/video/BV1xx411c7mD?p=3&t=90',
  '分 P 键自带 ? 时用 & 追加，p 与 t 同时生效');
assert.equal(recordKey.buildUrl('ep1234', { startSeconds: 90 }), 'https://www.bilibili.com/bangumi/play/ep1234?t=90',
  '番剧单集也带 t');
assert.equal(recordKey.buildUrl('ss1234', { startSeconds: 90 }), 'https://www.bilibili.com/bangumi/play/ss1234',
  '整季不带 t：季记录的快照秒数属于某一集，套在季地址上会与落地的集错位');
assert.equal(recordKey.buildUrl('ss1234'), 'https://www.bilibili.com/bangumi/play/ss1234', '整季没有秒数时仍是裸链接');
assert.equal(recordKey.buildUrl('live12345', { startSeconds: 90 }), 'https://live.bilibili.com/12345',
  '直播没有秒数概念，不续播');
assert.equal(recordKey.buildUrl('BV1xx411c7mD', { startSeconds: 0 }), 'https://www.bilibili.com/video/BV1xx411c7mD',
  '0 秒不当作续播');
assert.equal(recordKey.pickResumeSecond([{ ts: 1, pos: 120, progress: '30%' }]), 120, '有精确秒数就续播');
assert.equal(recordKey.pickResumeSecond([{ ts: 1, pos: 60, progress: '20%' }, { ts: 2, pos: 300, progress: '70%' }]), 300,
  '取最新一条快照的位置');
assert.equal(recordKey.pickResumeSecond([{ ts: 1, pos: null, progress: '40%' }]), null,
  '只有百分比、没有秒数时不续播，不按百分比猜');
assert.equal(recordKey.pickResumeSecond([{ ts: 1, pos: 200, progress: '99%' }]), null, '接近看完不续播');
assert.equal(recordKey.pickResumeSecond([{ ts: 1, pos: 10, progress: '5%', completed: true }]), null, '已看完快照不续播');
assert.equal(recordKey.pickResumeSecond([{ ts: 1, pos: 2, progress: '1%' }]), null, '刚开头几秒不续播');
assert.equal(recordKey.pickResumeSecond([]), null, '没有快照就不续播');

// 5.16.0：封面只存链接。统一成 https + hdslb 白名单 + 固定缩略后缀，脏数据直接丢，不留半截地址。
const normalizeCoverUrl = ctx.bvhTest.normalizeCoverUrl;
assert.equal(normalizeCoverUrl('http://i0.hdslb.com/bfs/archive/abc.jpg'),
  'https://i0.hdslb.com/bfs/archive/abc.jpg@320w_180h_1c.webp', 'http 升级成 https 再追加缩略后缀');
assert.equal(normalizeCoverUrl('https://i0.hdslb.com/bfs/archive/abc.jpg@1200w_630h_1c.webp'),
  'https://i0.hdslb.com/bfs/archive/abc.jpg@320w_180h_1c.webp', '已有 @ 尺寸参数先剥掉，不叠成两层');
assert.equal(normalizeCoverUrl('//i1.hdslb.com/bfs/live/x.jpg'),
  'https://i1.hdslb.com/bfs/live/x.jpg@320w_180h_1c.webp', '协议相对地址补 https');
assert.equal(normalizeCoverUrl('https://example.com/a.jpg'), '', '非 hdslb 域名一律不收');
assert.equal(normalizeCoverUrl('javascript:alert(1)'), '', '非 http(s) 协议丢掉');
assert.equal(normalizeCoverUrl(''), '', '空值返回空串');
assert.equal(normalizeCoverUrl(123), '', '非字符串返回空串');
assert.equal(normalizeCoverUrl(`https://i0.hdslb.com/${'a'.repeat(400)}.jpg`), '', '超长地址直接丢');

const withCover = RecordNormalizer.normalize({ title: 'T', lastTs: 1760000000000, watchCount: 1,
  pic: 'https://i0.hdslb.com/bfs/archive/abc.jpg', snapshots: [] });
assert.equal(withCover.pic, 'https://i0.hdslb.com/bfs/archive/abc.jpg@320w_180h_1c.webp', '扁平记录规范化后保留封面');
const noCover = RecordNormalizer.normalize({ title: 'T', lastTs: 1760000000000, watchCount: 1, snapshots: [] });
assert.equal(Object.hasOwn(noCover, 'pic'), false, '没有封面时不产生该字段，老备份的数据形态不变');

const partCover = RecordNormalizer.normalize({ type: 'collection', key: 'BVC', title: '合集',
  parts: [{ p: 1, bv: 'BVP', title: '第一集', pic: 'http://i0.hdslb.com/bfs/archive/p.jpg', snapshots: [] }] });
assert.equal(partCover.parts[0].pic, 'https://i0.hdslb.com/bfs/archive/p.jpg@320w_180h_1c.webp', '分集封面单独保存');

// 5.16.0：补齐封面的写入必须走存储路由 —— 原先读 GM_getValue 判存在，
// DB 主存模式下记录不在 GM，会把每条都判成"记录不存在"，表现为补齐永远失败。
async function verifyCoverWrite() {
  const { CoverService } = ctx.bvhTest;
  records.clear();
  StorageRouter.setValue('BVCVW0001', { title: '封面测试', lastTs: Date.now(), snapshots: [] });
  await StorageRouter.whenSettled('BVCVW0001');
  const ok = await CoverService.writeCover('BVCVW0001', 'http://i0.hdslb.com/bfs/archive/a.jpg');
  assert.equal(ok, true, '扁平记录经存储路由写入封面成功');
  assert.equal(records.get('BVCVW0001').pic, 'https://i0.hdslb.com/bfs/archive/a.jpg@320w_180h_1c.webp',
    '写入前先规范化封面地址');
  assert.equal(await CoverService.writeCover('BVCVW0001', 'http://i0.hdslb.com/bfs/archive/b.jpg'), false,
    '已有封面时不重写');

  StorageRouter.setValue('BVCVW0002', { type: 'collection', key: 'BVCVW0002', title: '合集',
    parts: [{ p: 1, bv: 'BVCVW0002' }, { p: 2, bv: 'BVCVW0002' }] });
  await StorageRouter.whenSettled('BVCVW0002');
  assert.equal(await CoverService.writeCover('BVCVW0002?p=2', 'http://i0.hdslb.com/bfs/archive/c.jpg'), true,
    '分 P 记录写入封面成功');
  const containerWithCover = RecordNormalizer.normalize(records.get('BVCVW0002'));
  assert.equal(containerWithCover.parts[0].pic, undefined, '第 1 P 不被误写');
  assert.equal(containerWithCover.parts[1].pic, 'https://i0.hdslb.com/bfs/archive/c.jpg@320w_180h_1c.webp',
    '只有第 2 P 拿到封面');

  // 番剧分集：记录存在季容器里，容器键靠 parts 里的 epKey 反查，不能只认当前页读到的 ep 链接。
  StorageRouter.setValue('ss99999', { type: 'collection', key: 'ss99999', title: '测试季',
    parts: [{ p: 1, epKey: 'ep99999', bv: 'ep99999', title: '第1话' }] });
  await StorageRouter.whenSettled('ss99999');
  assert.equal(await CoverService.writeCover('ep99999', 'http://i0.hdslb.com/bfs/bangumi/x.png'), true,
    '分集封面要写进它所属的季容器');
  const season = RecordNormalizer.normalize(records.get('ss99999'));
  assert.equal(season.parts[0].pic, 'https://i0.hdslb.com/bfs/bangumi/x.png@320w_180h_1c.webp',
    '分集上拿到规范化后的封面');
  records.clear();
  console.log('Cover write cases passed');
}

// 5.15.8：最新一条没有精确秒数时，往前找有限窗口内的其它快照；但"已看完/刚开头"不往前找。
assert.equal(recordKey.pickResumeSecond([
  { ts: 10, pos: null, progress: '40%' },
  { ts: 9, pos: 120, progress: '30%' }
]), 120, '最新一条只有百分比时，往前找有精确秒数的快照');
assert.equal(recordKey.pickResumeSecond([
  { ts: 10, pos: 300, progress: '100%', completed: true },
  { ts: 9, pos: 120, progress: '30%' }
]), null, '最新一条已看完就不往前找，避免把用户拉回看完之前的位置');
assert.equal(recordKey.pickResumeSecond([
  { ts: 10, pos: 3, progress: '1%' },
  { ts: 9, pos: 120, progress: '30%' }
]), null, '最新一条刚开头不续播，也不往前找');
assert.equal(recordKey.pickResumeSecond([
  { ts: Date.now(), pos: null, progress: '40%' },
  { ts: Date.now() - 40 * 24 * 3600 * 1000, pos: 120, progress: '30%' }
]), null, '超出回溯窗口的旧快照不拿来续播');
assert.equal(recordKey.describeResume([{ ts: 1, pos: 200, progress: '99%' }]).reason, 'progress-done',
  '原因可区分：进度已达标');
assert.equal(recordKey.describeResume([{ ts: 1, pos: null, progress: '40%' }]).reason, 'position-unknown',
  '原因可区分：没有精确秒数');
assert.equal(recordKey.describeResume([{ ts: 1, pos: 120, progress: '30%' }]).reason, 'ok',
  '原因可区分：正常续播');

const hotSearchFixture = { sortedKeys: ['BVHOT12345'], itemsByKey: {
  BVHOT12345: { key: 'BVHOT12345', title: '热层命中视频', authorName: '测试作者', snapshots: [], lastProgress: '0%', watchCount: 1 }
} };
assert.equal(HistoryListRenderer._shouldAutoSearchCold('热层命中视频', hotSearchFixture), false,
  'automatic cold search stays off when the hot tier has a match');
assert.equal(HistoryListRenderer._shouldAutoSearchCold('只在冷库里的标题', hotSearchFixture), true,
  'automatic cold search runs when a non-empty query has no hot-tier match');
assert.equal(HistoryListRenderer._shouldAutoSearchCold('', hotSearchFixture), false,
  'an empty query never starts an automatic full cold database scan');

 (async () => {
// ss 整季卡片（官方历史只给 /bangumi/play/ssNNN，没有 ep 身份）必须写进整季聚合，
// 不能占用第 1 集、也不能造出一条 bv=ss 的假分集。
async function verifySeasonAggregate() {
  const seasonKey = 'ss73077';
  const seasonTs = 1764234000000;
  records.set(seasonKey, {
    type: 'collection',
    key: seasonKey,
    title: '测试番剧',
    mediaType: '番剧',
    collectionKey: `season:${seasonKey.slice(2)}`,
    schemaVersion: 4,
    parts: [{
      bv: 'ep111111', epKey: 'ep111111', p: 1, seasonId: 73077, title: '第1话',
      snapshots: [{ ts: seasonTs - 3600000, pos: 60, progress: '10%', watchTimeStr: '2026-11-27 15:00', source: 'official' }],
      watchCount: 1
    }]
  });

  const view = RecordStore.readSeasonAggregate(seasonKey);
  assert.equal(view.snapshots.length, 1, '整季聚合读取会带上各分集已有快照');

  const fresh = RecordStore.upsertSeasonAggregate(seasonKey, {
    lastTs: seasonTs,
    lastProgress: '18.72%',
    watchCount: 1,
    snapshots: [{ ts: seasonTs, pos: 100, progress: '18.72%', watchTimeStr: '2026-11-27 16:58', source: 'official' }]
  });
  assert.equal(fresh.changed, true, '整季卡片出现新观看时会写入整季聚合');
  const saved = await RecordStore.setCommitted(fresh.key, fresh.container);
  assert.equal(saved.legacyAggregate.snapshots.length, 1, '整季快照落在 legacyAggregate 上');
  assert.equal(saved.parts.length, 1, '写入整季聚合不会新增分集');
  assert.equal(saved.parts.some(part => String(part.bv || '').toLowerCase() === seasonKey), false,
    '不存在 bv=ss 的假分集');
  assert.equal(saved.parts[0].snapshots.length, 1, '第 1 集的分集快照没有被整季卡片污染');

  const repeat = RecordStore.upsertSeasonAggregate(seasonKey, {
    lastTs: seasonTs,
    lastProgress: '18.72%',
    watchCount: 1,
    snapshots: [{ ts: seasonTs, pos: 100, progress: '18.72%', watchTimeStr: '2026-11-27 16:58', source: 'official' }]
  });
  assert.equal(repeat.changed, false, '完全相同的整季快照重复写入时判为无变化');

  const missing = RecordStore.upsertSeasonAggregate('ss99999999', { snapshots: [] });
  assert.equal(missing.changed, false, '本地没有季容器时整季卡片不新建空季');
  assert.equal(missing.reason, 'missingSeason');
  records.delete(seasonKey);
  console.log('Season aggregate (ss card) cases passed');
}
// 开发者模式的写回留档：只留最近 10 份，撤销取最后一份并从环里移除。
async function verifyDevModeBackupRing() {
  assert.equal(DevMode.isOn(), false, '开发者模式默认关闭');
  DevMode.set(true);
  assert.equal(DevMode.isOn(), true, '开启后可读到开启状态');
  DevMode.set(false);
  assert.equal(DevMode.isOn(), false, '可以关闭');

  for (let i = 1; i <= 12; i++) {
    DevMode.pushBackup({ key: `BVDEV${i}`, coldDatabaseIds: [], data: { title: `第${i}份`, lastTs: i } });
  }
  assert.equal(DevMode.backupCount(), 10, '留档只保留最近 10 份');
  const last = DevMode.lastBackup();
  assert.equal(last.key, 'BVDEV12', '最近一份是最后写回的那条');
  const popped = DevMode.popBackup();
  assert.equal(popped.key, 'BVDEV12', '撤销返回最近一份');
  assert.equal(DevMode.backupCount(), 9, '撤销会把该份移出环');
  records.delete('bvh_dev_edit_backup_v1');
  records.delete('bvh_dev_mode_v1');
  console.log('Dev mode backup ring cases passed');
}
// 归档后的“热层延迟删除”台账：只认记录键与合法时间，空台账要把键整条删掉。
function verifyColdHoldBookkeeping() {
  assert.equal(Object.keys(ColdArchiveStore.readHold()).length, 0, '没台账时读到空对象');
  ColdArchiveStore.writeHold({
    BVHOLD0001: { at: 1000, coldId: 'cold_a' },
    'bvh_not_a_record': { at: 1000, coldId: 'cold_a' },
    BVHOLD0002: { at: 0, coldId: 'cold_a' },
    BVHOLD0003: { at: 2000 }
  });
  const hold = ColdArchiveStore.readHold();
  assert.deepEqual(Object.keys(hold), ['BVHOLD0001', 'BVHOLD0003'], '非记录键和非法时间被丢弃');
  assert.equal(hold.BVHOLD0003.coldId, '', '缺 coldId 时归为空串');
  ColdArchiveStore.writeHold({});
  assert.equal(records.has('bvh_cold_hold_v1'), false, '空台账不占 GM 键');
  console.log('Cold hold ledger cases passed');
}

// 合集内分集标题自检：只有同容器里存在“不等于合集名”的正常分集，才把等于合集名的那几条改成自己的真实标题。
function verifyCollectionPartTitleRepair() {
  const polluted = { type: 'collection', key: 'BV', title: '真合集名', parts: [
    { p: 1, bv: 'BV1', title: '真合集名' },
    { p: 2, bv: 'BV2', title: '第二集的真实标题', snapshots: [] },
    { p: 3, bv: 'BV3', title: '真合集名', smallCollectionTitle: '第三章', snapshots: [] }
  ] };
  assert.equal(repairCollectionPartTitles(polluted), true, '有正常分集时，等于合集名的分集标题应被修');
  assert.equal(polluted.parts[0].title, '第1集', '没有小合集名时分集标题退回“第N集”');
  assert.equal(polluted.parts[1].title, '第二集的真实标题', '正常分集不动');
  assert.equal(polluted.parts[2].title, '第三章', '有小合集名时优先用它');
  assert.equal(repairCollectionPartTitles(polluted), false, '改完再跑一次不再变化');

  const allSame = { type: 'collection', key: 'BV', title: '单集合集名', parts: [
    { p: 1, bv: 'BV1', title: '单集合集名' }
  ] };
  assert.equal(repairCollectionPartTitles(allSame), false, '整季标题全都等于合集名时不误判');
  assert.equal(allSame.parts[0].title, '单集合集名', '不误伤原值');

  const noTitle = { type: 'collection', key: 'BV', title: '', parts: [{ p: 1, bv: 'BV1', title: 'x' }] };
  assert.equal(repairCollectionPartTitles(noTitle), false, '容器没有合集名时不做判断');

  console.log('Collection part title repair cases passed');
}


// 同 collectionKey 下多容器标题对齐：某容器标题等于它唯一分集的视频名时，用同组另一个“合集级”标题统一。
function verifySiblingCollectionTitleRepair() {
  const a = { type: 'collection', key: 'BV1e4tn6pEgP', title: '🐧《搁浅》（完整版）🐧', collectionKey: 'pod-15j01qt',
    parts: [{ p: 1, bv: 'BV1e4tn6pEgP', title: '🐧《搁浅》（完整版）🐧' }] };
  const b = { type: 'collection', key: 'BV1tNY26wEan', title: '完整版', collectionKey: 'pod-15j01qt',
    parts: [{ p: 1, bv: 'BV1tNY26wEan', title: '🐴➕🐧：这感觉已经不对，我努力在挽回' }] };
  const plan = resolveSiblingCollectionTitle([a, b]);
  assert.ok(plan, '同组内一“视频名型”一“合集名型”时应给出对齐方案');
  assert.equal(plan.title, '完整版', '取合集名型容器的标题');
  assert.deepEqual(plan.targets, ['BV1e4tn6pEgP'], '只改标题等于自身分集视频名的容器');

  assert.equal(resolveSiblingCollectionTitle([a]), null, '只有一个容器时不猜');
  assert.equal(resolveSiblingCollectionTitle([
    { type: 'collection', key: 'BV1', title: '甲', collectionKey: 'k', parts: [{ p: 1, title: '甲' }] },
    { type: 'collection', key: 'BV2', title: '乙', collectionKey: 'k', parts: [{ p: 1, title: '乙' }] }
  ]), null, '两个容器都像视频名时不猜');
  assert.equal(resolveSiblingCollectionTitle([
    { type: 'collection', key: 'BV1', title: '甲合集', collectionKey: 'k', parts: [{ p: 1, title: '甲' }] },
    { type: 'collection', key: 'BV2', title: '乙合集', collectionKey: 'k', parts: [{ p: 1, title: '乙' }] },
    { type: 'collection', key: 'BV3', title: '丙', collectionKey: 'k', parts: [{ p: 1, title: '丙' }] }
  ]), null, '合集名型候选互相冲突时不猜');

  const twoParts = { type: 'collection', key: 'BV4', title: '完整版', collectionKey: 'pod-15j01qt',
    parts: [{ p: 1, title: '第一集' }, { p: 2, title: '第二集' }] };
  const plan4 = resolveSiblingCollectionTitle([a, twoParts]);
  assert.deepEqual(plan4?.targets, ['BV1e4tn6pEgP'], '多分集容器不当作视频名型');

  // 全是视频名型、但某条记录留着旧字段 collectionTitle（altTitle）时，用这个旧名作为候选。
  const aAlt = { ...a, altTitle: '完整版' };
  const cVideo = { type: 'collection', key: 'BV9', title: '另一条视频名', collectionKey: 'pod-15j01qt',
    parts: [{ p: 1, title: '另一条视频名' }] };
  const planAlt = resolveSiblingCollectionTitle([aAlt, cVideo]);
  assert.equal(planAlt?.title, '完整版', '旧字段 collectionTitle 应作为合集名候选');
  assert.deepEqual(planAlt?.targets, ['BV1e4tn6pEgP', 'BV9'], '组内视频名型容器都按候选名对齐');

  // 跨层分组：同一 collectionKey 的容器一条在冷库、一条在热层，合并后必须落进同一组。
  const groups = groupContainersByCollectionKey([a, b]);
  assert.equal(groups.size, 1, '不同来源（冷库/热层）的同 collectionKey 容器应并入一组');
  assert.equal(groups.get('pod-15j01qt').length, 2, '组内应包含两条容器');
  assert.ok(resolveSiblingCollectionTitle(groups.get('pod-15j01qt')), '合并后应能给出对齐方案');

  console.log('Sibling collection title cases passed');
}

async function verifyArchivedCollectionTitleRepair() {

  const meta = coldMeta('titlefix', 3);
  databases.set(meta.name, mockDatabase(meta, [
    { key: 'BVFIXCOL001', data: { type: 'collection', key: 'BVFIXCOL001', title: '某集的分集名', titleSource: 'video', parts: [] } },
    { key: 'BVFIXCOL002?p=2', data: { title: '分集视频名', collectionTitle: '错的分集名', collectionTitleVerified: false, snapshots: [] } },
    { key: 'BVFIXCOL003', data: { title: '第三个视频', collectionTitle: '另一个确认过的名字', collectionTitleVerified: true, snapshots: [] } }
  ]));
  records.set('bvh_cold_database_directory_v1', [meta]);

  const containerResult = await ColdArchiveStore.applyCollectionTitleToArchived('BVFIXCOL001',
    { title: '真合集名', collectionKey: 'season:77', authorName: '合集作者' });
  assert.equal(containerResult.changed, true, '冷库容器上的低等级标题应被真合集名改掉');
  const containerRow = await ColdArchiveStore.getRecord(meta.id, 'BVFIXCOL001');
  assert.equal(containerRow.data.title, '真合集名');
  assert.equal(containerRow.data.titleSource, 'collection', '改完记住来源等级，之后低等级改不动');
  assert.equal(containerRow.data.collectionKey, 'season:77', '缺省时才补归属键');
  assert.equal(containerRow.data.authorName, '合集作者', '缺省时才补作者');

  const repeat = await ColdArchiveStore.applyCollectionTitleToArchived('BVFIXCOL001', { title: '真合集名' });
  assert.equal(repeat.changed, false, '已经一致时不写盘');

  const flatResult = await ColdArchiveStore.applyCollectionTitleToArchived('BVFIXCOL002?p=2', { title: '真合集名' });
  assert.equal(flatResult.changed, true, '未确认过的扁平分集记录应被纠正');
  const flatRow = await ColdArchiveStore.getRecord(meta.id, 'BVFIXCOL002?p=2');
  assert.equal(flatRow.data.collectionTitle, '真合集名');
  assert.equal(flatRow.data.collectionTitleVerified, true, '纠正后标记为已确认的合集名');

  const verifiedResult = await ColdArchiveStore.applyCollectionTitleToArchived('BVFIXCOL003', { title: '真合集名' });
  assert.equal(verifiedResult.changed, false, '已确认过且名字不同的合集名不被自动推翻');
  const verifiedRow = await ColdArchiveStore.getRecord(meta.id, 'BVFIXCOL003');
  assert.equal(verifiedRow.data.collectionTitle, '另一个确认过的名字');

  const missing = await ColdArchiveStore.applyCollectionTitleToArchived('BVNOTHERE001', { title: '真合集名' });
  assert.equal(missing.changed, false, '冷库里没有这个键时什么都不做');

  records.delete('bvh_cold_database_directory_v1');
  databases.delete(meta.name);
  console.log('Archived collection title repair cases passed');
}

// “只导出油猴存储”必须读热层原样：不能把冷库旧副本合并进来，冷库独有的键也不该出现。
async function verifyHotOnlyBackup() {
  const meta = coldMeta('hotbackup', 2);
  databases.set(meta.name, mockDatabase(meta, [
    { key: 'BVHOTBK0001', data: { title: '冷库旧标题', watchCount: 9, lastTs: 1760000000000, lastProgress: '20%',
      snapshots: [{ ts: 1760000000000, pos: 20, progress: '20%', source: 'player' }] } },
    { key: 'BVCOLDONLY01', data: { title: '只在冷库', watchCount: 1, lastTs: 1759000000000, lastProgress: '5%',
      snapshots: [{ ts: 1759000000000, pos: 5, progress: '5%', source: 'player' }] } }
  ]));
  databases.set('unrelated-hotbackup', mockDatabase(coldMeta('unrelated-hotbackup')));
  records.set('bvh_cold_database_directory_v1', [meta]);
  records.set('BVHOTBK0001', { title: '热层最新标题', watchCount: 4, lastTs: 1760000900000, lastProgress: '50%',
    snapshots: [{ ts: 1760000900000, pos: 50, progress: '50%', source: 'official' }] });

  const hotOnly = await StorageApi.buildFullBackupPayload({ kind: 'gm' });
  assert.equal(hotOnly.payload.records.BVCOLDONLY01, undefined, '只导出油猴存储时冷库独有的键不出现');
  assert.ok(hotOnly.payload.records.BVHOTBK0001, '热层里的键要在导出里');
  const hotRow = hotOnly.payload.records.BVHOTBK0001.data;
  assert.equal(hotRow.watchCount, 4, '热层导出不能被冷库的更高观看次数合并（9 是冷库的）');
  assert.equal(hotRow.snapshots.length, 1, '热层导出只带热层自己的快照，不与冷库快照合并');
  assert.equal(hotRow.title, '热层最新标题', '热层导出保留热层当前标题');

  const full = await StorageApi.buildFullBackupPayload(null);
  assert.ok(full.payload.records.BVCOLDONLY01, '全量导出仍包含冷库独有的键');
  assert.ok(full.payload.records.BVHOTBK0001, '全量导出仍包含热层同键记录');
  assert.equal(full.payload.records.BVHOTBK0001.data.watchCount, 9, '全量导出同键取合并后的更高观看次数');
  assert.equal(full.payload.records.BVHOTBK0001.data.snapshots.length, 2, '全量导出同键合并两侧快照');

  records.delete('bvh_cold_database_directory_v1');
  records.delete('BVHOTBK0001');
  databases.delete(meta.name);
  databases.delete('unrelated-hotbackup');
  console.log('Hot-layer-only backup cases passed');
}


function verifyContainerTitleLock() {
  const empty = { title: '', titleSource: undefined };
  assert.equal(applyContainerTitle(empty, '  某个分集名  ', 'video'), true, '空标题可以被分集名先填上');
  assert.equal(empty.title, '某个分集名');
  assert.equal(empty.titleSource, 'video');

  assert.equal(applyContainerTitle(empty, '官方季名', 'official'), true, '官方来源可以改写 video 级标题');
  assert.equal(empty.titleSource, 'official');

  assert.equal(applyContainerTitle(empty, '另一个分集名', 'video'), false, '分集名不能覆盖 official 级标题');
  assert.equal(empty.title, '官方季名');

  assert.equal(applyContainerTitle(empty, '真合集名', 'collection'), true, '合集名可以覆盖 official 级标题');
  assert.equal(empty.titleSource, 'collection');
  assert.equal(applyContainerTitle(empty, '更新的分集名', 'video'), false, '合集标题一旦落锁，分集名彻底改不动');
  assert.equal(applyContainerTitle(empty, '', 'collection'), false, '空标题不写入');
  assert.equal(applyContainerTitle(empty, '合集改名了', 'collection'), true, '同级来源仍允许纠正（合集改名）');

  const legacy = { title: '旧版本留下的标题' };
  assert.equal(applyContainerTitle(legacy, '分集名', 'video'), false, '老数据非空标题视为已锁，分集名不覆盖');
  assert.equal(legacy.title, '旧版本留下的标题');
  assert.equal(applyContainerTitle(legacy, '真合集名', 'collection'), true, '老数据可以被真合集名纠正');
  assert.equal(legacy.titleSource, 'collection');

  const kept = RecordNormalizer.normalize({ type: 'collection', key: 'BV', title: '合集名', titleSource: 'collection', parts: [] });
  assert.equal(kept.titleSource, 'collection', '规范化不丢标题来源');
  const dropped = RecordNormalizer.normalize({ type: 'collection', key: 'BV', title: '合集名', titleSource: 'whatever', parts: [] });
  assert.equal(dropped.titleSource, undefined, '非法来源值被丢弃');
  const merged = mergeContainers({ type: 'collection', key: 'BV', title: 'A', titleSource: 'collection', parts: [] },
    { type: 'collection', key: 'BV', title: 'B', parts: [] });
  assert.equal(merged.title, 'A', '合并时已有标题优先');
  assert.equal(merged.titleSource, 'collection', '合并时保留标题来源');

  // 合并要按等级选标题，而不是“谁先有谁赢”：冷库低等级副本 + 热层真合集名，必须留下真合集名。
  const lowTarget = mergeContainers(
    { type: 'collection', key: 'BV', title: '某集的分集名', titleSource: 'video', updatedAt: 2000, parts: [] },
    { type: 'collection', key: 'BV', title: '真合集名', titleSource: 'collection', updatedAt: 1000, parts: [] });
  assert.equal(lowTarget.title, '真合集名', '合并时高等级标题胜过低等级，即使它出现在 incoming');
  assert.equal(lowTarget.titleSource, 'collection');
  const highTarget = mergeContainers(
    { type: 'collection', key: 'BV', title: '真合集名', titleSource: 'collection', updatedAt: 1000, parts: [] },
    { type: 'collection', key: 'BV', title: '某集的分集名', titleSource: 'video', updatedAt: 3000, parts: [] });
  assert.equal(highTarget.title, '真合集名', '合并时低等级 incoming 不能盖掉高等级 target');
  const legacyTarget = mergeContainers(
    { type: 'collection', key: 'BV', title: '旧标题', updatedAt: 1000, parts: [] },
    { type: 'collection', key: 'BV', title: '某集的分集名', titleSource: 'video', updatedAt: 3000, parts: [] });
  assert.equal(legacyTarget.title, '旧标题', '合并时老数据标题也挡得住分集名');
  const sameLevel = mergeContainers(
    { type: 'collection', key: 'BV', title: '旧合集名', titleSource: 'collection', updatedAt: 1000, parts: [] },
    { type: 'collection', key: 'BV', title: '新合集名', titleSource: 'collection', updatedAt: 2000, parts: [] });
  assert.equal(sameLevel.title, '新合集名', '同级标题按 updatedAt 取更晚的那条');
  const emptyOne = mergeContainers(
    { type: 'collection', key: 'BV', title: '', parts: [] },
    { type: 'collection', key: 'BV', title: '某集的分集名', titleSource: 'video', parts: [] });
  assert.equal(emptyOne.title, '某集的分集名', '一边没标题时，低等级标题也能先填上');
  console.log('Container title lock cases passed');
}

await verifySeasonAggregate();
verifyContainerTitleLock();
await verifyDevModeBackupRing();
verifyColdHoldBookkeeping();
const ts = 1760000000000;
const rec = (title, collectionKey, partNumber, watchCount = 1, when = ts) => ({
  title, collectionTitle: '共同合集', collectionKey, authorName: '同一作者',
  partNumber, partTotal: 3, watchCount, lastTs: when, lastProgress: '60%',
  snapshots: [{ ts: when, pos: 100, progress: '60%', source: 'player' }]
});
async function backup(entries) {
  fixture = { format: 'bvh-history-backup', version: 2, records: Object.fromEntries(
    entries.map(([key, data]) => [key, { key, data }])
  ) };
  StorageApi.importRecords();
  await importCompletion;
}
const get = key => records.get(key);
const keys = ['BVAAA111111', 'BVBBB222222', 'BVAAA111111?p=2'];
// Different BV with the same part number must survive in the same container.
await backup([[keys[0], rec('A', 'playlist-1', 1)], [keys[1], rec('B', 'playlist-1', 1)], [keys[2], rec('A-2', 'playlist-1', 2)]]);
let container = RecordNormalizer.normalize(get(keys[0]));
assert.equal(container.type, 'collection', lastMessage);
assert.equal(container.parts.length, 3, 'two p=1 BVs and one p=2 must remain distinct');
assert.deepEqual(new Set(container.parts.map(part => collectionPartIdentity(part.bv, part))),
  new Set(['bvaaa111111?p=1', 'bvbbb222222?p=1', 'bvaaa111111?p=2']));
assert.equal(get(keys[1]), undefined, 'flat key removed only after container verification');
await backup([[keys[2], rec('A-2', 'playlist-1', 2)], [keys[1], rec('B', 'playlist-1', 1)], [keys[0], rec('A', 'playlist-1', 1)]]);
container = RecordNormalizer.normalize(get(keys[0]));
assert.equal(container.parts.length, 3, 'repeat and reverse-order import is idempotent');

// Existing flat watch history must be merged, not overwritten by older backup.
records.clear();
records.set(keys[1], rec('B', 'playlist-1', 1, 4, ts + 1000));
await backup([[keys[0], rec('A', 'playlist-1', 1)], [keys[1], rec('B', 'playlist-1', 1)]]);
container = RecordNormalizer.normalize(get(keys[0]));
assert.equal(container?.type, 'collection', `repeat import retained container: ${lastMessage}`);
const bPart = container.parts.find(part => part.bv === keys[1]);
assert.ok(bPart, lastMessage);
assert.equal(bPart.watchCount, 4);
assert.equal(bPart.lastTs, ts + 1000);
assert.equal(get(keys[1]), undefined);

// A missing stable collection identity must not guess from matching titles alone.
records.clear();
await backup([[keys[0], { ...rec('A', '', 1), collectionKey: '', collectionTitle: '', partNumber: 1, partTotal: 1 }],
  [keys[1], { ...rec('B', '', 1), collectionKey: '', collectionTitle: '', partNumber: 1, partTotal: 1 }]]);
assert.notEqual(get(keys[0])?.type, 'collection');
assert.notEqual(get(keys[1])?.type, 'collection');

// The shared merge helper must not equate different BVs at the same sequence number.
const merged = mergeContainers({ type: 'collection', key: 'group', parts: [{ p: 1, bv: keys[0], snapshots: [] }] },
  { type: 'collection', key: 'group', parts: [{ p: 1, bv: keys[1], snapshots: [] }] });
assert.equal(merged.parts.length, 2);
console.log('Actual userscript collection import cases passed');

async function verifyLockedCorrectionCommit() {
  records.clear();
  const targetKey = 'BVFIXED12345';
  const sourceKey = 'BVFIXED12345?p=2';
  const source = { title: '待整理扁平记录', watchCount: 1, lastTs: ts, snapshots: [] };
  records.set(targetKey, { type: 'collection', key: targetKey, title: '合集', collectionKey: 'playlist-1', parts: [
    { p: 1, bv: targetKey, title: '第一集', watchCount: 1, lastTs: ts, snapshots: [] },
    { p: 2, bv: sourceKey, title: '旧标题', watchCount: 2, lastTs: ts + 1, snapshots: [{ ts: ts + 1, pos: 20 }] }
  ] });
  records.set(sourceKey, source);
  const latest = await RecordStore.updateCommitted(targetKey, current => {
    const part = current.parts.find(item => item.p === 2);
    part.title = '修正标题';
    return current;
  }, [{ key: sourceKey, serialized: JSON.stringify(source) }]);
  assert.equal(latest.parts.find(item => item.p === 2).title, '修正标题', 'explicit correction applies to the latest committed container');
  assert.equal(latest.parts.find(item => item.p === 2).snapshots.length, 1, 'correction preserves existing watch snapshots');
  assert.equal(records.has(sourceKey), false, 'unchanged flat source is removed only after target verification');

  const changedSource = { title: '更新中的源记录', watchCount: 3, lastTs: ts + 2, snapshots: [] };
  records.set(sourceKey, changedSource);
  await assert.rejects(() => RecordStore.updateCommitted(targetKey, current => current,
    [{ key: sourceKey, serialized: JSON.stringify(source) }]), /整理来源已变化/);
  assert.deepEqual(records.get(sourceKey), changedSource, 'changed source is retained');
  console.log('Actual userscript locked correction and source verification cases passed');
}

const coldPrefix = 'bvh_cold_';
const coldMeta = (id, count = 0) => ({ id, name: `${coldPrefix}${id}`, createdAt: 1000, archivedAt: 0, count, minTs: 0, maxTs: 0 });
async function verifyColdDatabaseManagement() {
  const discovered = coldMeta('discovered');
  const invalid = { ...coldMeta('invalid'), id: 'wrong-id' };
  const empty = coldMeta('empty');
  const populated = coldMeta('populated', 1);
  const olderCold = { title: '冷库同键记录', watchCount: 2, lastTs: 1760000000000, lastProgress: '30%',
    snapshots: [{ ts: 1760000000000, pos: 90, progress: '30%', source: 'player' }] };
  const hotCopy = { title: 'GM 同键记录', watchCount: 4, lastTs: 1760000120000, lastProgress: '40%',
    snapshots: [{ ts: 1760000120000, pos: 120, progress: '40%', source: 'official' }] };
  databases.set(discovered.name, mockDatabase(discovered, [{ key: 'BVDiscover1', data: olderCold }]));
  databases.set(invalid.name, mockDatabase(invalid));
  databases.set('unrelated-database', mockDatabase(coldMeta('unrelated')));
  records.set('bvh_cold_database_directory_v1', []);

  let found = await ColdArchiveStore.reconcileDirectory();
  assert.deepEqual(found.map(meta => meta.id).sort(), ['discovered', 'invalid'], 'prefixed DBs are discovered and metadata mismatches are reported');
  assert.equal(found.find(meta => meta.id === 'invalid')?.unavailable, true, 'a database with mismatched identity is not treated as reusable');

  databases.set(empty.name, mockDatabase(empty));
  databases.set(populated.name, mockDatabase(populated, [{ key: 'BVKeep12345', data: {} }]));
  records.set('bvh_cold_database_directory_v1', [empty, populated, discovered]);
  records.set('bvh_cold_archive_settings_v1', { targetId: empty.id });
  records.set('BVDiscover1', hotCopy);
  const result = await ColdArchiveStore.deleteEmptyDatabases();
  assert.equal(Array.from(result.removed).join(','), 'empty', 'only the actually empty DB is deleted');
  assert.equal(Array.from(result.remaining, meta => meta.id).sort().join(','), 'discovered,invalid,populated', 'unavailable databases stay listed and are never treated as empty');
  assert.equal(databases.has(empty.name), false);
  assert.equal(databases.has(populated.name), true, 'non-empty DB remains intact');
  assert.equal(records.get('bvh_cold_archive_settings_v1').targetId, 'populated', 'default target moves to a remaining DB');
  const beforeEnsure = databases.size;
  const autoMeta = await ColdArchiveApi.ensureDefault();
  assert.equal(autoMeta.id, 'populated', 'automatic cold storage reuses an existing valid database');
  assert.equal(databases.size, beforeEnsure, 'automatic cold storage does not create a duplicate database');
  ColdArchiveApi._ensurePromise = null;
  const parallelTargets = await Promise.all([ColdArchiveApi.ensureDefault(), ColdArchiveApi.ensureDefault(), ColdArchiveApi.ensureDefault()]);
  assert.equal(new Set(parallelTargets.map(meta => meta.id)).size, 1, 'concurrent callers share the same automatic database selection');
  assert.equal(databases.size, beforeEnsure, 'concurrent callers do not create additional databases');
  const imported = await ColdArchiveStore.importFile('discovered', {
    async text() { return JSON.stringify({
      format: 'bvh-cold-backup', version: 1, records: {
        BVDiscover1: { key: 'BVDiscover1', data: {
          title: '旧导入副本', watchCount: 1, lastTs: 1759999800000, lastProgress: '10%',
          snapshots: [{ ts: 1759999800000, pos: 10, progress: '10%', source: 'player' }]
        } }
      }
    }); }
  });
  assert.equal(imported.merged, 1, 'cold import merges an existing key instead of skipping it');
  const importedRow = await ColdArchiveStore.getRecord('discovered', 'BVDiscover1');
  assert.equal(importedRow.data.watchCount, 2, 'cold import keeps the larger watch count');
  assert.equal(importedRow.data.lastTs, 1760000000000, 'cold import keeps the newer timestamp');
  assert.equal(importedRow.data.snapshots.length, 2, 'cold import preserves snapshots from both copies');
  const multiKey = 'BVMULTI12345';
  const multiOld = { title: '多库搜索记录', watchCount: 2, lastTs: 1760000000100, lastProgress: '20%',
    snapshots: [{ ts: 1760000000100, pos: 20, progress: '20%', source: 'player' }] };
  const multiNew = { title: '多库搜索记录', watchCount: 5, lastTs: 1760000120200, lastProgress: '50%',
    snapshots: [{ ts: 1760000120200, pos: 50, progress: '50%', source: 'official' }] };
  await ColdArchiveStore.putRecords('discovered', [{ key: multiKey, data: multiOld, lastTs: multiOld.lastTs }]);
  await ColdArchiveStore.putRecords('populated', [{ key: multiKey, data: multiNew, lastTs: multiNew.lastTs }]);
  const deepResult = await ColdArchiveStore.search(SearchQuery.parse('多库搜索记录'));
  const deepItem = deepResult.index.itemsByKey[multiKey];
  assert.equal(deepResult.matchedCount, 1, 'deep search renders one merged item for duplicate rows across cold databases');
  assert.equal(deepItem.watchCount, 5, 'deep search keeps the larger watch count from duplicate rows');
  assert.equal(deepItem.snapshots.length, 2, 'deep search keeps snapshots from every duplicate row');
  assert.deepEqual(Array.from(deepItem._coldDatabaseIds).sort(), ['discovered', 'populated']);
  await ColdArchiveStore.updateMergedRecord(deepItem._coldDatabaseIds, multiKey, data => ({ ...data, watchCount: 7 }));
  assert.equal((await ColdArchiveStore.getRecord('discovered', multiKey)).data.watchCount, 7, 'editing a merged deep-search row updates every source DB');
  assert.equal((await ColdArchiveStore.getRecord('populated', multiKey)).data.watchCount, 7, 'duplicate cold copies cannot restore an old edit');
  await ColdArchiveStore.deleteMergedRecord(deepItem._coldDatabaseIds, multiKey);
  assert.equal(await ColdArchiveStore.getRecord('discovered', multiKey), null);
  assert.equal(await ColdArchiveStore.getRecord('populated', multiKey), null);
  const backup = await StorageApi.buildFullBackupPayload();
  assert.equal(backup.payload.format, 'bvh-history-backup');
  assert.equal(backup.payload.version, 2, 'full local export uses the existing GM import format');
  assert.equal(backup.payload.records.BVDiscover1.data.watchCount, 4, 'same-key GM/cold rows are merged into the backup');
  assert.equal(backup.payload.records.BVDiscover1.data.snapshots.length, 3, 'the backup retains snapshots from both tiers');
  assert.equal(records.has('BVDiscover1'), true, 'building a full backup leaves the GM source untouched');
  assert.equal(databases.has(discovered.name), true, 'building a full backup leaves cold sources untouched');

  ctx.location.hostname = 'www.bilibili.com';
  records.delete('BVDiscover1');
  const rewatch = { title: '重新观看', watchCount: 1, lastTs: 1760000300000, lastProgress: '10%',
    snapshots: [{ ts: 1760000300000, pos: 30, progress: '10%', source: 'player' }] };
  StorageRouter.setValue('BVDiscover1', rewatch);
  await StorageRouter._pendingWrites.get('BVDiscover1');
  const promoted = RecordNormalizer.normalize(records.get('BVDiscover1'));
  assert.equal(promoted.watchCount, 2, 'rewatching an archived item preserves the larger historical count');
  assert.equal(promoted.snapshots.length, 3, 'rewatching an archived item merges its older snapshots into the hot record');
  assert.equal(await ColdArchiveStore.getRecord('discovered', 'BVDiscover1'), null,
    'the cold duplicate is removed only after the merged hot row is verified');

  const missingEmpty = coldMeta('missing-empty');
  records.set('bvh_cold_database_directory_v1', [populated, discovered, missingEmpty]);
  const afterMissingEmpty = await ColdArchiveStore.reconcileDirectory();
  assert.equal(afterMissingEmpty.some(meta => meta.id === missingEmpty.id), false,
    'a confirmed missing DB with zero recorded rows is removed from the directory');

  const stale = coldMeta('missing-db', 2);
  records.set('bvh_cold_database_directory_v1', [populated, discovered, stale]);
  const reconciledWithStale = await ColdArchiveStore.reconcileDirectory();
  assert.equal(reconciledWithStale.find(meta => meta.id === stale.id)?.unavailable, true,
    'a missing DB that may contain records stays marked unavailable');
  const archiveKey = 'BVARCHIVE123';
  records.delete('BVDiscover1');
  const oldArchiveCopy = { title: '旧冷库副本', watchCount: 2, lastTs: 1699999000000, lastProgress: '10%',
    snapshots: [{ ts: 1699999000000, pos: 10, progress: '10%', source: 'player' }] };
  await ColdArchiveStore.putRecords(discovered.id, [{ key: archiveKey, data: oldArchiveCopy, lastTs: oldArchiveCopy.lastTs }]);
  records.set(archiveKey, { title: '待归档热层记录', watchCount: 1, lastTs: Date.now() - 35 * 86400000, lastProgress: '25%',
    snapshots: [{ ts: Date.now() - 35 * 86400000, pos: 25, progress: '25%', source: 'player' }] });
  const archived = await ColdArchiveStore.archiveOldRecords({ ageDays: 30, targetId: discovered.id });
  assert.ok(archived.held >= 1, 'an unavailable legacy DB does not block archiving hot records');
  assert.deepEqual(Array.from(archived.unavailableDatabases).sort(), [invalid.name, stale.name].sort(),
    'missing and structurally invalid databases are both reported as unavailable');
  assert.equal(records.has(archiveKey), true, 'the hot copy is kept until the hold window ends');
  assert.equal(ColdArchiveStore.readHold()[archiveKey]?.coldId, discovered.id, 'the hold ledger records the target DB');
  const archivedRow = await ColdArchiveStore.getRecord(discovered.id, archiveKey);
  assert.equal(archivedRow?.data.title, '待归档热层记录');
  assert.equal(archivedRow.data.watchCount, 2, 'archiving over a same-key cold row merges the larger watch count');
  assert.equal(archivedRow.data.snapshots.length, 2, 'archiving over a same-key cold row preserves both snapshots');
  // 保留期结束后重新归档一次再删热层：宽限期内新增的观看必须先进冷库。
  records.set(archiveKey, { title: '保留期里又看了一次', watchCount: 3, lastTs: Date.now() - 40 * 86400000, lastProgress: '60%',
    snapshots: [{ ts: Date.now() - 40 * 86400000, pos: 60, progress: '60%', source: 'player' }] });
  // 到期时刻在归档时已定死，改设置不影响它；这里直接把台账到期时刻拨到过去来模拟保留期结束。
  const holdPatch = ColdArchiveStore.readHold();
  holdPatch[archiveKey].expireAt = Date.now() - 1;
  ColdArchiveStore.writeHold(holdPatch);
  const released = await ColdArchiveStore.releaseHeldRecords({ retainDays: 0, targetId: discovered.id });
  assert.ok(released.released >= 1, '到期后热层副本被删除');
  assert.equal(records.has(archiveKey), false, 'the hot source is removed once the hold window ends');
  assert.equal(ColdArchiveStore.readHold()[archiveKey], undefined, '释放后从台账移除');
  const releasedRow = await ColdArchiveStore.getRecord(discovered.id, archiveKey);
  assert.equal(releasedRow.data.watchCount, 3, '宽限期里的新观看已先写进冷库再删热层');
  await assert.rejects(() => StorageApi.buildFullBackupPayload(), /数据库已丢失|冷库结构缺失|冷库无法打开/,
    'a missing non-empty cold DB still aborts the entire backup');
  console.log('Actual userscript cold database discovery and empty cleanup cases passed');
}
async function verifyIrreversiblePrimaryModeAndQueue() {
  records.clear();
  databases.clear();
  ctx.location.hostname = 'www.bilibili.com';
  const oldKey = 'BVMAIN12345';
  const queuedKey = 'BVQUEU12345';
  const oldRecord = { title: '从 GM 迁移', lastTs: 1760000000000, lastProgress: '35%', watchCount: 2,
    snapshots: [{ ts: 1760000000000, pos: 120, progress: '35%', source: 'player' }] };
  records.set(oldKey, structuredClone(oldRecord));
  StorageRouter._cache = new Map();
  StorageRouter._ready = false;
  StorageRouter._degraded = false;
  StorageRouter._activeId = '';

  const failureMeta = coldMeta('migration-target');
  databases.set(failureMeta.name, mockDatabase(failureMeta));
  records.set('bvh_cold_database_directory_v1', [failureMeta]);
  failWrites = true;
  await assert.rejects(() => StorageRouter.enablePrimaryMode(), /mock quota failure|迁移核验失败|写入冷库事务失败/);
  assert.equal(records.has(oldKey), true, 'failed migration retains the original GM record');
  assert.equal(records.get('bvh_cold_primary_mode_v1'), undefined, 'failed migration does not lock the irreversible mode');
  failWrites = false;

  const migrated = await StorageRouter.enablePrimaryMode();
  assert.equal(migrated.count, 1);
  assert.equal(records.has(oldKey), false, 'GM source is removed only after DB write/readback verification');
  assert.equal(StorageRouter.isPrimaryMode(), true, 'primary mode is persistently irreversible');
  assert.equal(StorageRouter.getValue(oldKey, null).watchCount, 2);

  const legacyMeta = coldMeta('legacy-after-primary');
  const staleDuplicate = { ...oldRecord, title: '旧库陈旧副本', watchCount: 99, lastTs: oldRecord.lastTs - 1000 };
  const legacyDeleted = { ...oldRecord, title: '已删除后残留的副本', watchCount: 8 };
  databases.set(legacyMeta.name, mockDatabase(legacyMeta, [
    { key: oldKey, data: staleDuplicate }, { key: 'BVLEGACYDEL1', data: legacyDeleted }
  ]));
  records.set('bvh_cold_database_directory_v1', [...records.get('bvh_cold_database_directory_v1'), legacyMeta]);
  await StorageRouter.initialize();
  assert.equal(StorageRouter.getValue(oldKey, null).watchCount, 2, 'startup treats the primary DB as authoritative over stale legacy copies');
  assert.equal(StorageRouter.getValue('BVLEGACYDEL1', null), null, 'startup does not resurrect a key that exists only in a legacy DB');
  assert.equal((await ColdArchiveStore.getRecord(legacyMeta.id, oldKey)).data.watchCount, 99, 'legacy DB remains untouched as a recoverable source');
  const primaryBackup = await StorageApi.buildFullBackupPayload();
  assert.equal(primaryBackup.payload.records[oldKey].data.watchCount, 2, 'primary-mode backup excludes stale legacy duplicates');
  assert.equal(primaryBackup.payload.records.BVLEGACYDEL1, undefined, 'primary-mode backup excludes legacy-only deleted keys');

  records.set('bvh_cold_cross_origin_write_queue_v1', {
    BVLEGACYDEL1: { type: 'delete', queuedAt: Date.now() }
  });
  await StorageRouter.initialize();
  assert.equal(StorageRouter.getValue('BVLEGACYDEL1', null), null, 'queued deletion stays deleted even when a legacy copy exists');
  assert.equal(await ColdArchiveStore.getRecord(migrated.targetId, 'BVLEGACYDEL1'), null, 'queued deletion is applied to the primary DB');
  assert.equal(await ColdArchiveStore.getRecord(legacyMeta.id, 'BVLEGACYDEL1') !== null, true, 'legacy copy is retained but never restored as active data');

  const degradedKey = 'BVDEGRADE1';
  StorageRouter._degraded = true;
  StorageRouter.setValue(degradedKey, { title: '故障期间新记录', lastTs: 1760000000500, watchCount: 1, snapshots: [] });
  StorageRouter.deleteValue(oldKey);
  assert.equal(records.has(degradedKey), false, 'degraded primary writes do not fall back to an untracked GM record');
  assert.equal(records.get('bvh_cold_cross_origin_write_queue_v1')[degradedKey].type, 'set', 'degraded primary write is recoverable from the queue');
  assert.equal(records.get('bvh_cold_cross_origin_write_queue_v1')[oldKey].type, 'delete', 'degraded primary deletion is recoverable from the queue');
  StorageRouter._degraded = false;
  await StorageRouter.initialize();
  assert.equal(StorageRouter.getValue(degradedKey, null).title, '故障期间新记录', 'recovery flushes degraded writes into the primary DB');
  assert.equal(StorageRouter.getValue(oldKey, null), null, 'recovery applies degraded deletions to the primary DB');

  StorageRouter.setValue(queuedKey, { title: 'DB 新记录', lastTs: 1760000001000, watchCount: 1, snapshots: [] });
  await StorageRouter._pendingWrites.get(queuedKey);
  assert.equal(records.has(queuedKey), false, 'same-origin primary writes do not store record payloads in GM');
  assert.equal(StorageRouter.getValue(queuedKey, null).title, 'DB 新记录');

  ctx.location.hostname = 'live.bilibili.com';
  const remoteRecord = { title: '跨域排队', lastTs: 1760000002000, watchCount: 1, snapshots: [] };
  StorageRouter.setValue('BVREMOTE123', remoteRecord);
  assert.equal(records.has('BVREMOTE123'), false);
  assert.equal(records.get('bvh_cold_cross_origin_write_queue_v1')['BVREMOTE123'].type, 'set');

  ctx.location.hostname = 'www.bilibili.com';
  await StorageRouter.initialize();
  assert.equal(StorageRouter.getValue('BVREMOTE123', null).title, '跨域排队', 'history origin flushes queued writes into the primary DB');
  assert.equal(records.has('bvh_cold_cross_origin_write_queue_v1'), false, 'queue clears only after successful migration/readback');
  console.log('Actual userscript DB-primary migration and cross-origin queue cases passed');
}
// 5.15.4：历史页非主存模式下，写热层后会紧接着把冷库残留副本提升合并进热层。
// 核验若仍拿合并前的值做全等比较，会把已经写成功的记录误判成“落盘核验不一致”。
// 这里固化：合并版（含本次内容）应判成功，真正丢内容仍必须失败。
async function verifyCommittedToleratesColdPromotionMerge() {
  const key = 'BVPROMOTEMERGE1';
  const value = RecordNormalizer.normalize({
    title: '本次同步值',
    lastTs: 1760000060000,
    watchCount: 1,
    snapshots: [{ ts: 1760000060000, pos: 12, progress: '12%', source: 'official' }]
  });
  // 模拟提升合并后的落盘值：多出冷库里一条更早的快照，计数也被取最大。
  records.set(key, RecordNormalizer.normalize({
    title: '本次同步值',
    lastTs: 1760000060000,
    watchCount: 2,
    snapshots: [
      { ts: 1759000000000, pos: 5, progress: '5%', source: 'official' },
      { ts: 1760000060000, pos: 12, progress: '12%', source: 'official' }
    ]
  }));
  const verified = await RecordStore._verifyCommitted(key, value, Promise.resolve());
  assert.equal(verified.watchCount, 2, '落盘值包含本次写入内容时按成功处理，不再误报核验不一致');

  // 反例：落盘值里本次写入的快照丢了，守门逻辑必须照常报错。
  records.set(key, RecordNormalizer.normalize({
    title: '本次同步值',
    lastTs: 1760000060000,
    watchCount: 1,
    snapshots: [{ ts: 1759000000000, pos: 5, progress: '5%', source: 'official' }]
  }));
  await assert.rejects(() => RecordStore._verifyCommitted(key, value, Promise.resolve()), /落盘核验不一致/);
  records.delete(key);
  console.log('Committed write verification tolerates cold promotion merge cases passed');
}
// 批量补齐的退避行为：被限流时先冷却、再把键放回队列重试，
// 而不是一次碰壁就把整批丢掉。用户实测补到约三千条开始被 412 拒绝。
async function verifyCoverBatchBackoff() {
  const { CoverService, CONFIG } = ctx.bvhTest;
  const saved = { ...CONFIG };
  const savedFetch = CoverService.fetchCover;
  const savedWrite = CoverService.writeCover;
  const savedCold = CoverService.writeCoverToCold;
  try {
    CONFIG.COVER_BATCH_CONCURRENCY = 2;
    CONFIG.COVER_BATCH_INTERVAL = 0;
    CONFIG.COVER_BATCH_MAX_FAIL = 3;
    CONFIG.COVER_BATCH_CHUNK = 0;
    CONFIG.COVER_BATCH_REST = 0;
    CONFIG.COVER_BATCH_COOL = 0.05; // 50ms：测试里不真等 90 秒
    CONFIG.COVER_BATCH_MAX_COOL = 3;

    const keys = Array.from({ length: 9 }, (unused, index) => `BV1backoff${index}`);
    // 用时间窗模拟真实情况：一开始持续 412，等冷却把时间拖过去之后接口恢复。
    const startedAt = Date.now();
    const throttledWindow = 300;
    CoverService.fetchCover = async () => {
      if (Date.now() - startedAt < throttledWindow) {
        const error = new Error('HTTP 412');
        error.status = 412;
        throw error;
      }
      return 'https://i0.hdslb.com/bfs/archive/backoff.jpg';
    };
    CoverService.writeCover = async () => true;
    CoverService.writeCoverToCold = async () => true;
    CoverService.resetFailures();

    const progress = [];
    const result = await CoverService.fillMany(keys, { onProgress: state => progress.push(state) });
    assert.equal(result.stopped, false, '限流只应触发冷却，不该直接把整批停掉');
    assert.ok(result.cooled >= 1, '应当记录冷却次数');
    assert.equal(result.filled, keys.length, '冷却后重回队列的键最终都应补上');
    assert.ok(progress.some(state => state.coolingSeconds > 0), '进度回调要能报告"正在冷却"');

    // 冷却次数用尽后仍被限流，才允许真正停止
    CoverService.fetchCover = async () => {
      const error = new Error('HTTP 412');
      error.status = 412;
      throw error;
    };
    CoverService.resetFailures();
    CONFIG.COVER_BATCH_MAX_COOL = 1;
    const stopped = await CoverService.fillMany(keys.slice(0, 3), {});
    assert.equal(stopped.stopped, true, '冷却用尽后应当停止');
    assert.equal(stopped.stopReason, 'throttled');
  } finally {
    Object.assign(CONFIG, saved);
    CoverService.fetchCover = savedFetch;
    CoverService.writeCover = savedWrite;
    CoverService.writeCoverToCold = savedCold;
    CoverService.resetFailures();
  }
  console.log('Cover batch backoff on 412 passed');
}

// "确认没有封面"的持久记忆：接口明确答没有（或非限流的拒绝）就把键记下来，
// 以后不再请求；被限流的不能记，否则那批就永远补不上了。
async function verifyCoverMissMemory() {
  const { CoverService } = ctx.bvhTest;
  const savedFetch = CoverService.fetchCover;
  const savedWrite = CoverService.writeCover;
  const savedCold = CoverService.writeCoverToCold;
  try {
    CoverService.clearMiss();
    CoverService.resetFailures();
    let calls = 0;
    CoverService.writeCover = async () => true;
    CoverService.writeCoverToCold = async () => true;

    // 1. 接口答"没有封面" → 记成无封面
    CoverService.fetchCover = async () => { calls += 1; return ''; };
    assert.equal(await CoverService.fillOne('BV1miss0001'), false);
    assert.equal(calls, 1);
    assert.equal(CoverService.isKnownMiss('BV1miss0001'), true, '接口答没有封面时要记住');

    // 2. 换一次会话（内存失败名单清空）也不该再打接口
    CoverService.resetFailures();
    assert.equal(await CoverService.fillOne('BV1miss0001'), false);
    assert.equal(calls, 1, '记忆要跨会话生效，刷新后不该再请求');

    // 3. 非限流的接口拒绝（如 404）同样记成无封面
    CoverService.fetchCover = async () => {
      calls += 1;
      const error = new Error('HTTP 404');
      error.status = 404;
      throw error;
    };
    await CoverService.fillOne('BV1miss0002');
    assert.equal(CoverService.isKnownMiss('BV1miss0002'), true, '非限流的拒绝也应记成无封面');

    // 4. 限流不能记，否则这批以后再也补不上
    CoverService.fetchCover = async () => {
      const error = new Error('HTTP 412');
      error.status = 412;
      throw error;
    };
    await CoverService.fillOne('BV1miss0003');
    assert.equal(CoverService.isKnownMiss('BV1miss0003'), false, '被限流的条目不能记成无封面');

    // 5. 落盘：清空并重建实例（模拟刷新）后仍能读到
    CoverService.flushMiss();
    await new Promise(resolve => setImmediate(resolve));
    const stored = records.get('bvh_cover_miss_v1');
    assert.ok(stored && stored.BV1miss0001, '无封面记忆要写进 GM 存储');

    // 6. 面板上的「重扫」就是清掉这份记忆
    CoverService.clearMiss();
    assert.equal(CoverService.isKnownMiss('BV1miss0001'), false);
    assert.equal(CoverService.missCount(), 0);
  } finally {
    CoverService.fetchCover = savedFetch;
    CoverService.writeCover = savedWrite;
    CoverService.writeCoverToCold = savedCold;
    CoverService.resetFailures();
    CoverService.clearMiss();
  }
  console.log('Cover miss memory persistence passed');
}

// 补齐任务的互斥锁：一批在跑时不许再开第二批，跑完必须解锁。
async function verifyCoverTaskLock() {
  const { CoverService, CONFIG } = ctx.bvhTest;
  const saved = { ...CONFIG };
  const savedFetch = CoverService.fetchCover;
  const savedWrite = CoverService.writeCover;
  const savedCold = CoverService.writeCoverToCold;
  try {
    CONFIG.COVER_BATCH_CONCURRENCY = 2;
    CONFIG.COVER_BATCH_INTERVAL = 0;
    CONFIG.COVER_BATCH_CHUNK = 0;
    CoverService.fetchCover = async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return 'https://i0.hdslb.com/bfs/archive/lock.jpg';
    };
    CoverService.writeCover = async () => true;
    CoverService.writeCoverToCold = async () => true;
    CoverService.resetFailures();

    assert.equal(CoverService.isBusy(), false, '没有任务时不该是锁定状态');
    const keys = Array.from({ length: 6 }, (unused, index) => `BV1lock${index}`);
    const first = CoverService.fillMany(keys, {});
    const second = await CoverService.fillMany(keys, {});
    assert.equal(second.stopReason, 'busy', '第二批必须被互斥挡下');
    assert.equal(second.filled, 0);
    await first;
    assert.equal(CoverService.isBusy(), false, '一批跑完必须解锁，否则面板会一直锁着');
  } finally {
    Object.assign(CONFIG, saved);
    CoverService.fetchCover = savedFetch;
    CoverService.writeCover = savedWrite;
    CoverService.writeCoverToCold = savedCold;
    CoverService.resetFailures();
  }
  console.log('Cover task lock cases passed');
}

// 分页补齐：一页跑完让出主线程再推下一页，且进度里能报出页号。
async function verifyCoverFillPaging() {
  const { CoverService, CONFIG } = ctx.bvhTest;
  const saved = { ...CONFIG };
  const savedFetch = CoverService.fetchCover;
  const savedWrite = CoverService.writeCover;
  const savedCold = CoverService.writeCoverToCold;
  try {
    CONFIG.COVER_BATCH_CONCURRENCY = 2;
    CONFIG.COVER_BATCH_INTERVAL = 0;
    CONFIG.COVER_BATCH_CHUNK = 0;
    CONFIG.COVER_FILL_PAGE = 2;
    CoverService.fetchCover = async () => 'https://i0.hdslb.com/bfs/archive/page.jpg';
    CoverService.writeCover = async () => true;
    CoverService.writeCoverToCold = async () => true;
    CoverService.resetFailures();

    const keys = Array.from({ length: 5 }, (unused, index) => `BV1pagefill${index}`);
    const seen = [];
    const result = await CoverService.fillMany(keys, {
      onProgress: state => { if (state.pageIndex) seen.push(state.pageIndex); }
    });
    assert.equal(result.filled, 5, '分页补齐要把所有页都跑完');
    assert.equal(result.total, 5);
    assert.ok(Math.max(...seen) === 3, '5 条按每页 2 条应分 3 页');
  } finally {
    Object.assign(CONFIG, saved);
    CoverService.fetchCover = savedFetch;
    CoverService.writeCover = savedWrite;
    CoverService.writeCoverToCold = savedCold;
    CoverService.resetFailures();
  }
  console.log('Cover fill paging cases passed');
}

// 冷库扫描要能分页续读：页与页之间让出主线程，同时不能漏行、不能重行。
async function verifyColdScanPaging() {
  const { ColdArchiveStore } = ctx.bvhTest;
  const meta = {
    id: 'paging', name: 'bvh_cold_paging', createdAt: Date.now(),
    archivedAt: 0, count: 5, minTs: 1, maxTs: 5
  };
  const rows = [1, 2, 3, 4, 5].map(index => {
    const key = `BV1page000${index}`;
    return { key, data: { key, title: `第 ${index} 条`, lastTs: index } };
  });
  databases.set(meta.name, mockDatabase(meta, rows));
  // getMeta 只认目录里的条目，所以这里只放这一个库。
  records.set('bvh_cold_database_directory_v1', [meta]);

  const seen = [];
  const result = await ColdArchiveStore.scanRecords('paging', { pageSize: 2, onRow: row => seen.push(row.key) });
  assert.equal(result.scanned, 5, '分页扫描要读完整个库');
  assert.equal(seen.length, 5, '分页续读不能漏行也不能重行');
  assert.equal(new Set(seen).size, 5, '同一条记录不该被读两次');
  assert.equal(result.stopped, '', '正常读完不该留下 stopped 原因');

  const limited = await ColdArchiveStore.scanRecords('paging', { pageSize: 2, limitRows: 3, onRow() {} });
  assert.equal(limited.stopped, 'limit', '上限仍然生效');
  console.log('Cold scan paging cases passed');
}

await verifyLockedCorrectionCommit();
await verifyColdDatabaseManagement();
await verifyHotOnlyBackup();
await verifyCommittedToleratesColdPromotionMerge();
await verifyArchivedCollectionTitleRepair();
verifyCollectionPartTitleRepair();
verifySiblingCollectionTitleRepair();
await verifyCoverWrite();
await verifyCoverBatchBackoff();
await verifyCoverMissMemory();
await verifyCoverTaskLock();
await verifyCoverFillPaging();
await verifyColdScanPaging();
await verifyIrreversiblePrimaryModeAndQueue();
})().catch(error => { console.error(error); process.exitCode = 1; });
