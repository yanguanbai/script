// 存储占用归因：按字段统计序列化字节占比，找出"占用涨到 12.74 MB"里各字段各占多少。
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const file = process.argv[2];
const data = JSON.parse(readFileSync(file, 'utf8'));
// 备份的 records 是以 BV 号为键的映射，脚本内存储同理；数组形态也一并支持。
const rawRecords = Array.isArray(data) ? data : data.records;
const records = Array.isArray(rawRecords) ? rawRecords : Object.values(rawRecords || {});
if (!Array.isArray(records) || !records.length) throw new Error('未找到 records');

const bytes = text => Buffer.byteLength(text, 'utf8');
// 导出结构把真实记录包在 data 下（外层是 key / isExpired / exportedAt 这套包装）。
const payload = record => (record && record.data && typeof record.data === 'object' ? record.data : record);
const totalJson = bytes(JSON.stringify(records));
const perField = new Map();
const fieldCount = new Map();
const sampleKeys = new Set();

for (const wrapper of records) {
    const record = payload(wrapper);
    for (const [key, value] of Object.entries(record)) {
        if (value === undefined || value === null || value === '') continue;
        // 按 "key":value 的增量估算：键名带引号冒号，值按自身序列化
        const cost = bytes(JSON.stringify(value)) + bytes(`"${key}":,`);
        perField.set(key, (perField.get(key) || 0) + cost);
        fieldCount.set(key, (fieldCount.get(key) || 0) + 1);
        sampleKeys.add(key);
    }
}

const rows = [...perField.entries()].sort((a, b) => b[1] - a[1]);
const fmt = n => `${(n / 1024 / 1024).toFixed(2)} MB`;
console.log(`记录条数 ${records.length}，序列化合计 ${fmt(totalJson)}（gzip ${fmt(gzipSync(JSON.stringify(records)).length)}）`);
console.log('字段'.padEnd(22) + '占用'.padEnd(12) + '占比'.padEnd(8) + '有条数的记录');
for (const [key, value] of rows.slice(0, 18)) {
    const share = ((value / totalJson) * 100).toFixed(1) + '%';
    console.log(key.padEnd(22) + fmt(value).padEnd(12) + share.padEnd(8) + fieldCount.get(key));
}

// 元数据字段的体积细节
const flat = records.map(payload);
const tags = flat.filter(r => Array.isArray(r.mediaTags) && r.mediaTags.length);
if (tags.length) {
    const chars = tags.reduce((sum, r) => sum + r.mediaTags.join(',').length, 0);
    console.log(`\nmediaTags：${tags.length} 条有标签，标签总字符 ${chars}，平均每条 ${(chars / tags.length).toFixed(1)} 字`);
    console.log(`mediaTags 合计占 ${fmt(bytes(JSON.stringify(tags.map(r => r.mediaTags))))}`);
}
const withTid = flat.filter(r => Number(r.mediaTid) > 0).length;
console.log(`mediaTid：${withTid} 条有值`);
const covers = flat.filter(r => r.coverUrl || r.cover);
console.log(`封面字段：${covers.length} 条`);
