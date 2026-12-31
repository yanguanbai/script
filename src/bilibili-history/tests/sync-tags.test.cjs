/**
 * 官方历史同步写回标签的回归测试。
 *
 * 背景：历史页卡片多数不带标签，而播放页读到的是该视频的完整标签。
 * 同步若把卡片标签直接赋给记录，每次同步都会把已采到的标签清空，
 * 表现为“播放页明明有标签，记录里却一直是空的”。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SYNC = fs.readFileSync(path.join(__dirname, '..', 'modules', '15-official-history-sync.js'), 'utf8');

test('同步写回不得直接覆盖已有标签', () => {
    assert.doesNotMatch(SYNC, /localRecord\.mediaTags = mediaTags;/, '不允许直接赋值覆盖');
    assert.match(SYNC, /const localTags = Array\.isArray\(localRecord\.mediaTags\)/, '要先读本地已有标签');
});

test('卡片读到标签时按并集合并，读不到时保留本地', () => {
    assert.match(SYNC, /if \(mediaTags\.length\) \{/, '空标签不能覆盖');
    assert.match(SYNC, /for \(const tag of mediaTags\) if \(!mergedTags\.includes\(tag\)\) mergedTags\.push\(tag\);/, '按并集合并');
    assert.match(SYNC, /else if \(!Array\.isArray\(localRecord\.mediaTags\)\)/, '本地没有该字段时初始化为空数组');
});

test('空标签不触发元数据变更，避免每次同步都判成有变化', () => {
    assert.match(SYNC, /const tagsChanged = mediaTags\.length > 0/, '变更判定要先排除空标签');
    assert.match(SYNC, /\|\| tagsChanged/, '变更判定使用 tagsChanged');
    assert.doesNotMatch(SYNC, /JSON\.stringify\(mediaTags\) !== JSON\.stringify\(localRecord\.mediaTags \|\| \[\]\)/, '不再用空数组参与比较');
});
