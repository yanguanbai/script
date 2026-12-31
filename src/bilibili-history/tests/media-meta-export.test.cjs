// 平台元数据在存储链路上的保真：导出备份/CSV 与同键合并都不能把 mediaTid 丢掉。
// 归一化器依赖快照去重等其它模块，逐轮打桩会滑向复刻整个运行时，
// 因此这里只对无外部依赖的分区号规范化做行为验证，其余用源码接线断言。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const normalizerSource = fs.readFileSync(path.join(modulesDir, '05-record-normalizer.js'), 'utf8');
const storageSource = fs.readFileSync(path.join(modulesDir, '11-storage-api.js'), 'utf8');
const baseSource = fs.readFileSync(path.join(modulesDir, '01-base-gm-config.js'), 'utf8');

// normalizeMediaTid 只做数值判定，可脱离运行环境单独求值。
const { normalizeMediaTid } = new Function(`${normalizerSource}\nreturn { normalizeMediaTid };`)();

test('分区号规范化：只收正整数，缺失时返回 0 以便调用方不落字段', () => {
    assert.equal(normalizeMediaTid(183), 183);
    assert.equal(normalizeMediaTid('183'), 183);
    assert.equal(normalizeMediaTid(183.7), 183);
    assert.equal(normalizeMediaTid(0), 0);
    assert.equal(normalizeMediaTid(-5), 0);
    assert.equal(normalizeMediaTid(''), 0);
    assert.equal(normalizeMediaTid(null), 0);
    assert.equal(normalizeMediaTid(undefined), 0);
    assert.equal(normalizeMediaTid('abc'), 0);
    assert.equal(normalizeMediaTid(Infinity), 0);
});

test('归一化只在取到值时写 mediaTid，旧记录结构不变', () => {
    // 8 处写入点全部包在“有值才落字段”的条件里。
    const guarded = (normalizerSource.match(/normalizeMediaTid\([^)]*\)\s*\?\s*\{\s*mediaTid:/g) || []).length;
    assert.ok(guarded >= 7, `期望至少 7 处条件写入，实际 ${guarded}`);
    assert.equal((normalizerSource.match(/mediaTid: normalizeMediaTid/g) || []).length, guarded);
});

test('导出备份写入归一化结果，CSV 只带分区号、不带标签列', () => {
    assert.match(storageSource, /data: normalized/);
    assert.match(storageSource, /media_tid: Number\(normalized\.mediaTid\) > 0 \? Number\(normalized\.mediaTid\) : ''/);
    assert.match(baseSource, /\['media_tid', '平台分区号'\]/);
    // 标签不进 CSV：列定义与行数据里都不该再有 media_tags。
    assert.equal(baseSource.includes("'media_tags'"), false);
    assert.equal(storageSource.includes('media_tags:'), false);
    // 合集分集展开时继承分集或容器的分区号，不写死空值。
    assert.match(storageSource, /mediaTid: Number\(part\.mediaTid\) \|\| Number\(normalized\.mediaTid\) \|\| 0/);
});

test('同键合并时分区号以已有值为先，不被外来空值覆盖', () => {
    assert.match(normalizerSource, /normalizeMediaTid\(target\.mediaTid\) \|\| normalizeMediaTid\(incoming\.mediaTid\)/);
    assert.match(normalizerSource, /normalizeMediaTid\(part\.mediaTid\) \|\| normalizeMediaTid\(rec\.mediaTid\)/);
});
