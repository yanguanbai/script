// 持久化索引体积模型：按 05-record-normalizer.toIndexRecord 的字段白名单，把记录投影成索引项，
// 再按 06-history-view-index 的持久化结构（itemsByKey + sortedKeys + latestSnapshots + hotSnapshots）
// 拼出整份快照量体积。
//
// 用途：判断 bvh_history_view_index_v1 这份持久化缓存在存储占用里占多大，值不值得留着。
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const data = JSON.parse(readFileSync(file, 'utf8'));
const rawRecords = Array.isArray(data) ? data : data.records;
const records = Array.isArray(rawRecords) ? rawRecords : Object.values(rawRecords || {});
const bytes = text => Buffer.byteLength(text, 'utf8');
const payload = record => (record && record.data && typeof record.data === 'object' ? record.data : record);

// toIndexRecord 对普通记录投影的字段；容器（type=collection）另带 parts。
function project(record) {
    const pick = {};
    const fields = ['key', 'title', 'collectionTitle', 'smallCollectionTitle', 'collectionOrder',
        'collectionKey', 'partTitle', 'partNumber', 'partTotal', 'lastProgress', 'lastTs',
        'watchCount', 'snapshots', 'authorName', 'mediaType', 'mediaSubtitle', 'mediaTags',
        'mediaTid', 'pic'];
    for (const field of fields) {
        if (record[field] === undefined || record[field] === '') continue;
        pick[field] = record[field];
    }
    if (record.type === 'collection') {
        pick.parts = record.parts || [];
        pick.isCollection = true;
    }
    return pick;
}

const items = [];
for (const wrapper of records) {
    const record = payload(wrapper);
    const key = wrapper.key || record.key;
    if (!record) continue;
    items.push({ key, ...project(record) });
}

const byKey = Object.fromEntries(items.map(item => [item.key, item]));
const sortedKeys = items.map(item => item.key);
// 最近快照池最多取 N 条（默认 5），量级可忽略；这里按上限给个偏高的估值。
const latestSnapshots = items.slice(0, 5).map(item => ({
    ...(item.snapshots?.[0] || {}), bvKey: item.key, title: item.title,
    authorName: item.authorName || '', watchCount: item.watchCount,
    mediaType: item.mediaType || '', mediaTags: item.mediaTags || [], mediaSubtitle: item.mediaSubtitle || ''
}));
const snapshot = {
    version: 2, itemsByKey: byKey, sortedKeys, latestSnapshots,
    hotSnapshots: { player: latestSnapshots.slice(0, 5), official: latestSnapshots.slice(0, 5) }, building: false
};

const indexText = JSON.stringify(snapshot);
const indexBytes = bytes(indexText);
const recordBytes = bytes(JSON.stringify(records));
const fmt = n => `${(n / 1024 / 1024).toFixed(2)} MB`;
const perItem = indexBytes / Math.max(1, items.length);

console.log(`记录 ${items.length} 条`);
console.log(`记录本体（导出形态）   ${fmt(recordBytes)}`);
console.log(`索引快照（持久化形态） ${fmt(indexBytes)}  为记录本体的 ${(indexBytes / recordBytes * 100).toFixed(0)}%`);
console.log(`索引每条约 ${(perItem / 1024).toFixed(2)} KB；按 9,685 条估算约 ${fmt(perItem * 9685)}`);

// 索引里最重的是哪几项
const parts = Object.entries(byKey).reduce((acc, [, item]) => {
    for (const [key, value] of Object.entries(item)) {
        if (value === undefined || value === null || value === '') continue;
        acc[key] = (acc[key] || 0) + bytes(JSON.stringify(value)) + bytes(`"${key}":,`);
    }
    return acc;
}, {});
const top = Object.entries(parts).sort((a, b) => b[1] - a[1]).slice(0, 6);
console.log('\n索引内字段占用：');
for (const [key, value] of top) console.log(`  ${key.padEnd(20)} ${fmt(value)}  ${(value / indexBytes * 100).toFixed(1)}%`);
